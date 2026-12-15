import { Router, type IRouter } from "express";
import healthRouter from "./health";
import pr147SuperAdminVerificationRouter from "./pr147-super-admin-verification";
import companiesRouter from "./companies";
import payrollRouter from "./payroll";
import hrdRouter from "./hrd-routes";
import bankReconciliationRouter from "./bank-reconciliation";
import reconClassificationRouter from "./recon-classification";
import accountingRouter from "./accounting";
import gojekRentalSuperAdminApprovalRouter from "./gojek-rental-superadmin-approval";
import purchaseWorkflowRouter from "./purchase-workflow";
import businessDashboardRouter from "./business-dashboard";
import localProductionAuthRouter from "./local-production-auth";
import devCustomerInvoiceAttestationRouter from "./dev-customer-invoice-attestation";
import issue238QaOwnerOtpRouter from "./dev-issue238-qa-owner-otp";
import issue238ConsentUiRouter from "./dev-issue238-qa-consent-ui";
import salesCoreRouter from "./sales-core";
import adminRealtimeRouter from "./admin-realtime";
import driverGeofenceRouter from "./driver-geofence";
import legacyReadParityRouter from "./legacy-read-parity";
import aiReviewReadParityRouter from "./ai-review-read-parity";
import cashBankReadParityRouter from "./cash-bank-read-parity";
import scFutureCashPreviewRouter from "./sc-future-cash-preview";
import advanceKasbonReadOnlyRouter from "./advance-kasbon-readonly";
import accountingSettingsReadParityRouter from "./accounting-settings-read-parity";
import fleetIntelligenceRouter from "./fleet-intelligence";
import fleetFinanceIntegrationRouter from "./fleet-finance-integration";
import aiTaskKasbonReadRouter from "./ai-task-kasbon-read";
import devCstKasbonHistoryRouter from "./dev-cst-kasbon-history";
import gmailInvoiceSourceRouter from "./gmail-invoice-source";
import {
  createDevAuthRouter,
  getDevSession,
  getProductionSession,
  getProductionUser,
  isDevelopmentEnvironment,
} from "./dev-auth";
import { pool } from "@workspace/db";
import {
  authorizeRecurringVoid,
  paymentMatchesCompany,
  recurringVoidCompanyId,
  recurringVoidEnabled,
  type RecurringVoidActor,
} from "./recurring-void-guard";

const router: IRouter = Router();

router.get("/", (_request, response) => {
  response.json({ status: "ok", service: "cst-bizportal-api" });
});

router.use(healthRouter);

router.use(createDevAuthRouter());

// DEV-only signed Owner OTP; refuses unless existing signed OTP and explicit feature flags.
// Mount before the generic auth fallback, without changing production sessions.
router.use(devCustomerInvoiceAttestationRouter);
// QA #238: purpose-separated Owner OTP consent; disabled by default.
router.use(issue238QaOwnerOtpRouter);
router.use(issue238ConsentUiRouter);

// Production auth is local to this deployment and is mounted before the
// remaining API-owned routes.
router.use(localProductionAuthRouter);
// Signed Super Admin release evidence is opt-in and disabled outside DEV.
router.use(pr147SuperAdminVerificationRouter);

// Canonical DEV-only document-template API, imported from verified legacy implementation.
// OFF by default; do not activate before signed-session and A4 PDF E2E verification.
router.use((req, res, next) => {
  if (!req.path.startsWith("/settings/documents")) return next();
  if (!isDevelopmentEnvironment() ||
      process.env.BIZPORTAL_DOCUMENT_TEMPLATES_ENABLED_DEV !== "true") {
    res.status(404).json({ error: "Not found" });
    return;
  }
  void import("./dev-document-templates").then(({ default: handler }) => {
    handler(req, res, next);
  }).catch((error) => {
    req.log?.error({ error }, "DEV document template router unavailable");
    if (!res.headersSent) res.status(503).json({ error: "Template API unavailable" });
  });
});


