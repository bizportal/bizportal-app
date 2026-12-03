import app from "./app";
import { prepareDevApprovalCredential } from "./routes/payroll-dev-approval-db";
import { prepareDevPayrollAtomicRuntime } from "./routes/payroll-accounting-bootstrap";
import { prepareProdPayrollSettlementRuntime } from "./routes/payroll-prod-settlement-bootstrap";
import { prepareProdPayrollApprovalRuntime, prodPayrollApprovalConfigured } from "./routes/payroll-prod-approval-runtime";
import { prepareProdPayrollDraftRuntime, prodPayrollDraftConfigured, probeProdPayrollDraftReadiness, prodPayrollDraftPreflightConfigured } from "./routes/payroll-prod-draft-runtime";
import { prodPayrollHttpEnabled } from "./routes/payroll-prod-otp-policy";
import { payrollStartupDiagnostic } from "./routes/payroll-startup-diagnostic";
import {getProdDraftPreflightStatus} from "./routes/payroll-prod-draft-preflight-status";
import { readPayrollAtomicStartupGate } from "./routes/payroll-atomic-startup-gate";
import { logger } from "./lib/logger";
import { shouldRunReconciliationSchedulers } from "./lib/reconciliation/backgroundSchedulerPolicy";
import { runFleetAutoReminderSweep } from "./lib/fleet-wa-reminder";
import {
  runKasScApprovedRuleBackfill,
  runQrisAutoCandidateSweep,
} from "./routes/bank-reconciliation";
import {
  initializeProductionSessionSigning,
  isDevelopmentEnvironment,
} from "./routes/dev-auth";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const host = process.env["HOST"]?.trim() || "0.0.0.0";

let startupInitializationTimer: NodeJS.Timeout | null = null;

async function initializeProductionSessionSigningInBackground(
  attempt = 1,
): Promise<void> {
  try {
    await initializeProductionSessionSigning();
    logger.info(
      { attempt },
      attempt === 1
        ? "Production session signing initialized"
        : "Production session signing recovered after retry",
    );
    startupInitializationTimer = null;
    // If preflight was explicitly requested but an existing writer gate blocks
    // it, emit a safe status rather than silently skipping the diagnostic.
    const preflightStatus=getProdDraftPreflightStatus();
    if(process.env.PAYROLL_PROD_DRAFT_PREFLIGHT_ENABLED==="true"&&preflightStatus.state==="blocked"){
      logger.warn({code:"PAYROLL_PROD_DRAFT_PREFLIGHT_SKIPPED",
        reasonCode:preflightStatus.reasonCode,blockedFlags:preflightStatus.blockedFlags},
        "PROD Payroll draft READ ONLY preflight skipped by fail-closed configuration");
    }
    // Distinct one-shot preflight: actual managed secret and dedicated PostgreSQL
    // TLS/role validation under READ ONLY + ROLLBACK. All writer gates stay OFF.
    if(prodPayrollDraftPreflightConfigured()){
      try{
        const prepared=await probeProdPayrollDraftReadiness();
        logger.info({prepared},"PROD Payroll draft READ ONLY preflight");
      }catch(error){
        const diagnostic=payrollStartupDiagnostic(error);
        logger.warn({code:"PAYROLL_PROD_DRAFT_PREFLIGHT_UNAVAILABLE",...diagnostic},
          "PROD Payroll draft read-only preflight did not pass; writers remain closed");
      }
    }
    // Explicit opt-in only, after signed-session initialization. This is a
    // readiness probe, not an approval or posting. Do not schedule retries.
    if (prodPayrollDraftConfigured()) {
      try {
        const prepared=await prepareProdPayrollDraftRuntime();
        logger.info({prepared},"PROD Payroll draft runtime readiness");
      } catch(error) {
        const diagnostic=payrollStartupDiagnostic(error);
        logger.warn({code:"PAYROLL_PROD_DRAFT_BOOTSTRAP_UNAVAILABLE",...diagnostic},"PROD Payroll draft remains closed");
      }
    }
    if (prodPayrollHttpEnabled()) {
      try {
        const binding=await prepareProdPayrollSettlementRuntime();
        logger.info({prepared:binding!==null},"PROD Payroll atomic runtime readiness");
        if(binding && prodPayrollApprovalConfigured()){
          try {
            const approved=await prepareProdPayrollApprovalRuntime();
            logger.info({prepared:approved},"PROD Payroll approval runtime readiness");
          }catch(error){
            const diagnostic=payrollStartupDiagnostic(error);
            logger.warn({code:"PAYROLL_PROD_APPROVAL_BOOTSTRAP_UNAVAILABLE",...diagnostic},"PROD Payroll approval remains closed");
          }
        }
      } catch(error) {
        const diagnostic=payrollStartupDiagnostic(error);
        logger.warn({code:"PAYROLL_PROD_SETTLEMENT_BOOTSTRAP_UNAVAILABLE",...diagnostic},"PROD Payroll runtime remains closed");
      }
    }
  } catch (error) {
    const exponent = Math.min(Math.max(attempt - 1, 0), 5);
    const backoffMs = Math.min(
      30_000,
      Math.max(1_000, 1_000 * (2 ** exponent)),
    );

    logger.warn(
      { error, attempt, backoffMs },
      "Production session signing initialization failed; server remains live and will retry",
    );

    startupInitializationTimer = setTimeout(() => {
      void initializeProductionSessionSigningInBackground(attempt + 1);
    }, backoffMs);
    startupInitializationTimer.unref();
  }
}

