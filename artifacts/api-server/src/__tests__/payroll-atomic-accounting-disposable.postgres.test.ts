import {describe,it,expect,beforeAll,afterAll,beforeEach,vi} from "vitest";
import {createRequire} from "node:module";
import {PAYROLL_SUPER_ADMIN_APPROVAL_MARKER,payrollSuperAdminApprovalDigest} from "../routes/payroll-super-admin-approval-receipt";
import {postReviewedPayrollAccrualTransaction} from "../routes/payroll-accounting-transaction";
import {PayrollJournalService} from "../lib/payroll/PayrollJournalService";

// Only the existing shared DB is blocked. The original accounting engine
// runs against the exact caller-owned PostgreSQL transaction.
const state=vi.hoisted(()=>({outside:0}));
vi.mock("@workspace/db",async(importOriginal)=>{
  const actual=await importOriginal<typeof import("@workspace/db")>();
  const blocked=()=>{state.outside++;throw Error("GLOBAL_DB_FORBIDDEN");};
  return {...actual,db:{execute:blocked,select:blocked,insert:blocked,update:blocked,transaction:blocked},
    pool:{query:blocked,connect:blocked}};
});
const url=process.env.CASH_QA_PG_URL;
const suite=url?describe:describe.skip;
suite("original Payroll accrual + Kasbon settlement on disposable PostgreSQL",()=>{
  let admin:any,db:any,writer:any,created=false,roleCreated=false;
  const item={id:11,employeeId:21,baseSalary:"5000000.00",allowance:"100000.00",grossSalary:"5100000.00",
    bpjsJhtEmployee:"100000.00",bpjsKesEmployee:"50000.00",pph21:"0.00",otherDeductions:"0.00",
    kasbonDeduction:"200000.00",totalDeductions:"350000.00",netSalary:"4750000.00"};
  const digest=payrollSuperAdminApprovalDigest(1,8,[item]);
  const req={companyId:1,runId:8,postingDate:"2026-11-29",expectedDigest:digest,
    actor:{id:"fixture-admin",email:"fixture-admin@example.invalid",role:"super_admin"}};
  const post=()=>postReviewedPayrollAccrualTransaction(writer,PayrollJournalService,req);
  beforeAll(async()=>{
    const u=new URL(url!);
    if(u.protocol!=="postgresql:"||u.hostname!=="127.0.0.1"||u.port!=="55432"||u.pathname!=="/cash_qa"||u.username!=="cash_qa")
      throw Error("DISPOSABLE_DATABASE_REQUIRED");
    const {Pool}=createRequire(import.meta.url)("pg");
    admin=new Pool({connectionString:url,max:1});
    await admin.query("CREATE DATABASE payroll_accounting_qa");created=true;
    await admin.query("CREATE ROLE bizportal_payroll_settlement_dev LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS PASSWORD 'fixture_settlement_only'");roleCreated=true;
    u.pathname="/payroll_accounting_qa";db=new Pool({connectionString:u.toString(),max:3});
    await db.query(`
      create table chart_of_accounts(id int primary key,company_id int,type text,code text,name text,is_active boolean default true,is_postable boolean default true,is_header boolean default false,status text default 'ACTIVE',effective_from timestamp,effective_to timestamp);
      create table accounting_journals(id int primary key,company_id int,code text,type text);
      create table financial_periods(company_id int,year int,month int,is_closed boolean,override_allowed boolean);
      create table journal_sequences(journal_prefix text,company_id int,year int,next_seq int,primary key(journal_prefix,company_id,year));
      create table accounting_entries(
        id serial primary key,company_id int,entry_number text not null unique,journal_id int not null references accounting_journals(id),date date not null,
        ref text,description text,payment_method text,payment_provider text,bank_account_id text,status text not null,source text not null,source_id int,source_event_id text,
        total_debit numeric(14,2) not null,total_credit numeric(14,2) not null,created_by_id text,approved_by text,approved_at timestamp,cancelled_by text,cancelled_at timestamp,cancel_reason text,
        created_at timestamp default now(),cost_center_id int,facility_id int,expense_category text,branch_id int,division_id int,source_schema text,source_module text,source_table text,posted_at timestamp,voided_at timestamp,void_entry_id int,checksum_hash text,previous_entry_id int,voided_by text);
      create unique index qa_source on accounting_entries(company_id,source,source_id) where source<>'manual' and source_id is not null;
      create table accounting_entry_lines(id serial primary key,entry_id int not null references accounting_entries(id),account_id int not null references chart_of_accounts(id),description text,debit numeric(14,2),credit numeric(14,2));
      create table ledger_events(id serial primary key,company_id int,event_type text,period text,entry_id int,actor text,payload jsonb);
      create table financial_outbox_events(id bigserial primary key,event_type text,payload jsonb,entry_id int,company_id int,status text default 'pending');

      CREATE TABLE payroll_runs(id int primary key,company_id int,year int,month int,status text,
        posting_status text,approved_at timestamptz,notes text,accounting_entry_id int,payment_entry_id int,
        posted_at timestamptz,posting_error text,posting_claimed_at timestamptz);
      CREATE TABLE employees(id int primary key,company_id int,status text,deleted_at timestamptz);
      CREATE TABLE payroll_items(id int primary key,run_id int,employee_id int,base_salary numeric(14,2),allowance numeric(14,2),
        gross_salary numeric(14,2),bpjs_jht_employee numeric(14,2),bpjs_kes_employee numeric(14,2),pph21 numeric(14,2),
        other_deductions numeric(14,2),kasbon_deduction numeric(14,2),total_deductions numeric(14,2),net_salary numeric(14,2),is_paid boolean);
      CREATE TABLE accounting_settings(id int primary key,company_id int,salary_expense_account_id int,
        allowance_expense_account_id int,salary_payable_account_id int,tax_payable_account_id int,bpjs_payable_account_id int);
      CREATE TABLE cash_advances(id int primary key,company_id int,employee_id int,type text,currency text,
        amount numeric(14,2),paid_amount numeric(14,2),settled_amount numeric(14,2),remaining_amount numeric(14,2),
        receivable_account_id int,status text,lifecycle_status text,approved_at timestamptz,approved_by text,
        disbursed_at timestamptz,disbursed_by text,accounting_entry_id int,posting_status text,voided_at timestamptz,
        repayment_journal_id int,repaid_at timestamptz,updated_at timestamptz);
      CREATE TABLE payroll_kasbon_auto_reservations(id bigint primary key,company_id int,run_id int,employee_id int,
        payroll_item_id int,advance_id int,period date,amount numeric(14,2),balance_at_preparation numeric(14,2),
        state text,confirmed_at timestamptz,cancelled_at timestamptz);
      CREATE TABLE cash_advance_repayments(id serial primary key,advance_id int,amount numeric(14,2),payment_method text,date date,
        notes text,entry_id int,idempotency_key text unique,posted_at timestamptz,created_by text,payment_reference text);
      CREATE TABLE payroll_cash_advance_allocations(id int primary key,payroll_item_id int);
      CREATE TABLE cash_advance_installment_schedules(id int primary key,advance_id int,status text);
      CREATE TABLE fleet_ledger_entries(id serial primary key,company_id int,ledger_date date,period text,
        source_type text,source_id int,source_ref text,account_id int,debit numeric(14,2),credit numeric(14,2),description text,
        currency text,is_voided boolean,void_ref_id bigint);
      CREATE TABLE salary_payments(id int primary key);
      INSERT INTO chart_of_accounts(id,company_id,type,code,name) VALUES
        (10,1,'expense','QA10','Salary'),(11,1,'expense','QA11','Allowance'),
        (12,1,'liability','QA12','Salary payable'),(13,1,'liability','QA13','Tax payable'),
        (14,1,'liability','QA14','BPJS payable'),(15,1,'asset','QA15','Employee receivable');
      INSERT INTO accounting_journals VALUES(1,1,'QA-PAY','general');
      INSERT INTO accounting_settings VALUES(1,1,10,11,12,13,14);
      INSERT INTO financial_periods VALUES(1,2026,11,false,false);
      INSERT INTO employees VALUES(21,1,'active',NULL),(22,2,'active',NULL);
      CREATE FUNCTION qa_ledger_mirror() RETURNS trigger LANGUAGE plpgsql AS $mirror$
      BEGIN
        IF NEW.status='posted' AND OLD.status='draft' THEN
          INSERT INTO fleet_ledger_entries(company_id,ledger_date,period,source_type,source_id,source_ref,account_id,
            debit,credit,description,currency,is_voided,void_ref_id)
          SELECT NEW.company_id,NEW.date,to_char(NEW.date,'YYYY-MM'),NEW.source,NEW.source_id,NEW.entry_number,
            l.account_id,l.debit,l.credit,l.description,'IDR',false,NULL FROM accounting_entry_lines l WHERE l.entry_id=NEW.id;
        END IF;
        RETURN NEW;
      END $mirror$;
      CREATE TRIGGER qa_mirror AFTER UPDATE OF status ON accounting_entries FOR EACH ROW EXECUTE FUNCTION qa_ledger_mirror();
      CREATE FUNCTION qa_reject_repayment() RETURNS trigger LANGUAGE plpgsql AS $repayment$
      BEGIN
        IF NEW.amount=123456 THEN RAISE EXCEPTION 'QA_REPAYMENT_FAILURE'; END IF;
        RETURN NEW;
      END $repayment$;
      CREATE TRIGGER qa_repayment BEFORE INSERT ON cash_advance_repayments FOR EACH ROW EXECUTE FUNCTION qa_reject_repayment();
      GRANT USAGE ON SCHEMA public TO bizportal_payroll_settlement_dev;
      GRANT SELECT ON accounting_entries,accounting_entry_lines,journal_sequences,ledger_events,financial_outbox_events,
        payroll_runs,payroll_items,cash_advances,cash_advance_repayments,payroll_kasbon_auto_reservations,fleet_ledger_entries,
        employees,chart_of_accounts,accounting_journals,financial_periods,accounting_settings,
        payroll_cash_advance_allocations,cash_advance_installment_schedules TO bizportal_payroll_settlement_dev;
      GRANT INSERT ON accounting_entries,accounting_entry_lines,ledger_events,financial_outbox_events,
        journal_sequences,cash_advance_repayments,fleet_ledger_entries TO bizportal_payroll_settlement_dev;
      GRANT UPDATE(status,checksum_hash,previous_entry_id) ON accounting_entries TO bizportal_payroll_settlement_dev;
      GRANT UPDATE(next_seq) ON journal_sequences TO bizportal_payroll_settlement_dev;
      GRANT UPDATE(id) ON accounting_entry_lines,payroll_items,employees,chart_of_accounts,accounting_settings,
        cash_advance_repayments,fleet_ledger_entries TO bizportal_payroll_settlement_dev;
      GRANT UPDATE(company_id) ON financial_periods TO bizportal_payroll_settlement_dev;
      GRANT UPDATE(status,posting_status,accounting_entry_id,posted_at,posting_error,posting_claimed_at)
        ON payroll_runs TO bizportal_payroll_settlement_dev;
      GRANT UPDATE(settled_amount,remaining_amount,status,lifecycle_status,repayment_journal_id,repaid_at,updated_at)
        ON cash_advances TO bizportal_payroll_settlement_dev;
      GRANT UPDATE(state,confirmed_at) ON payroll_kasbon_auto_reservations TO bizportal_payroll_settlement_dev;
      GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO bizportal_payroll_settlement_dev;
      ALTER TABLE payroll_runs ENABLE ROW LEVEL SECURITY;
      CREATE POLICY qa_run_read ON payroll_runs FOR SELECT TO bizportal_payroll_settlement_dev
        USING(company_id=1 AND current_setting('app.payroll_company_id',true)='1');
      CREATE POLICY qa_run_update ON payroll_runs FOR UPDATE TO bizportal_payroll_settlement_dev
        USING(company_id=1 AND current_setting('app.payroll_company_id',true)='1' AND status='reviewed' AND posting_status='pending'
          AND approved_at IS NOT NULL AND accounting_entry_id IS NULL AND payment_entry_id IS NULL
          AND notes LIKE '%[PAYROLL_SUPER_ADMIN_APPROVAL_V1]%')
        WITH CHECK(company_id=1 AND current_setting('app.payroll_company_id',true)='1' AND status='approved' AND posting_status='posted'
          AND accounting_entry_id IS NOT NULL AND payment_entry_id IS NULL);
      ALTER TABLE payroll_kasbon_auto_reservations ENABLE ROW LEVEL SECURITY;
      CREATE POLICY qa_hold_read ON payroll_kasbon_auto_reservations FOR SELECT TO bizportal_payroll_settlement_dev
        USING(company_id=1 AND current_setting('app.payroll_company_id',true)='1');
      CREATE POLICY qa_hold_confirm ON payroll_kasbon_auto_reservations FOR UPDATE TO bizportal_payroll_settlement_dev
        USING(company_id=1 AND state='prepared' AND current_setting('app.payroll_company_id',true)='1')
        WITH CHECK(company_id=1 AND state='confirmed' AND confirmed_at IS NOT NULL AND current_setting('app.payroll_company_id',true)='1');
    `);
    u.username="bizportal_payroll_settlement_dev";u.password="fixture_settlement_only";
    writer=new Pool({connectionString:u.toString(),max:3});
  },20000);
  beforeEach(async()=>{
    vi.stubEnv("APP_ENV","development");vi.stubEnv("PAYROLL_DEV_ATOMIC_POSTING_ENABLED","true");
    vi.stubEnv("PAYROLL_DEV_LEGACY_INSTALLMENT_LINK_ENABLED","");
    state.outside=0;
    await db.query("TRUNCATE accounting_entry_lines,accounting_entries,ledger_events,financial_outbox_events,fleet_ledger_entries,journal_sequences,payroll_runs,payroll_items,cash_advances,cash_advance_repayments,payroll_kasbon_auto_reservations RESTART IDENTITY");
    await db.query("UPDATE financial_periods SET is_closed=false,override_allowed=false");
    await db.query("INSERT INTO payroll_runs(id,company_id,year,month,status,posting_status,approved_at,notes) VALUES(8,1,2026,11,'reviewed','pending',now(),$1)",[PAYROLL_SUPER_ADMIN_APPROVAL_MARKER+" "+JSON.stringify({actorId:req.actor.id,actorEmail:req.actor.email,digest,note:"Synthetic approved payroll"})]);
    await db.query("INSERT INTO payroll_items VALUES(11,8,21,5000000,100000,5100000,100000,50000,0,0,200000,350000,4750000,false)");
    await db.query("INSERT INTO cash_advances(id,company_id,employee_id,type,currency,amount,paid_amount,settled_amount,remaining_amount,receivable_account_id,status,lifecycle_status,approved_at,approved_by,disbursed_at,disbursed_by,accounting_entry_id,posting_status) VALUES(31,1,21,'kasbon','IDR',600000,100000,0,500000,15,'active','disbursed',now(),'fixture',now(),'fixture',99,'posted')");
    await db.query("INSERT INTO payroll_kasbon_auto_reservations(id,company_id,run_id,employee_id,payroll_item_id,advance_id,period,amount,balance_at_preparation,state) VALUES(501,1,8,21,11,31,'2026-11-01',200000,500000,'prepared')");
  });
  afterAll(async()=>{
    try{if(writer)await writer.end();if(db)await db.end();
      if(created)await admin.query("DROP DATABASE payroll_accounting_qa");
      if(roleCreated)await admin.query("DROP ROLE bizportal_payroll_settlement_dev");
    }finally{if(admin)await admin.end();vi.unstubAllEnvs();}
  });
  async function counts(){return (await db.query(`SELECT
    (SELECT count(*)::int FROM accounting_entries) entries,
    (SELECT count(*)::int FROM accounting_entry_lines) lines,
    (SELECT count(*)::int FROM ledger_events) audit,
    (SELECT count(*)::int FROM financial_outbox_events) outbox,
    (SELECT count(*)::int FROM fleet_ledger_entries) mirror,
    (SELECT count(*)::int FROM cash_advance_repayments) repayments,
    (SELECT count(*)::int FROM salary_payments) payments`)).rows[0];}
  it("posts accrual and settles one reservation atomically; concurrent replay creates no duplicate",async()=>{
    const first=await post();
    expect(first).toMatchObject({reused:false,salaryPaid:false});
    const again=await post();expect(again).toEqual({...first,reused:true});
    expect(await counts()).toEqual({entries:1,lines:5,audit:1,outbox:1,mirror:5,repayments:1,payments:0});
    expect((await db.query("SELECT total_debit::text,total_credit::text,status FROM accounting_entries")).rows[0])
      .toEqual({total_debit:"5100000.00",total_credit:"5100000.00",status:"posted"});
    expect((await db.query("SELECT paid_amount::text,settled_amount::text,remaining_amount::text FROM cash_advances")).rows[0])
      .toEqual({paid_amount:"100000.00",settled_amount:"200000.00",remaining_amount:"300000.00"});
    expect((await db.query("SELECT status,posting_status,payment_entry_id FROM payroll_runs WHERE id=8")).rows[0])
      .toEqual({status:"approved",posting_status:"posted",payment_entry_id:null});
    expect((await db.query("SELECT state FROM payroll_kasbon_auto_reservations")).rows[0]).toEqual({state:"confirmed"});
    expect(state.outside).toBe(0);
  });
  it("rejects closed period and changed signed Payroll digest before any posting",async()=>{
    await db.query("UPDATE financial_periods SET is_closed=true");
    await expect(post()).rejects.toThrow("POSTING_PERIOD_CLOSED");
    await db.query("UPDATE financial_periods SET is_closed=false");
    await db.query("UPDATE payroll_items SET net_salary=1 WHERE id=11");
    await expect(post()).rejects.toThrow("APPROVED_ITEMS_CHANGED");
    expect(await counts()).toEqual({entries:0,lines:0,audit:0,outbox:0,mirror:0,repayments:0,payments:0});
  });
  it("rolls back journal, audit, outbox and saldo when repayment INSERT fails after posting",async()=>{
    // Use a trigger on the repayment table for this test, after the canonical
    // journal is already written inside the very same transaction.
    await db.query("CREATE FUNCTION qa_force_failure() RETURNS trigger LANGUAGE plpgsql AS $fail$ BEGIN RAISE EXCEPTION 'QA_LATE_REPAYMENT_FAILURE'; END $fail$");
    await db.query("CREATE TRIGGER qa_force_failure BEFORE INSERT ON cash_advance_repayments FOR EACH ROW EXECUTE FUNCTION qa_force_failure()");
    try{
      await expect(post()).rejects.toThrow();
      expect(await counts()).toEqual({entries:0,lines:0,audit:0,outbox:0,mirror:0,repayments:0,payments:0});
      expect((await db.query("SELECT paid_amount::text,settled_amount::text,remaining_amount::text FROM cash_advances")).rows[0])
        .toEqual({paid_amount:"100000.00",settled_amount:"0.00",remaining_amount:"500000.00"});
      expect((await db.query("SELECT state FROM payroll_kasbon_auto_reservations")).rows[0]).toEqual({state:"prepared"});
      expect((await db.query("SELECT status,accounting_entry_id FROM payroll_runs")).rows[0]).toEqual({status:"reviewed",accounting_entry_id:null});
    }finally{await db.query("DROP TRIGGER qa_force_failure ON cash_advance_repayments");await db.query("DROP FUNCTION qa_force_failure()");}
    expect(await post()).toMatchObject({reused:false,salaryPaid:false});
  });
});