// Read-only Customer AR preview imported from the historical BizPortal source.
// Deliberately OFF until tenant-scope and canonical DEV runtime parity are proven.
router.use((req, res, next) => {
  if (!req.path.startsWith("/sales/customer-invoices/auto-match-preview")) return next();
  if (!isDevelopmentEnvironment() ||
      process.env.BIZPORTAL_CUSTOMER_AR_PREVIEW_ENABLED_DEV !== "true") {
    res.status(404).json({ error: "Not found" });
    return;
  }
  void import("./customer-ar-match-preview").then(({ default: handler }) => {
    handler(req, res, next);
  }).catch((error) => {
    req.log?.error({ error }, "DEV Customer AR preview unavailable");
    if (!res.headersSent) res.status(503).json({ error: "AR preview unavailable" });
  });
});

// PO14 E2E evidence simulator: separate signed Super Admin and isolated QA DB.
router.use((req,res,next)=>{
  if(req.path==="/mkt/admin/po14-e2e-qa"){
    void import("./dev-finance-po14-e2e-qa").then(({default:handler})=>
      handler(req,res,next)).catch(error=>{
      req.log?.error({error},"PO14 QA simulator unavailable");
      if(!res.headersSent)res.status(503).json({error:"PO14 QA unavailable"});
    });
  }else next();
});

// Signed Super Admin approval QA: isolated localhost PostgreSQL only; no bank/GL writes.
router.use((req,res,next)=>{
  if(req.path==='/mkt/admin/payment-approval-qa'){
    void import('./dev-finance-approval-qa').then(({default:handler})=>handler(req,res,next)).catch(error=>{
      req.log?.error({error},'Finance approval QA unavailable');
      if(!res.headersSent)res.status(503).json({error:'Finance approval QA unavailable'});
    });
  }else next();
});

// Canonical vendor invoice/AP services: DEV-only, feature flags OFF by default.
// Standalone runtime does not create GL journals or execute payments.
router.use((req,res,next) => {
  if (req.path.startsWith('/mkt/admin/vendor-invoices/') || (req.method === 'GET' && req.path === '/mkt/admin/vendor-invoices') || req.path.startsWith('/mkt/admin/ap-preparations/') || req.path.startsWith('/mkt/admin/payment-requests/') || req.path === '/mkt/admin/finance-company-selection') {
    void import('./dev-marketplace-finance-writer').then(({default: handler})=>handler(req,res,next)).catch(error=>{
      req.log?.error({error},'Canonical Marketplace finance router unavailable');
      if (!res.headersSent) res.status(503).json({error:'Marketplace finance temporarily unavailable'});
    });
  } else next();
});
router.use('/mkt/vendor-invoice',async(req,res,next)=>{
  // NODE_ENV=production is also used by the built DEV frontend; require the
  // explicitly selected DEV APP_ENV and a separate vendor-invoice flag.
  if (!isDevelopmentEnvironment() || process.env.APP_ENV?.trim().toLowerCase()!=='development' ||
      process.env.BIZPORTAL_MARKETPLACE_VENDOR_INVOICE_ENABLED_DEV!=='true' ||
      process.env.BIZPORTAL_MARKETPLACE_CANONICAL_FINANCE_ENABLED_DEV!=='true') {
    res.status(404).json({error:'Not found'});return;
  }
  try {const {default: handler}=await import('./mktVendorInvoice');handler(req,res,next);}catch(error){
    req.log?.error({error},'Canonical vendor invoice router unavailable');
    if (!res.headersSent) res.status(503).json({error:'Vendor invoice unavailable'});
  }
});

router.post("/auth/email-login", (_request, response) => {
  response.status(404).json({ error: "Not found" });
});

