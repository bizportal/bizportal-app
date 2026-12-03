import type { PayrollStartupReason, PayrollStartupStage } from "./payroll-startup-diagnostic";

/**
 * Sanitized, owner-visible status for the *independent* default-OFF read-only
 * Draft startup probe. This module does not read secrets, open DB pools, log
 * environment values, or enable any Payroll transaction path.
 */
type Env=Readonly<Record<string,string|undefined>>;
const WRITER_GATES=[
  "PAYROLL_PROD_HTTP_ENABLED",
  "PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED",
  "PAYROLL_PROD_DRAFT_ENABLED",
  "PAYROLL_PROD_SETUP_APPLY_ENABLED",
  "PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED",
  "PAYROLL_PROD_ATOMIC_POSTING_ENABLED",
  "PAYROLL_PROD_APPROVAL_ENABLED",
  "PAYROLL_PROD_SUPER_ADMIN_APPROVAL_ENABLED",
  "PAYROLL_PROD_PAYMENT_ENABLED",
] as const;

type BlockReason="WRONG_ENV"|"FLAG_OFF"|"SECRET_NAME_PIN_INVALID"|
 "SECRET_PROJECT_PIN_INVALID"|"DIRECT_URL_FORBIDDEN"|"WRITER_GATES_ACTIVE";
type State="off"|"blocked"|"not_run"|"running"|"passed"|"failed";
type DirectAuthProbe="not_checked"|"passed"|"auth_failed"|"unavailable";
export type ProdPayrollDraftPreflightStatus=Readonly<{
 state:State;
 reasonCode?:BlockReason;
 blockedFlags?:readonly string[];
 checkedAt?:string;
 stage?:PayrollStartupStage;
 reason?:PayrollStartupReason;
 directAuthProbe?:DirectAuthProbe;
}>;

let lastResult:ProdPayrollDraftPreflightStatus|null=null;

/** All returned labels come from a fixed allowlist; never echo env values. */
export function blockedProdDraftPreflight(env:Env=process.env):ProdPayrollDraftPreflightStatus|null{
 if(env.APP_ENV!=="production")return {state:"off",reasonCode:"WRONG_ENV"};
 if(env.PAYROLL_PROD_DRAFT_PREFLIGHT_ENABLED!=="true")return {state:"off",reasonCode:"FLAG_OFF"};
 const active=WRITER_GATES.filter(name=>env[name]==="true");
 if(active.length)return {state:"blocked",reasonCode:"WRITER_GATES_ACTIVE",blockedFlags:active};
 if(env.PAYROLL_DRAFT_GCP_SECRET_NAME_PROD!=="bizportal-payroll-draft-prod")
  return {state:"blocked",reasonCode:"SECRET_NAME_PIN_INVALID"};
 if(env.PAYROLL_DRAFT_GCP_PROJECT_ID_PROD!=="secret-504012")
  return {state:"blocked",reasonCode:"SECRET_PROJECT_PIN_INVALID"};
 if(env.PAYROLL_DRAFT_DATABASE_URL_PROD!==undefined)
  return {state:"blocked",reasonCode:"DIRECT_URL_FORBIDDEN"};
 return null;
}

export function prodDraftPreflightGateClear(env:Env=process.env):boolean{
 return blockedProdDraftPreflight(env)===null;
}

export function getProdDraftPreflightStatus(env:Env=process.env):ProdPayrollDraftPreflightStatus{
 const blocked=blockedProdDraftPreflight(env);
 return blocked??lastResult??{state:"not_run"};
}

/** In-process one-shot metadata only; no retry or persistent credential state. */
export function recordProdDraftPreflightStarted():void{
 lastResult={state:"running",checkedAt:new Date().toISOString()};
}
export function recordProdDraftPreflightPassed():void{
 lastResult={state:"passed",checkedAt:new Date().toISOString()};
}
export function recordProdDraftPreflightFailed(
 stage:PayrollStartupStage,reason:PayrollStartupReason,directAuthProbe:DirectAuthProbe="not_checked",
):void{
 lastResult={state:"failed",stage,reason,directAuthProbe,checkedAt:new Date().toISOString()};
}
