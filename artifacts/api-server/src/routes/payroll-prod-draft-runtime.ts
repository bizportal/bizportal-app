import {createProdPayrollDraftPool,createProdPayrollDraftPreflightPool,readSecret,type PayrollDbClient} from "@workspace/db";
import type {Pool} from "pg";
import {isProductionSessionSigningReady} from "./dev-auth";
import {prodPayrollHttpEnabled,prodPayrollOtpAccount,PROD_PAYROLL_COMPANY_ID} from "./payroll-prod-otp-policy";
import {PayrollStartupDiagnosticError,payrollStartupDiagnostic,type PayrollStartupStage} from "./payroll-startup-diagnostic";
import {prodDraftPreflightGateClear,recordProdDraftPreflightStarted,recordProdDraftPreflightPassed,recordProdDraftPreflightFailed} from "./payroll-prod-draft-preflight-status";

type Binding=Readonly<{pool:Pick<Pool,"connect">;key:string}>;
type Decision<T>={commit:boolean;value:T};
let installed:Binding|null=null;
let pending:{key:string;promise:Promise<boolean>}|null=null;

export function prodPayrollDraftConfigured():boolean{
 const secretProjectId=process.env.PAYROLL_DRAFT_GCP_PROJECT_ID_PROD?.trim();
 return prodPayrollHttpEnabled()&&process.env.PAYROLL_PROD_DRAFT_ENABLED==="true"&&
  process.env.PAYROLL_DRAFT_GCP_SECRET_NAME_PROD==="bizportal-payroll-draft-prod"&&
  !!secretProjectId&&/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(secretProjectId)&&
  process.env.PAYROLL_DRAFT_DATABASE_URL_PROD===undefined;
}

/** Read-only probe has a distinct opt-in. Never turns on a Payroll writer. */
export function prodPayrollDraftPreflightConfigured():boolean{
 return prodDraftPreflightGateClear(process.env);
}

function key():string|null{
 return prodPayrollDraftConfigured()&&isProductionSessionSigningReady()
  ? JSON.stringify({account:prodPayrollOtpAccount(),secretProjectId:process.env.PAYROLL_DRAFT_GCP_PROJECT_ID_PROD?.trim(),
    apply:process.env.PAYROLL_PROD_SETUP_APPLY_ENABLED==="true"})
  : null;
}
export function getReadyProdPayrollDraftRuntime():Binding|null{
 const current=key();
 return current&&installed?.key===current?installed:null;
}
export function prodPayrollSetupApplyReady():boolean{
 return getReadyProdPayrollDraftRuntime()!==null&&process.env.PAYROLL_PROD_SETUP_APPLY_ENABLED==="true";
}

/** Check the existing SET-only membership, not a new role or grant.
 * This is strictly the previously provisioned setup/draft capability. The
 * approval and settlement services use their independent dedicated identities.
 */
async function setExistingDraftScope(client:PayrollDbClient,companyId:number){
 if(companyId!==PROD_PAYROLL_COMPANY_ID)throw Error("PAYROLL_PROD_DRAFT_SCOPE_REJECTED");
 const identity=await client.query(`SELECT current_user AS actor,session_user AS login,
 (SELECT count(*)::int FROM pg_roles WHERE rolname IN ('bizportal_payroll_prod','bizportal_payroll_prod_login')
   AND NOT rolsuper AND NOT rolinherit AND NOT rolbypassrls AND NOT rolcreatedb AND NOT rolcreaterole
   AND NOT rolreplication AND rolcanlogin=(rolname='bizportal_payroll_prod_login')) AS roles,
 (SELECT count(*)::int FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member
   WHERE r.rolname IN ('bizportal_payroll_prod','bizportal_payroll_prod_login')) AS memberships,
 EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member JOIN pg_roles p ON p.oid=m.roleid
   WHERE r.rolname='bizportal_payroll_prod_login' AND p.rolname='bizportal_payroll_prod'
   AND m.set_option AND NOT m.inherit_option AND NOT m.admin_option) AS set_only`);
 const row=identity.rows[0];
 if(identity.rows.length!==1||row?.actor!=="bizportal_payroll_prod_login"||row.login!==row.actor||
    row.roles!==2||row.memberships!==1||row.set_only!==true)
  throw Error("PAYROLL_PROD_DRAFT_LOGIN_REJECTED");
 await client.query("SET LOCAL ROLE bizportal_payroll_prod");
 await client.query("SELECT set_config('app.payroll_company_id',$1,true)",[String(companyId)]);
 const scoped=await client.query("SELECT current_user AS actor,session_user AS login,current_setting('app.payroll_company_id',true) AS company");
 if(scoped.rows.length!==1||scoped.rows[0]?.actor!=="bizportal_payroll_prod"||
    scoped.rows[0]?.login!=="bizportal_payroll_prod_login"||scoped.rows[0]?.company!==String(companyId))
  throw Error("PAYROLL_PROD_DRAFT_ROLE_REJECTED");
}

