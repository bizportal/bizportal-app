import {X509Certificate} from "node:crypto";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {createProdPayrollApprovalPool} from "@workspace/db";
import type {PoolConfig} from "pg";

const project="nzdweipzckfszczzqtuw";
const role="bizportal_payroll_approver_prod";
const host="db."+project+".supabase.co";
const pooler="aws-0-ap-southeast-2.pooler.supabase.com";
const direct="postgresql://"+role+":fixture%40only@"+host+":5432/postgres?sslmode=verify-full";
const pooled="postgresql://"+role+"."+project+":fixture@"+pooler+":5432/postgres?sslmode=verify-full";
type Tls={ca?:string;rejectUnauthorized?:boolean;servername?:string};
type Internals={options:PoolConfig;Client:new(config:PoolConfig)=>{connectionParameters:{host:string;user:string;ssl:Tls|boolean}}};
beforeEach(()=>{
 for(const [k,v] of Object.entries({
  APP_ENV:"production",PAYROLL_PROD_HTTP_ENABLED:"true",PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED:"true",
  PAYROLL_PROD_SUPER_ADMIN_APPROVAL_ENABLED:"true",PAYROLL_APPROVAL_GCP_SECRET_NAME_PROD:"bizportal-payroll-approver-prod",
  PAYROLL_APPROVAL_DATABASE_URL_PROD:undefined,
 }))vi.stubEnv(k,v);
});
afterEach(()=>vi.unstubAllEnvs());
describe("dedicated approval TLS config (no connection)",()=>{
 it.each([[direct,host,role],[pooled,pooler,role+"."+project]])("pins actual driver TLS options for valid production DSN",async(raw,target,login)=>{
  const p=createProdPayrollApprovalPool(raw);
  try{
   const internal=p as unknown as Internals;
   const cfg=new internal.Client(internal.options).connectionParameters;
   expect(cfg.host).toBe(target);expect(cfg.user).toBe(login);
   expect(cfg.ssl).toMatchObject({rejectUnauthorized:true,servername:target});
   expect(new X509Certificate((cfg.ssl as Tls).ca!).fingerprint256)
    .toBe("80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA");
   expect(new URL(internal.options.connectionString!).search).toBe("");
   expect(p.totalCount).toBe(0);
  }finally{await p.end();}
 });
 it.each([undefined,{},direct.replace(role,"postgres"),direct.replace(role,"bizportal_payroll_prod_login"),
  direct.replace(role,"bizportal_payroll_settlement_prod"),direct.replace(project,"xssrfshdrtdfupgqwfdw"),
  pooled.replace(":5432",":6543"),pooled.replace("."+project+":",":"),direct.replace("verify-full","require"),
  direct+"&sslrootcert=fixture",direct+"&host=example.test",direct+"#fragment",
 ])("rejects invalid approval DSN %#",raw=>{
  expect(()=>createProdPayrollApprovalPool(raw)).toThrow(/^PAYROLL_PROD_APPROVAL_TLS_REJECTED$/);
 });
 it.each([["APP_ENV","development"],["PAYROLL_PROD_HTTP_ENABLED","false"],
  ["PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED","false"],["PAYROLL_PROD_SUPER_ADMIN_APPROVAL_ENABLED","false"],
  ["PAYROLL_APPROVAL_GCP_SECRET_NAME_PROD","bizportal-payroll-approver-dev"],["PAYROLL_APPROVAL_DATABASE_URL_PROD",""],
 ])("rejects inappropriate environment %s",(k,v)=>{
  vi.stubEnv(k,v);expect(()=>createProdPayrollApprovalPool(direct)).toThrow(/^PAYROLL_PROD_APPROVAL_TLS_REJECTED$/);
 });
});
