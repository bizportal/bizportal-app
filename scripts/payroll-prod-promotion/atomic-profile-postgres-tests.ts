// Appended by run.mjs to the existing disposable application fixture ONLY.
// The dedicated role and ACLs here are synthetic, not live production policy.
 const fs=await import('node:fs');
 await admin.query(`ALTER TABLE payroll_cash_advance_allocations ENABLE ROW LEVEL SECURITY;
 ALTER TABLE cash_advance_installment_schedules ENABLE ROW LEVEL SECURITY;`);
 await admin.query(fs.readFileSync('__ROOT__/scripts/payroll-prod-promotion/prod-journal-guard-fixture.sql','utf8'));
 const guardHashes=(await admin.query(`SELECT proname,md5(pg_get_functiondef(oid)) AS hash FROM pg_proc
 WHERE pronamespace='public'::regnamespace AND proname IN ('ae_immutability_fn','fn_block_posted_entry_update','fn_block_unreviewed_correction_post') ORDER BY proname`)).rows;
 assert.deepEqual(guardHashes,[
  {proname:'ae_immutability_fn',hash:'7b7ff9657b8d283e4f06d1fba0779353'},
  {proname:'fn_block_posted_entry_update',hash:'f3fcfff2c0344cd74e32da9d966de3fd'},
  {proname:'fn_block_unreviewed_correction_post',hash:'7297355e1f552eb93fc8d9a1e69c3f90'},
 ]);
 ok('PROD_ROLE three exact production journal guard definitions verified');
 await admin.query(fs.readFileSync('__ROOT__/scripts/payroll-prod-promotion/prod-trigger-parity-fixture.sql','utf8'));
 ok('PROD_ROLE all 17 observed production triggers and 15 function hashes verified');
 const dependencySnapshot=async()=> (await admin.query(`SELECT
  (SELECT jsonb_agg(to_jsonb(v) ORDER BY id) FROM public.vendor_invoices v) AS invoices,
  (SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM sport_center.sport_payments s) AS sports,
  (SELECT jsonb_agg(to_jsonb(b) ORDER BY id) FROM public.company_bank_accounts b) AS accounts`)).rows[0];
 const dependenciesBefore=await dependencySnapshot();
 const fixtureSql=fs.readFileSync('__ROOT__/scripts/payroll-prod-promotion/stage-settlement-role.sql','utf8');
 await admin.query(fixtureSql);
 const stagedIdentity=(await admin.query("SELECT rolcanlogin,rolinherit,rolsuper,rolbypassrls FROM pg_roles WHERE rolname='bizportal_payroll_settlement_prod'")).rows[0];
 assert.deepEqual(stagedIdentity,{rolcanlogin:false,rolinherit:false,rolsuper:false,rolbypassrls:false});
 ok('PROD_ROLE stage creates fresh NOLOGIN, NOINHERIT non-superuser role');
 assert.equal((await admin.query("SELECT count(*)::int AS n FROM pg_policy WHERE 'bizportal_payroll_settlement_prod'::regrole=ANY(polroles)")).rows[0].n,40);
 ok('PROD_ROLE exact forty role-scoped policies installed');
 // This SQL and password are deliberately fixture-only; the committed role
 // candidate has NOLOGIN and contains no credentials or activation.
 await admin.query("ALTER ROLE bizportal_payroll_settlement_prod LOGIN PASSWORD 'disposable-ci-only'");
 await writer!.end();
 const prodLogin=new URL(process.env.PAYROLL_PG_E2E_URL!);
 prodLogin.username='bizportal_payroll_settlement_prod';prodLogin.password='disposable-ci-only';
 writer=new Pool({connectionString:prodLogin.href,max:4});

 await admin.query(`CREATE TABLE bank_mutations(id serial PRIMARY KEY);
 CREATE TABLE bank_reconciliation_matches(id serial PRIMARY KEY);
 ALTER TABLE bank_mutations ENABLE ROW LEVEL SECURITY;
 ALTER TABLE bank_reconciliation_matches ENABLE ROW LEVEL SECURITY;`);
 const service=await import('./payroll-accounting-transaction');
 const preflight=await import('./payroll-accounting-runtime-preflight');
 const receipt=JSON.parse(fixtureInput.run.notes!.split(PAYROLL_SUPER_ADMIN_APPROVAL_MARKER+' ')[1]);
 const req={companyId:1,runId:32,postingDate:'2026-11-17',expectedDigest:receipt.digest,
  actor:{id:receipt.actorId,email:receipt.actorEmail,role:'super_admin'}};
 const post=(request=req,native=patched.PayrollJournalService,pool=writer!)=>
  service.postReviewedProdPayrollAccrualTransaction(pool,native,request);
 await reset();
 const readiness=await preflight.verifyProdPayrollSettlementRuntime(writer!);
 assert.deepEqual(readiness,{structuralChecksPassed:true,checkedTables:19,readOnly:true,runtimePostingTested:false,policySemanticsVerified:false});
 await unchanged();ok('PROD_PROFILE exact non-superuser and 19-table read-only ACL preflight');
 // Existing PROD guard also rejects an unscoped reservation, including when
 // invoked by the disposable admin. Do not disable it for fixture setup.
 const reservationCheck=await admin.connect();
 try{
  await reservationCheck.query('BEGIN');
  await reservationCheck.query("SELECT set_config('app.payroll_company_id','2',true)");
  await assert.rejects(reservationCheck.query(`INSERT INTO payroll_kasbon_auto_reservations
  (id,company_id,run_id,advance_id,payroll_item_id,employee_id,amount,balance_at_preparation,state,period)
  VALUES(502,1,32,801,11,101,100000,500000,'prepared','2026-11-01')`),/PAYROLL_KASBON_COMPANY_SCOPE_MISMATCH/);
  await reservationCheck.query('ROLLBACK');
  ok('PROD_TRIGGER real kasbon reservation company guard rejects wrong scope');
  await reservationCheck.query('BEGIN');
  await reservationCheck.query("SELECT set_config('app.payroll_company_id','1',true)");
  await assert.rejects(reservationCheck.query(`INSERT INTO payroll_kasbon_auto_reservations
  (id,company_id,run_id,advance_id,payroll_item_id,employee_id,amount,balance_at_preparation,state,period)
  VALUES(502,1,32,801,11,101,100000,500000,'prepared','2026-11-01')`),/PAYROLL_KASBON_ADVANCE_ALREADY_RESERVED/);
  await reservationCheck.query('ROLLBACK');
  ok('PROD_TRIGGER real kasbon guard refuses duplicate prepared advance');
 }finally{reservationCheck.release();}
 await unchanged();
 const limited=await writer!.connect();
 try{
  await limited.query('BEGIN');
  const unscoped=await limited.query('SELECT id FROM payroll_runs');
  assert.equal(unscoped.rows.length,0);
  await limited.query("SELECT set_config('app.payroll_company_id','2',true)");
  const scope2=await limited.query('SELECT id FROM payroll_runs WHERE id=33');
  assert.equal(scope2.rows.length,0);
  await limited.query('ROLLBACK');ok('PROD_ROLE unscoped and even self-selected company 2 rows denied');
  const denied=[
   "UPDATE payroll_runs SET approved_at=now() WHERE id=32",
   "UPDATE payroll_runs SET notes='changed' WHERE id=32",
   "UPDATE payroll_runs SET payment_entry_id=1 WHERE id=32",
   "UPDATE payroll_items SET base_salary=1 WHERE id=11",
   "UPDATE cash_advances SET amount=1 WHERE id=801",
   "UPDATE cash_advances SET paid_amount=1 WHERE id=801",
   "UPDATE employees SET id=id WHERE id=101",
   "UPDATE chart_of_accounts SET id=id WHERE id=10",
   "UPDATE financial_periods SET company_id=company_id WHERE company_id=1",
   "INSERT INTO salary_payments DEFAULT VALUES",
   "INSERT INTO bank_mutations DEFAULT VALUES",
   "INSERT INTO bank_reconciliation_matches DEFAULT VALUES",
   "DELETE FROM payroll_runs",
   "TRUNCATE payroll_runs",
   "CREATE TABLE unexpected_role_table(id integer)",
  ];
  for(const query of denied){
   await limited.query('BEGIN');
   await limited.query("SELECT set_config('app.payroll_company_id','1',true)");
   try{await assert.rejects(limited.query(query),(e:any)=>e.code==='42501');}
   finally{await limited.query('ROLLBACK');}
   ok('PROD_ROLE denied forbidden mutation '+query.split(' ').slice(0,3).join(' '));
  }
 }finally{limited.release();}
 await unchanged();
 process.env.PAYROLL_PROD_ATOMIC_POSTING_ENABLED='false';
 await assert.rejects(post(),/PROD_SETTLEMENT_CONFIG_REJECTED/);await unchanged();
 process.env.PAYROLL_PROD_ATOMIC_POSTING_ENABLED='true';ok('PROD_PROFILE partial gate closed before transaction');
 process.env.PAYROLL_DEV_ATOMIC_POSTING_ENABLED='true';
 await assert.rejects(post(),/PROD_SETTLEMENT_CONFIG_REJECTED/);await unchanged();
 delete process.env.PAYROLL_DEV_ATOMIC_POSTING_ENABLED;ok('PROD_PROFILE no DEV flag substitution');
 await assert.rejects(post(req,patched.PayrollJournalService,admin),/PREFLIGHT_REJECTED/);
 await unchanged();ok('PROD_PROFILE superuser or wrong role rejected');
 await admin.query('GRANT INSERT(id) ON bank_mutations TO bizportal_payroll_settlement_prod');
 await assert.rejects(post(),/PREFLIGHT_REJECTED/);await unchanged();
 await admin.query('REVOKE INSERT(id) ON bank_mutations FROM bizportal_payroll_settlement_prod');
 ok('PROD_PROFILE bank mutation column grant rejected');
 const result=await post();assert.equal(result.reused,false);assert.equal(result.salaryPaid,false);
 const success=await state();
 assert.deepEqual(success,{entries:1,lines:6,audit:1,outbox:1,balance:'400000.00',reservation:'confirmed',status:'approved',entry_id:result.entryId,payments:0,repayments:1});
 assert.equal(outsideQueries,0);ok('PROD_PROFILE exact packaged native accrual and kasbon commits once with no salary payment');
 const replay=await post();assert.equal(replay.reused,true);assert.equal(replay.entryId,result.entryId);assert.deepEqual(await state(),success);
 ok('PROD_PROFILE idempotent replay');
 const journalConnection=await writer!.connect();
 try{
  await journalConnection.query('BEGIN');
  await journalConnection.query("SELECT set_config('app.payroll_company_id','1',true)");
  await assert.rejects(journalConnection.query("UPDATE accounting_entries SET checksum_hash='changed' WHERE id=$1",[result.entryId]),/IMMUTABILITY VIOLATION/);
  await journalConnection.query('ROLLBACK');
  ok('PROD_ROLE actual production trigger denies posted journal checksum mutation');
 }finally{journalConnection.release();}
 assert.deepEqual(await state(),success);
 const lineGuard=await admin.connect();
 try{
  await lineGuard.query('BEGIN');
  await assert.rejects(lineGuard.query("UPDATE accounting_entry_lines SET debit=debit+1 WHERE entry_id=$1",[result.entryId]),/IMMUTABILITY_VIOLATION/);
  await lineGuard.query('ROLLBACK');
  ok('PROD_TRIGGER actual posted journal line mutation blocked');
 }finally{lineGuard.release();}
 await reset();
 await admin.query('UPDATE financial_periods SET is_closed=true,override_allowed=false WHERE company_id=1 AND year=2026 AND month=11');
 await assert.rejects(post(),/POSTING_PERIOD_CLOSED/);
 await unchanged();ok('PROD_TRIGGER closed period denies accrual before any journal or kasbon change');
 await reset();await assert.rejects(post({...req,companyId:2}),/RUN_NOT_FOUND_IN_COMPANY/);await unchanged();
 ok('PROD_PROFILE cross-company denial');
 await reset();await assert.rejects(post({...req,expectedDigest:'b'.repeat(64)}),/APPROVAL_RECEIPT_MISMATCH/);await unchanged();
 ok('PROD_PROFILE wrong receipt rejected');
 await reset();await injectedFailure('payroll_runs','AFTER','UPDATE',()=>post());
 ok('PROD_PROFILE rollback includes native journal, audit, outbox and kasbon');
 await reset();
 try {
  await assert.rejects(post(req,{transactionalAccrualVersion:'payroll-accrual-atomic-v1',
   postAccrualJournal:async(mapping:any,params:any,db:any)=>{
    const r=await patched.PayrollJournalService.postAccrualJournal(mapping,params,db);
    process.env.PAYROLL_PROD_ATOMIC_POSTING_ENABLED='false';return r;
   }}),/PROD_SETTLEMENT_CONFIG_REJECTED|PROD_CONFIGURATION_CHANGED/);
 } finally {process.env.PAYROLL_PROD_ATOMIC_POSTING_ENABLED='true';}
 await unchanged();ok('PROD_PROFILE gate disabled during posting rolls back before commit');
 await reset();await admin.query("INSERT INTO payroll_cash_advance_allocations(payroll_item_id,cash_advance_id,amount) VALUES(11,801,100000)");
 process.env.PAYROLL_DEV_LEGACY_INSTALLMENT_LINK_ENABLED='true';
 try {await assert.rejects(post(),/LEGACY_ALLOCATIONS_REQUIRE_RECONCILIATION/);await unchanged();}
 finally {delete process.env.PAYROLL_DEV_LEGACY_INSTALLMENT_LINK_ENABLED;}
 ok('PROD_PROFILE DEV legacy installment flag cannot enable PROD');
 await reset();const concurrent=await Promise.all([post(),post()]);
 assert.equal(concurrent.filter(x=>!x.reused).length,1);assert.equal(concurrent[0].entryId,concurrent[1].entryId);
 assert.equal((await state()).entries,1);assert.equal((await state()).payments,0);
 ok('PROD_PROFILE concurrent execution creates one journal');
 assert.deepEqual(await dependencySnapshot(),dependenciesBefore);
 ok('PROD_TRIGGER Sport Center, vendor invoice and bank-account dependency fixtures unchanged');
 console.log('PROD_ATOMIC_PROFILE_POSTGRES_PASS',passed,'LIVE_DATABASE_USED',false,'HTTP_SESSION_TESTED',false,'BANK_TRANSFER_SENT',false);
}finally{if(writer)await writer.end();await admin.end();}
