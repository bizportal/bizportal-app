import {logger} from "../lib/logger";
import {payrollStartupDiagnostic} from "./payroll-startup-diagnostic";
import {prodPayrollDraftPreflightConfigured,probeProdPayrollDraftReadiness} from "./payroll-prod-draft-runtime";

/**
 * The restricted PROD Draft preflight is READ ONLY + ROLLBACK and does not
 * install a writer binding. Retry only transient startup failures so a
 * repaired managed secret or a recovered pooler does not require repeatedly
 * restarting an otherwise healthy BizPortal application.
 *
 * Never retry on an invalid guard, role, ACL, or permissions error.
 * All retries recheck the existing fail-closed writer flags and secret pins.
 */
const RETRY_DELAYS_MS=[30_000,120_000,600_000] as const;
const RETRYABLE_REASONS=new Set([
  "auth_failed","network_unreachable","dns_failed","connection_refused",
  "connection_timeout","connection_reset","database_unavailable",
]);
let running=false;
let scheduled:ReturnType<typeof setTimeout>|null=null;

export async function runProdDraftReadOnlyPreflight(attempt=0):Promise<void>{
  if(running||scheduled||!prodPayrollDraftPreflightConfigured())return;
  running=true;
  try{
    const prepared=await probeProdPayrollDraftReadiness();
    logger.info({prepared,attempt},"PROD Payroll draft READ ONLY preflight");
  }catch(error){
    const diagnostic=payrollStartupDiagnostic(error);
    logger.warn({code:"PAYROLL_PROD_DRAFT_PREFLIGHT_UNAVAILABLE",...diagnostic,attempt},
      "PROD Payroll draft read-only preflight did not pass; writers remain closed");
    const delayMs=RETRY_DELAYS_MS[attempt];
    if(delayMs!==undefined&&RETRYABLE_REASONS.has(diagnostic.reason)&&prodPayrollDraftPreflightConfigured()){
      scheduled=setTimeout(()=>{
        scheduled=null;
        void runProdDraftReadOnlyPreflight(attempt+1);
      },delayMs);
      scheduled.unref();
    }
  }finally{
    running=false;
  }
}
