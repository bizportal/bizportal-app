/** Read the existing Sport Center claim only while the caller holds FOR UPDATE
 * on the authoritative public.bank_mutations row. No extra registry or journal.
 * Both applications serialize on that row: reading the SC projection without
 * locking it avoids public->SC / SC->public lock inversion. */
type ClaimClient = { query: <T = Record<string, unknown>>(text: string, values?: any[]) => Promise<{ rows: T[] }> };
export type SportCenterBankClaim =
  | { kind: "none" }
  | { kind: "blocked" }
  | { kind: "claimed"; paymentId: number; groupId: number | null };

export async function readSportCenterBankClaim(client: ClaimClient, mutationId: number): Promise<SportCenterBankClaim> {
  const found = await client.query<{ id: number; company_id: number; candidate_type: string; candidate_id: number; identity_valid: boolean }>(
    `select m.id,m.company_id,r.candidate_type::text as candidate_type,r.candidate_id,
       (m.direction='IN' and m.status::text='approved' and m.approved_at is not null
        and m.company_id=c.company_id and m.transaction_date::text=c.transaction_date::text and m.amount=c.amount
        and m.credit_amount=m.amount and m.debit_amount=0
        and to_jsonb(m)->>'source_classification'='bank_statement'
        and to_jsonb(m)->>'source_app'='bizportal' and to_jsonb(m)->>'source_table'='bank_mutations'
        and to_jsonb(m)->>'source_id'=c.id::text and nullif(to_jsonb(c)->>'canonical_key','') is not null
        and to_jsonb(m)->>'canonical_key'=to_jsonb(c)->>'canonical_key'
        and nullif(btrim(to_jsonb(m)->>'uat_marker'),'') is null
        and m.mutation_key !~* '^SC-'
        and exists (select 1 from public.company_bank_accounts a where a.company_id=c.company_id
          and a.id::text=c.bank_account_id::text and a.is_active is true
          and m.bank_account_id in (a.id::text,a.account_number))
        and r.match_score>=80 and r.amount_match and r.date_match and r.status_valid_match) as identity_valid
     from public.bank_mutations c join sport_center.bank_mutations m
      on (nullif(to_jsonb(c)->>'canonical_key','') is not null and to_jsonb(m)->>'canonical_key'=to_jsonb(c)->>'canonical_key')
      or (to_jsonb(m)->>'source_app'='bizportal' and to_jsonb(m)->>'source_table'='bank_mutations'
          and to_jsonb(m)->>'source_id'=c.id::text)
     left join sport_center.bank_reconciliation_matches r on r.mutation_id=m.id and r.status::text='approved'
     where c.id=$1 and (m.status::text='approved' or m.approved_at is not null or m.accounting_posted or r.mutation_id is not null)`,
    [mutationId]);
  if (found.rows.length === 0) return { kind: "none" };
  const claim = found.rows[0];
  if (found.rows.length !== 1 || claim.identity_valid !== true || !["payment","order","group_payment"].includes(claim.candidate_type)) return { kind: "blocked" };
  // Resolve the same single confirmed receipt accepted by the Sport Center
  // posting evidence gate. Representative booking ids are never group ids.
  const resolved = await client.query<{ id: number; group_id: number | null }>(
    `select p.id, case when $3='group_payment' then (
      select case when count(*)=1 then min(bg.id) else null end
      from sport_center.booking_groups bg join sport_center.sport_bookings rep on rep.id=$4
      where bg.group_ref=rep.group_ref and not exists (
        select 1 from sport_center.sport_payment_allocations a
        left join sport_center.sport_bookings b on b.id=a.booking_id
        where a.payment_id=p.id and (b.id is null or b.group_ref is distinct from bg.group_ref)))
      else null end as group_id
    from sport_center.sport_payments p join sport_center.bank_mutations m on m.id=$1
    where coalesce(p.company_id,1)=$2 and p.status::text='confirmed'
      and (m.amount=p.amount or (p.net_amount>0 and p.mdr_amount>=0 and p.net_amount+p.mdr_amount=p.amount and m.amount=p.net_amount))
      and (($3='payment' and p.id=$4 and m.matched_payment_id=p.id)
       or ($3='order' and p.booking_id=$4 and m.matched_order_id=p.booking_id
          and (select count(*) from sport_center.sport_payments q where q.booking_id=p.booking_id and q.status::text<>'rejected')=1)
       or ($3='group_payment' and m.matched_order_id=$4
          and exists (select 1 from sport_center.sport_payment_allocations a where a.payment_id=p.id and a.booking_id=$4)
          and (select count(*) from sport_center.sport_payment_allocations a where a.payment_id=p.id)>1
          and (select sum(a.amount) from sport_center.sport_payment_allocations a where a.payment_id=p.id)=p.amount
          and not exists (select 1 from sport_center.sport_payment_allocations a where a.payment_id=p.id and a.amount<=0)
          and not exists (select 1 from sport_center.sport_payment_allocations a join sport_center.sport_payment_allocations b
            on a.booking_id=b.booking_id and a.payment_id<>b.payment_id join sport_center.sport_payments q on q.id=b.payment_id and q.status::text<>'rejected'
            where a.payment_id=p.id))) limit 2`,
    [claim.id, claim.company_id, claim.candidate_type, claim.candidate_id]);
  if (resolved.rows.length !== 1) return { kind: "blocked" };
  const paymentId = Number(resolved.rows[0].id);
  const groupId = resolved.rows[0].group_id == null ? null : Number(resolved.rows[0].group_id);
  if (!Number.isSafeInteger(paymentId) || paymentId<=0 || (groupId!==null && (!Number.isSafeInteger(groupId) || groupId<=0))) return { kind: "blocked" };
  return { kind: "claimed", paymentId, groupId };
}

/** For a claimed receipt, only reuse the exact pre-existing source journal.
 * A rule, manual COA, tenant, internal transfer or other payment is not it. */
export function permitsSportCenterSourceJournal(claim: SportCenterBankClaim, candidateType: string | null, candidateId: number | null, candidateSource: string | null): boolean {
  if (claim.kind === "none") return true;
  if (claim.kind !== "claimed") return false;
  return (candidateType === "sport_payment" && candidateSource === "sport_center.sport_payments" && candidateId === claim.paymentId)
    || (candidateType === "sport_group_payment" && candidateSource === "sport_center.booking_groups" && claim.groupId !== null && candidateId === claim.groupId);
}

export async function permitsSportCenterCanonicalSettlement(client: ClaimClient, claim: SportCenterBankClaim, settlementId: number): Promise<boolean> {
  if (claim.kind === "none") return true;
  if (claim.kind !== "claimed") return false;
  const items = await client.query<{ payment_id: number }>(
    "select payment_id from sport_center.payment_settlement_items where settlement_id=$1 and item_status='active' limit 2", [settlementId]);
  return items.rows.length===1 && Number(items.rows[0].payment_id)===claim.paymentId;
}
