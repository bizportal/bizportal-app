import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROD_SETTLEMENT_NATIVE_PIN } from "./payroll-prod-settlement-config";

const state=vi.hoisted(()=>({
 events:[] as string[],signed:true,secret:"",failArtifact:false,failSecret:false,
 failPool:false,failPreflight:false,wait:null as Promise<void>|null,
}));
const mocks=vi.hoisted(()=>({
 pool:{connect:vi.fn(),end:vi.fn(async()=>{})},
 writer:{transactionalAccrualVersion:"payroll-accrual-atomic-v1",postAccrualJournal:vi.fn()},
}));
vi.mock("@workspace/db",()=>({
 readSecret:async(name:string)=>{
  state.events.push("secret:"+name);if(state.wait)await state.wait;
  if(state.failSecret)throw Error("synthetic-secret-private-detail");
  return state.secret;
 },
 createProdPayrollSettlementPool:(url:unknown)=>{
  state.events.push("pool");expect(url).toBe(state.secret);
  if(state.failPool)throw Error("synthetic-pool-private-detail");
  return mocks.pool;
 },
}));
vi.mock("./dev-auth",()=>({isProductionSessionSigningReady:()=>state.signed}));
vi.mock("./payroll-accounting-native-runtime",()=>({loadProdPayrollNativeArtifact:async()=>{
 state.events.push("artifact");if(state.failArtifact)throw Error("synthetic-artifact-private-detail");
 return mocks.writer;
}}));
vi.mock("./payroll-accounting-runtime-preflight",()=>({verifyProdPayrollSettlementRuntime:async(pool:unknown)=>{
 state.events.push("preflight");expect(pool).toBe(mocks.pool);
 if(state.failPreflight)throw Error("synthetic-role-private-detail");
}}));
const valid="postgresql://bizportal_payroll_settlement_prod:fixture-secret@db.nzdweipzckfszczzqtuw.supabase.co:5432/postgres?sslmode=verify-full";
const run=async()=>(await import("./payroll-prod-settlement-bootstrap")).prepareProdPayrollSettlementRuntime();
beforeEach(()=>{
 vi.resetModules();vi.clearAllMocks();
 state.events.length=0;state.signed=true;state.secret=valid;
 state.failArtifact=false;state.failSecret=false;state.failPool=false;state.failPreflight=false;state.wait=null;
 for(const [k,v] of Object.entries({
  APP_ENV:"production",
  PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED:"true",
  PAYROLL_PROD_ATOMIC_POSTING_ENABLED:"true",
  PAYROLL_SETTLEMENT_GCP_SECRET_NAME_PROD:"bizportal-payroll-settlement-prod",
  PAYROLL_PROD_ATOMIC_ALLOWED_ORIGIN:"https://bizportal.cstlogistic.co.id",
  PAYROLL_PROD_ATOMIC_NATIVE_ARTIFACT_PATH:"/release/native-accrual.mjs",
  PAYROLL_PROD_ATOMIC_NATIVE_SHA256:PROD_SETTLEMENT_NATIVE_PIN,
  PAYROLL_DEV_ATOMIC_ROUTE_MOUNT_ENABLED:undefined,
  PAYROLL_DEV_ATOMIC_POSTING_ENABLED:undefined,
  PAYROLL_SETTLEMENT_DATABASE_URL_PROD:undefined,
 }))vi.stubEnv(k,v);
});
afterEach(()=>vi.unstubAllEnvs());
describe("production settlement custody assembly (external boundaries mocked)",()=>{
 it("verifies artifact before secret, then pool and structural preflight",async()=>{
  const result=await run();
  expect(state.events).toEqual(["artifact","secret:bizportal-payroll-settlement-prod","pool","preflight"]);
  expect(result).toEqual({pool:mocks.pool,writer:mocks.writer,allowedOrigin:"https://bizportal.cstlogistic.co.id"});
  expect(Object.isFrozen(result)).toBe(true);
  expect(await run()).toBe(result);
  expect(state.events).toHaveLength(4);
  expect(mocks.writer.postAccrualJournal).not.toHaveBeenCalled();
 });
 it("remains off by default",async()=>{
  vi.stubEnv("PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED",undefined);
  vi.stubEnv("PAYROLL_PROD_ATOMIC_POSTING_ENABLED",undefined);
  expect(await run()).toBeNull();expect(state.events).toEqual([]);
 });
 it.each([
  ["APP_ENV","development"],["PAYROLL_PROD_ATOMIC_POSTING_ENABLED","false"],
  ["PAYROLL_SETTLEMENT_GCP_SECRET_NAME_PROD","bizportal-payroll-settlement-dev"],
  ["PAYROLL_PROD_ATOMIC_NATIVE_SHA256","0".repeat(64)],
  ["PAYROLL_DEV_ATOMIC_POSTING_ENABLED","true"],["PAYROLL_SETTLEMENT_DATABASE_URL_PROD",valid],
 ])("rejects invalid config before reading secret %s",async(k,v)=>{
  vi.stubEnv(k,v);
  await expect(run()).rejects.toMatchObject({message:"PAYROLL_PROD_SETTLEMENT_BOOTSTRAP_UNAVAILABLE",stage:"configuration"});
  expect(state.events).toEqual([]);
 });
 it("requires existing signed-session readiness",async()=>{
  state.signed=false;
  await expect(run()).rejects.toMatchObject({stage:"signed_session"});
  expect(state.events).toEqual([]);
 });
 it.each([
  ["failArtifact","artifact"],["failSecret","gcp_secret_read"],["failPool","pool_config"],["failPreflight","db_catalog"],
 ] as const)("fails closed and redacts %s",async(fault,stage)=>{
  state[fault]=true;
  await expect(run()).rejects.toMatchObject({message:"PAYROLL_PROD_SETTLEMENT_BOOTSTRAP_UNAVAILABLE",stage});
  expect(mocks.writer.postAccrualJournal).not.toHaveBeenCalled();
  expect(mocks.pool.end).toHaveBeenCalledTimes(fault==="failPreflight"?1:0);
  if(fault==="failArtifact")expect(state.events).toEqual(["artifact"]);
  state[fault]=false;
  expect(await run()).toBeTruthy();
 });
 it.each([valid.replace("nzdweipzckfszczzqtuw","xssrfshdrtdfupgqwfdw"),
  valid.replace("verify-full","disable"),valid.replace("bizportal_payroll_settlement_prod","postgres"),"not-a-dsn"])
 ("rejects wrong secret payload without constructing pool %#",async(secret)=>{
  state.secret=secret;
  await expect(run()).rejects.toMatchObject({stage:"secret_dsn"});
  expect(state.events).toEqual(["artifact","secret:bizportal-payroll-settlement-prod"]);
 });
 it("coalesces concurrent identical bootstraps",async()=>{
  let resolve!:()=>void;state.wait=new Promise<void>(r=>{resolve=r;});
  const a=run(),b=run();
  await vi.waitFor(()=>expect(state.events).toContain("secret:bizportal-payroll-settlement-prod"));
  resolve();const [x,y]=await Promise.all([a,b]);
  expect(x).toBe(y);expect(state.events).toHaveLength(4);
 });
 it("never constructs pool when gate is removed during secret read",async()=>{
  let resolve!:()=>void;state.wait=new Promise<void>(r=>{resolve=r;});
  const task=run(),rejected=expect(task).rejects.toMatchObject({message:"PAYROLL_PROD_SETTLEMENT_BOOTSTRAP_UNAVAILABLE"});
  await vi.waitFor(()=>expect(state.events).toContain("secret:bizportal-payroll-settlement-prod"));
  vi.stubEnv("PAYROLL_PROD_ATOMIC_POSTING_ENABLED","false");resolve();await rejected;
  expect(state.events).not.toContain("pool");
 });
 it("rejects configuration replacement after installing binding",async()=>{
  await run();
  vi.stubEnv("PAYROLL_PROD_ATOMIC_NATIVE_ARTIFACT_PATH","/another/native-accrual.mjs");
  await expect(run()).rejects.toMatchObject({stage:"configuration_changed"});
  expect(state.events).toHaveLength(4);
 });
});
