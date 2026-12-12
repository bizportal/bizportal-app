import { pool } from "@workspace/db";

type QrisDiagnosticRow = Record<string, unknown> & {
  mutation_id: number;
  gross_amount: string | number | null;
  mdr_amount: string | number | null;
  other_fee_amount: string | number | null;
  bank_amount: string | number | null;
  payment_items: unknown;
  source_date: string | null;
  estimated_settlement_date: string | null;
};

type QrisMutationRow = {
  id: number;
  company_id: number | null;
  bank_account_id: string | null;
  transaction_date: string;
  amount: string | number;
  status: string | null;
};

type QrisPaymentRow = {
  id: number;
  company_id: number;
  amount: string | number;
  payment_status: string;
  payment_method: string | null;
  provider_code: string | null;
  bank_account_id: string | null;
  expected_settlement_date: string | null;
  settlement_rule_version: string | null;
  settlement_status: string | null;
  paid_at: string | null;
  confirmed_at: string | null;
  created_at: string | null;
  booking_number: string | null;
  customer_name: string | null;
  facility_name: string | null;
  booking_date: string | null;
  start_time: string | null;
  end_time: string | null;
  mdr_rate: string | number | null;
  mdr_amount: string | number | null;
  posted_wrong_day_batch_id?: number | null;
  posted_correction_ledger_id?: number | null;
  posted_correction_batch_id?: number | null;
  posted_correction_bank_mutation_id?: number | null;
};

const HISTORICAL_SOURCE = "historical_qris_review_snapshot";
const LIVE_SOURCE = "live_qris_review_snapshot";

