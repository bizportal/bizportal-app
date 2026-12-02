import express,{type Response} from "express";
import type {Server} from "node:http";
import {once} from "node:events";
import {beforeEach,afterEach,describe,expect,it,vi} from "vitest";

const state=vi.hoisted(()=>({
 actorRole:"owner",actorCompany:1,active:true,actorId:"fixture-owner",login:"bizportal_payroll_prod_login",
 scoped:"bizportal_payroll_prod",excessive:false,roleMemberships:1,secretReads:0,secretProjectId:null as string|null,connections:0,ends:0,
 queries:[] as {sql:string,args:unknown[]}[],draft:false,items:0,pendingDraft:false,pendingItems:0,
 incomplete:false,failItem:false,disableBeforeCommit:false,authReads:0,
}));
const rows=(values:unknown[]=[])=>({rows:values,rowCount:values.length});
const draft={id:8,company_id:1,month:11,year:2026,status:"draft",posting_status:"pending",
 approved_at:null,accounting_entry_id:null,payment_entry_id:null};
const client={
 async query(sql:string,args:unknown[]=[]){
  state.queries.push({sql,args});
  if(sql.startsWith("BEGIN")||sql==="SET LOCAL ROLE bizportal_payroll_prod"||sql.includes("set_config")||sql.includes("pg_advisory_xact_lock"))return rows();
  if(sql.includes("AS memberships"))return rows([{actor:state.login,login:state.login,roles:2,memberships:state.roleMemberships,set_only:true}]);
  if(sql.includes("current_user AS actor")&&sql.includes("AS company"))return rows([{actor:state.scoped,login:state.login,company:"1"}]);
  if(sql.includes("AS rls_tables"))return rows([{rls_tables:8,readable_tables:6,insert_tables:3,employee_columns:6,
   advance_columns:18,excessive:state.excessive,schema_create:false}]);
  if(sql==="ROLLBACK"){state.pendingDraft=false;state.pendingItems=0;return rows();}
  if(sql==="COMMIT"){
   if(state.pendingDraft)state.draft=true;
   state.items+=state.pendingItems;state.pendingDraft=false;state.pendingItems=0;return rows();
  }
  if(sql.includes("INSERT INTO public.payroll_runs")){state.pendingDraft=true;return rows([draft]);}
  if(sql.includes("FROM public.payroll_runs"))return rows(state.draft?[draft]:[]);
  if(sql.includes("FROM public.payroll_salary_profiles")){
   // Production must include the full real active roster. Never apply the
   // DEV-specific display-name exclusion to a production employee.
   expect(sql).not.toContain("= 'test kasbon'");
   return rows(Array.from({length:14},(_,i)=>({
    employeeId:i+101,firstName:i===13?"Test":"Synthetic",lastName:i===13?"Kasbon":"Employee "+(i+1),
    baseSalary:state.incomplete&&i>0?null:"5000000.00",allowance:state.incomplete&&i>0?null:"100000.00",
    salaryEffectiveFrom:state.incomplete&&i>0?null:"2026-11-01",
   })));
  }
  if(sql.includes("FROM public.payroll_deduction_settings"))return rows(Array.from({length:14},(_,i)=>
   ["bpjs_jht_employee","bpjs_kes_employee","pph21","other_deductions","kasbon_deduction"].map(code=>({
    employeeId:i+101,code,amount:"0.00",effectiveFrom:"2026-11-01",notes:null,
   }))).flat());
  if(sql.includes("FROM public.cash_advances")||sql.includes("FROM public.payroll_kasbon_auto_plans"))return rows();
  if(sql.includes("FROM public.payroll_kasbon_auto_reservations"))return rows();
  if(sql.includes("INSERT INTO public.payroll_items")){
   if(state.failItem&&state.pendingItems===1)throw Error("SYNTHETIC_INSERT_FAILURE");
   state.pendingItems++;
   if(state.disableBeforeCommit)process.env.PAYROLL_PROD_DRAFT_ENABLED="false";
   return rows([{id:1000+state.pendingItems}]);
  }
  if(sql.includes("FROM public.payroll_items"))return rows(state.items?[{id:1001}]:[]);
  throw Error("UNEXPECTED_DRAFT_FIXTURE_QUERY");
 },
 release:vi.fn(),
};
vi.mock("@workspace/db",()=>({
 pool:{query:async()=>{state.authReads++;return rows([{user_data:{id:state.actorId,email:"owner@example.test",
  role:state.actorRole,status:"active",is_active:state.active,company_id:state.actorCompany}}]);}},
 getRuntimeDatabaseUrl:vi.fn(),
 readSecret:async(name:string,options?:{projectId?:string})=>{expect(name).toBe("bizportal-payroll-draft-prod");state.secretReads++;state.secretProjectId=options?.projectId??null;return "fixture-only";},
 createProdPayrollDraftPool:()=>({connect:async()=>{state.connections++;return client;},end:async()=>{state.ends++;}}),
}));
let server:Server|undefined,base="";
async function start(){
 const auth=await import("./dev-auth");
 const runtime=await import("./payroll-prod-draft-runtime");
 const api=await import("./payroll-prod-draft-http");
 const app=express();app.use(express.json({limit:"8kb"}));app.use("/api",api.createProdPayrollDraftRouter());
 server=app.listen(0,"127.0.0.1");await once(server,"listening");
 const addr=server.address();if(!addr||typeof addr==="string")throw Error("NO_TEST_LISTENER");
 base="http://127.0.0.1:"+addr.port+"/api/payroll/runs";
 const cookie=(otp=true,role:"owner"|"super_admin"="owner")=>{
  let header="";const now=Date.now();
  auth.setProductionSessionCookie({append:(_name:string,value:string)=>{header=value;}} as unknown as Response,{
   id:"fixture-owner",email:"owner@example.test",issuedAt:now-1,expiresAt:now+60_000,
   ...(otp?{authMethod:"payroll_email_otp" as const,payrollAuthRole:role}:{}),
  });
  return header.split(";")[0]!;
 };
 return {runtime,cookie};
}
const createBody={month:11,year:2026};
const origin="https://bizportal.cstlogistic.co.id";
const send=(cookie:string,body:unknown=createBody,path="",scope="1",requestOrigin=origin)=>fetch(base+path+"?companyId="+scope,{
 method:"POST",headers:{cookie,origin:requestOrigin,"content-type":"application/json"},body:JSON.stringify(body),
});
const preview=(cookie:string)=>fetch(base+"/8/setup-preview?companyId=1",{headers:{cookie}});
const mutations=()=>state.queries.filter(q=>/^\s*(INSERT|UPDATE|DELETE)\b/i.test(q.sql));
beforeEach(()=>{
 vi.resetModules();vi.clearAllMocks();
 Object.assign(state,{actorRole:"owner",actorCompany:1,active:true,actorId:"fixture-owner",login:"bizportal_payroll_prod_login",
 scoped:"bizportal_payroll_prod",excessive:false,roleMemberships:1,secretReads:0,secretProjectId:null,connections:0,ends:0,
 draft:false,items:0,pendingDraft:false,pendingItems:0,incomplete:false,failItem:false,disableBeforeCommit:false,authReads:0});
 state.queries.length=0;
 for(const [k,v] of Object.entries({
  APP_ENV:"production",NODE_ENV:"test",BIZPORTAL_SESSION_SECRET:"fixture-only-owner-draft-session-secret-0001",
  PAYROLL_PROD_HTTP_ENABLED:"true",PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED:"true",
  PAYROLL_PROD_DRAFT_ENABLED:"true",PAYROLL_PROD_SETUP_APPLY_ENABLED:"true",
  PAYROLL_DRAFT_GCP_SECRET_NAME_PROD:"bizportal-payroll-draft-prod",PAYROLL_DRAFT_GCP_PROJECT_ID_PROD:"secret-504012",PAYROLL_DRAFT_DATABASE_URL_PROD:undefined,
  BIZPORTAL_SIGNED_OTP_ACCOUNT_ID_PROD:"fixture-owner",BIZPORTAL_SIGNED_OTP_ACCOUNT_EMAIL_PROD:"owner@example.test",
  BIZPORTAL_SIGNED_OTP_ACCOUNT_ROLE_PROD:"owner",
 }))vi.stubEnv(k,v);
});
afterEach(async()=>{
 if(server){server.closeAllConnections();await new Promise<void>(r=>server!.close(()=>r()));server=undefined;}
 vi.unstubAllEnvs();
});
describe("staged PROD Draft adapter, real HMAC and canonical core, simulated database boundary",()=>{
 it("stays off without the explicit Draft gate and reads no secret",async()=>{
  vi.stubEnv("PAYROLL_PROD_DRAFT_ENABLED",undefined);
  const {runtime,cookie}=await start();
  expect(await runtime.prepareProdPayrollDraftRuntime()).toBe(false);
  expect((await send(cookie())).status).toBe(404);expect(state.secretReads).toBe(0);
 });
 it("stays closed without an explicit managed-secret project pin",async()=>{
  vi.stubEnv("PAYROLL_DRAFT_GCP_PROJECT_ID_PROD",undefined);
  const {runtime}=await start();
  expect(runtime.prodPayrollDraftConfigured()).toBe(false);
  expect(await runtime.prepareProdPayrollDraftRuntime()).toBe(false);
  expect(state.secretReads).toBe(0);
 });
 it("invalidates the prepared runtime when the pinned secret project changes",async()=>{
  const {runtime}=await start();
  expect(await runtime.prepareProdPayrollDraftRuntime()).toBe(true);
  expect(runtime.getReadyProdPayrollDraftRuntime()).not.toBeNull();
  vi.stubEnv("PAYROLL_DRAFT_GCP_PROJECT_ID_PROD","another-secret-project");
  expect(runtime.prodPayrollDraftConfigured()).toBe(true);
  expect(runtime.getReadyProdPayrollDraftRuntime()).toBeNull();
 });
 it.each(["postgres","bizportal_payroll_approver_prod","bizportal_payroll_settlement_prod"])("rejects a different login %s",async login=>{
  state.login=login;const {runtime}=await start();
  await expect(runtime.prepareProdPayrollDraftRuntime()).rejects.toThrow("PAYROLL_PROD_DRAFT_BOOTSTRAP_UNAVAILABLE");
  expect(runtime.getReadyProdPayrollDraftRuntime()).toBeNull();expect(state.ends).toBe(1);expect(mutations()).toHaveLength(0);
 });
 it("rejects excessive rights or an unexpected delegated role",async()=>{
  state.excessive=true;const {runtime}=await start();
  await expect(runtime.prepareProdPayrollDraftRuntime()).rejects.toThrow("PAYROLL_PROD_DRAFT_BOOTSTRAP_UNAVAILABLE");
  expect(runtime.getReadyProdPayrollDraftRuntime()).toBeNull();
  expect(state.ends).toBe(1);
 });
 it("requires a prepared runtime and an exact current Owner OTP",async()=>{
  const {runtime,cookie}=await start();
  expect((await send(cookie())).status).toBe(503);expect(state.connections).toBe(0);
  expect(await runtime.prepareProdPayrollDraftRuntime()).toBe(true);
  expect(state.secretProjectId).toBe("secret-504012");
  expect((await send(cookie(false))).status).toBe(401);
  expect((await send(cookie(true,"super_admin"))).status).toBe(401);
  state.active=false;expect((await send(cookie())).status).toBe(403);
  state.active=true;state.actorCompany=2;expect((await send(cookie())).status).toBe(403);
  expect(state.connections).toBe(1);expect(mutations()).toHaveLength(0);
 });
 it("rejects other company, origin and forged financial input without writing",async()=>{
  const {runtime,cookie}=await start();await runtime.prepareProdPayrollDraftRuntime();
  expect((await send(cookie(),createBody,"","2")).status).toBe(403);
  expect((await send(cookie(),createBody,"","1","https://other.example.test")).status).toBe(403);
  expect((await send(cookie(),{...createBody,status:"approved"})).status).toBe(400);
  expect(mutations()).toHaveLength(0);
 });
 it("creates an empty Draft once, previews full roster, refuses incomplete configuration, then applies exact digest",async()=>{
  const {runtime,cookie}=await start();await runtime.prepareProdPayrollDraftRuntime();
  const c=cookie();
  const created=await send(c);expect(created.status).toBe(201);expect(await created.json()).toMatchObject({run:{id:8,status:"draft",approvalType:null}});
  expect((await send(c)).status).toBe(409);expect(state.draft).toBe(true);
  state.incomplete=true;const incomplete=await preview(c);expect(incomplete.status).toBe(200);
  const bad=await incomplete.json() as any;
  expect(bad).toMatchObject({employeeCount:14,configuredCount:1,missingSalaryCount:13,canApplySetup:false,attendanceContextAvailable:false});
  expect((await send(c,{confirm:true,expectedDigest:bad.digest},"/8/apply-setup")).status).toBe(409);
  expect(state.items).toBe(0);
  state.incomplete=false;const ready=await preview(c);expect(ready.status).toBe(200);
  const p=await ready.json() as any;
  expect(p).toMatchObject({employeeCount:14,configuredCount:14,canApplySetup:true,attendanceContextAvailable:false});
  expect(state.queries.some(q=>q.sql.includes("FROM public.payroll_attendance_days"))).toBe(false);
  expect((await send(c,{confirm:true,expectedDigest:"f".repeat(64)},"/8/apply-setup")).status).toBe(409);
  const applied=await send(c,{confirm:true,expectedDigest:p.digest},"/8/apply-setup");
  expect(applied.status).toBe(200);expect(await applied.json()).toMatchObject({added:14,appliedToDraft:true,approved:false,posted:false,paid:false,settledKasbon:false});
  expect(state.items).toBe(14);
  expect((await send(c,{confirm:true,expectedDigest:p.digest},"/8/apply-setup")).status).toBe(409);
  expect(mutations().filter(q=>q.sql.includes("INSERT INTO public.payroll_runs"))).toHaveLength(1);
  expect(mutations().filter(q=>q.sql.includes("INSERT INTO public.payroll_items"))).toHaveLength(14);
 });
 it("rolls back all partial fixture items on error or release gate change",async()=>{
  const {runtime,cookie}=await start();await runtime.prepareProdPayrollDraftRuntime();
  state.draft=true;const c=cookie();const p=await (await preview(c)).json() as any;
  state.failItem=true;expect((await send(c,{confirm:true,expectedDigest:p.digest},"/8/apply-setup")).status).toBe(503);
  expect(state.items).toBe(0);expect(state.pendingItems).toBe(0);
  state.failItem=false;state.disableBeforeCommit=true;
  expect((await send(c,{confirm:true,expectedDigest:p.digest},"/8/apply-setup")).status).toBe(503);
  expect(state.items).toBe(0);expect(state.pendingItems).toBe(0);
 });
 it("keeps preview read-only when setup apply is independently disabled",async()=>{
  vi.stubEnv("PAYROLL_PROD_SETUP_APPLY_ENABLED","false");
  const {runtime,cookie}=await start();await runtime.prepareProdPayrollDraftRuntime();state.draft=true;
  const p=await (await preview(cookie())).json() as any;
  expect(p).toMatchObject({employeeCount:14,canApplySetup:false,applySetupStatus:"feature_disabled"});
  expect((await send(cookie(),{confirm:true,expectedDigest:p.digest},"/8/apply-setup")).status).toBe(503);
  expect(mutations()).toHaveLength(0);
 });
});