const server = app.listen(port, host, () => {
  logger.info({ port, host }, "Server listening");
});

// Separate approver secrets can be read ONLY for an explicitly opted-in DEV
// canary, never for PROD or the ordinary BizPortal Payroll flow. Fail-closed:
// routes remain unavailable until a correctly pinned credential is loaded.
if (process.env.APP_ENV === "development" &&
    process.env.PAYROLL_DEV_SUPER_ADMIN_ROUTE_MOUNT_ENABLED === "true" &&
    process.env.PAYROLL_DEV_SUPER_ADMIN_APPROVAL_ENABLED === "true" &&
    process.env.PAYROLL_APPROVAL_GCP_SECRET_NAME_DEV?.trim()) {
  void prepareDevApprovalCredential()
    .then(ready => logger.info({ prepared: ready }, "DEV Payroll approver credential readiness"))
    .catch(() => logger.warn({ code: "PAYROLL_APPROVER_SECRET_UNAVAILABLE" },
      "DEV Payroll approver remains disabled"));
}

// Optional DEV assembly reuses existing GCP custody, a release-pinned accrual
// artifact and a dedicated settlement pool. No flags means no secret/DB work.
// Use the same environment policy as the rest of the API: APP_ENV takes
// precedence, with NODE_ENV fallback only when APP_ENV is not configured.
const payrollAtomicFlagsEnabled =
  process.env.PAYROLL_DEV_ATOMIC_ROUTE_MOUNT_ENABLED === "true" &&
  process.env.PAYROLL_DEV_ATOMIC_POSTING_ENABLED === "true";
const payrollRuntimeIsDevelopment = isDevelopmentEnvironment();
if (payrollAtomicFlagsEnabled || payrollRuntimeIsDevelopment) {
  logger.info(
    readPayrollAtomicStartupGate(),
    "DEV Payroll atomic startup gate",
  );
}

if (payrollAtomicFlagsEnabled && !payrollRuntimeIsDevelopment) {
  logger.warn({
    code: "PAYROLL_NATIVE_BOOTSTRAP_SKIPPED",
    appEnvConfigured: process.env.APP_ENV !== undefined,
    nodeEnvDevelopment: process.env.NODE_ENV?.trim().toLowerCase() === "development",
  }, "DEV Payroll atomic runtime skipped because application environment is not development");
}

if (payrollRuntimeIsDevelopment && payrollAtomicFlagsEnabled) {
  void prepareDevPayrollAtomicRuntime()
    .then(prepared => logger.info({ prepared }, "DEV Payroll atomic runtime readiness"))
    .catch(error => {
      const diagnostic = payrollStartupDiagnostic(error);
      logger.warn({ code: "PAYROLL_NATIVE_BOOTSTRAP_UNAVAILABLE", ...diagnostic },
        "DEV Payroll atomic runtime remains unavailable: " + diagnostic.stage + " / " + diagnostic.reason);
    });
}

if (!isDevelopmentEnvironment()) {
  // Do not make process liveness depend on database/Secret Manager availability.
  // Authentication routes and /api/health/ready still fail closed until this
  // initialization succeeds, while static UI and /api/health/live remain up.
  void initializeProductionSessionSigningInBackground();
}

const embeddedFleetReminderEnabled =
  String(process.env["FLEET_EMBEDDED_REMINDER_ENABLED"] ?? "").trim().toLowerCase() === "true";

let fleetReminderRunning = false;
const runFleetReminderTick = async () => {
  if (fleetReminderRunning) return;
  fleetReminderRunning = true;
  try {
    const results = await runFleetAutoReminderSweep();
    if (results.length) logger.info({ results }, "Fleet auto WA reminder sweep completed");
  } catch (error) {
    logger.error({ error }, "Fleet auto WA reminder sweep failed");
  } finally {
    fleetReminderRunning = false;
  }
};

