import { X509Certificate } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProdPayrollSettlementPool } from "@workspace/db";
import type { PoolConfig } from "pg";

const project="nzdweipzckfszczzqtuw";
const role="bizportal_payroll_settlement_prod";
const host="db."+project+".supabase.co";
const pooledHost="aws-0-ap-southeast-2.pooler.supabase.com";
const direct="postgresql://"+role+":fixture%40secret@"+host+":5432/postgres?sslmode=verify-full";
const pooled="postgresql://"+role+"."+project+":fixture@"+pooledHost+":5432/postgres?sslmode=verify-full";
type Tls={ca?:string;rejectUnauthorized?:boolean;servername?:string};
type Internals={options:PoolConfig;Client:new(config:PoolConfig)=>{connectionParameters:{host:string;user:string;ssl:Tls|boolean}}};

beforeEach(()=>{
 vi.stubEnv("APP_ENV","production");
 vi.stubEnv("PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED","true");
 vi.stubEnv("PAYROLL_PROD_ATOMIC_POSTING_ENABLED","true");
 vi.stubEnv("PAYROLL_DEV_ATOMIC_ROUTE_MOUNT_ENABLED",undefined);
 vi.stubEnv("PAYROLL_DEV_ATOMIC_POSTING_ENABLED",undefined);
 vi.stubEnv("PAYROLL_SETTLEMENT_DATABASE_URL_PROD",undefined);
});
afterEach(()=>vi.unstubAllEnvs());

describe("dedicated production Payroll TLS pool (no network)",()=>{
 it.each([[direct,host,role],[pooled,pooledHost,role+"."+project]])("pins actual pg parameters for %s",async(url,target,login)=>{
  const pool=createProdPayrollSettlementPool(url);
  try{
   const p=pool as unknown as Internals;
   const client=new p.Client(p.options);
   const params=client.connectionParameters;
   expect(params.host).toBe(target);
   expect(params.user).toBe(login);
   expect(params.ssl).toMatchObject({rejectUnauthorized:true,servername:target});
   const ca=new X509Certificate((params.ssl as Tls).ca!);
   expect(ca.fingerprint256).toBe("80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA");
   expect(ca.ca).toBe(true);
   expect(new URL(p.options.connectionString!).search).toBe("");
   expect(p.options.application_name).toBe("bizportal-payroll-settlement-prod");
   expect(p.options.max).toBe(2);
   expect(pool.totalCount).toBe(0);
  }finally{await pool.end();}
 });
 it.each([
  undefined,null,{},direct.replace(project,"xssrfshdrtdfupgqwfdw"),
  direct.replace(role,"postgres"),direct.replace(role,"bizportal_payroll_prod_login"),
  pooled.replace("."+project+":",":"),pooled.replace(":5432",":6543"),
  pooled.replace("ap-southeast-2","us-east-1"),direct.replace("verify-full","require"),
  direct+"&sslmode=disable",direct+"&host=invalid.test",
  direct+"&sslrootcert=/tmp/fixture",direct+"#fragment",direct+" ",
  direct.replace(":fixture%40secret@", "@"),
 ])("rejects invalid connection before pool creation %#",raw=>{
  expect(()=>createProdPayrollSettlementPool(raw)).toThrow(/^PAYROLL_PROD_SETTLEMENT_TLS_REJECTED$/);
 });
 it.each([
  ["APP_ENV","development"],
  ["PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED","false"],
  ["PAYROLL_PROD_ATOMIC_POSTING_ENABLED","false"],
  ["PAYROLL_DEV_ATOMIC_POSTING_ENABLED","true"],
  ["PAYROLL_DEV_ATOMIC_ROUTE_MOUNT_ENABLED","true"],
  ["PAYROLL_SETTLEMENT_DATABASE_URL_PROD",""],
 ])("rejects inappropriate environment option %s",(k,v)=>{
  vi.stubEnv(k,v);
  expect(()=>createProdPayrollSettlementPool(direct)).toThrow(/^PAYROLL_PROD_SETTLEMENT_TLS_REJECTED$/);
 });
});
