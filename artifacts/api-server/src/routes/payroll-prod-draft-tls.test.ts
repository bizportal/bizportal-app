import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {createProdPayrollDraftPool,createProdPayrollDraftPreflightPool} from "@workspace/db";
import type {PoolConfig} from "pg";
const project="nzdweipzckfszczzqtuw",role="bizportal_payroll_prod_login";
const host="db."+project+".supabase.co",pooler="aws-0-ap-southeast-2.pooler.supabase.com";
const direct="postgresql://"+role+":fixture@"+host+":5432/postgres?sslmode=verify-full";
const pooled="postgresql://"+role+"."+project+":fixture@"+pooler+":5432/postgres?sslmode=verify-full";
type Tls={ca?:string;rejectUnauthorized?:boolean;servername?:string};
type Internals={options:PoolConfig;Client:new(config:PoolConfig)=>{connectionParameters:{host:string;user:string;ssl:Tls|boolean}}};
beforeEach(()=>{
 for(const [k,v] of Object.entries({
  APP_ENV:"production",PAYROLL_PROD_HTTP_ENABLED:"true",PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED:"true",
  PAYROLL_PROD_DRAFT_ENABLED:"true",PAYROLL_DRAFT_GCP_SECRET_NAME_PROD:"bizportal-payroll-draft-prod",
  PAYROLL_DRAFT_DATABASE_URL_PROD:undefined,
 }))vi.stubEnv(k,v);
});
afterEach(()=>vi.unstubAllEnvs());
describe("existing production draft login strict TLS, without connecting",()=>{
 it.each([[direct,host,role],[pooled,pooler,role+"."+project]])("uses verified TLS with the actual pg driver",async(raw,target,login)=>{
  const p=createProdPayrollDraftPool(raw);
  try{
   const internal=p as unknown as Internals,cfg=new internal.Client(internal.options).connectionParameters;
   expect(cfg.host).toBe(target);expect(cfg.user).toBe(login);
   expect(cfg.ssl).toMatchObject({rejectUnauthorized:true,servername:target});
   expect((cfg.ssl as Tls).ca).toContain("BEGIN CERTIFICATE");
   expect(new URL(internal.options.connectionString!).search).toBe("");
   expect(p.totalCount).toBe(0);
  }finally{await p.end();}
 });
 it.each([undefined,{},direct.replace(role,"postgres"),direct.replace(role,"bizportal_payroll_approver_prod"),
  direct.replace(role,"bizportal_payroll_settlement_prod"),direct.replace(project,"xssrfshdrtdfupgqwfdw"),
  pooled.replace(":5432",":6543"),pooled.replace("."+project+":",":"),direct.replace("verify-full","require"),
  direct+"&sslrootcert=fixture",direct+"&host=example.test",direct+"#fragment",
 ])("rejects invalid draft DSN %#",raw=>{
  expect(()=>createProdPayrollDraftPool(raw)).toThrow(/^PAYROLL_PROD_DRAFT_TLS_REJECTED$/);
 });
 it.each([["APP_ENV","development"],["PAYROLL_PROD_HTTP_ENABLED","false"],["PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED","false"],
  ["PAYROLL_PROD_DRAFT_ENABLED","false"],["PAYROLL_DRAFT_GCP_SECRET_NAME_PROD","different-secret"],
  ["PAYROLL_DRAFT_DATABASE_URL_PROD",""],
 ])("rejects inappropriate environment %s",(k,v)=>{
  vi.stubEnv(k,v);expect(()=>createProdPayrollDraftPool(direct)).toThrow(/^PAYROLL_PROD_DRAFT_TLS_REJECTED$/);
 });
});


describe("default-OFF production Draft preflight never opens writers",()=>{
 const off=()=>{for(const key of [
  "PAYROLL_PROD_HTTP_ENABLED","PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED",
  "PAYROLL_PROD_DRAFT_ENABLED","PAYROLL_PROD_SETUP_APPLY_ENABLED",
  "PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED","PAYROLL_PROD_ATOMIC_POSTING_ENABLED",
  "PAYROLL_PROD_APPROVAL_ENABLED","PAYROLL_PROD_SUPER_ADMIN_APPROVAL_ENABLED","PAYROLL_PROD_PAYMENT_ENABLED",
 ])vi.stubEnv(key,"false");
 vi.stubEnv("PAYROLL_DRAFT_GCP_PROJECT_ID_PROD","secret-504012");
 vi.stubEnv("PAYROLL_PROD_DRAFT_PREFLIGHT_ENABLED","true");};
 it.each([[direct,host,role],[pooled,pooler,role+"."+project]])("pins TLS and restricted role for preflight %#",async(raw,target,login)=>{
  off();const p=createProdPayrollDraftPreflightPool(raw);
  try{
   const internal=p as unknown as Internals,cfg=new internal.Client(internal.options).connectionParameters;
   expect(cfg.host).toBe(target);expect(cfg.user).toBe(login);
   expect(cfg.ssl).toMatchObject({rejectUnauthorized:true,servername:target});
   expect((cfg.ssl as Tls).ca).toContain("BEGIN CERTIFICATE");
   expect(p.totalCount).toBe(0);expect(internal.options.max).toBe(1);
  }finally{await p.end();}
 });
 it("is disabled by default",()=>{
  off();vi.stubEnv("PAYROLL_PROD_DRAFT_PREFLIGHT_ENABLED",undefined);
  expect(()=>createProdPayrollDraftPreflightPool(direct)).toThrow("PAYROLL_PROD_DRAFT_TLS_REJECTED");
 });
 it.each(["PAYROLL_PROD_HTTP_ENABLED","PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED",
  "PAYROLL_PROD_DRAFT_ENABLED","PAYROLL_PROD_SETUP_APPLY_ENABLED",
  "PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED","PAYROLL_PROD_ATOMIC_POSTING_ENABLED",
  "PAYROLL_PROD_APPROVAL_ENABLED","PAYROLL_PROD_SUPER_ADMIN_APPROVAL_ENABLED","PAYROLL_PROD_PAYMENT_ENABLED"])
  ("rejects simultaneously enabled writer flag %s",flag=>{
   off();vi.stubEnv(flag,"true");
   expect(()=>createProdPayrollDraftPreflightPool(direct)).toThrow("PAYROLL_PROD_DRAFT_TLS_REJECTED");
  });
 it.each([["PAYROLL_DRAFT_GCP_PROJECT_ID_PROD","other-project"],
  ["PAYROLL_DRAFT_GCP_SECRET_NAME_PROD","other-secret"],
  ["PAYROLL_DRAFT_DATABASE_URL_PROD",""],
  ["APP_ENV","development"]])("rejects invalid pin %s",(flag,value)=>{
   off();vi.stubEnv(flag,value);
   expect(()=>createProdPayrollDraftPreflightPool(direct)).toThrow("PAYROLL_PROD_DRAFT_TLS_REJECTED");
  });
 it.each([direct.replace(role,"postgres"),direct.replace(project,"xssrfshdrtdfupgqwfdw"),
  direct.replace("verify-full","require"),pooled.replace(":5432",":6543")])
  ("rejects unsafe DSN for preflight %#",raw=>{
   off();expect(()=>createProdPayrollDraftPreflightPool(raw)).toThrow("PAYROLL_PROD_DRAFT_TLS_REJECTED");
  });
});