const fleetReminderTimer = embeddedFleetReminderEnabled
  ? setInterval(() => {
      void runFleetReminderTick();
    }, 5 * 60 * 1000)
  : null;

if (fleetReminderTimer) {
  fleetReminderTimer.unref();
  setTimeout(() => void runFleetReminderTick(), 20_000).unref();
  logger.warn(
    "Embedded Fleet reminder scheduler is enabled. Disable it after standalone Fleet cutover to avoid duplicate WhatsApp reminders.",
  );
} else {
  logger.info("Embedded Fleet reminder scheduler disabled; standalone Fleet owns reminder scheduling.");
}

const reconciliationSchedulersEnabled = shouldRunReconciliationSchedulers(
  isDevelopmentEnvironment(),
  process.env["DEV_RECONCILIATION_SCHEDULERS_ENABLED"],
);
if (!reconciliationSchedulersEnabled) {
  logger.info("Background reconciliation schedulers disabled for DEV");
}

let kasScRuleBackfillRunning = false;
const runKasScRuleBackfillTick = async () => {
  if (kasScRuleBackfillRunning) return;
  kasScRuleBackfillRunning = true;
  try {
    const result = await runKasScApprovedRuleBackfill();
    if (
      result.scanned > 0
      || result.autoPosted > 0
      || result.failed > 0
    ) {
      logger.info({ result }, "Kas Besar SC legacy Rule AI backfill completed");
    }
  } catch (error) {
    logger.error({ error }, "Kas Besar SC legacy Rule AI backfill failed");
  } finally {
    kasScRuleBackfillRunning = false;
  }
};

const kasScRuleBackfillTimer = reconciliationSchedulersEnabled
  ? setInterval(() => {
      void runKasScRuleBackfillTick();
    }, 2 * 60 * 1000)
  : null;
if (kasScRuleBackfillTimer) {
  kasScRuleBackfillTimer.unref();
  setTimeout(() => void runKasScRuleBackfillTick(), 20_000).unref();
}

let qrisAutoCandidateRunning = false;
const runQrisAutoCandidateTick = async () => {
  if (qrisAutoCandidateRunning) return;
  qrisAutoCandidateRunning = true;
  try {
    const result = await runQrisAutoCandidateSweep();
    if (
      result.recoveredExistingSettlement > 0
      || result.preparedFromLivePayments > 0
      || result.ambiguousExistingSettlements > 0
      || result.failed > 0
    ) {
      logger.info({ result }, "QRIS Sport Center auto-candidate sweep completed");
    }
  } catch (error) {
    logger.error({ error }, "QRIS Sport Center auto-candidate sweep failed");
  } finally {
    qrisAutoCandidateRunning = false;
  }
};

const qrisAutoCandidateIntervalMs = Math.max(
  30_000,
  Number(process.env["QRIS_AUTO_CANDIDATE_INTERVAL_MS"] ?? 60_000) || 60_000,
);
const qrisAutoCandidateTimer = reconciliationSchedulersEnabled
  ? setInterval(() => {
      void runQrisAutoCandidateTick();
    }, qrisAutoCandidateIntervalMs)
  : null;
if (qrisAutoCandidateTimer) {
  qrisAutoCandidateTimer.unref();
  setTimeout(() => void runQrisAutoCandidateTick(), 30_000).unref();
}

server.on("error", (err) => {
  logger.error({ err, port, host }, "Error listening on host/port");
  process.exit(1);
});


const stopBackgroundTimers = () => {
  if (fleetReminderTimer) clearInterval(fleetReminderTimer);
  if (qrisAutoCandidateTimer) clearInterval(qrisAutoCandidateTimer);
  if (kasScRuleBackfillTimer) clearInterval(kasScRuleBackfillTimer);
  if (startupInitializationTimer) {
    clearTimeout(startupInitializationTimer);
    startupInitializationTimer = null;
  }
};
let shutdownStarted = false;
const shutdown = (signal: "SIGTERM" | "SIGINT") => {
  if (shutdownStarted) return;
  shutdownStarted = true;
  stopBackgroundTimers();
  logger.info({ signal }, "Shutting down HTTP listener");

  // First drain established HTTP requests and idle keep-alive sockets.
  // A bounded fallback prevents a stalled connection blocking systemd rollback.
  const deadline = setTimeout(() => {
    logger.warn("HTTP shutdown deadline reached; closing remaining connections");
    server.closeAllConnections();
  }, 8_000);
  deadline.unref();

  server.close((error) => {
    clearTimeout(deadline);
    if (error) {
      logger.error({ error }, "HTTP listener failed to close");
      process.exitCode = 1;
    }
  });
  server.closeIdleConnections();
};
process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));
