import express, { type Response } from "express";
import type { Server } from "node:http";
import { once } from "node:events";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { PROD_SETTLEMENT_NATIVE_PIN, PROD_SETTLEMENT_ORIGIN } from "./payroll-prod-settlement-config";

const state=vi.hoisted(()=>({
  query:vi.fn(), post:vi.fn(),
  binding:{pool:{connect:vi.fn()},writer:{transactionalAccrualVersion:"payroll-accrual-atomic-v1",postAccrualJournal:vi.fn()},allowedOrigin:"https://bizportal.cstlogistic.co.id"},
  ready:true, role:"super_admin", active:true, id:"fixture-admin", email:"admin@example.test",
  disableBeforeCommit:false,
}));
vi.mock("@workspace/db",()=>({pool:{query:state.query},getRuntimeDatabaseUrl:vi.fn()}));
vi.mock("./payroll-prod-settlement-bootstrap",()=>({
  getReadyProdPayrollSettlementRuntime:()=>state.ready?state.binding:null,
}));
vi.mock("./payroll-accounting-transaction",()=>({
  postReviewedPayrollAccrualTransaction:vi.fn(),
  postReviewedProdPayrollAccrualTransaction:state.post,
}));
vi.mock("./payroll-accounting-runtime-preflight",()=>({verifyPayrollSettlementRuntime:vi.fn()}));

import { setProductionSessionCookie, type ProductionSession } from "./dev-auth";
import { createProdPayrollAtomicAccountingRouter, prodPayrollAccountingReady } from "./payroll-prod-accounting-http";

const validBody={expectedDigest:"a".repeat(64),postingDate:"2026-11-30"};
let server:Server|undefined;
let base="";
function cookie(otp=true,overrides:Partial<ProductionSession>={}){
  let header="";
  const now=Date.now();
  setProductionSessionCookie({append:(_name:string,value:string)=>{header=value;}} as unknown as Response,{
    id:"fixture-admin",email:"admin@example.test",issuedAt:now-1000,expiresAt:now+60_000,
    ...(otp?{authMethod:"payroll_email_otp" as const}:{}),...overrides,
  });
  return header.split(";")[0]!;
}
async function start(){
  const app=express();
  app.use(express.json({limit:"8kb"}));
  app.use("/api",createProdPayrollAtomicAccountingRouter());
  server=app.listen(0,"127.0.0.1");
  await once(server,"listening");
  const addr=server.address();
  if(!addr||typeof addr==="string")throw Error("HTTP_NOT_READY");
  base="http://127.0.0.1:"+addr.port+"/api/payroll/runs/32/post-accounting?companyId=1";
}
async function post(opts:{cookie?:string;url?:string;headers?:Record<string,string>;body?:unknown}={}){
  return fetch(opts.url??base,{method:"POST",headers:{"content-type":"application/json",origin:PROD_SETTLEMENT_ORIGIN,
    ...(opts.cookie!==undefined?{cookie:opts.cookie}:{}),...opts.headers},body:JSON.stringify(opts.body===undefined?validBody:opts.body)});
}
beforeEach(()=>{
  for(const [k,v] of Object.entries({
    APP_ENV:"production",NODE_ENV:"test",BIZPORTAL_SESSION_SECRET:"synthetic-otp-hmac-test-secret-000000000000",
    PAYROLL_PROD_HTTP_ENABLED:"true",PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED:"true",
    BIZPORTAL_SIGNED_OTP_ACCOUNT_ID_PROD:"fixture-admin",BIZPORTAL_SIGNED_OTP_ACCOUNT_EMAIL_PROD:"admin@example.test",
    PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED:"true",PAYROLL_PROD_ATOMIC_POSTING_ENABLED:"true",
    PAYROLL_SETTLEMENT_GCP_SECRET_NAME_PROD:"bizportal-payroll-settlement-prod",
    PAYROLL_PROD_ATOMIC_ALLOWED_ORIGIN:PROD_SETTLEMENT_ORIGIN,
    PAYROLL_PROD_ATOMIC_NATIVE_ARTIFACT_PATH:"/private/native-accrual.mjs",
    PAYROLL_PROD_ATOMIC_NATIVE_SHA256:PROD_SETTLEMENT_NATIVE_PIN,
    PAYROLL_DEV_ATOMIC_ROUTE_MOUNT_ENABLED:undefined,PAYROLL_DEV_ATOMIC_POSTING_ENABLED:undefined,
    PAYROLL_SETTLEMENT_DATABASE_URL_PROD:undefined,
  }))vi.stubEnv(k,v);
  state.ready=true;state.role="super_admin";state.active=true;state.id="fixture-admin";state.email="admin@example.test";state.disableBeforeCommit=false;
  state.query.mockReset().mockImplementation(async()=>({rows:[{user_data:{
    id:state.id,email:state.email,role:state.role,status:"active",is_active:state.active,company_id:1,
  }}]}));
  state.post.mockReset().mockImplementation(async(_pool,_writer,_req,assertGate:()=>void)=>{
    assertGate();
    if(state.disableBeforeCommit)process.env.PAYROLL_PROD_HTTP_ENABLED="false";
    assertGate();
    return {entryId:801,reused:false,salaryPaid:false};
  });
});
afterEach(async()=>{
  if(server){server.closeAllConnections();await new Promise<void>(r=>server!.close(()=>r()));server=undefined;}
  vi.unstubAllEnvs();
});

