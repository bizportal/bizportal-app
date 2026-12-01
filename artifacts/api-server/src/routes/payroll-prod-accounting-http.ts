import { Router, type IRouter, type Request, type Response } from "express";
import { getProductionSession, getProductionPayrollOtpActor } from "./dev-auth";
import { PROD_PAYROLL_COMPANY_ID, isProdPayrollOtpSession, isPinnedProdPayrollSuperAdmin, prodPayrollHttpEnabled } from "./payroll-prod-otp-policy";
import { readProdSettlementConfig } from "./payroll-prod-settlement-config";
import { getReadyProdPayrollSettlementRuntime } from "./payroll-prod-settlement-bootstrap";
import { postReviewedProdPayrollAccrualTransaction } from "./payroll-accounting-transaction";
import { safeFailure, payrollPostingSafeDiagnostic } from "./payroll-accounting-http";

function configured() {
  if (!prodPayrollHttpEnabled()) return null;
  try { return readProdSettlementConfig(process.env); }
  catch { return null; }
}

export function prodPayrollAccountingReady(): boolean {
  return configured() !== null && getReadyProdPayrollSettlementRuntime() !== null;
}
function positiveId(raw: unknown): number | null {
  if (typeof raw !== "string" || !/^[1-9][0-9]*$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n <= 2147483647 ? n : null;
}
function calendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^20\d\d-(0[1-9]|1[0-2])-[0-3]\d$/.test(value)) return false;
  const n = Date.parse(value + "T00:00:00.000Z");
  return Number.isFinite(n) && new Date(n).toISOString().slice(0,10) === value;
}

/** Only explicit PROD opt-in mounts this handler. No secret lookup, pool
 * creation, approval, payment or fallback is performed by the HTTP route.
 * The already-verified server binding and an exact signed email-OTP session
 * are mandatory. DEV accounting continues to use its separate router.
 */
export function createProdPayrollAtomicAccountingRouter(): IRouter {
  const router: IRouter = Router();
  if (!prodPayrollHttpEnabled()) return router;
  router.post("/payroll/runs/:id/post-accounting", async (req: Request,res: Response): Promise<void> => {
    res.setHeader("Cache-Control","no-store");
    if (!prodPayrollHttpEnabled()) {
      res.status(404).json({code:"NOT_FOUND"});return;
    }
    try {
      const cfg = configured();
      if (!cfg) { res.status(503).json({code:"PAYROLL_RUNTIME_NOT_BOUND"});return; }
      const session = getProductionSession(req);
      if (!session || !isProdPayrollOtpSession(session)) {
        res.status(401).json({code:"PAYROLL_EMAIL_OTP_REQUIRED"});return;
      }
      const actor = await getProductionPayrollOtpActor(session);
      if (!actor || !isPinnedProdPayrollSuperAdmin(actor)) {
        res.status(403).json({code:"SUPER_ADMIN_REQUIRED"});return;
      }
      const runId = positiveId(req.params.id);
      const companyId = positiveId(req.query.companyId);
      if (!runId || !companyId || Object.keys(req.query).some(k=>k!=="companyId")) {
        res.status(400).json({code:"PAYROLL_SCOPE_INVALID"});return;
      }
      if (companyId !== PROD_PAYROLL_COMPANY_ID) {
        res.status(403).json({code:"PAYROLL_COMPANY_DENIED"});return;
      }
      if (req.headers.origin !== cfg.allowedOrigin || req.headers["sec-fetch-site"] === "cross-site") {
        res.status(403).json({code:"PAYROLL_ORIGIN_DENIED"});return;
      }
      if (!req.is("application/json")) { res.status(415).json({code:"JSON_REQUIRED"});return; }
      const body = req.body as Record<string,unknown> | null;
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).some(k=>k!=="expectedDigest" && k!=="postingDate") ||
          typeof body.expectedDigest!=="string" || !/^[0-9a-f]{64}$/.test(body.expectedDigest) ||
          !calendarDate(body.postingDate)) {
        res.status(400).json({code:"PAYROLL_REQUEST_INVALID"});return;
      }
      const binding = getReadyProdPayrollSettlementRuntime();
      if (!binding || binding.allowedOrigin!==cfg.allowedOrigin) {
        res.status(503).json({code:"PAYROLL_RUNTIME_NOT_BOUND"});return;
      }
      // Recheck the request authorization, active release gate and unchanged
      // server binding before the writer starts and immediately before COMMIT.
      const assertRequestGate=()=>{
        if (!configured() || !isProdPayrollOtpSession(session) ||
            !isPinnedProdPayrollSuperAdmin(actor) ||
            getReadyProdPayrollSettlementRuntime()!==binding)
          throw Error("PAYROLL_ATOMIC_PROD_REQUEST_AUTHORIZATION_CHANGED");
      };
      const result=await postReviewedProdPayrollAccrualTransaction(binding.pool,binding.writer,{
        companyId,runId,expectedDigest:body.expectedDigest,postingDate:body.postingDate,
        actor:{id:actor.id,email:actor.email,role:actor.role},
      },assertRequestGate);
      res.status(200).json({ok:true,companyId,runId,entryId:result.entryId,
        reused:result.reused,accountingPosted:true,salaryPaid:false});
    } catch(error) {
      const failure=safeFailure(error);
      req.log?.warn?.({code:failure.code,...payrollPostingSafeDiagnostic(error)},"PROD Payroll accrual denied or failed");
      res.status(failure.status).json({code:failure.code,message:failure.message});
    }
  });
  return router;
}
