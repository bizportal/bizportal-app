import { createProdPayrollApprovalPool, readSecret, type PayrollDbClient, type PayrollDbQueryResult } from "@workspace/db";
import type { Pool } from "pg";
import { isProductionSessionSigningReady } from "./dev-auth";
import { prodPayrollHttpEnabled, prodPayrollOtpAccount, PROD_PAYROLL_COMPANY_ID } from "./payroll-prod-otp-policy";
import { PayrollStartupDiagnosticError, payrollStartupDiagnostic, type PayrollStartupStage } from "./payroll-startup-diagnostic";

type ApprovalPool=Pick<Pool,"connect">;
type Binding=Readonly<{pool:ApprovalPool;key:string}>;
let installed:Binding|null=null;
let pending:{key:string;promise:Promise<boolean>}|null=null;

export function prodPayrollApprovalConfigured():boolean {
 return prodPayrollHttpEnabled() && process.env.PAYROLL_PROD_SUPER_ADMIN_APPROVAL_ENABLED==="true" &&
  process.env.PAYROLL_APPROVAL_GCP_SECRET_NAME_PROD==="bizportal-payroll-approver-prod" &&
  process.env.PAYROLL_APPROVAL_DATABASE_URL_PROD===undefined;
}
function key():string|null {
 return prodPayrollApprovalConfigured() && isProductionSessionSigningReady()
  ? JSON.stringify(prodPayrollOtpAccount()) : null;
}
export function getReadyProdPayrollApprovalRuntime():Binding|null {
 const current=key();
 return current && installed?.key===current ? installed : null;
}

/** The existing PROD login has exactly one SET-only membership, and the
 * capability role is NOLOGIN and non-privileged. Check both identities
 * after the transaction-local role switch, never use a shared pool. */
export async function setProdApprovalScope(client:PayrollDbClient,companyId:number):Promise<void>{
 if(companyId!==PROD_PAYROLL_COMPANY_ID)throw Error("PAYROLL_PROD_APPROVAL_SCOPE_REJECTED");
 await client.query("SET LOCAL ROLE bizportal_payroll_prod");
 await client.query("SELECT set_config('app.payroll_company_id',$1,true)",[String(companyId)]);
 const result=await client.query(`SELECT current_user AS actor,session_user AS login,
 current_setting('app.payroll_company_id',true) AS company,
 (SELECT count(*)::int FROM pg_roles r WHERE r.rolname IN ('bizportal_payroll_prod','bizportal_payroll_prod_login')
   AND NOT r.rolsuper AND NOT r.rolinherit AND NOT r.rolbypassrls AND NOT r.rolcreatedb
   AND NOT r.rolcreaterole AND NOT r.rolreplication
   AND r.rolcanlogin=(r.rolname='bizportal_payroll_prod_login')) AS roles,
 (SELECT count(*)::int FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member
   WHERE r.rolname IN ('bizportal_payroll_prod','bizportal_payroll_prod_login')) AS memberships,
 EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member JOIN pg_roles p ON p.oid=m.roleid
   WHERE r.rolname='bizportal_payroll_prod_login' AND p.rolname='bizportal_payroll_prod'
   AND m.set_option AND NOT m.inherit_option AND NOT m.admin_option) AS set_only`);
 const row=result.rows[0];
 if(result.rows.length!==1 || row?.actor!=="bizportal_payroll_prod" ||
    row.login!=="bizportal_payroll_prod_login" || row.company!==String(companyId) ||
    row.roles!==2 || row.memberships!==1 || row.set_only!==true)
   throw Error("PAYROLL_PROD_APPROVAL_IDENTITY_REJECTED");
}

/** Existing draft capability has documented INSERT privileges for draft
 * construction. Approval must not broaden those grants or gain financial
 * writes. The approver can update only status, approved_at and notes. */
