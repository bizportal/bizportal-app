import {beforeEach,describe,expect,it,vi} from "vitest";

const base=()=>({
 APP_ENV:"production",
 PAYROLL_PROD_DRAFT_PREFLIGHT_ENABLED:"true",
 PAYROLL_DRAFT_GCP_SECRET_NAME_PROD:"bizportal-payroll-draft-prod",
 PAYROLL_DRAFT_GCP_PROJECT_ID_PROD:"secret-504012",
 PAYROLL_DRAFT_DATABASE_URL_PROD:undefined,
 PAYROLL_PROD_HTTP_ENABLED:"false",
 PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED:"false",
 PAYROLL_PROD_DRAFT_ENABLED:"false",
 PAYROLL_PROD_SETUP_APPLY_ENABLED:"false",
 PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED:"false",
 PAYROLL_PROD_ATOMIC_POSTING_ENABLED:"false",
 PAYROLL_PROD_APPROVAL_ENABLED:"false",
 PAYROLL_PROD_SUPER_ADMIN_APPROVAL_ENABLED:"false",
 PAYROLL_PROD_PAYMENT_ENABLED:"false",
});
beforeEach(()=>vi.resetModules());

describe("Owner-visible sanitised PROD Draft startup preflight status",()=>{
 it("reports ready-to-check but not PASS before any startup probe",async()=>{
  const mod=await import("./payroll-prod-draft-preflight-status");
  expect(mod.prodDraftPreflightGateClear(base())).toBe(true);
  expect(mod.getProdDraftPreflightStatus(base())).toEqual({state:"not_run"});
 });
 it("does not advertise any probe when explicit opt-in is absent",async()=>{
  const mod=await import("./payroll-prod-draft-preflight-status");
  const env={...base(),PAYROLL_PROD_DRAFT_PREFLIGHT_ENABLED:undefined};
  expect(mod.prodDraftPreflightGateClear(env)).toBe(false);
  expect(mod.getProdDraftPreflightStatus(env)).toEqual({state:"off",reasonCode:"FLAG_OFF"});
 });
 it.each(["PAYROLL_PROD_HTTP_ENABLED","PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED",
  "PAYROLL_PROD_DRAFT_ENABLED","PAYROLL_PROD_SETUP_APPLY_ENABLED",
  "PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED","PAYROLL_PROD_ATOMIC_POSTING_ENABLED",
  "PAYROLL_PROD_APPROVAL_ENABLED","PAYROLL_PROD_SUPER_ADMIN_APPROVAL_ENABLED",
  "PAYROLL_PROD_PAYMENT_ENABLED"])("identifies active writer gate %s without exposing any value",async(flag)=>{
  const mod=await import("./payroll-prod-draft-preflight-status");
  const env={...base(),[flag]:"true"};
  expect(mod.prodDraftPreflightGateClear(env)).toBe(false);
  expect(mod.getProdDraftPreflightStatus(env)).toEqual({
   state:"blocked",reasonCode:"WRITER_GATES_ACTIVE",blockedFlags:[flag],
  });
 });
 it("reports all concurrent writer blockers without consulting any credential",async()=>{
  const mod=await import("./payroll-prod-draft-preflight-status");
  const env={...base(),PAYROLL_PROD_HTTP_ENABLED:"true",PAYROLL_PROD_DRAFT_ENABLED:"true"};
  expect(mod.getProdDraftPreflightStatus(env)).toMatchObject({
   state:"blocked",reasonCode:"WRITER_GATES_ACTIVE",
   blockedFlags:["PAYROLL_PROD_HTTP_ENABLED","PAYROLL_PROD_DRAFT_ENABLED"],
  });
 });
 it.each([
  ["APP_ENV","development","WRONG_ENV"],
  ["PAYROLL_DRAFT_GCP_SECRET_NAME_PROD","different","SECRET_NAME_PIN_INVALID"],
  ["PAYROLL_DRAFT_GCP_PROJECT_ID_PROD","different","SECRET_PROJECT_PIN_INVALID"],
  ["PAYROLL_DRAFT_DATABASE_URL_PROD","","DIRECT_URL_FORBIDDEN"],
 ] as const)("reports static reason for invalid configuration %s",async(key,value,reasonCode)=>{
  const mod=await import("./payroll-prod-draft-preflight-status");
  const env={...base(),[key]:value};
  expect(mod.getProdDraftPreflightStatus(env)).toMatchObject({
   state:key==="APP_ENV"?"off":"blocked",reasonCode,
  });
 });
 it("records one successful probe but masks it when a gate subsequently turns on",async()=>{
  const mod=await import("./payroll-prod-draft-preflight-status");
  mod.recordProdDraftPreflightStarted();
  expect(mod.getProdDraftPreflightStatus(base())).toMatchObject({state:"running"});
  mod.recordProdDraftPreflightPassed();
  expect(mod.getProdDraftPreflightStatus(base())).toMatchObject({state:"passed"});
  expect(mod.getProdDraftPreflightStatus({...base(),PAYROLL_PROD_DRAFT_ENABLED:"true"}))
   .toMatchObject({state:"blocked",reasonCode:"WRITER_GATES_ACTIVE"});
 });
 it("reports only bounded stage/reason for startup failure",async()=>{
  const mod=await import("./payroll-prod-draft-preflight-status");
  mod.recordProdDraftPreflightFailed("db_catalog","auth_failed");
  const result=mod.getProdDraftPreflightStatus(base());
  expect(result).toMatchObject({state:"failed",stage:"db_catalog",reason:"auth_failed"});
  expect(JSON.stringify(result)).not.toMatch(/postgresql:|password=|private_key|secret_payload/i);
 });
});