/** Structural check for the OBSERVED existing capability. This capability
 * already includes setup-table writes and three approval-receipt UPDATE
 * columns; those rights are not extended or used for approval by this adapter.
 * The only application mutations below are the canonical draft INSERTs.
 * No policy is created, changed or weakened here.
 */
async function verifyExistingDraftAcl(client:PayrollDbClient){
 const result=await client.query(`SELECT
 (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relrowsecurity AND c.relname IN
   ('payroll_runs','payroll_items','employees','payroll_salary_profiles','payroll_deduction_settings',
    'cash_advances','payroll_kasbon_auto_plans','payroll_kasbon_auto_reservations')) AS rls_tables,
 (SELECT count(*)::int FROM unnest(ARRAY['payroll_runs','payroll_items','payroll_salary_profiles',
    'payroll_deduction_settings','payroll_kasbon_auto_plans','payroll_kasbon_auto_reservations']) t(name)
    WHERE has_table_privilege(current_user,'public.'||t.name,'SELECT')) AS readable_tables,
 (SELECT count(*)::int FROM unnest(ARRAY['payroll_runs','payroll_items','payroll_kasbon_auto_reservations']) t(name)
    WHERE has_table_privilege(current_user,'public.'||t.name,'INSERT')
      AND has_sequence_privilege(current_user,pg_get_serial_sequence('public.'||t.name,'id'),'USAGE')) AS insert_tables,
 (SELECT count(*)::int FROM unnest(ARRAY['company_id','id','first_name','last_name','status','deleted_at']) a(col)
    WHERE has_column_privilege(current_user,'public.employees',a.col,'SELECT')) AS employee_columns,
 (SELECT count(*)::int FROM unnest(ARRAY['id','company_id','employee_id','type','status','lifecycle_status','currency',
    'amount','paid_amount','settled_amount','remaining_amount','approved_at','approved_by','disbursed_at','disbursed_by',
    'accounting_entry_id','posting_status','voided_at']) a(col)
    WHERE has_column_privilege(current_user,'public.cash_advances',a.col,'SELECT')) AS advance_columns,
 EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%'
   AND c.relkind IN ('r','p','v','f','m') AND (
    has_table_privilege(current_user,c.oid,'DELETE') OR has_table_privilege(current_user,c.oid,'TRUNCATE')
    OR (has_any_column_privilege(current_user,c.oid,'INSERT') AND NOT(n.nspname='public' AND c.relname IN
      ('payroll_runs','payroll_items','payroll_salary_profiles','payroll_deduction_settings',
       'payroll_kasbon_auto_plans','payroll_kasbon_auto_reservations')))
    OR EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
      AND has_column_privilege(current_user,c.oid,a.attnum,'UPDATE')
      AND NOT(n.nspname='public' AND (c.relname IN ('payroll_salary_profiles','payroll_deduction_settings','payroll_kasbon_auto_plans')
       OR (c.relname='payroll_runs' AND a.attname IN ('status','approved_at','notes'))))))) AS excessive,
 EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg_%' AND has_schema_privilege(current_user,n.oid,'CREATE')) AS schema_create`);
 const row=result.rows[0];
 if(result.rows.length!==1||row?.rls_tables!==8||row.readable_tables!==6||row.insert_tables!==3||
    row.employee_columns!==6||row.advance_columns!==18||row.excessive!==false||row.schema_create!==false)
  throw Error("PAYROLL_PROD_DRAFT_ACL_REJECTED");
}

