// Appended only to the established local PostgreSQL 17 prod-profile suite.
// The approved run and restricted settlement writer are the existing fixture.
// Real OTP hashing/consumption, HMAC cookie, route, preflight and ledger are used.
// SMTP delivery and managed-secret/TLS transport are local fixture boundaries.
 await reset();
 const express=(await import('express')).default;
 const {once}=await import('node:events');
 const auth=(await import('./local-production-auth')).default;
 const sessionAuth=await import('./dev-auth');
 const bootstrap=await import('./payroll-prod-settlement-bootstrap');
 const httpApi=await import('./payroll-prod-accounting-http');
 let codeRecipient=receipt.actorEmail;
 let capturedCode:string|null=null,secretReads=0,poolRequests=0,emailsSent=0;
 process.env.PAYROLL_PROD_HTTP_ENABLED='true';
 process.env.PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED='true';
 process.env.BIZPORTAL_SIGNED_OTP_ACCOUNT_ID_PROD=receipt.actorId;
 process.env.BIZPORTAL_SIGNED_OTP_ACCOUNT_EMAIL_PROD=receipt.actorEmail;
 process.env.BIZPORTAL_SESSION_SECRET='synthetic-disposable-otp-signing-key-only-20261202';
 await admin.query(`CREATE TABLE public.users(id text PRIMARY KEY,email text NOT NULL,role text NOT NULL,
  company_id integer,status text NOT NULL,is_active boolean NOT NULL);
  ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;`);
 await admin.query("INSERT INTO public.users VALUES($1,$2,'super_admin',1,'active',true)",[receipt.actorId,receipt.actorEmail]);

 // These bindings are visible ONLY to the temporary test bundle. No live
 // application pool, external SMTP, external credential reader or TLS call.
 const transport=Object.freeze({
  query: (sql:string,args:unknown[])=>admin.query(sql,args),
  async readSecret(name:string){
   assert.equal(name,'bizportal-payroll-settlement-prod');secretReads++;
   return 'postgresql://bizportal_payroll_settlement_prod:synthetic-only@db.nzdweipzckfszczzqtuw.supabase.co:5432/postgres?sslmode=verify-full';
  },
  createPool(raw:unknown){
   assert.equal(raw,'postgresql://bizportal_payroll_settlement_prod:synthetic-only@db.nzdweipzckfszczzqtuw.supabase.co:5432/postgres?sslmode=verify-full');
   poolRequests++;
   return writer!;
  },
  async deliver(email:string,code:string){
   assert.equal(email,codeRecipient);assert.match(code,/^[0-9]{6}$/);
   capturedCode=code;emailsSent++;
  },
 });
 (globalThis as any).__payrollProdHttpFixture=transport;
 const app=express();
 app.use(express.json({limit:'8kb'}));
 app.use((req,_res,next)=>{req.log={warn(){},error(){},info(){}} as any;next();});
 app.use('/api',auth);
 app.use('/api',httpApi.createProdPayrollAtomicAccountingRouter());
 const server=app.listen(0,'127.0.0.1');
 try{
  await once(server,'listening');
  const addr=server.address();if(!addr||typeof addr==='string')throw Error('FIXTURE_HTTP_LISTENER_REQUIRED');
  const base='http://127.0.0.1:'+addr.port+'/api';
  const send=(path:string,body:unknown,cookie='',origin=prodConfig.PROD_SETTLEMENT_ORIGIN)=>fetch(base+path,{
   method:'POST',headers:{'content-type':'application/json',origin,...(cookie?{cookie}:{})},
   body:JSON.stringify(body),
  });
  const payload={expectedDigest:receipt.digest,postingDate:req.postingDate};
  const endpoint='/payroll/runs/32/post-accounting?companyId=1';
  const requestPost=(cookie:string,body=payload,path=endpoint,origin=prodConfig.PROD_SETTLEMENT_ORIGIN)=>send(path,body,cookie,origin);

  assert.equal(httpApi.prodPayrollAccountingReady(),false);
  assert.equal((await send('/auth/email-otp/send',{email:codeRecipient})).status,202);
  assert.equal(emailsSent,1);assert.ok(capturedCode);
  const otpRow=(await admin.query("SELECT code_hash,verified_at FROM public.bizportal_email_otp_codes WHERE email=$1",[codeRecipient])).rows[0];
  assert.ok(otpRow.code_hash.startsWith('$2'));assert.notEqual(otpRow.code_hash,capturedCode);
  assert.equal(otpRow.verified_at,null);
  const verified=await send('/auth/email-otp/verify',{email:codeRecipient,code:capturedCode});
  assert.equal(verified.status,200);
  const cookieHeader=verified.headers.get('set-cookie')||'';
  assert.match(cookieHeader,/^bizportal_supabase_session=/);
  assert.match(cookieHeader,/HttpOnly/);assert.match(cookieHeader,/Secure/);
  const cookie=cookieHeader.split(';')[0]!;
  const session=sessionAuth.getProductionSession({headers:{cookie}} as any);
  assert.equal(session?.authMethod,'payroll_email_otp');assert.equal(session?.id,receipt.actorId);
  assert.equal((await send('/auth/email-otp/verify',{email:codeRecipient,code:capturedCode})).status,400);
  assert.equal((await admin.query("SELECT count(*)::int n FROM public.bizportal_email_otp_codes WHERE verified_at IS NOT NULL")).rows[0].n,1);
  capturedCode=null;
  ok('PROD_HTTP actual email OTP hash, one-time consumption and signed cookie verified in local PostgreSQL');

  assert.equal((await requestPost(cookie)).status,503);await unchanged();
  ok('PROD_HTTP valid OTP cannot post before verified bootstrap');
  const installed=await bootstrap.prepareProdPayrollSettlementRuntime();
  assert.ok(installed);assert.equal(installed.pool,writer);assert.equal(secretReads,1);assert.equal(poolRequests,1);
  assert.equal(httpApi.prodPayrollAccountingReady(),true);await unchanged();
  ok('PROD_HTTP real bootstrap preflights established local restricted role and exact native artifact');

  for(const bad of ['',cookie.slice(0,-1)+(cookie.endsWith('A')?'B':'A')]){
   assert.equal((await requestPost(bad)).status,401);await unchanged();
  }
  let ordinaryCookie='';
  const now=Date.now();
  sessionAuth.setProductionSessionCookie({append(_name:string,value:string){ordinaryCookie=value.split(';')[0]!;}} as any,{
   id:receipt.actorId,email:receipt.actorEmail,issuedAt:now-1,expiresAt:now+60_000,
  });
  assert.equal((await requestPost(ordinaryCookie)).status,401);await unchanged();
  ok('PROD_HTTP no cookie, tampered cookie and ordinary signed session cannot post');

  await admin.query("UPDATE public.users SET is_active=false WHERE id=$1",[receipt.actorId]);
  assert.equal((await requestPost(cookie)).status,403);await unchanged();
  await admin.query("UPDATE public.users SET is_active=true WHERE id=$1",[receipt.actorId]);
  assert.equal((await requestPost(cookie,payload,endpoint.replace('companyId=1','companyId=2'))).status,403);
  assert.equal((await requestPost(cookie,payload,endpoint,'https://other.example.test')).status,403);
  await unchanged();
  ok('PROD_HTTP active-account revalidation, foreign company and origin rejection');
  assert.equal((await requestPost(cookie,{...payload,expectedDigest:'b'.repeat(64)})).status,409);
  await unchanged();ok('PROD_HTTP wrong digest rejected without database changes');

  await admin.query('UPDATE financial_periods SET is_closed=true,override_allowed=false WHERE company_id=1 AND year=2026 AND month=11');
  assert.equal((await requestPost(cookie)).status,409);await unchanged();
  await reset();ok('PROD_HTTP closed accounting period refused with no writes');

  let failureStatus:number|null=null;
  await injectedFailure('payroll_runs','AFTER','UPDATE',async()=>{
   const response=await requestPost(cookie);
   failureStatus=response.status;
   // injectedFailure expects rejection; HTTP maps the caught DB failure to 503.
   if(response.status===503)throw Error('EXPECTED_HTTP_FAILURE');
  });
  assert.equal(failureStatus,503);
  await unchanged();
  ok('PROD_HTTP actual transaction failure rolls back journal, ledger and kasbon');

  const posted=await requestPost(cookie);
  assert.equal(posted.status,200);assert.equal(posted.headers.get('cache-control'),'no-store');
  const postedBody=await posted.json() as any;
  assert.equal(postedBody.ok,true);assert.equal(postedBody.accountingPosted,true);assert.equal(postedBody.salaryPaid,false);
  const committed=await state();
  assert.deepEqual(committed,{entries:1,lines:6,audit:1,outbox:1,balance:'400000.00',reservation:'confirmed',
   status:'approved',entry_id:postedBody.entryId,payments:0,repayments:1});
  ok('PROD_HTTP real signed OTP request commits exact journal and noncash kasbon, zero payments');
  const replayResponse=await requestPost(cookie);
  assert.equal(replayResponse.status,200);
  const replayBody=await replayResponse.json() as any;
  assert.equal(replayBody.entryId,postedBody.entryId);assert.equal(replayBody.reused,true);
  assert.deepEqual(await state(),committed);
  ok('PROD_HTTP replay returns same journal without duplicate writes');
  await reset();
  const concurrentHttp=await Promise.all([requestPost(cookie),requestPost(cookie)]);
  assert.ok(concurrentHttp.every(r=>r.status===200));
  const bodies=await Promise.all(concurrentHttp.map(r=>r.json())) as any[];
  assert.equal(bodies.filter(x=>x.reused===false).length,1);
  assert.equal(bodies[0].entryId,bodies[1].entryId);
  assert.equal((await state()).entries,1);assert.equal((await state()).payments,0);
  ok('PROD_HTTP concurrent signed requests commit exactly one journal');
  // A separate synthetic Owner account uses the same real OTP route and
  // native transaction. Keep the existing Super Admin tests and guards intact.
  await reset();
  const ownerId='synthetic-payroll-owner',ownerEmail='owner@example.test';
  const ownerFixture=fixture();
  const ownerReceipt={...receipt,actorId:ownerId,actorEmail:ownerEmail,actorRole:'owner',
    note:'Owner approved synthetic payroll for isolated test only'};
  ownerFixture.run.notes=PAYROLL_SUPER_ADMIN_APPROVAL_MARKER+' '+JSON.stringify(ownerReceipt);
  await admin.query("INSERT INTO public.users VALUES($1,$2,'owner',1,'active',true)",[ownerId,ownerEmail]);
  process.env.BIZPORTAL_SIGNED_OTP_ACCOUNT_ID_PROD=ownerId;
  process.env.BIZPORTAL_SIGNED_OTP_ACCOUNT_EMAIL_PROD=ownerEmail;
  process.env.BIZPORTAL_SIGNED_OTP_ACCOUNT_ROLE_PROD='owner';
  codeRecipient=ownerEmail;
  try{
   assert.equal((await requestPost(cookie)).status,401);await unchanged();
   ok('PROD_OWNER prior Super Admin OTP session cannot authorize Owner posting');
   assert.equal((await send('/auth/email-otp/send',{email:ownerEmail})).status,202);
   assert.equal(emailsSent,2);assert.ok(capturedCode);
   const row=(await admin.query("SELECT code_hash,verified_at FROM public.bizportal_email_otp_codes WHERE email=$1",[ownerEmail])).rows[0];
   assert.ok(row.code_hash.startsWith('$2'));assert.notEqual(row.code_hash,capturedCode);
   assert.equal(row.verified_at,null);
   const ownerVerified=await send('/auth/email-otp/verify',{email:ownerEmail,code:capturedCode});
   assert.equal(ownerVerified.status,200);
   const ownerHeader=ownerVerified.headers.get('set-cookie')||'';
   assert.match(ownerHeader,/^bizportal_supabase_session=/);assert.match(ownerHeader,/HttpOnly/);assert.match(ownerHeader,/Secure/);
   const ownerCookie=ownerHeader.split(';')[0]!;
   const ownerSession=sessionAuth.getProductionSession({headers:{cookie:ownerCookie}} as any);
   assert.equal(ownerSession?.id,ownerId);assert.equal(ownerSession?.email,ownerEmail);
   assert.equal(ownerSession?.authMethod,'payroll_email_otp');assert.equal(ownerSession?.payrollAuthRole,'owner');
   assert.equal((await send('/auth/email-otp/verify',{email:ownerEmail,code:capturedCode})).status,400);
   capturedCode=null;
   assert.equal((await admin.query("SELECT count(*)::int n FROM public.bizportal_email_otp_codes WHERE email=$1 AND verified_at IS NOT NULL",[ownerEmail])).rows[0].n,1);
   ok('PROD_OWNER real local OTP hashing, consumption and role-bound session');
   // The current fixture still has the original Super Admin approval receipt.
   assert.equal((await requestPost(ownerCookie)).status,409);await unchanged();
   ok('PROD_OWNER cannot post a run approved by the different Super Admin identity');
   // Approval is pre-seeded ONLY in the disposable database. This is not a
   // test of the actual approval-creation endpoint or live receipt issuance.
   await reset(ownerFixture);await unchanged();
   const approvalBefore=(await admin.query('SELECT approved_at,notes FROM payroll_runs WHERE id=32')).rows[0];
   assert.equal(approvalBefore.notes,ownerFixture.run.notes);
   let ownerFailureStatus:number|null=null;
   await injectedFailure('payroll_runs','AFTER','UPDATE',async()=>{
    ownerFailureStatus=(await requestPost(ownerCookie)).status;
    if(ownerFailureStatus===503)throw Error('EXPECTED_HTTP_FAILURE');
   });
   assert.equal(ownerFailureStatus,503);await unchanged();
   ok('PROD_OWNER actual database failure rolls back all financial writes');
   const concurrentOwner=await Promise.all([requestPost(ownerCookie),requestPost(ownerCookie)]);
   assert.ok(concurrentOwner.every(r=>r.status===200));
   const ownerBodies=await Promise.all(concurrentOwner.map(r=>r.json())) as any[];
   assert.ok(ownerBodies.every(b=>b.accountingPosted===true&&b.salaryPaid===false));
   assert.equal(ownerBodies.filter(b=>b.reused===false).length,1);
   assert.equal(ownerBodies[0].entryId,ownerBodies[1].entryId);
   const ownerState=await state();
   assert.deepEqual(ownerState,{entries:1,lines:6,audit:1,outbox:1,balance:'400000.00',reservation:'confirmed',
    status:'approved',entry_id:ownerBodies[0].entryId,payments:0,repayments:1});
   const ownerReplay=await requestPost(ownerCookie);
   assert.equal(ownerReplay.status,200);
   const ownerReplayBody=await ownerReplay.json() as any;
   assert.equal(ownerReplayBody.reused,true);assert.equal(ownerReplayBody.entryId,ownerBodies[0].entryId);
   assert.deepEqual(await state(),ownerState);
   assert.deepEqual((await admin.query('SELECT approved_at,notes FROM payroll_runs WHERE id=32')).rows[0],approvalBefore);
   assert.deepEqual((await admin.query('SELECT role,is_active FROM public.users WHERE id=$1',[ownerId])).rows[0],{role:'owner',is_active:true});
   assert.deepEqual(await dependencySnapshot(),dependenciesBefore);
   ok('PROD_OWNER exact single accrual under concurrent requests and replay; receipt and account unchanged; zero salary payments');
   console.log('PROD_OWNER_OTP_POSTGRES_PASS',true,'APPROVAL_PRESEEDED',true,'SMTP_SIMULATED',true,
    'LIVE_DATABASE_USED',false,'BANK_TRANSFER_SENT',false);
  }finally{
   delete process.env.BIZPORTAL_SIGNED_OTP_ACCOUNT_ROLE_PROD;
   process.env.BIZPORTAL_SIGNED_OTP_ACCOUNT_ID_PROD=receipt.actorId;
   process.env.BIZPORTAL_SIGNED_OTP_ACCOUNT_EMAIL_PROD=receipt.actorEmail;
   codeRecipient=receipt.actorEmail;
  }
  await reset();
  process.env.PAYROLL_PROD_HTTP_ENABLED='false';
  assert.equal((await requestPost(cookie)).status,404);await unchanged();
  ok('PROD_HTTP disabling release switch closes mounted route');
  assert.deepEqual(await dependencySnapshot(),dependenciesBefore);
  console.log('PROD_OTP_POSTING_HTTP_POSTGRES_PASS',true,'REAL_OTP_CONSUMPTION',true,'SMTP_SIMULATED',true,
   'SECRET_AND_TRANSPORT_SIMULATED',true,'APPROVAL_PRESEEDED',true,'LIVE_DATABASE_USED',false,'BANK_TRANSFER_SENT',false);
 }finally{
  server.closeAllConnections();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  delete (globalThis as any).__payrollProdHttpFixture;
  delete process.env.PAYROLL_PROD_HTTP_ENABLED;
  delete process.env.PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED;
  delete process.env.BIZPORTAL_SIGNED_OTP_ACCOUNT_ID_PROD;
  delete process.env.BIZPORTAL_SIGNED_OTP_ACCOUNT_EMAIL_PROD;
  delete process.env.BIZPORTAL_SESSION_SECRET;
 }
