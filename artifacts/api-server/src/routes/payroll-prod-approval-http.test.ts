import express,{type Response} from "express";
import type {Server} from "node:http";
import {once} from "node:events";
import {beforeEach,afterEach,describe,expect,it,vi} from "vitest";
import {payrollSuperAdminApprovalDigest} from "./payroll-super-admin-approval-receipt";
import type {ProductionSession} from "./dev-auth";

const state=vi.hoisted(()=>({
 actorRole:"super_admin",active:true,actorId:"fixture-admin",
 role:"bizportal_payroll_approver_prod",excessive:false,accountingReady:true,
 queries:[] as string[],secretReads:0,connections:0,ends:0,
 status:"draft",approvedAt:null as string|null,notes:null as string|null,
 pendingNote:null as string|null,disableBeforeCommit:false,
}));
const item={id:11,employeeId:101,baseSalary:"5000000.00",allowance:"0.00",grossSalary:"5000000.00",
 bpjsJhtEmployee:"0.00",bpjsKesEmployee:"0.00",pph21:"0.00",otherDeductions:"0.00",
 kasbonDeduction:"0.00",totalDeductions:"0.00",netSalary:"5000000.00"};
const digest=payrollSuperAdminApprovalDigest(1,32,[item]);
const result=(rows:unknown[]=[])=>({rows,rowCount:rows.length});
const client={
 async query(sql:string,values:unknown[]=[]){
  state.queries.push(sql);
  if(sql.startsWith("BEGIN")||sql.includes("set_config")||sql.includes("pg_advisory_xact_lock"))return result();
  if(sql.includes("current_user AS actor"))return result([{actor:state.role,login:state.role,company:"1",roles:1,memberships:0}]);
  if(sql.includes("AS rls_tables"))return result([{rls_tables:5,approval_columns:3,excessive:state.excessive,schema_create:false}]);
  if(sql==="ROLLBACK"){state.pendingNote=null;return result();}
  if(sql==="COMMIT"){
   if(state.pendingNote!==null){state.notes=state.pendingNote;state.approvedAt="2026-12-01T00:00:00Z";state.status="reviewed";state.pendingNote=null;}
   return result();
  }
  if(sql.includes("FROM public.payroll_runs"))return result(sql.includes("FOR UPDATE")&&state.status!=="draft"?[]:[{
    status:state.status,posting_status:"pending",accounting_entry_id:null,payment_entry_id:null,approved_at:state.approvedAt,notes:state.notes,
  }]);
  if(sql.includes("count(*)::integer AS total"))return result([{total:1}]);
  if(sql.includes("FROM public.payroll_items pi"))return result([{
   id:11,employee_id:101,is_paid:false,base_salary:item.baseSalary,allowance:item.allowance,gross_salary:item.grossSalary,
   bpjs_jht_employee:item.bpjsJhtEmployee,bpjs_kes_employee:item.bpjsKesEmployee,pph21:item.pph21,
   other_deductions:item.otherDeductions,kasbon_deduction:item.kasbonDeduction,total_deductions:item.totalDeductions,net_salary:item.netSalary,
  }]);
  if(sql.includes("FROM public.payroll_kasbon_auto_reservations"))return result();
  if(sql.includes("UPDATE public.payroll_runs")){
   state.pendingNote=String(values[2]);
   if(state.disableBeforeCommit)process.env.PAYROLL_PROD_HTTP_ENABLED="false";
   return result([{id:32,status:"reviewed",approved_at:"2026-12-01T00:00:00Z",notes:state.pendingNote}]);
  }
  throw Error("FIXTURE_UNEXPECTED_QUERY");
 },
 release:vi.fn(),
};
vi.mock("@workspace/db",()=>({
 pool:{query:async()=>result([{user_data:{id:state.actorId,email:"admin@example.test",role:state.actorRole,status:"active",is_active:state.active,company_id:1}}])},
 getRuntimeDatabaseUrl:vi.fn(),
 readSecret:async(name:string)=>{expect(name).toBe("bizportal-payroll-approver-prod");state.secretReads++;return "synthetic-only";},
 createProdPayrollApprovalPool:()=>({connect:async()=>{state.connections++;return client;},end:async()=>{state.ends++;}}),
}));
vi.mock("./payroll-prod-accounting-http",()=>({prodPayrollAccountingReady:()=>state.accountingReady}));
let server:Server|undefined,base="";
async function start(){
 const auth=await import("./dev-auth");
 const runtime=await import("./payroll-prod-approval-runtime");
 const api=await import("./payroll-prod-approval-mount");
 const app=express();app.use(express.json({limit:"8kb"}));app.use("/api",api.createProdPayrollApprovalRouter());
 server=app.listen(0,"127.0.0.1");await once(server,"listening");
 const addr=server.address();if(!addr||typeof addr==="string")throw Error("NO_TEST_LISTENER");
 base="http://127.0.0.1:"+addr.port+"/api/payroll/runs/32";
 const cookie=(otp=true,role?:"owner"|"super_admin")=>{
  let header="";const now=Date.now();
  const session:ProductionSession={id:"fixture-admin",email:"admin@example.test",issuedAt:now-1,expiresAt:now+60000,
    ...(otp?{authMethod:"payroll_email_otp" as const,...(role?{payrollAuthRole:role}:{})}:{})};
  auth.setProductionSessionCookie({append:(_n:string,value:string)=>{header=value;}} as unknown as Response,session);
  return header.split(";")[0]!;
 };
 return {runtime,cookie};
}
async function post(cookie:string,body:unknown={confirm:true,expectedDigest:digest,note:"Approved synthetic CST payroll"},company="1",origin="https://bizportal.cstlogistic.co.id"){
 return fetch(base+"/super-admin-approve?companyId="+company,{method:"POST",headers:{cookie,origin,"content-type":"application/json"},body:JSON.stringify(body)});
}
beforeEach(()=>{
 vi.resetModules();vi.clearAllMocks();
 Object.assign(state,{actorRole:"super_admin",active:true,actorId:"fixture-admin",role:"bizportal_payroll_approver_prod",excessive:false,
 accountingReady:true,secretReads:0,connections:0,ends:0,status:"draft",approvedAt:null,notes:null,pendingNote:null,disableBeforeCommit:false});
 state.queries.length=0;
 for(const [k,v] of Object.entries({
  APP_ENV:"production",NODE_ENV:"test",BIZPORTAL_SESSION_SECRET:"synthetic-approved-hmac-test-secret-000000",
  PAYROLL_PROD_HTTP_ENABLED:"true",PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED:"true",
  PAYROLL_PROD_SUPER_ADMIN_APPROVAL_ENABLED:"true",PAYROLL_APPROVAL_GCP_SECRET_NAME_PROD:"bizportal-payroll-approver-prod",
  BIZPORTAL_SIGNED_OTP_ACCOUNT_ID_PROD:"fixture-admin",BIZPORTAL_SIGNED_OTP_ACCOUNT_EMAIL_PROD:"admin@example.test",
  PAYROLL_APPROVAL_DATABASE_URL_PROD:undefined,BIZPORTAL_SIGNED_OTP_ACCOUNT_ROLE_PROD:undefined,
 }))vi.stubEnv(k,v);
});
afterEach(async()=>{
 if(server){server.closeAllConnections();await new Promise<void>(r=>server!.close(()=>r()));server=undefined;}
 vi.unstubAllEnvs();
});
describe("production approval mount, real signed cookie, simulated DB and secret boundaries",()=>{
 it("keeps route and secret access off by default",async()=>{
  vi.stubEnv("PAYROLL_PROD_SUPER_ADMIN_APPROVAL_ENABLED",undefined);
  const {runtime,cookie}=await start();
  expect(await runtime.prepareProdPayrollApprovalRuntime()).toBe(false);
  expect((await post(cookie())).status).toBe(404);expect(state.secretReads).toBe(0);
 });
 it.each(["bizportal_payroll_prod_login","bizportal_payroll_settlement_prod","postgres"])("rejects other connected role %s",async role=>{
  state.role=role;const {runtime}=await start();
  await expect(runtime.prepareProdPayrollApprovalRuntime()).rejects.toThrow("PAYROLL_PROD_APPROVAL_BOOTSTRAP_UNAVAILABLE");
  expect(runtime.getReadyProdPayrollApprovalRuntime()).toBeNull();expect(state.ends).toBe(1);
 });
 it("rejects excessive rights and closes failed pool",async()=>{
  state.excessive=true;const {runtime}=await start();
  await expect(runtime.prepareProdPayrollApprovalRuntime()).rejects.toThrow("PAYROLL_PROD_APPROVAL_BOOTSTRAP_UNAVAILABLE");
  expect(runtime.getReadyProdPayrollApprovalRuntime()).toBeNull();expect(state.ends).toBe(1);
 });
 it("does not use unprepared runtime or missing accounting readiness",async()=>{
  const {runtime,cookie}=await start();
  expect((await post(cookie())).status).toBe(503);expect(state.connections).toBe(0);
  await runtime.prepareProdPayrollApprovalRuntime();state.accountingReady=false;
  expect((await post(cookie())).status).toBe(503);expect(state.connections).toBe(1);
 });
 it("rejects password-style, inactive, replacement and wrong role sessions",async()=>{
  const {runtime,cookie}=await start();await runtime.prepareProdPayrollApprovalRuntime();
  expect((await post(cookie(false))).status).toBe(401);
  state.active=false;expect((await post(cookie())).status).toBe(403);
  state.active=true;state.actorId="replacement";expect((await post(cookie())).status).toBe(403);
  state.actorId="fixture-admin";state.actorRole="finance";expect((await post(cookie())).status).toBe(403);
  expect(state.connections).toBe(1);
 });
 it("rejects foreign company, wrong origin and body overrides",async()=>{
  const {runtime,cookie}=await start();await runtime.prepareProdPayrollApprovalRuntime();
  const valid={confirm:true,expectedDigest:digest,note:"Approved synthetic CST payroll"};
  expect((await post(cookie(),valid,"2")).status).toBe(403);
  expect((await post(cookie(),valid,"1","https://wrong.example.test")).status).toBe(403);
  expect((await post(cookie(),{...valid,actor:"fake"})).status).toBe(400);
  expect(state.connections).toBe(1);
 });
 it("previews in a coherent read-only snapshot and writes exactly one approval receipt",async()=>{
  const {runtime,cookie}=await start();expect(await runtime.prepareProdPayrollApprovalRuntime()).toBe(true);
  const preview=await fetch(base+"/super-admin-approval-preview?companyId=1",{headers:{cookie:cookie()}});
  expect(preview.status).toBe(200);expect(await preview.json()).toMatchObject({canApprove:true,digest,readyForPayment:false});
  expect(state.queries).toContain("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const approved=await post(cookie());expect(approved.status).toBe(200);
  expect(await approved.json()).toMatchObject({status:"reviewed",oneSuperAdminApproval:true,hrReviewRequired:false,accountingReviewRequired:false,accountingPosted:false,paid:false});
  expect(state.queries).toContain("BEGIN ISOLATION LEVEL SERIALIZABLE");
  expect((await post(cookie())).status).toBe(409);
  expect(state.queries.filter(q=>q.includes("UPDATE public.payroll_runs"))).toHaveLength(1);
  expect(state.status).toBe("reviewed");
 });
 it("stale digest never writes and changed gate rolls back pending approval",async()=>{
  const {runtime,cookie}=await start();await runtime.prepareProdPayrollApprovalRuntime();
  expect((await post(cookie(),{confirm:true,expectedDigest:"f".repeat(64),note:"Approved synthetic CST payroll"})).status).toBe(409);
  expect(state.queries.filter(q=>q.includes("UPDATE public.payroll_runs"))).toHaveLength(0);
  state.disableBeforeCommit=true;
  expect((await post(cookie())).status).toBe(503);expect(state.status).toBe("draft");expect(state.notes).toBeNull();
 });
 it("accepts the exact pinned Owner without granting or claiming Super Admin",async()=>{
  vi.stubEnv("BIZPORTAL_SIGNED_OTP_ACCOUNT_ROLE_PROD","owner");state.actorRole="owner";
  const {runtime,cookie}=await start();await runtime.prepareProdPayrollApprovalRuntime();
  expect((await post(cookie())).status).toBe(401);
  expect((await post(cookie(true,"super_admin"))).status).toBe(401);
  const response=await post(cookie(true,"owner"));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({oneAuthorizedPayrollApproval:true,oneSuperAdminApproval:false,approvedActorRole:"owner",accountingPosted:false,paid:false});
  expect(JSON.parse(state.notes!.split("[PAYROLL_SUPER_ADMIN_APPROVAL_V1] ")[1]!)).toMatchObject({actorRole:"owner",actorId:"fixture-admin"});
  expect((await post(cookie(true,"owner"))).status).toBe(409);
 });
});