export async function verifyProdApprovalAcl(client:PayrollDbClient):Promise<void>{
 const result=await client.query(`SELECT
  (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relrowsecurity AND c.relname IN
   ('payroll_runs','payroll_items','employees','cash_advances','payroll_kasbon_auto_reservations')) AS rls_tables,
  (SELECT count(*)::int FROM unnest(ARRAY['status','approved_at','notes']) x(col)
   WHERE has_column_privilege(current_user,'public.payroll_runs',x.col,'UPDATE')) AS approval_columns,
  EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relkind IN ('r','p','v','f')
    AND (has_table_privilege(current_user,c.oid,'UPDATE') OR has_table_privilege(current_user,c.oid,'DELETE')
    OR has_table_privilege(current_user,c.oid,'TRUNCATE')
    OR (c.relname NOT IN ('payroll_runs','payroll_items','payroll_kasbon_auto_reservations')
      AND (has_any_column_privilege(current_user,c.oid,'INSERT') OR has_any_column_privilege(current_user,c.oid,'UPDATE')))
    OR EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
      AND NOT (c.relname='payroll_runs' AND a.attname IN ('status','approved_at','notes'))
      AND has_column_privilege(current_user,c.oid,a.attnum,'UPDATE')))) AS excessive,
  has_schema_privilege(current_user,'public','CREATE') AS schema_create`);
 const row=result.rows[0];
 if(result.rows.length!==1 || row?.rls_tables!==5 || row.approval_columns!==3 ||
    row.excessive!==false || row.schema_create!==false)throw Error("PAYROLL_PROD_APPROVAL_ACL_REJECTED");
}

export async function withProdApprovalRead<T>(binding:Binding,companyId:number,
 action:(query:(sql:string,args:unknown[])=>Promise<PayrollDbQueryResult>)=>Promise<T>):Promise<T>{
 const client=await binding.pool.connect();
 let discard:Error|undefined;
 try{
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await setProdApprovalScope(client,companyId);
  await verifyProdApprovalAcl(client);
  const result=await action((sql,args)=>client.query(sql,args));
  await client.query("COMMIT");
  return result;
 }catch(error){
  try{await client.query("ROLLBACK");}catch{discard=Error("PAYROLL_PROD_APPROVAL_ROLLBACK_FAILED");}
  throw error;
 }finally{client.release(discard);}
}

/** Trusted startup only. No secret read if the independent approval gate
 * is off. Publish only a verified runtime under the same configured pin. */
export async function prepareProdPayrollApprovalRuntime():Promise<boolean>{
 const current=key();
 if(!current)return false;
 if(installed){
  if(installed.key!==current)throw Error("PAYROLL_PROD_APPROVAL_RESTART_REQUIRED");
  return true;
 }
 if(pending){
  if(pending.key!==current)throw Error("PAYROLL_PROD_APPROVAL_RESTART_REQUIRED");
  return pending.promise;
 }
 const task=(async()=>{
  let pool:ReturnType<typeof createProdPayrollApprovalPool>|null=null;
  let stage:PayrollStartupStage="gcp_secret_read";
  try{
   const raw=await readSecret("bizportal-payroll-approver-prod");
   if(key()!==current)throw Error("PAYROLL_PROD_APPROVAL_CONFIGURATION_CHANGED");
   stage="pool_config";
   pool=createProdPayrollApprovalPool(raw);
   const binding=Object.freeze({pool,key:current});
   stage="db_catalog";
   await withProdApprovalRead(binding,PROD_PAYROLL_COMPANY_ID,async()=>true);
   if(key()!==current)throw Error("PAYROLL_PROD_APPROVAL_CONFIGURATION_CHANGED");
   installed=binding;return true;
  }catch(error){
   if(pool)try{await pool.end();}catch{/* fixed diagnostics only */}
   const safe=payrollStartupDiagnostic(error,stage);
   throw new PayrollStartupDiagnosticError("PAYROLL_PROD_APPROVAL_BOOTSTRAP_UNAVAILABLE",safe.stage,safe.reason);
  }
 })();
 pending={key:current,promise:task};
 try{return await task;}finally{if(pending?.promise===task)pending=null;}
}
