import { createProdPayrollSettlementPool, readSecret } from "@workspace/db";
import { isProductionSessionSigningReady } from "./dev-auth";
import { loadProdPayrollNativeArtifact } from "./payroll-accounting-native-runtime";
import { verifyProdPayrollSettlementRuntime } from "./payroll-accounting-runtime-preflight";
import { readProdSettlementConfig, validateProdSettlementDsn } from "./payroll-prod-settlement-config";
import { PayrollStartupDiagnosticError, payrollStartupDiagnostic, type PayrollStartupStage } from "./payroll-startup-diagnostic";
import type { TransactionBoundPayrollWriter } from "./payroll-accounting-transaction";

/** Trusted server-only assembly. Deliberately not called by startup or
 * mounted as a route yet. Never provisions a credential, grants permission,
 * executes financial writes or falls back to DEV/shared database access.
 */
export type ProdPayrollSettlementBinding = Readonly<{
  pool: ReturnType<typeof createProdPayrollSettlementPool>;
  writer: TransactionBoundPayrollWriter;
  allowedOrigin: string;
}>;
let installed: { key: string; binding: ProdPayrollSettlementBinding } | null = null;
let pending: { key: string; promise: Promise<ProdPayrollSettlementBinding> } | null = null;

function reject(stage: PayrollStartupStage, error?: unknown): never {
  const safe = error === undefined ? {stage, reason:"rejected" as const} : payrollStartupDiagnostic(error, stage);
  throw new PayrollStartupDiagnosticError("PAYROLL_PROD_SETTLEMENT_BOOTSTRAP_UNAVAILABLE", safe.stage, safe.reason);
}
function configuration() {
  try { return readProdSettlementConfig(process.env); }
  catch (error) { reject("configuration", error); }
}

/** Consumers must also recheck the production config and authenticate the
 * signed OTP actor on every future HTTP request. This is readiness only.
 */
export async function prepareProdPayrollSettlementRuntime(): Promise<ProdPayrollSettlementBinding | null> {
  const cfg = configuration();
  if (!cfg) return null;
  if (!isProductionSessionSigningReady()) reject("signed_session");
  const key = JSON.stringify(cfg);
  const assertCurrent = () => {
    if (!isProductionSessionSigningReady() || JSON.stringify(configuration()) !== key)
      reject("configuration_changed");
  };
  if (installed) {
    if (installed.key !== key) reject("configuration_changed");
    return installed.binding;
  }
  if (pending) {
    if (pending.key !== key) reject("configuration_changed");
    return pending.promise;
  }
  const promise = (async () => {
    let pool: ReturnType<typeof createProdPayrollSettlementPool> | null = null;
    let stage: PayrollStartupStage = "artifact";
    try {
      const writer = await loadProdPayrollNativeArtifact();
      assertCurrent();
      stage = "gcp_secret_read";
      const raw = await readSecret(cfg.secretName);
      stage = "secret_dsn";
      validateProdSettlementDsn(raw);
      assertCurrent();
      stage = "pool_config";
      pool = createProdPayrollSettlementPool(raw);
      stage = "db_catalog";
      await verifyProdPayrollSettlementRuntime(pool);
      assertCurrent();
      const binding = Object.freeze({pool,writer,allowedOrigin:cfg.allowedOrigin});
      installed = {key,binding};
      return binding;
    } catch (error) {
      if (pool) {
        try { await pool.end(); } catch { /* do not expose raw cleanup errors */ }
      }
      reject(stage,error);
    }
  })();
  pending = {key,promise};
  try { return await promise; }
  finally { if (pending?.promise === promise) pending = null; }
}

/** No I/O or implicit initialization. Only a successfully preflighted binding
 * under the same immutable configuration can be used by an HTTP consumer. */
export function getReadyProdPayrollSettlementRuntime(): ProdPayrollSettlementBinding | null {
  try {
    const cfg = readProdSettlementConfig(process.env);
    return installed && cfg && isProductionSessionSigningReady() && installed.key === JSON.stringify(cfg)
      ? installed.binding : null;
  } catch { return null; }
}