async function transact<T>(binding:Binding,readOnly:boolean,action:(client:PayrollDbClient)=>Promise<Decision<T>>,assertCurrent:()=>Promise<void>):Promise<T>{
 await assertCurrent();
 const client=await binding.pool.connect();
 let discard:Error|undefined,started=false;
 try{
  await client.query(readOnly?"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY":"BEGIN ISOLATION LEVEL SERIALIZABLE");started=true;
  await setExistingDraftScope(client,PROD_PAYROLL_COMPANY_ID);
  await verifyExistingDraftAcl(client);
  const result=await action(client);
  if(result.commit)await assertCurrent();
  await client.query(result.commit?"COMMIT":"ROLLBACK");started=false;
  return result.value;
 }catch(error){
  if(started)try{await client.query("ROLLBACK");}catch{discard=Error("PAYROLL_PROD_DRAFT_ROLLBACK_FAILED");}
  else discard=Error("PAYROLL_PROD_DRAFT_TRANSACTION_FAILED");
  throw error;
 }finally{client.release(discard);}
}
export async function withProdDraftTransaction<T>(binding:Binding,readOnly:boolean,action:(client:PayrollDbClient)=>Promise<Decision<T>>,assertActor:()=>Promise<void>):Promise<T>{
 const assertCurrent=async()=>{
  if(getReadyProdPayrollDraftRuntime()!==binding||(!readOnly&& !prodPayrollDraftConfigured()))
   throw Error("PAYROLL_PROD_DRAFT_RUNTIME_CHANGED");
  await assertActor();
  if(getReadyProdPayrollDraftRuntime()!==binding)throw Error("PAYROLL_PROD_DRAFT_RUNTIME_CHANGED");
 };
 return transact(binding,readOnly,action,assertCurrent);
}


/**
 * Distinguish a managed-credential failure from a Supavisor-only SCRAM failure.
 * This is diagnostic only: same GCP-secret bytes, the SAME pinned restricted
 * role, one separate direct PostgreSQL pool, READ ONLY + ROLLBACK, no writer.
 * No raw URL, password, SQL error, or secret-derived fingerprint is emitted.
 */
async function checkManagedSecretDirectAuth(
 raw:string,assertCurrent:()=>Promise<void>,
):Promise<"not_checked"|"passed"|"auth_failed"|"unavailable">{
 let url:URL;
 try{
  url=new URL(raw);
  if(url.hostname!=="aws-1-ap-southeast-2.pooler.supabase.com"||
     decodeURIComponent(url.username)!=="bizportal_payroll_prod_login.nzdweipzckfszczzqtuw")
   return "not_checked";
 }catch{return "not_checked";}
 url.hostname="db.nzdweipzckfszczzqtuw.supabase.co";
 url.username="bizportal_payroll_prod_login";
 let directPool:ReturnType<typeof createProdPayrollDraftPreflightPool>|null=null;
 try{
  await assertCurrent();
  directPool=createProdPayrollDraftPreflightPool(url.toString());
  await transact(Object.freeze({pool:directPool,key:"preflight-direct-diagnostic"}),true,
   async()=>({commit:false,value:true}),assertCurrent);
  await assertCurrent();
  return "passed";
 }catch(error){
  const safe=payrollStartupDiagnostic(error,"db_catalog");
  return safe.reason==="auth_failed"?"auth_failed":"unavailable";
 }finally{
  if(directPool)try{await directPool.end();}catch{/* no raw errors */}
 }
}