function safeNumber(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Fail-closed: an incomplete same-day QRIS cohort must not borrow a later
 * day's payment just to make the candidate net amount appear exact.
 * Cross-date diagnostic fallback remains possible only with zero same-day
 * source evidence (for genuine bank settlement date shifts).
 */
export function shouldUsePaidWindowFallback(hasExactSameDate: boolean, sameDatePaymentCount: number): boolean {
  return !hasExactSameDate && sameDatePaymentCount === 0;
}

function paymentItems(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    : [];
}

function dateOnly(value: unknown): string | null {
  if (value == null) return null;
  const text = String(value).trim();
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
  return match?.[1] ?? null;
}

function addCalendarDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function calendarDayDistance(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const end = Date.parse(`${to}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return Number.POSITIVE_INFINITY;
  return Math.round((end - start) / 86_400_000);
}

function hasFreshPaymentEvidence(payment: QrisPaymentRow): boolean {
  const paidDate = dateOnly(payment.paid_at);
  const createdDate = dateOnly(payment.created_at);
  if (!paidDate || !createdDate) return false;
  return Math.abs(calendarDayDistance(createdDate, paidDate)) <= 3;
}

function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function toCents(value: number): number {
  return Math.round(money(value) * 100);
}

function paymentMdr(payment: QrisPaymentRow): number {
  const gross = safeNumber(payment.amount) ?? 0;
  // Use the payment's persisted MDR evidence, including an explicit zero.
  // A provider-level rate is only an estimate when the source amount is absent.
  const recorded = payment.mdr_amount == null ? null : safeNumber(payment.mdr_amount);
  if (recorded != null && recorded >= 0) return money(recorded);
  const rate = safeNumber(payment.mdr_rate) ?? 0.007;
  return money(gross * rate);
}

function paymentNet(payment: QrisPaymentRow): number {
  const gross = safeNumber(payment.amount) ?? 0;
  return money(gross - paymentMdr(payment));
}

function paymentItem(payment: QrisPaymentRow): Record<string, unknown> {
  return {
    paymentId: payment.id,
    grossAmount: safeNumber(payment.amount) ?? 0,
    mdrAmount: paymentMdr(payment),
    providerName: payment.provider_code ?? "mandiri_direct",
    paymentNumber: `SCPAY-SC-${payment.id}`,
    paymentStatus: payment.payment_status,
    settlementStatus: payment.settlement_status ?? "unsettled",
    settlementRuleVersion: payment.settlement_rule_version,
    expectedSettlementDate: payment.expected_settlement_date,
    paidAt: payment.paid_at,
    confirmedAt: payment.confirmed_at,
    bookingNumber: payment.booking_number,
    customerName: payment.customer_name,
    facilityName: payment.facility_name,
    bookingDate: payment.booking_date,
    startTime: payment.start_time,
    endTime: payment.end_time,
    paymentMethod: payment.payment_method,
  };
}

function enrichDiagnosticCandidate(candidate: QrisDiagnosticRow): Record<string, unknown> {
  const gross = safeNumber(candidate.gross_amount);
  const mdr = safeNumber(candidate.mdr_amount) ?? 0;
  const otherFee = safeNumber(candidate.other_fee_amount) ?? 0;
  const bankAmount = safeNumber(candidate.bank_amount);
  const expectedNet = gross == null ? null : gross - mdr - otherFee;
  const difference =
    expectedNet == null || bankAmount == null ? null : bankAmount - expectedNet;
  const items = paymentItems(candidate.payment_items);
  const expectedDates = items
    .map((item) => item.expectedSettlementDate ?? item.expected_settlement_date)
    .filter((value) => value != null && String(value).trim() !== "")
    .map(String);
  const settlementDate = candidate.estimated_settlement_date == null
    ? null
    : String(candidate.estimated_settlement_date).slice(0, 10);
  const bankDate = candidate.diagnostic_bank_date == null
    ? null
    : String(candidate.diagnostic_bank_date).slice(0, 10);
  const currentPaymentIds = items
    .map((item) => Number(item.paymentId ?? item.payment_id))
    .filter((id) => Number.isSafeInteger(id) && id > 0);
  const currentPaymentAmounts = Object.fromEntries(
    items.flatMap((item) => {
      const id = Number(item.paymentId ?? item.payment_id);
      const amount = item.grossAmount ?? item.gross_amount;
      return Number.isSafeInteger(id) && id > 0 && amount != null
        ? [[String(id), amount]]
        : [];
    }),
  );

  return {
    ...candidate,
    payment_items: items,
    current_payment_ids: currentPaymentIds,
    current_payment_amounts: currentPaymentAmounts,
    current_gross_amount: gross,
    current_expected_amount: expectedNet,
    // Historical snapshots are reviewer evidence only. Even an amount-exact
    // snapshot must never become an approval authority after the legacy
    // generator/approval path was retired.
    current_evidence_valid: false,
    diagnostic_payment_count: items.length,
    diagnostic_has_expected_dates:
      items.length > 0 && expectedDates.length === items.length,
    diagnostic_date_match:
      Boolean(bankDate && settlementDate && bankDate === settlementDate)
      && expectedDates.length === items.length
      && expectedDates.every((date) => date.slice(0, 10) === bankDate),
    diagnostic_amount_difference: difference,
    candidate_source: HISTORICAL_SOURCE,
  };
}

async function loadHistoricalDiagnostics(options: {
  companyId?: number | null;
  bankAccountId?: number | null;
  mutationIds?: number[];
  limit?: number;
}): Promise<Record<string, unknown>[]> {
  const filters = [
    "lower(coalesce(qris.status, '')) in ('candidate_auto_matched', 'candidate_review')",
  ];
  const values: unknown[] = [];

  if (options.companyId != null) {
    values.push(options.companyId);
    filters.push(`qris.company_id = $${values.length}`);
  }
  if (options.bankAccountId != null) {
    values.push(options.bankAccountId);
    filters.push(`bm.bank_account_id::text = $${values.length}::text`);
  }
  if (options.mutationIds?.length) {
    values.push(options.mutationIds);
    filters.push(`qris.mutation_id = any($${values.length}::int[])`);
  }

  const limit = Math.min(Math.max(options.limit ?? 500, 1), 500);
  values.push(limit);

  try {
    const result = await pool.query<QrisDiagnosticRow>(
      `select
         qris.*,
         bm.amount as bank_amount,
         bm.transaction_date::date::text as diagnostic_bank_date
       from public.qris_mutation_batch_candidates qris
       join public.bank_mutations bm on bm.id = qris.mutation_id
      where ${filters.join(" and ")}
      order by qris.updated_at desc nulls last, qris.id desc
      limit $${values.length}`,
      values,
    );
    return result.rows.map(enrichDiagnosticCandidate);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "42P01" || code === "42703") return [];
    throw error;
  }
}

async function loadRequestedMutationScope(
  mutationIds: number[],
): Promise<Array<{ id: number; company_id: number | null }>> {
  if (mutationIds.length === 0) return [];
  const result = await pool.query<{ id: number; company_id: number | null }>(
    `select id, company_id
       from public.bank_mutations
      where id = any($1::int[])`,
    [mutationIds],
  );
  return result.rows;
}

async function loadOpenQrisMutations(
  companyIds: number[],
  bankAccountId?: number | null,
): Promise<QrisMutationRow[]> {
  if (companyIds.length === 0) return [];
  const result = await pool.query<QrisMutationRow>(
    `select
       bm.id,
       bm.company_id,
       bm.bank_account_id::text as bank_account_id,
       bm.transaction_date::date::text as transaction_date,
       bm.amount,
       bm.status
     from public.bank_mutations bm
     where bm.company_id = any($1::int[])
       and ($2::int is null or bm.bank_account_id::text = $2::text)
       and upper(coalesce(bm.direction, '')) = 'IN'
       and lower(coalesce(bm.status::text, '')) not in ('approved', 'posted', 'void', 'rejected')
       and not exists (
         select 1
           from public.bank_reconciliation_matches brm
          where brm.mutation_id = bm.id
            and lower(coalesce(brm.status::text, '')) in ('candidate', 'approved', 'posted')
       )
       and (
         upper(coalesce(bm.description, '')) like '%QRTRAVELI%'
         or upper(coalesce(bm.normalized_description, '')) like '%QRTRAVELI%'
         or upper(coalesce(bm.provider_name, '')) like '%QRIS%'
         or upper(coalesce(bm.description, '')) like '%QRIS%'
       )
     order by bm.transaction_date, bm.id`,
    [companyIds, bankAccountId ?? null],
  );
  return result.rows;
}

async function loadLiveQrisPayments(
  companyIds: number[],
  fromDate: string,
  toDate: string,
  bankAccountId?: number | null,
): Promise<QrisPaymentRow[]> {
  if (companyIds.length === 0) return [];
  const result = await pool.query<QrisPaymentRow>(
    `select
       sp.id,
       sp.company_id,
       sp.amount,
       sp.status::text as payment_status,
       sp.payment_method,
       lower(nullif(btrim(sp.payment_provider::text), '')) as provider_code,
       sp.bank_account_id::text as bank_account_id,
       sp.expected_settlement_date::text as expected_settlement_date,
       sp.settlement_rule_version,
       sp.settlement_status::text as settlement_status,
       sp.paid_at::text as paid_at,
       sp.confirmed_at::text as confirmed_at,
       sp.created_at::text as created_at,
       sb.order_number as booking_number,
       sb.customer_name,
       facility.name as facility_name,
       sb.booking_date::text as booking_date,
       sb.start_time::text as start_time,
       sb.end_time::text as end_time,
       coalesce(sp.mdr_rate, config.mdr_rate, 0.007)::numeric as mdr_rate,
       sp.mdr_amount as mdr_amount,
       wrong_day.id as posted_wrong_day_batch_id
     from sport_center.sport_payments sp
     join sport_center.sport_bookings sb on sb.id = sp.booking_id
     left join sport_center.facilities facility on facility.id = sb.facility_id
     left join lateral (
       select settlement_config.mdr_rate
         from sport_center.payment_settlement_configs settlement_config
        where settlement_config.company_id = sp.company_id
          and settlement_config.provider_code = lower(nullif(btrim(sp.payment_provider::text), ''))
          and (
            settlement_config.rule_version = sp.settlement_rule_version
            or (
              sp.settlement_rule_version is null
              and settlement_config.is_active = true
              and settlement_config.effective_from <= coalesce(nullif(sp.expected_settlement_date, '')::date, current_date)
              and (
                settlement_config.effective_until is null
                or settlement_config.effective_until >= coalesce(nullif(sp.expected_settlement_date, '')::date, current_date)
              )
            )
          )
        order by
          (settlement_config.rule_version = sp.settlement_rule_version) desc,
          settlement_config.effective_from desc,
          settlement_config.id desc
        limit 1
     ) config on true
     left join lateral (
       select psb.id
         from sport_center.payment_settlement_items psi
         join sport_center.payment_settlement_batches psb on psb.id = psi.settlement_id
         join sport_center.accounting_journals sj on sj.id = psb.settlement_journal_id
        where psi.payment_id = sp.id
          and psi.item_status = 'active'
          and psb.status = 'posted'
          and sj.status = 'posted'
          and psb.company_id = sp.company_id
          and psb.settlement_date::text <> sp.expected_settlement_date::text
          and psb.bank_mutation_id is null
          and psb.canonical_bank_mutation_id is null
        order by psb.id desc limit 1
     ) wrong_day on true
     where sp.company_id = any($1::int[])
       and (
         $4::int is null
         or exists (
           select 1
             from public.company_bank_accounts cba
            where cba.id = $4
              and cba.company_id = sp.company_id
              and coalesce(cba.is_active, true) = true
              and (
                nullif(btrim(cba.account_number::text), '') = nullif(btrim(sp.bank_account_id::text), '')
                or cba.id::text = nullif(btrim(sp.bank_account_id::text), '')
              )
         )
       )
       and lower(coalesce(sp.status::text, '')) = 'confirmed'
       and lower(coalesce(sp.payment_method, '')) = 'qris'
       and lower(coalesce(sp.settlement_status::text, 'unsettled')) = 'unsettled'
       and nullif(sp.expected_settlement_date, '')::date between $2::date and $3::date
       and (
         not exists (
           select 1
             from sport_center.payment_settlement_items psi
             join sport_center.payment_settlement_batches psb on psb.id = psi.settlement_id
            where psi.payment_id = sp.id and psi.item_status = 'active'
              and psb.status in ('draft','calculated','posted','reconciled')
         )
         or (wrong_day.id is not null and not exists (
           select 1
             from sport_center.payment_settlement_items other_item
             join sport_center.payment_settlement_batches other_batch on other_batch.id = other_item.settlement_id
            where other_item.payment_id = sp.id and other_item.item_status = 'active'
              and other_batch.status in ('draft','calculated','posted','reconciled')
              and other_batch.id <> wrong_day.id
         ))
       )
     order by sp.expected_settlement_date, sp.id`,
    [companyIds, fromDate, toDate, bankAccountId ?? null],
  );
  // Read-only evidence of compensated wrong-day payments. A missing registry
  // leaves the original posted-day guard intact; no approval is granted.
  const wrongDayIds=result.rows.filter(p=>p.posted_wrong_day_batch_id!=null).map(p=>p.id);
  if(!wrongDayIds.length)return result.rows;
  try {
    const available=await pool.query<{relation_name:string|null}>(
      "select to_regclass('sport_center.posted_settlement_correction_ledger')::text as relation_name");
    if(!available.rows[0]?.relation_name)return result.rows;
    const corrected=await pool.query<{
      id:number;payment_id:number;source_settlement_id:number;bank_mutation_id:number;
    }>(
      `select c.id,c.payment_id,c.source_settlement_id,c.bank_mutation_id
      from sport_center.posted_settlement_correction_ledger c
      join sport_center.sport_payments sp on sp.id=c.payment_id
      join sport_center.payment_settlement_batches old on old.id=c.source_settlement_id
      join sport_center.accounting_journals original on original.id=c.source_journal_id
      join sport_center.accounting_journals reverse_j on reverse_j.id=c.reverse_journal_id
      join sport_center.accounting_journals restate_j on restate_j.id=c.restate_journal_id
      join public.bank_mutations bank on bank.id=c.bank_mutation_id
      where c.payment_id=any($1::int[])
        and c.company_id=sp.company_id and c.company_id=old.company_id
        and bank.company_id=c.company_id and bank.amount>0
        and old.status='posted' and original.status='posted'
        and reverse_j.status='posted' and restate_j.status='posted'
        and old.settlement_journal_id=c.source_journal_id
        and old.settlement_date=c.source_date
        and c.target_date::text=sp.expected_settlement_date::text
        and bank.transaction_date=c.target_date
        and c.gross_amount=sp.amount and c.mdr_amount=sp.mdr_amount
        and c.net_amount=sp.net_amount
        and reverse_j.journal_date::text=c.source_date::text
        and restate_j.journal_date::text=c.target_date::text
        and reverse_j.source_id=c.correction_key||':reverse'
        and restate_j.source_id=c.correction_key||':restate'`,
      [wrongDayIds]);
    const map=new Map(corrected.rows.map(entry=>[Number(entry.payment_id),entry]));
    return result.rows.map(payment=>{
      const c=map.get(payment.id);
      return c && Number(c.source_settlement_id)===Number(payment.posted_wrong_day_batch_id)
        ? {...payment,posted_correction_ledger_id:Number(c.id),
           posted_correction_batch_id:Number(c.source_settlement_id),
           posted_correction_bank_mutation_id:Number(c.bank_mutation_id)}
        : payment;
    });
  } catch {
    return result.rows;
  }
}

export function wrongDayCorrectionState(mutationId:number,payment:Pick<QrisPaymentRow,
  'posted_wrong_day_batch_id'|'posted_correction_ledger_id'|
  'posted_correction_batch_id'|'posted_correction_bank_mutation_id'>):
  'none'|'uncorrected'|'compensation_recorded' {
  const batchId=Number(payment.posted_wrong_day_batch_id);
  if(!Number.isSafeInteger(batchId)||batchId<=0)return 'none';
  return Number(payment.posted_correction_ledger_id)>0
    && Number(payment.posted_correction_batch_id)===batchId
    && Number(payment.posted_correction_bank_mutation_id)===mutationId
    ? 'compensation_recorded':'uncorrected';
}

function findExactPaymentSubset(
  payments: QrisPaymentRow[],
  targetAmount: number,
): QrisPaymentRow[] | null {
  const target = toCents(targetAmount);
  if (target <= 0 || payments.length === 0) return null;

  const states = new Map<number, number[]>([[0, []]]);
  const maxStates = 100_000;

  for (const payment of payments) {
    const net = toCents(paymentNet(payment));
    if (net <= 0) continue;
    const snapshot = [...states.entries()];
    for (const [sum, ids] of snapshot) {
      const next = sum + net;
      if (next > target || states.has(next)) continue;
      const nextIds = [...ids, payment.id];
      if (next === target) {
        const selected = new Set(nextIds);
        return payments.filter((candidate) => selected.has(candidate.id));
      }
      states.set(next, nextIds);
      if (states.size >= maxStates) break;
    }
    if (states.size >= maxStates) break;
  }
  return null;
}

/**
 * Read-only variance classification. A lower bank settlement is not proof
 * that any individual QRIS payment incurred additional MDR. Acquirer fees
 * or a bank error must be evidenced separately before accounting approval.
 */
export function describeUnexplainedQrisBankShortfall(
  bankAmount: number,
  paymentGross: number,
  persistedMdr: number,
): { bankShortfall: number; evidenceRequired: boolean; reason: string | null } {
  if (![bankAmount, paymentGross, persistedMdr].every(Number.isFinite)
      || bankAmount < 0 || paymentGross < 0 || persistedMdr < 0
      || persistedMdr > paymentGross) {
    return { bankShortfall: 0, evidenceRequired: false, reason: null };
  }
  const expectedNet = money(paymentGross - persistedMdr);
  const shortfall = money(expectedNet - bankAmount);
  if (shortfall <= 0) {
    return { bankShortfall: 0, evidenceRequired: false, reason: null };
  }
  return {
    bankShortfall: shortfall,
    evidenceRequired: true,
    reason: `Mutasi bank lebih kecil Rp ${shortfall.toLocaleString("id-ID")} daripada netto berdasarkan MDR yang tercatat. Ini adalah potongan/selisih settlement BELUM TERIDENTIFIKASI, bukan MDR otomatis pada payment tertentu. Minta rincian transaksi dan potongan YOKKE/Mandiri; pertahankan MDR sumber, jangan mengubah nominal mutasi bank atau approve sampai dasar selisih dan perlakuan akuntansinya terverifikasi.`,
  };
}

function synthesizeDiagnostic(
  mutation: QrisMutationRow,
  selected: QrisPaymentRow[],
  exactAmountMatch: boolean,
): Record<string, unknown> {
  const bankAmount = safeNumber(mutation.amount) ?? 0;
  const gross = money(selected.reduce(
    (sum, payment) => sum + (safeNumber(payment.amount) ?? 0),
    0,
  ));
  const mdr = money(selected.reduce((sum, payment) => sum + paymentMdr(payment), 0));
  const net = money(gross - mdr);
  const difference = money(bankAmount - net);
  const unexplained = describeUnexplainedQrisBankShortfall(bankAmount,gross,mdr);
  const settlementDate = dateOnly(mutation.transaction_date);
  const expectedDates = selected
    .map((payment) => dateOnly(payment.expected_settlement_date))
    .filter((value): value is string => Boolean(value));
  const currentPaymentAmounts = Object.fromEntries(
    selected.map((payment) => [String(payment.id), safeNumber(payment.amount) ?? 0]),
  );

  const postedWrongDay = selected.filter(payment => wrongDayCorrectionState(mutation.id,payment)==='uncorrected');
  const compensationRecorded = selected.filter(payment => wrongDayCorrectionState(mutation.id,payment)==='compensation_recorded');
  const dateMatch =
    selected.length > 0
    && settlementDate != null
    && expectedDates.length === selected.length
    && expectedDates.every((date) => date === settlementDate);

  return {
    mutation_id: mutation.id,
    company_id: mutation.company_id,
    provider_code: "mandiri_direct",
    mutation_source_classification: postedWrongDay.length > 0 ? "QRIS_POSTED_WRONG_DAY_REVIEW"
      : compensationRecorded.length > 0 ? "QRIS_POSTED_CORRECTION_REVIEW" : "QRIS_LIVE_REVIEW",
    source_date: settlementDate,
    estimated_settlement_date: settlementDate,
    gross_amount: gross,
    mdr_amount: mdr,
    // No fee journal or per-payment MDR is created by diagnostic evidence.
    other_fee_amount: 0,
    diagnostic_unexplained_bank_shortfall: unexplained.bankShortfall,
    diagnostic_provider_fee_evidence_required: unexplained.evidenceRequired,
    diagnostic_variance_classification: unexplained.evidenceRequired
      ? "UNEXPLAINED_SETTLEMENT_DEDUCTION"
      : null,
    net_amount: net,
    observed_deduction: mdr,
    effective_deduction_rate: gross > 0 ? mdr / gross : null,
    reconciliation_status: "REVIEW",
    confidence: (postedWrongDay.length>0 || compensationRecorded.length>0) ? 0.1 : exactAmountMatch ? 0.95 : selected.length > 0 ? 0.6 : 0.2,
    review_reason: postedWrongDay.length > 0
      ? `Payment ${postedWrongDay.map(p => p.booking_number ?? p.id).join(', ')} masih terikat ke settlement POSTED pada tanggal berbeda (batch ${postedWrongDay.map(p=>p.posted_wrong_day_batch_id).join(', ')}). Nominal cocok bukan persetujuan; koreksi jurnal/settlement resmi diperlukan sebelum approve.`
      : compensationRecorded.length > 0
      ? "Kompensasi payment "+compensationRecorded.map(p=>p.booking_number??p.id).join(", ")
        +" tercatat pada registry append-only. Batch asli tetap POSTED; bukti ini belum mengesahkan MATCH/POST bank. Penyelesaian canonical dan persetujuan keuangan terpisah diperlukan."
      : exactAmountMatch
      ? (dateMatch
          ? "Payment QRIS live membentuk nominal netto dan tanggal settlement yang tepat sama dengan mutasi bank. Kandidat siap dipersiapkan menjadi settlement canonical."
          : "Payment QRIS live membentuk nominal netto yang tepat sama dengan mutasi bank, tetapi tanggal settlement sumber berbeda. Booking tetap ditampilkan untuk review; metadata tanggal harus diselaraskan sebelum approve.")
      : selected.length > 0
        ? (unexplained.reason ??
          `Payment QRIS live ditemukan, tetapi netto kandidat berbeda Rp ${Math.abs(difference).toLocaleString("id-ID")} dari mutasi bank. Periksa payment yang belum tercatat atau tanggal settlement.`)
        : "Belum ada payment QRIS live yang dapat dipakai untuk mutasi ini. Kandidat diagnostik tetap ditampilkan agar gap sumber terlihat.",
    payment_items: selected.map(paymentItem),
    current_payment_ids: selected.map((payment) => payment.id),
    current_payment_amounts: currentPaymentAmounts,
    current_gross_amount: gross,
    current_expected_amount: net,
    current_evidence_valid: false,
    diagnostic_payment_count: selected.length,
    diagnostic_has_expected_dates:
      selected.length > 0 && expectedDates.length === selected.length,
    diagnostic_date_match: dateMatch && postedWrongDay.length === 0 && compensationRecorded.length === 0,
    posted_wrong_day_payment_ids: postedWrongDay.map(p => p.id),
    posted_wrong_day_batch_ids: postedWrongDay.map(p => p.posted_wrong_day_batch_id),
    posted_correction_payment_ids: compensationRecorded.map(p=>p.id),
    posted_correction_ledger_ids: compensationRecorded.map(p=>p.posted_correction_ledger_id),
    posted_correction_match_authorized: false,
    diagnostic_amount_difference: difference,
    diagnostic_bank_date: settlementDate,
    candidate_source: LIVE_SOURCE,
    status: "candidate_review",
    generated_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

function openMutationDatesByCompany(
  mutations: QrisMutationRow[],
): Map<number, Set<string>> {
  const datesByCompany = new Map<number, Set<string>>();
  for (const mutation of mutations) {
    if (mutation.company_id == null) continue;
    const mutationDate = dateOnly(mutation.transaction_date);
    if (!mutationDate) continue;
    const dates = datesByCompany.get(mutation.company_id) ?? new Set<string>();
    dates.add(mutationDate);
    datesByCompany.set(mutation.company_id, dates);
  }
  return datesByCompany;
}

export function isProtectedForDifferentOpenSettlementDate(
  expectedSettlementDate: string | null,
  currentMutationDate: string,
  protectedDates: ReadonlySet<string> | undefined,
): boolean {
  const expectedDate = dateOnly(expectedSettlementDate);
  return Boolean(
    expectedDate
    && expectedDate !== currentMutationDate
    && protectedDates?.has(expectedDate)
  );
}

function currentPaymentIds(candidate: Record<string, unknown>): number[] {
  if (Array.isArray(candidate.current_payment_ids)) {
    return candidate.current_payment_ids
      .map(Number)
      .filter((id) => Number.isSafeInteger(id) && id > 0);
  }
  return paymentItems(candidate.payment_items)
    .map((item) => Number(item.paymentId ?? item.payment_id))
    .filter((id) => Number.isSafeInteger(id) && id > 0);
}

async function synthesizeLiveReviewDiagnostics(
  openMutations: QrisMutationRow[],
  historicalDiagnostics: Record<string, unknown>[],
  bankAccountId?: number | null,
): Promise<Record<string, unknown>[]> {
  if (openMutations.length === 0) return [];

  const dates = openMutations
    .map((mutation) => dateOnly(mutation.transaction_date))
    .filter((value): value is string => Boolean(value));
  const companyIds = [...new Set(
    openMutations
      .map((mutation) => mutation.company_id)
      .filter((id): id is number => Number.isSafeInteger(id) && Number(id) > 0),
  )];
  if (dates.length === 0 || companyIds.length === 0) return [];

  const fromDate = dates.sort()[0]!;
  const toDate = dates.sort().at(-1)!;
  const payments = await loadLiveQrisPayments(
    companyIds,
    fromDate,
    toDate,
    bankAccountId,
  );
  const historicalByMutation = new Map<number, Record<string, unknown>[]>();
  for (const diagnostic of historicalDiagnostics) {
    const mutationId = Number(diagnostic.mutation_id);
    if (!Number.isSafeInteger(mutationId)) continue;
    const list = historicalByMutation.get(mutationId) ?? [];
    list.push(diagnostic);
    historicalByMutation.set(mutationId, list);
  }

  const reservedPaymentIds = new Set<number>();
  const protectedMutationDates = openMutationDatesByCompany(openMutations);
  const synthesized: Record<string, unknown>[] = [];
  const mutations = [...openMutations].sort((left, right) => {
    const dateCompare = String(left.transaction_date).localeCompare(String(right.transaction_date));
    return dateCompare !== 0 ? dateCompare : left.id - right.id;
  });

  for (const mutation of mutations) {
    const existing = historicalByMutation.get(mutation.id) ?? [];
    const exactHistorical = existing.find((diagnostic) => {
      const storedDifference = safeNumber(diagnostic.diagnostic_amount_difference);
      if (storedDifference != null) return Math.abs(storedDifference) < 1;
      const storedNet = safeNumber(
        diagnostic.current_expected_amount ?? diagnostic.net_amount,
      );
      const bankAmount = safeNumber(mutation.amount);
      return storedNet != null
        && bankAmount != null
        && Math.abs(bankAmount - storedNet) < 1;
    });
    if (exactHistorical && exactHistorical.diagnostic_date_match === true) {
      for (const paymentId of currentPaymentIds(exactHistorical)) {
        reservedPaymentIds.add(paymentId);
      }
      continue;
    }

    const mutationDate = dateOnly(mutation.transaction_date);
    if (!mutationDate || mutation.company_id == null) continue;
    const sameDatePayments = payments.filter((payment) =>
      payment.company_id === mutation.company_id
      && !reservedPaymentIds.has(payment.id)
      && dateOnly(payment.expected_settlement_date) === mutationDate
    );
    const bankAmount = safeNumber(mutation.amount) ?? 0;

    const exactSameDate = findExactPaymentSubset(sameDatePayments, bankAmount);
    let selected = exactSameDate ?? sameDatePayments;
    let exact = exactSameDate != null;

    // Bank evidence is authoritative for candidate visibility, but not for
    // automatic approval. Mandiri QRIS can settle on weekends even when an
    // older source row was projected with a business-day estimate. When the
    // strict expected-date cohort is incomplete, inspect fresh payment evidence
    // from the preceding three calendar days and surface an exact-net booking
    // cohort for reviewer diagnosis.
    // Never fill an incomplete date-matched cohort with a payment from another
    // expected settlement day merely to manufacture an exact bank net amount.
    // The paid-window fallback is diagnostic-only and applies only when there
    // is no same-date source payment at all (for genuine date-shift scenarios).
    if (shouldUsePaidWindowFallback(exactSameDate != null, sameDatePayments.length)) {
      const paidWindowPayments = payments.filter((payment) => {
        if (payment.company_id !== mutation.company_id) return false;
        if (reservedPaymentIds.has(payment.id)) return false;
        if (!hasFreshPaymentEvidence(payment)) return false;

        // Never "borrow" a payment from a different expected settlement date
        // when that date has its own open QRIS bank mutation in the same
        // reconciliation scope. This keeps a later cohort available for its
        // real bank credit instead of manufacturing an exact amount on an
        // earlier mutation.
        if (
          isProtectedForDifferentOpenSettlementDate(
            payment.expected_settlement_date,
            mutationDate,
            protectedMutationDates.get(payment.company_id),
          )
        ) {
          return false;
        }

        const paidDate = dateOnly(payment.paid_at);
        if (!paidDate) return false;
        const distance = calendarDayDistance(paidDate, mutationDate);
        return distance >= 0 && distance <= 3;
      });
      const exactPaidWindow = findExactPaymentSubset(paidWindowPayments, bankAmount);
      if (exactPaidWindow) {
        selected = exactPaidWindow;
        exact = true;
      }
    }

    for (const payment of selected) reservedPaymentIds.add(payment.id);
    synthesized.push(synthesizeDiagnostic(mutation, selected, exact));
  }

  return synthesized;
}

export async function listQrisReviewDiagnostics(options: {
  companyId?: number | null;
  bankAccountId?: number | null;
  mutationIds?: number[];
  limit?: number;
} = {}): Promise<Record<string, unknown>[]> {
  const requestedIds = [...new Set(
    (options.mutationIds ?? [])
      .map(Number)
      .filter((id) => Number.isSafeInteger(id) && id > 0),
  )];
  const requestedScope = requestedIds.length > 0
    ? await loadRequestedMutationScope(requestedIds)
    : [];
  const companyIds = options.companyId != null
    ? [options.companyId]
    : [...new Set(
      requestedScope
        .map((row) => row.company_id)
        .filter((id): id is number => Number.isSafeInteger(id) && Number(id) > 0),
    )];

  const effectiveCompanyIds = companyIds.length > 0 ? companyIds : [1];
  const openMutations = await loadOpenQrisMutations(
    effectiveCompanyIds,
    options.bankAccountId,
  );
  const openMutationIds = openMutations.map((mutation) => mutation.id);
  const historicalForOpen = openMutationIds.length > 0
    ? await loadHistoricalDiagnostics({
      bankAccountId: options.bankAccountId,
      mutationIds: openMutationIds,
      limit: 500,
    })
    : [];
  const synthetic = await synthesizeLiveReviewDiagnostics(
    openMutations,
    historicalForOpen,
    options.bankAccountId,
  );

  const requestedHistorical = await loadHistoricalDiagnostics({
    companyId: options.companyId,
    bankAccountId: options.bankAccountId,
    mutationIds: requestedIds.length > 0 ? requestedIds : undefined,
    limit: Math.min(Math.max(options.limit ?? 500, 1), 500),
  });

  const merged = new Map<string, Record<string, unknown>>();
  const syntheticMutationIds = new Set(
    synthetic
      .filter((diagnostic) => Number(diagnostic.diagnostic_payment_count ?? 0) > 0)
      .map((diagnostic) => Number(diagnostic.mutation_id))
      .filter((id) => Number.isSafeInteger(id)),
  );
  for (const diagnostic of [...synthetic, ...requestedHistorical, ...historicalForOpen]) {
    const mutationId = Number(diagnostic.mutation_id);
    if (!Number.isSafeInteger(mutationId)) continue;
    if (requestedIds.length > 0 && !requestedIds.includes(mutationId)) continue;
    if (
      options.companyId != null
      && Number(diagnostic.company_id) !== Number(options.companyId)
    ) continue;
    const source = String(diagnostic.candidate_source ?? "unknown");
    if (source === HISTORICAL_SOURCE && syntheticMutationIds.has(mutationId)) {
      continue;
    }
    const id = diagnostic.id == null ? "synthetic" : String(diagnostic.id);
    merged.set(`${mutationId}:${source}:${id}`, diagnostic);
  }

  const limit = Math.min(Math.max(options.limit ?? 500, 1), 500);
  return [...merged.values()]
    .sort((left, right) => {
      // Keep the newest mutations in the bounded result first. Source priority
      // is only a tie-breaker within the same mutation, so older live rows
      // cannot crowd out newer historical evidence before the limit is applied.
      const leftMutation = Number(left.mutation_id) || 0;
      const rightMutation = Number(right.mutation_id) || 0;
      if (leftMutation !== rightMutation) return rightMutation - leftMutation;
      const sourcePriority = (diagnostic: Record<string, unknown>) => {
        const source = String(diagnostic.candidate_source ?? "");
        if (source === LIVE_SOURCE) return 0;
        if (source === HISTORICAL_SOURCE) return 1;
        return 2;
      };
      const priorityDifference = sourcePriority(left) - sourcePriority(right);
      if (priorityDifference !== 0) return priorityDifference;
      return Number(right.id ?? 0) - Number(left.id ?? 0);
    })
    .slice(0, limit);
}

/**
 * Read-only bridge for historical and live QRIS review snapshots.
 *
 * Standalone BizPortal keeps canonical Sport Center settlement batches as the
 * only approval authority. Review snapshots are surfaced only as diagnostics
 * so operators never see a false "no candidate" state while source payment
 * evidence still needs canonical repair or completion.
 */
export async function hydrateQrisReviewDiagnostics<T extends object>(
  rows: T[],
): Promise<void> {
  const mutationIds = [...new Set(
    rows
      .map((row) => Number((row as Record<string, unknown>).id))
      .filter((id) => Number.isSafeInteger(id) && id > 0),
  )];
  if (mutationIds.length === 0) return;

  const diagnostics = await listQrisReviewDiagnostics({ mutationIds, limit: 500 });
  const byMutation = new Map<number, Record<string, unknown>[]>();
  for (const diagnostic of diagnostics) {
    const mutationId = Number(diagnostic.mutation_id);
    if (!Number.isSafeInteger(mutationId)) continue;
    const list = byMutation.get(mutationId) ?? [];
    list.push(diagnostic);
    byMutation.set(mutationId, list);
  }

  for (const row of rows) {
    const record = row as Record<string, unknown>;
    const id = Number(record.id);
    if (!Number.isSafeInteger(id)) continue;
    const mutationDiagnostics = byMutation.get(id) ?? [];
    if (mutationDiagnostics.length === 0) continue;
    record.qris_candidate_audits = mutationDiagnostics;
    // Prefer the freshly synthesized live diagnostic for display arithmetic.
    // Historical snapshots remain attached for audit, but must not mask the
    // current payment scope merely because they have a persisted numeric ID.
    const liveDiagnostic = mutationDiagnostics.find(
      (diagnostic) => String(diagnostic.candidate_source ?? "") === LIVE_SOURCE,
    );
    record.qris_candidate_audit = liveDiagnostic ?? mutationDiagnostics[0] ?? null;
  }
}
