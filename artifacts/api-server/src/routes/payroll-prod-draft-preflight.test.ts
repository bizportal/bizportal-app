import {beforeEach,afterEach,describe,expect,it,vi} from "vitest";

const state=vi.hoisted(()=>({secretReads:0,secretProject:"",connects:0,ends:0,releases:0,
 queries:[] as string[],login:"bizportal_payroll_prod_login",excessive:false,secretFails:false}));
const rows=(values:unknown[]=[])=>({rows:values,rowCount:values.length});
const client={
 async query(sql:string){
  state.queries.push(sql);
  if(sql.startsWith("BEGIN")||sql==="ROLLBACK"||sql==="SET LOCAL ROLE bizportal_payroll_prod"||
   sql.includes("set_config"))return rows();
  if(sql.includes("AS memberships"))
   return rows([{actor:state.login,login:state.login,roles:2,memberships:1,set_only:true}]);
  if(sql.includes("AS company"))
   return rows([{actor:"bizportal_payroll_prod",login:state.login,company:"1"}]);
  if(sql.includes("AS rls_tables"))
   return rows([{rls_tables:8,readable_tables:6,insert_tables:3,
    employee_columns:6,advance_columns:18,excessive:state.excessive,schema_create:false}]);
  throw Error("UNEXPECTED_PREFLIGHT_QUERY");
 },
 release:()=>{state.releases++;},
};
vi.mock("@workspace/db",()=>({
 readSecret:async(name:string,options:{projectId?:string})=>{
  expect(name).toBe("bizportal-payroll-draft-prod");
  state.secretProject=options.projectId??"";state.secretReads++;
  if(state.secretFails)throw Error("fixture secret access denied, never reveal");
  return "fixture-secret-not-real";
 },
 createProdPayrollDraftPreflightPool:()=>({
  connect:async()=>{state.connects++;return client;},
  end:async()=>{state.ends++;},
 }),
 createProdPayrollDraftPool:()=>{throw Error("WRITER_POOL_MUST_NOT_BE_CREATED");},
}));
beforeEach(()=>{
 vi.resetModules();vi.unstubAllEnvs();
 Object.assign(state,{secretReads:0,secretProject:"",connects:0,ends:0,releases:0,
  login:"bizportal_payroll_prod_login",excessive:false,secretFails:false});
 state.queries.length=0;
 for(const [k,v] of Object.entries({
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
 }))vi.stubEnv(k,v);
});
afterEach(()=>vi.unstubAllEnvs());
describe("PROD Draft one-shot read-only preflight never opens a payroll writer",()=>{
 it("proves restricted role and RLS with a true READ ONLY transaction and ROLLBACK",async()=>{
  const runtime=await import("./payroll-prod-draft-runtime");
  expect(runtime.prodPayrollDraftConfigured()).toBe(false);
  expect(runtime.prodPayrollDraftPreflightConfigured()).toBe(true);
  expect(await runtime.probeProdPayrollDraftReadiness()).toBe(true);
  expect(state.secretReads).toBe(1);expect(state.secretProject).toBe("secret-504012");
  expect(state.connects).toBe(1);expect(state.ends).toBe(1);expect(state.releases).toBe(1);
  expect(state.queries.filter(x=>x.startsWith("BEGIN"))).toEqual([
   "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"]);
  expect(state.queries).toContain("SET LOCAL ROLE bizportal_payroll_prod");
  expect(state.queries).toContain("ROLLBACK");
  expect(state.queries).not.toContain("COMMIT");
  expect(state.queries.filter(x=>/^\s*(INSERT|UPDATE|DELETE|GRANT|ALTER|CREATE)\b/i.test(x))).toEqual([]);
  expect(runtime.getReadyProdPayrollDraftRuntime()).toBeNull();
 });
 it("does not read secrets or connect with flag OFF",async()=>{
  vi.stubEnv("PAYROLL_PROD_DRAFT_PREFLIGHT_ENABLED","false");
  const runtime=await import("./payroll-prod-draft-runtime");
  expect(await runtime.probeProdPayrollDraftReadiness()).toBe(false);
  expect(state.secretReads).toBe(0);expect(state.connects).toBe(0);
 });
 it.each(["PAYROLL_PROD_HTTP_ENABLED","PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED",
  "PAYROLL_PROD_DRAFT_ENABLED","PAYROLL_PROD_SETUP_APPLY_ENABLED",
  "PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED","PAYROLL_PROD_ATOMIC_POSTING_ENABLED",
  "PAYROLL_PROD_APPROVAL_ENABLED","PAYROLL_PROD_SUPER_ADMIN_APPROVAL_ENABLED","PAYROLL_PROD_PAYMENT_ENABLED"])
  ("refuses preflight while %s writer gate enabled",async(flag)=>{
   vi.stubEnv(flag,"true");
   const runtime=await import("./payroll-prod-draft-runtime");
   expect(await runtime.probeProdPayrollDraftReadiness()).toBe(false);
   expect(state.secretReads).toBe(0);expect(state.connects).toBe(0);
  });
 it("closes pool and emits only safe diagnostics when the DB role is incorrect",async()=>{
  state.login="postgres";
  const runtime=await import("./payroll-prod-draft-runtime");
  await expect(runtime.probeProdPayrollDraftReadiness()).rejects.toMatchObject({
   message:"PAYROLL_PROD_DRAFT_PREFLIGHT_UNAVAILABLE",stage:"db_catalog",reason:"unexpected",
  });
  expect(state.ends).toBe(1);expect(state.releases).toBe(1);
  expect(state.queries).toContain("ROLLBACK");expect(state.queries).not.toContain("COMMIT");
  expect(runtime.getReadyProdPayrollDraftRuntime()).toBeNull();
 });
 it("never opens a DB pool when the managed secret is unavailable",async()=>{
  state.secretFails=true;
  const runtime=await import("./payroll-prod-draft-runtime");
  await expect(runtime.probeProdPayrollDraftReadiness()).rejects.toMatchObject({
   message:"PAYROLL_PROD_DRAFT_PREFLIGHT_UNAVAILABLE",stage:"gcp_secret_read",reason:"unexpected",
  });
  expect(state.connects).toBe(0);expect(state.ends).toBe(0);
 });
 it("does not succeed if an environment gate changes during connection",async()=>{
  const runtime=await import("./payroll-prod-draft-runtime");
  const base=client.query.bind(client);
  // Use an earlier race proof by changing the gate during a real fixture query.
  const old=client.query;
  client.query=async(sql:string)=>{
   const result=await old(sql);
   if(sql.includes("AS rls_tables"))process.env.PAYROLL_PROD_DRAFT_PREFLIGHT_ENABLED="false";
   return result;
  };
  try{
   await expect(runtime.probeProdPayrollDraftReadiness()).rejects.toMatchObject({
    message:"PAYROLL_PROD_DRAFT_PREFLIGHT_UNAVAILABLE",
   });
   expect(state.queries).toContain("ROLLBACK");
   expect(state.queries).not.toContain("COMMIT");
   expect(state.ends).toBe(1);
  }finally{client.query=base;}
 });
});