describe("PROD payroll HTTP with real signed session verification (writer boundary simulated)",()=>{
  it.each(["development",""] as const)("does not mount in APP_ENV=%s",async env=>{
    vi.stubEnv("APP_ENV",env);await start();expect((await post()).status).toBe(404);expect(state.post).not.toHaveBeenCalled();
  });
  it.each(["PAYROLL_PROD_HTTP_ENABLED","PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED"] as const)("default-off %s",async flag=>{
    vi.stubEnv(flag,undefined);await start();expect((await post()).status).toBe(404);
    expect(prodPayrollAccountingReady()).toBe(false);expect(state.post).not.toHaveBeenCalled();
  });
  it("rejects missing, ordinary password-style, tampered and expired cookies",async()=>{
    await start();
    const signed=cookie();
    for(const value of ["",cookie(false),signed.slice(0,-1)+(signed.endsWith("A")?"B":"A"),cookie(true,{expiresAt:Date.now()-1})]){
      expect((await post({cookie:value})).status).toBe(401);
    }
    expect(state.query).not.toHaveBeenCalled();expect(state.post).not.toHaveBeenCalled();
  });
  it.each(["finance","owner","admin"])("revalidates actual active role %s",async role=>{
    await start();state.role=role;expect((await post({cookie:cookie()})).status).toBe(403);
    expect(state.post).not.toHaveBeenCalled();
  });
  it("rejects deactivated or changed account ID even if email matches",async()=>{
    await start();state.active=false;expect((await post({cookie:cookie()})).status).toBe(403);
    state.active=true;state.id="replacement-admin";expect((await post({cookie:cookie()})).status).toBe(403);
    expect(state.post).not.toHaveBeenCalled();
  });
  it("pins company 1, requires exact scope and same origin",async()=>{
    await start();const c=cookie();
    expect((await post({cookie:c,url:base.replace("companyId=1","companyId=2")})).status).toBe(403);
    expect((await post({cookie:c,url:base+"&companyId=1"})).status).toBe(400);
    expect((await post({cookie:c,url:base+"&unknown=1"})).status).toBe(400);
    expect((await post({cookie:c,headers:{origin:"https://attacker.example.test"}})).status).toBe(403);
    expect((await post({cookie:c,headers:{"sec-fetch-site":"cross-site"}})).status).toBe(403);
    expect(state.post).not.toHaveBeenCalled();
  });
  it.each([{...validBody,actor:"forged"},{...validBody,amount:1},{...validBody,postingDate:"2026-02-30"},{...validBody,expectedDigest:"invalid"},null,[]])("rejects malformed or injected financial inputs %#",async body=>{
    await start();expect((await post({cookie:cookie(),body})).status).toBe(400);expect(state.post).not.toHaveBeenCalled();
  });
  it("requires the preflighted binding, no request-time fallback",async()=>{
    await start();state.ready=false;expect(prodPayrollAccountingReady()).toBe(false);
    expect((await post({cookie:cookie()})).status).toBe(503);expect(state.post).not.toHaveBeenCalled();
  });
  it("passes only the verified actor, scoped IDs and exact digest to the existing atomic writer",async()=>{
    await start();const res=await post({cookie:cookie()});
    expect(res.status).toBe(200);expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ok:true,companyId:1,runId:32,entryId:801,reused:false,accountingPosted:true,salaryPaid:false});
    expect(state.query).toHaveBeenCalledWith(expect.stringContaining("where u.id = $1"),["fixture-admin","admin@example.test"]);
    expect(state.post).toHaveBeenCalledWith(state.binding.pool,state.binding.writer,{
      companyId:1,runId:32,...validBody,actor:{id:"fixture-admin",email:"admin@example.test",role:"super_admin"},
    },expect.any(Function));
  });
  it("accepts only the exact role-bound Owner OTP session and forwards Owner to the atomic writer",async()=>{
    vi.stubEnv("BIZPORTAL_SIGNED_OTP_ACCOUNT_ROLE_PROD","owner");
    state.role="owner";
    await start();
    // An unbound signed cookie and a cookie carrying the old Super Admin role
    // cannot be reused after the account's role pin changes.
    expect((await post({cookie:cookie(true)})).status).toBe(401);
    expect((await post({cookie:cookie(true,{payrollAuthRole:"super_admin"})})).status).toBe(401);
    const ownerCookie=cookie(true,{payrollAuthRole:"owner"});
    const response=await post({cookie:ownerCookie});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ok:true,companyId:1,runId:32,entryId:801,reused:false,accountingPosted:true,salaryPaid:false});
    expect(state.query).toHaveBeenCalledWith(expect.stringContaining("where u.id = $1"),["fixture-admin","admin@example.test"]);
    expect(state.post).toHaveBeenCalledWith(state.binding.pool,state.binding.writer,{
      companyId:1,runId:32,...validBody,actor:{id:"fixture-admin",email:"admin@example.test",role:"owner"},
    },expect.any(Function));
    const gate=state.post.mock.calls[0][3] as ()=>void;
    expect(()=>gate()).not.toThrow();
    expect(state.role).toBe("owner");
  });
  it("checks release switch again before commit and never returns success on gate change",async()=>{
    await start();state.disableBeforeCommit=true;
    const res=await post({cookie:cookie()});expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({code:"PAYROLL_POSTING_UNAVAILABLE"});
  });
});
