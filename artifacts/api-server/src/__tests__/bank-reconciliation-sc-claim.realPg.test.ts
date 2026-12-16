import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { approveBankMutation } from "../routes/bank-reconciliation";
import { readSportCenterBankClaim, permitsSportCenterSourceJournal, permitsSportCenterCanonicalSettlement } from "../lib/reconciliation/sportCenterBankClaim";

const url=process.env.SC_BANK_CLAIM_ISOLATED_PG_URL;
if (url && !/^postgresql:\/\/[^@/]+@127\.0\.0\.1:55446\/sc_bank_claim_isolated$/.test(url)) throw new Error("SC_BANK_CLAIM_REQUIRES_DISPOSABLE_DATABASE");
describe.skipIf(!url)("BizPortal reciprocal Sport Center bank claim on disposable PostgreSQL",()=>{
  let pool: pg.Pool;
  const actor={email:"isolated-fixture",companyId:1};
  beforeAll(async()=>{
    pool=new pg.Pool({connectionString:url});
    const existing=await pool.query("select to_regnamespace('sport_center') as existing");
    if(existing.rows[0].existing) throw new Error("SC_BANK_CLAIM_DATABASE_MUST_BE_EMPTY");
    await pool.query(`CREATE SCHEMA sport_center;
      CREATE TABLE public.company_bank_accounts(id integer PRIMARY KEY,company_id integer,account_number text,is_active boolean,coa_id integer);
      INSERT INTO public.company_bank_accounts VALUES(17,1,'fixture-account',true,501);
      CREATE TABLE public.bank_mutations(id integer PRIMARY KEY,status text,amount numeric,direction text,transaction_date date,description text,mutation_key text,bank_reference text,canonical_key text,provider_order_id text,company_id integer,bank_account_id text,journal_entry_id integer,source text,raw_payload jsonb, reconciliation_status text,accounting_posted boolean,approved_by text,approved_at timestamptz,posted_at timestamptz,review_code text,review_reason text,linked_transaction_type text,linked_transaction_id integer,updated_at timestamptz);
      CREATE TABLE public.bank_reconciliation_matches(id serial PRIMARY KEY,mutation_id integer,candidate_type text,candidate_id integer,candidate_source text,status text,match_score integer,match_reason text,amount_match boolean,date_match boolean,name_match boolean,order_id_match boolean,proof_match boolean);
      CREATE TABLE public.chart_of_accounts(id integer PRIMARY KEY,company_id integer,code text,name text,type text,is_active boolean,is_header boolean,is_postable boolean);
      INSERT INTO public.chart_of_accounts VALUES (501,1,'1-1001','Fixture bank','asset',true,false,true),(502,1,'1-1002','Fixture clearing','asset',true,false,true);
      CREATE TABLE public.accounting_entries(id integer PRIMARY KEY,company_id integer,entry_number text,total_debit numeric,status text,source_payment_id integer,source text,source_id integer);
      CREATE TABLE public.accounting_entry_lines(id serial PRIMARY KEY,entry_id integer,account_id integer,debit numeric);
      CREATE TABLE public.bank_reconciliation_audit(id serial PRIMARY KEY,mutation_id integer,action text,actor text,meta jsonb);
      CREATE TABLE sport_center.bank_mutations(id integer PRIMARY KEY,company_id integer,bank_account_id text,transaction_date text,amount numeric,credit_amount numeric,debit_amount numeric,direction text,status text,approved_at timestamptz,accounting_posted boolean,mutation_key text,source_classification text,source_app text,source_table text,source_id text,canonical_key text,uat_marker text,matched_payment_id integer,matched_order_id integer);
      CREATE TABLE sport_center.bank_reconciliation_matches(id serial PRIMARY KEY,mutation_id integer,candidate_type text,candidate_id integer,status text,match_score integer,amount_match boolean,date_match boolean,status_valid_match boolean);
      CREATE TABLE sport_center.sport_payments(id integer PRIMARY KEY,booking_id integer,company_id integer,status text,amount numeric,net_amount numeric,mdr_amount numeric,payment_method text,payment_provider text,bank_account_id text);
      CREATE TABLE sport_center.sport_payment_allocations(payment_id integer,booking_id integer,amount numeric);
      CREATE TABLE sport_center.sport_bookings(id integer PRIMARY KEY,group_ref text);
      CREATE TABLE sport_center.booking_groups(id integer PRIMARY KEY,group_ref text);
      CREATE TABLE sport_center.payment_settlement_items(settlement_id integer,payment_id integer,item_status text);
      INSERT INTO public.bank_mutations(id,status,amount,direction,transaction_date,description,mutation_key,canonical_key,company_id,bank_account_id,source) VALUES
        (1,'matched',300000,'IN','2026-12-02','fixture','bank-one','canonical-one',1,'17','google_sheet'),
        (2,'matched',300000,'IN','2026-12-02','fixture','bank-two','canonical-two',1,'17','google_sheet');
      INSERT INTO sport_center.sport_payments VALUES (101,201,1,'confirmed',300000,300000,0,'Transfer Bank','manual','fixture-account'),(102,202,1,'confirmed',300000,300000,0,'Transfer Bank','manual','fixture-account'),(103,203,1,'confirmed',300000,300000,0,'Transfer Bank','manual','fixture-account');
      INSERT INTO public.accounting_entries VALUES(100,1,'fixture-posted',300000,'posted',101,'sport_center_payment',101);
      INSERT INTO public.accounting_entry_lines(entry_id,account_id,debit) VALUES (100,501,300000);
    `);
  });
  afterAll(async()=>{ await pool?.end(); });
  async function claim(client: pg.PoolClient, id=1, payment=101) {
    await client.query(`insert into sport_center.bank_mutations(id,company_id,bank_account_id,transaction_date,amount,credit_amount,debit_amount,direction,status,approved_at,accounting_posted,mutation_key,source_classification,source_app,source_table,source_id,canonical_key,matched_payment_id)
      select id,company_id,'fixture-account',transaction_date::text,amount,amount,0,'IN','approved',now(),false,mutation_key,'bank_statement','bizportal','bank_mutations',id::text,canonical_key,$2 from public.bank_mutations where id=$1`,[id,payment]);
    await client.query("insert into sport_center.bank_reconciliation_matches(mutation_id,candidate_type,candidate_id,status,match_score,amount_match,date_match,status_valid_match) values($1,'payment',$2,'approved',100,true,true,true)",[id,payment]);
  }
  async function tx(test:(client:pg.PoolClient)=>Promise<void>){const c=await pool.connect();try{await c.query("BEGIN");await c.query("select id from public.bank_mutations where id=1 for update");await test(c);}finally{await c.query("ROLLBACK");c.release();}}
  const exact={candidate_type:"sport_payment",candidate_id:101,candidate_source:"sport_center.sport_payments"};
  it("unclaimed bank receipt keeps the existing reconciliation policy",()=>tx(async c=>{
    expect(await readSportCenterBankClaim(c,1)).toEqual({kind:"none"});
  }));
  it("actual approval rejects manual COA and a different valid payment without any new journal",()=>tx(async c=>{
    await claim(c);
    await expect(approveBankMutation(c,1,{manual_coa_code:"1-1001"},actor,null)).rejects.toMatchObject({code:"SPORT_CENTER_BANK_CLAIM_CONFLICT"});
    await expect(approveBankMutation(c,1,{...exact,candidate_id:102},actor,null)).rejects.toMatchObject({code:"SPORT_CENTER_BANK_CLAIM_CONFLICT"});
    expect((await c.query("select status,journal_entry_id from public.bank_mutations where id=1")).rows[0]).toEqual({status:"matched",journal_entry_id:null});
    expect((await c.query("select count(*)::int n from public.accounting_entries")).rows[0].n).toBe(1);
  }));
  it("actual approval reuses the exact posted source journal, then retries idempotently",()=>tx(async c=>{
    await claim(c);
    const result=await approveBankMutation(c,1,exact,actor,null);
    expect(result).toMatchObject({source_journal_reused:true,journal_entry_id:100,status:"posted"});
    expect(await approveBankMutation(c,1,exact,actor,null)).toMatchObject({idempotent:true,journal_entry_id:100});
    expect((await c.query("select count(*)::int n from public.accounting_entries")).rows[0].n).toBe(1);
  }));
  it("requires the actual source receipt bank account and never creates another journal",()=>tx(async c=>{
    await claim(c);await c.query("update public.accounting_entry_lines set account_id=502 where entry_id=100");
    await expect(approveBankMutation(c,1,exact,actor,null)).rejects.toMatchObject({code:"SOURCE_JOURNAL_BANK_MISMATCH"});
    await c.query("update sport_center.sport_payments set payment_provider='fixture' where id=101");
    await expect(approveBankMutation(c,1,exact,actor,null)).rejects.toMatchObject({code:"SPORT_CENTER_BANK_CLAIM_REUSE_REQUIRED"});
    expect((await c.query("select count(*)::int n from public.accounting_entries")).rows[0].n).toBe(1);
  }));
  it("blocks drift, duplicate approved matches and a conflicting canonical settlement",()=>tx(async c=>{
    await claim(c);const found=await readSportCenterBankClaim(c,1);expect(found).toEqual({kind:"claimed",paymentId:101,groupId:null});
    expect(permitsSportCenterSourceJournal(found,"sport_group_payment",201,"sport_center.booking_groups")).toBe(false);
    await c.query("insert into sport_center.payment_settlement_items values(1,102,'active'),(2,101,'active')");
    expect(await permitsSportCenterCanonicalSettlement(c,found,1)).toBe(false);
    expect(await permitsSportCenterCanonicalSettlement(c,found,2)).toBe(true);
    await c.query("insert into sport_center.payment_settlement_items values(2,102,'active')");
    expect(await permitsSportCenterCanonicalSettlement(c,found,2)).toBe(false);
    await c.query("update sport_center.bank_mutations set canonical_key='drift' where id=1");
    expect(await readSportCenterBankClaim(c,1)).toEqual({kind:"blocked"});
    await c.query("update sport_center.bank_mutations set canonical_key='canonical-one' where id=1");
    await c.query("insert into sport_center.bank_reconciliation_matches(mutation_id,candidate_type,candidate_id,status,match_score,amount_match,date_match,status_valid_match) values(1,'payment',102,'approved',100,true,true,true)");
    expect(await readSportCenterBankClaim(c,1)).toEqual({kind:"blocked"});
  }));
  it("resolves a representative group booking only through one complete nonoverlapping payment allocation",()=>tx(async c=>{
    await claim(c);
    await c.query(`update sport_center.bank_mutations set matched_payment_id=null,matched_order_id=201 where id=1;
      update sport_center.bank_reconciliation_matches set candidate_type='group_payment',candidate_id=201 where mutation_id=1;
      insert into sport_center.sport_bookings values(201,'fixture-group'),(202,'fixture-group');
      insert into sport_center.booking_groups values(301,'fixture-group');
      insert into sport_center.sport_payment_allocations values(101,201,150000),(101,202,150000)`);
    const group=await readSportCenterBankClaim(c,1);
    expect(group).toEqual({kind:"claimed",paymentId:101,groupId:301});
    expect(permitsSportCenterSourceJournal(group,"sport_group_payment",301,"sport_center.booking_groups")).toBe(true);
    expect(permitsSportCenterSourceJournal(group,"sport_group_payment",201,"sport_center.booking_groups")).toBe(false);
    await c.query("insert into sport_center.sport_payment_allocations values(102,202,150000)");
    expect(await readSportCenterBankClaim(c,1)).toEqual({kind:"blocked"});
  }));
  it("SC claim commits first under the common receipt lock: waiting BizPortal approval rechecks",async()=>{
    const owner=await pool.connect(), waiting=await pool.connect();let pending:Promise<unknown>|undefined;
    try{await owner.query("BEGIN");await owner.query("select id from public.bank_mutations where id=2 for update");await claim(owner,2,102);await waiting.query("BEGIN");
      pending=approveBankMutation(waiting,2,{manual_coa_code:"1-1001"},actor,null).then(()=>({unexpected:true}),e=>({code:e.code}));
      let blocked=false;for(let i=0;i<60;i++){await owner.query("select pg_stat_clear_snapshot()");const lock=await owner.query("select count(*)::int n from pg_stat_activity where pg_backend_pid()=any(pg_blocking_pids(pid))");if(lock.rows[0].n){blocked=true;break;}await new Promise(r=>setTimeout(r,20));}
      expect(blocked).toBe(true);await owner.query("COMMIT");expect(await pending).toEqual({code:"SPORT_CENTER_BANK_CLAIM_CONFLICT"});
      expect((await waiting.query("select status,journal_entry_id from public.bank_mutations where id=2")).rows[0]).toEqual({status:"matched",journal_entry_id:null});
    }finally{await owner.query("ROLLBACK");await pending;await waiting.query("ROLLBACK");owner.release();waiting.release();}
  });
});