// DEV read-only route uses its own existing signed OTP verification.
router.use(aiTaskKasbonReadRouter);
router.use(devCstKasbonHistoryRouter);
router.use(companiesRouter);
router.use(hrdRouter);
router.use(payrollRouter);
router.use(bankReconciliationRouter);
router.use(reconClassificationRouter);
router.use(gmailInvoiceSourceRouter);
router.use(gojekRentalSuperAdminApprovalRouter);
router.use(accountingRouter);
router.use(purchaseWorkflowRouter);
router.use(businessDashboardRouter);
router.use(salesCoreRouter);
router.use(driverGeofenceRouter);
router.use(adminRealtimeRouter);
router.use(legacyReadParityRouter);
router.use(aiReviewReadParityRouter);
// Signed Owner read-only cash preview must precede the generic cash-bank auth fallback.
router.use(scFutureCashPreviewRouter);
router.use(cashBankReadParityRouter);
router.use(advanceKasbonReadOnlyRouter);
router.use(accountingSettingsReadParityRouter);
router.use("/logistics/fleet", fleetIntelligenceRouter);
router.use("/integrations/fleet", fleetFinanceIntegrationRouter);

router.post("/sport-center/payments/:id/void", async (req, res): Promise<void> => {
  const rawId = req.params.id;
  const paymentId = Number(rawId);
  if (!/^[1-9]\d*$/.test(rawId ?? "") || !Number.isSafeInteger(paymentId)) {
    res.status(400).json({ error: "ID pembayaran tidak valid." });
    return;
  }

  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (reason.length < 10) {
    res.status(400).json({ error: "Alasan void/reversal minimal 10 karakter." });
    return;
  }

  const companyId = recurringVoidCompanyId(req.body?.companyId);
  if (companyId === null) {
    res.status(400).json({ error: "Perusahaan pembayaran wajib dipilih secara eksplisit." });
    return;
  }

  let actor: RecurringVoidActor | null = null;
  try {
    if (isDevelopmentEnvironment()) {
      const user = getDevSession(req);
      if (user) actor = { email: user.email, role: user.role, companyId: user.companyId };
    } else {
      const session = getProductionSession(req);
      if (session) {
        const user = await getProductionUser(session);
        if (user) actor = { email: user.email, role: user.role, companyId: user.companyId };
      }
    }
  } catch (error) {
    req.log.error({ error, paymentId }, "Sport Center payment authorization failed");
    res.status(503).json({ error: "Authorization service unavailable." });
    return;
  }

  if (!actor) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (!authorizeRecurringVoid(actor, companyId)) {
    res.status(403).json({ error: "Hanya owner yang berwenang untuk perusahaan pembayaran ini." });
    return;
  }
  if (!recurringVoidEnabled()) {
    res.status(503).json({ code: "RECURRING_VOID_DISABLED", error: "Pembatalan pembayaran berulang belum diaktifkan." });
    return;
  }

  try {
    // Permission/RLS failures stop the operation before the financial function.
    const ownership = await pool.query<{ company_id: number }>(
      "SELECT company_id FROM sport_center.sport_payments WHERE id=$1 AND company_id=$2",
      [paymentId, companyId],
    );
    if (!paymentMatchesCompany(ownership.rows, companyId)) {
      res.status(404).json({ error: "Pembayaran tidak ditemukan dalam perusahaan aktif." });
      return;
    }
    const result = await pool.query(
      "SELECT sport_center.void_payment_for_recurring_replacement($1, $2, $3) AS audit",
      [paymentId, actor.email, reason],
    );
    res.json(result.rows[0]?.audit ?? null);
  } catch (error) {
    const code = (error as { code?: string }).code;
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("PAYMENT_NOT_FOUND")) {
      res.status(404).json({ error: "Pembayaran tidak ditemukan." });
      return;
    }
    if (message.includes("DUPLICATE_RECURRING_PAYMENT")) {
      res.status(409).json({
        error: "Recurring series ini sudah memiliki pembayaran aktif.",
        code: "DUPLICATE_RECURRING_PAYMENT",
      });
      return;
    }
    if (code === "23505") {
      res.status(409).json({ error: "Pembayaran recurring bentrok dengan transaksi aktif lain." });
      return;
    }
    req.log.error({ error, paymentId }, "Sport Center payment void failed");
    res.status(503).json({ error: "Void/reversal pembayaran belum tersedia." });
  }
});

router.use((_request, response) => {
  response.status(404).json({
    error: "Endpoint tidak tersedia di backend mandiri CST-BIZPORTAL",
    code: "BIZPORTAL_LOCAL_ENDPOINT_NOT_FOUND",
  });
});

export default router;
