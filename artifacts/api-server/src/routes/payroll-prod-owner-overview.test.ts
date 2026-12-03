import {afterAll,afterEach,beforeAll,beforeEach,describe,expect,it,vi} from "vitest";
import express,{Router} from "express";
import {createServer,type Server} from "node:http";
import {once} from "node:events";
import {registerPayrollProdOwnerOverviewRoutes} from "./payroll-prod-owner-overview";

const state=vi.hoisted(()=>({
 role:"owner",actorCompany:1 as number|null,companyId:1,
 shared:true,dbFailure:false,badResponse:false,
 calls:[] as Array<{companyId:number;sql:string;args:unknown[]}>
}));
const fixture=()=>({
 employeeCount:14,configuredCount:14,deductionConfiguredCount:14,readyCount:14,
 baseReference:"70780000.00",allowanceReference:"0.00",grossReference:"70780000.00",
 configuredDeductionsReference:"0.00",
 kasbonSources:19,kasbonEmployees:9,positiveBalanceSources:12,
 positiveBalanceReference:"45700000.00",eligibleAutoDeductionSources:0,
 reviewRequiredSources:12,balanceInconsistencies:0
});
vi.mock("./payroll-prod-db",()=>({
 payrollProdSharedReadOnlyEnabled:()=>state.shared,
 payrollScopedQuery:async(companyId:number,sql:string,args:unknown[])=>{
  state.calls.push({companyId,sql,args});
  if(state.dbFailure)throw Error("postgresql://sensitive:password@hidden");
  return {rowCount:1,rows:[state.badResponse?{...fixture(),readyCount:16}:fixture()]};
 }
}));
describe("CST Owner production monthly salary and kasbon aggregate, read-only",()=>{
 let server:Server,root:string;
 beforeAll(async()=>{
  const router=Router();
  router.use((req,_res,next)=>{
   const scoped=req as typeof req&{
    payrollCompanyId?:number;payrollActor?:{role:string;companyId:number|null};
   };
   scoped.payrollCompanyId=state.companyId;
   scoped.payrollActor={role:state.role,companyId:state.actorCompany};
   next();
  });
  registerPayrollProdOwnerOverviewRoutes(router);
  const app=express();app.use("/api",router);
  server=createServer(app);server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const address=server.address();
  if(!address||typeof address==="string")throw Error("NO_TEST_LISTENER");
  root="http://127.0.0.1:"+address.port;
 });
 afterAll(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));});
 beforeEach(()=>{
  vi.stubEnv("APP_ENV","production");
  Object.assign(state,{role:"owner",actorCompany:1,companyId:1,shared:true,dbFailure:false,badResponse:false});
  state.calls.length=0;
 });
 afterEach(()=>vi.unstubAllEnvs());
 const get=(p="year=2026&month=11")=>fetch(root+"/api/payroll/owner-overview?companyId=1&"+p);
 it("reports source-based 14 employee and 19 kasbon aggregates without exposing credentials",async()=>{
  const r=await get();expect(r.status).toBe(200);
  const body=await r.json() as Record<string,any>;
  expect(body).toMatchObject({
   companyId:1,month:11,year:2026,employeeCount:14,configuredCount:14,readyCount:14,
   readOnly:true,salary:{grossReference:"70780000.00"},
   kasbon:{sourceCount:19,positiveBalanceReference:"45700000.00",
    eligibleAutoDeductionSources:0,reviewRequiredSources:12},
   canCreateDraft:false,canPay:false,canApprove:false,canPostJournal:false,
   automaticKasbonIncluded:false,actualPayrollCalculated:false
  });
  expect(r.headers.get("cache-control")).toBe("no-store");
  expect(JSON.stringify(body)).not.toMatch(/password|secret|employeeName|connectionString|private_key/i);
  expect(state.calls).toHaveLength(1);
  expect(state.calls[0]).toMatchObject({companyId:1,args:[1,"2026-11-30"]});
  expect(state.calls[0].sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|EXECUTE)\b/i);
 });
 it("uses December effective date without creating a run",async()=>{
  expect((await get("year=2026&month=12")).status).toBe(200);
  expect(state.calls[0]?.args).toEqual([1,"2026-12-31"]);
 });
 it("accepts signed Super Admin with a scoped CST company",async()=>{
  state.role="super_admin";state.actorCompany=null;
  expect((await get()).status).toBe(200);
 });
 it("rejects Staff, Finance and Admin before any database query",async()=>{
  for(const role of ["staff","finance","admin",""]){
   state.role=role;
   expect((await get()).status).toBe(403);
  }
  expect(state.calls).toHaveLength(0);
 });
 it("refuses a CST Owner with a different company identity",async()=>{
  state.actorCompany=2;
  expect((await get()).status).toBe(403);
  expect(state.calls).toHaveLength(0);
 });
 it("never exposes aggregate salaries for another company",async()=>{
  state.companyId=2;state.actorCompany=2;
  expect((await get()).status).toBe(403);
  expect(state.calls).toHaveLength(0);
 });
 it("is dormant when the existing shared read-only feature is OFF",async()=>{
  state.shared=false;expect((await get()).status).toBe(404);
  expect(state.calls).toHaveLength(0);
 });
 it("does not mount in DEV",async()=>{
  vi.stubEnv("APP_ENV","development");
  expect((await get()).status).toBe(404);
  expect(state.calls).toHaveLength(0);
 });
 it.each(["year=2026&month=13","year=2026&month=0","year=2100&month=11",
  "year=x&month=11","year=2026&month=11&sampleEmployeeIds=1"])(
  "rejects invalid month/year or expanded queries %s",async(param)=>{
   expect((await get(param)).status).toBe(400);
   expect(state.calls).toHaveLength(0);
  });
 it("returns a fixed diagnostic, never the raw DB error",async()=>{
  state.dbFailure=true;
  const r=await get();expect(r.status).toBe(503);
  const body=await r.text();
  expect(body).toContain("PAYROLL_OVERVIEW_READ_UNAVAILABLE");
  expect(body).not.toMatch(/password|postgresql|sensitive/i);
 });
 it("rejects impossible source counts, never invents ready employees",async()=>{
  state.badResponse=true;expect((await get()).status).toBe(503);
 });
 it("registers no POST/financial mutation routes",async()=>{
  const r=await fetch(root+"/api/payroll/owner-overview?companyId=1&year=2026&month=11",{method:"POST"});
  expect(r.status).toBe(404);
 });
});

[executed on device: srv1792369 (0891e23a-6a6b-4f8c-a16a-962e888e2014)]