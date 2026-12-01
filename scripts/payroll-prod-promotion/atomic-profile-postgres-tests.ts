// Appended by run.mjs to the existing disposable application fixture ONLY.
// The dedicated role and ACLs here are synthetic, not live production policy.
 const fixtureSql=(await import('node:fs')).readFileSync('__ROOT__/scripts/payroll-atomic-rehearsal/least-privilege-fixture.sql','utf8');
 await admin.query(fixtureSql.replaceAll('bizportal_payroll_settlement_dev','bizportal_payroll_settlement_prod'));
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
 console.log('PROD_ATOMIC_PROFILE_POSTGRES_PASS',passed,'LIVE_DATABASE_USED',false,'HTTP_SESSION_TESTED',false,'BANK_TRANSFER_SENT',false);
}finally{if(writer)await writer.end();await admin.end();}
