import {afterAll,afterEach,beforeAll,beforeEach,describe,expect,it,vi} from "vitest";
import express,{type Request} from "express";
import {once} from "node:events";
import {createServer,type Server} from "node:http";
const state=vi.hoisted(()=>({signed:false,role:"super_admin",read:0,write:0}));
vi.mock("./dev-auth",()=>({
  isDevelopmentEnvironment:()=>process.env.APP_ENV==="development",
  isSignedOtpDevEnabled:()=>false,
  getProductionSession:()=>state.signed?{id:"fixture",email:"fixture@example.invalid",issuedAt:1,expiresAt:Date.now()+60000}:null,
  getProductionUser:async()=>({id:"fixture",email:"fixture@example.invalid",role:state.role,companyId:1}),
  getDevSession:()=>({id:"legacy",email:"legacy@example.invalid",role:state.role,companyId:1}),
}));
vi.mock("@workspace/db",()=>({pool:{query:async()=>{throw Error("SHARED_POOL_FORBIDDEN");},connect:async()=>{throw Error("SHARED_POOL_FORBIDDEN");}},createDedicatedPayrollPool:()=>{throw Error("UNEXPECTED_POOL");}}));
vi.mock("./payroll-db",()=>({
  payrollDedicatedEnabled:()=>true,
  getPayrollPool:()=>{throw Error("UNEXPECTED_POOL");},
  setPayrollCompanyScope:async()=>{},
  payrollScopedQuery:async(_company:number,sql:string)=>{
    state.read++;
    const result=(rows:unknown[])=>({rows,rowCount:rows.length});
    if(sql.includes("FROM public.payroll_runs"))return result([{status:"draft",posting_status:"pending",approved_at:null,accounting_entry_id:null,payment_entry_id:null,notes:null}]);
    if(sql.includes("count(*)::integer AS total FROM public.employees"))return result([{total:1}]);
    if(sql.includes("FROM public.payroll_items pi"))return result([]);
    if(sql.includes("count(*)::integer AS total FROM public.payroll_items"))return result([{total:0}]);
    if(sql.includes("FROM public.payroll_kasbon_auto_reservations"))return result([]);
    throw Error("UNEXPECTED_SQL");
  },
}));
vi.mock("./payroll-dev-approval-db",()=>({
  devApprovalDedicatedEnabled:()=>false,getDevApprovalPool:()=>{state.write++;throw Error("WRITER_FORBIDDEN");},
  setDevApprovalCompanyScope:async()=>{},
}));
describe("canonical Payroll DEV approval mount — signed session boundary",()=>{
  let server:Server,base:string;
  const get=()=>fetch(base+"/api/payroll/runs/8/super-admin-approval-preview?companyId=1");
  const post=()=>fetch(base+"/api/payroll/runs/8/super-admin-approve?companyId=1",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({confirm:true,expectedDigest:"a".repeat(64),note:"Synthetic review only"})});
  beforeAll(async()=>{
    const {default:router}=await import("./payroll");
    const app=express();app.use(express.json());
    app.use((req,_res,next)=>{req.log={error:vi.fn()} as unknown as Request["log"];next();});
    app.use("/api",router);
    server=createServer(app);server.listen(0,"127.0.0.1");await once(server,"listening");
    const a=server.address();if(!a||typeof a==="string")throw Error("NO_TEST_LISTENER");base="http://127.0.0.1:"+a.port;
  });
  beforeEach(()=>{state.signed=false;state.role="super_admin";state.read=0;state.write=0;
    vi.stubEnv("APP_ENV","development");vi.stubEnv("PAYROLL_DEV_SUPER_ADMIN_APPROVAL_ENABLED","");});
  afterEach(()=>vi.unstubAllEnvs());
  afterAll(async()=>{if(server)await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));});
  it("rejects a legacy DEV session even when it claims Super Admin",async()=>{
    expect((await get()).status).toBe(401);expect((await post()).status).toBe(401);
    expect(state.read+state.write).toBe(0);
  });
  it("requires signed Super Admin; Owner/Finance/Admin do not become a second approver",async()=>{
    state.signed=true;
    for(const role of ["owner","finance","admin"]){state.role=role;expect((await get()).status).toBe(403);expect((await post()).status).toBe(403);}
    expect(state.read+state.write).toBe(0);
  });
  it("exposes read-only blocked readiness but never substitutes the reader for the approver",async()=>{
    state.signed=true;
    const cap=await fetch(base+"/api/payroll/capabilities?companyId=1");
    expect(await cap.json()).toMatchObject({canReviewApproval:true,canApprove:false,canPay:false});
    const res=await get();expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({companyId:1,runId:8,canApprove:false,itemCount:0,
      blockedReasons:expect.arrayContaining(["ACTIVE_EMPLOYEE_COVERAGE_INCOMPLETE","SUPER_ADMIN_APPROVAL_DISABLED"]),readyForPayment:false,accountingPosted:false});
    vi.stubEnv("PAYROLL_DEV_SUPER_ADMIN_APPROVAL_ENABLED","true");
    expect((await post()).status).toBe(501);expect(state.write).toBe(0);
  });
  it("leaves canonical PROD approval routes unmounted regardless of flags",async()=>{
    state.signed=true;vi.stubEnv("APP_ENV","production");
    vi.stubEnv("PAYROLL_PROD_SUPER_ADMIN_APPROVAL_ENABLED","true");
    expect((await get()).status).toBe(404);expect((await post()).status).toBe(404);
    expect(state.read+state.write).toBe(0);
  });
});