/** One-shot production diagnostic, independent of Draft activation.
 * The secret stays inside the app process. A single restricted pool runs
 * READ ONLY, checks the real login/SET-only role/ACL, then ROLLBACK and END.
 * No HTTP endpoint, memoized pool, grant, or transaction gate is created.
 */
export async function probeProdPayrollDraftReadiness():Promise<boolean>{
 if(!prodPayrollDraftPreflightConfigured())return false;
 recordProdDraftPreflightStarted();
 const assertCurrent=async()=>{
  if(!prodPayrollDraftPreflightConfigured())throw Error("PAYROLL_PROD_DRAFT_PREFLIGHT_CONFIGURATION_CHANGED");
 };
 let pool:ReturnType<typeof createProdPayrollDraftPreflightPool>|null=null;
 let sourceForDiagnostic:string|null=null;
 let stage:PayrollStartupStage="gcp_secret_read";
 try{
  const raw=await readSecret("bizportal-payroll-draft-prod",{
   projectId:process.env.PAYROLL_DRAFT_GCP_PROJECT_ID_PROD,
  });
  await assertCurrent();stage="pool_config";
  pool=createProdPayrollDraftPreflightPool(raw);
  sourceForDiagnostic=raw;
  stage="db_catalog";
  await transact(Object.freeze({pool,key:"preflight-only"}),true,
   async()=>({commit:false,value:true}),assertCurrent);
  await assertCurrent();
  recordProdDraftPreflightPassed();
  return true;
 }catch(error){
  const safe=payrollStartupDiagnostic(error,stage);
  const directAuthProbe=sourceForDiagnostic&&stage==="db_catalog"&&safe.reason==="auth_failed"
   ?await checkManagedSecretDirectAuth(sourceForDiagnostic,assertCurrent)
   :"not_checked";
  recordProdDraftPreflightFailed(safe.stage,safe.reason,directAuthProbe);
  throw new PayrollStartupDiagnosticError("PAYROLL_PROD_DRAFT_PREFLIGHT_UNAVAILABLE",safe.stage,safe.reason);
 }finally{
  if(pool)try{await pool.end();}catch{/* never log credentials or raw cleanup errors */}
 }
}

/** Only startup may read the managed secret. A request never creates a pool,
 * reuses the shared pool, or initializes a failed runtime. */
export async function prepareProdPayrollDraftRuntime():Promise<boolean>{
 const current=key();if(!current)return false;
 if(installed){if(installed.key!==current)throw Error("PAYROLL_PROD_DRAFT_RESTART_REQUIRED");return true;}
 if(pending){if(pending.key!==current)throw Error("PAYROLL_PROD_DRAFT_RESTART_REQUIRED");return pending.promise;}
 const assertCurrent=async()=>{if(key()!==current)throw Error("PAYROLL_PROD_DRAFT_CONFIGURATION_CHANGED");};
 const task=(async()=>{
  let pool:ReturnType<typeof createProdPayrollDraftPool>|null=null;
  let stage:PayrollStartupStage="gcp_secret_read";
  try{
   const raw=await readSecret("bizportal-payroll-draft-prod",{
    projectId:process.env.PAYROLL_DRAFT_GCP_PROJECT_ID_PROD,
   });
   await assertCurrent();stage="pool_config";
   pool=createProdPayrollDraftPool(raw);
   const binding=Object.freeze({pool,key:current});
   stage="db_catalog";
   await transact(binding,true,async()=>({commit:true,value:true}),assertCurrent);
   await assertCurrent();installed=binding;return true;
  }catch(error){
   if(pool)try{await pool.end();}catch{/* never return raw cleanup errors */}
   const safe=payrollStartupDiagnostic(error,stage);
   throw new PayrollStartupDiagnosticError("PAYROLL_PROD_DRAFT_BOOTSTRAP_UNAVAILABLE",safe.stage,safe.reason);
  }
 })();
 pending={key:current,promise:task};
 try{return await task;}finally{if(pending?.promise===task)pending=null;}
}
