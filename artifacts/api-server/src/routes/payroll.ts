import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { pool } from "@workspace/db";
import { buildPayrollPreview, type PayrollPreviewItem } from "./payroll-preview";
import { createPayrollAtomicAccountingRouter, payrollAtomicAccountingReady } from "./payroll-accounting-http";
import { createProdPayrollAtomicAccountingRouter, prodPayrollAccountingReady } from "./payroll-prod-accounting-http";
import { createProdPayrollApprovalRouter, prodPayrollApprovalReady } from "./payroll-prod-approval-mount";
import {createProdPayrollDraftRouter,prodPayrollDraftReady,prodPayrollDraftActorAllowed} from "./payroll-prod-draft-http";
import { isProdPayrollOtpSession, isPinnedProdPayrollAuthority, PROD_PAYROLL_COMPANY_ID } from "./payroll-prod-otp-policy";
import { createPayrollFinancialPeriodRouter } from "./payroll-financial-period-http";
import { getPayrollPool, payrollScopedQuery, setPayrollCompanyScope, payrollDedicatedEnabled } from "./payroll-db";
import { authorizePayrollCompany } from "./payroll-access";
import { registerPayrollSetupReadinessRoutes } from "./payroll-setup-readiness";
import { registerEffectiveSetupPreviewRoutes, canPreviewEffectiveSetup, payrollPreviewAvailability } from "./payroll-setup-effective-routes";
import { registerPayrollProdConnectionPreflightRoutes } from "./payroll-prod-connection-preflight";
import {registerStandalonePayrollComponents,canReviewDevPayrollComponents,canWriteDevPayrollComponents} from "./payroll-standalone-components";
import { registerPayrollKasbonAutoRoutes } from "./payroll-kasbon-automatic-routes";
import {registerPayrollLegacySalaryComparisonRoutes} from "./payroll-legacy-salary-comparison";
import {registerPayrollBulkSetupRoutes} from "./payroll-bulk-setup";
import { registerPayrollAttendanceRoutes } from "./payroll-attendance";
import { registerPayrollRunAttendanceRoutes, canPreviewRunAttendance } from "./payroll-run-attendance";
import { registerDevPayrollApproval, canReviewDevPayrollApproval } from "./payroll-dev-approval-mount";
import { readPayrollSuperAdminApprovalReceipt, PAYROLL_SUPER_ADMIN_APPROVAL_MARKER } from "./payroll-super-admin-approval-receipt";
import { createPayrollDraftInTransaction } from "./payroll-draft-core";
import { getDevSession, getProductionSession, getProductionUser, isDevelopmentEnvironment, isSignedOtpDevEnabled, type DevAuthUser } from "./dev-auth";

/**
 * Standalone Payroll adapter: scoped reads and opt-in DEV-only Draft writes.
 * Production writes, calculation, kasbon settlement and accounting posting remain disabled.
 * DO NOT fabricate calculated or paid statuses from a reduced implementation.
 */
const router: IRouter = Router();
type PayrollRequest = Request & { payrollActor?: DevAuthUser; payrollCompanyId?: number; payrollSignedSession?: boolean; payrollProdOtpVerified?: boolean };
async function authorize(request: PayrollRequest, response: Response, next: NextFunction): Promise<void> {
  try {
    // BizPortal uses Supabase-exchanged application sessions in both DEV and PROD.
    // The isolated DEV cookie remains an explicit development-only fallback.
    const session = getProductionSession(request);
    const actor = session
      ? await getProductionUser(session)
      : isDevelopmentEnvironment() ? getDevSession(request) : null;
    if (!actor) { response.status(401).json({ message: "Sesi tidak tersedia." }); return; }
    const companyId = authorizePayrollCompany(actor, request.query.companyId);
    if (companyId === null) { response.status(403).json({ message: "Akses payroll perusahaan ditolak." }); return; }
    request.payrollActor = actor;
    request.payrollSignedSession = session !== null && session !== undefined;
    request.payrollCompanyId = companyId;
    request.payrollProdOtpVerified = isProdPayrollOtpSession(session) && isPinnedProdPayrollAuthority(actor) && companyId===PROD_PAYROLL_COMPANY_ID;
    next();
  } catch (error) {
    request.log.error({ error }, "Payroll authorization error");
    response.status(503).json({ message: "Otorisasi payroll tidak tersedia." });
  }
}

const positiveId = (raw: unknown): number | null => {
  if (typeof raw !== "string") return null;
  if (!raw || !/^[1-9][0-9]*$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
};
function serializeRun(row: Record<string, unknown>) {
  const status = String(row.status ?? "draft");
  const accountingId = row.accounting_entry_id;
  const paymentId = row.payment_entry_id;
  let integrityError: string | null = null;
  if (status === "approved" && !accountingId) integrityError = "Payroll disetujui tanpa jurnal akrual.";
  if (status === "paid" && (!accountingId || !paymentId)) integrityError = "Payroll dibayar tanpa jurnal lengkap.";
  // Restore the legacy read-only receipt distinction without exposing raw notes.
  // A parsed marker is recorded evidence, not a new approval or payment decision.
  const receipt = readPayrollSuperAdminApprovalReceipt(row.notes, row.approved_at, status);
  return {
    approvalType: receipt ? (receipt.actorRole ?? "super_admin") : null,
    approvedAt: receipt ? String(row.approved_at) : null,
    id: Number(row.id),
    companyId: Number(row.company_id),
    month: Number(row.month),
    year: Number(row.year),
    status,
    postingStatus: String(row.posting_status ?? "pending"),
    integrityError,
  };
}

// Each legacy financial writer retains its own verified-session, origin, and DEV gates.
router.use(createPayrollAtomicAccountingRouter());
router.use(createProdPayrollAtomicAccountingRouter());
router.use(createProdPayrollApprovalRouter());
router.use(createProdPayrollDraftRouter());
router.use(createPayrollFinancialPeriodRouter());
router.use("/payroll", authorize);
registerPayrollAttendanceRoutes(router);
registerPayrollRunAttendanceRoutes(router);
// Stage-one PROD readiness: aggregate-only, default OFF; no payroll writers.
registerPayrollSetupReadinessRoutes(router);
registerEffectiveSetupPreviewRoutes(router);
registerStandalonePayrollComponents(router);
registerPayrollBulkSetupRoutes(router);
registerPayrollKasbonAutoRoutes(router);
registerPayrollLegacySalaryComparisonRoutes(router);
registerDevPayrollApproval(router);
// Port exact legacy read-only scoped PROD connection diagnostic; write paths remain disabled.
registerPayrollProdConnectionPreflightRoutes(router);

router.get("/payroll/runs", async (req: PayrollRequest, res): Promise<void> => {
  const companyId = req.payrollCompanyId!;
  try {
    const rows = await payrollScopedQuery(companyId,
      `SELECT id, company_id, month, year, status, posting_status, accounting_entry_id, payment_entry_id, notes, approved_at
         FROM public.payroll_runs WHERE company_id = $1
        ORDER BY year DESC, month DESC, id DESC LIMIT 250`,
      [companyId],
    );
    res.json({ runs: rows.rows.map(serializeRun) });
  } catch (error) {
    req.log.error({ error, companyId }, "Payroll runs read failed");
    res.status(503).json({ message: "Riwayat payroll tidak dapat dimuat." });
  }
});

router.get("/payroll/runs/:id", async (req: PayrollRequest, res): Promise<void> => {
  const companyId = req.payrollCompanyId!;
  const runId = positiveId(req.params.id);
  if (!runId) { res.status(400).json({ message: "ID payroll tidak valid." }); return; }
  try {
    const result = await payrollScopedQuery(companyId,
      `SELECT id, company_id, month, year, status, posting_status, accounting_entry_id, payment_entry_id, notes, approved_at
         FROM public.payroll_runs WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, runId],
    );
    if (!result.rowCount) { res.status(404).json({ message: "Periode tidak ditemukan di perusahaan ini." }); return; }
    const items = await payrollScopedQuery(companyId,
      `SELECT pi.id, pi.employee_id, pi.base_salary, pi.allowance, pi.gross_salary,
              pi.kasbon_deduction, pi.total_deductions, pi.net_salary,
              pi.bpjs_jht_employee, pi.bpjs_kes_employee, pi.pph21, pi.other_deductions,
              pi.is_paid, pi.paid_at, pi.paid_by,
              e.first_name, e.last_name
         FROM public.payroll_items pi
         JOIN public.employees e ON e.id = pi.employee_id AND e.company_id = $1
        WHERE pi.run_id = $2 ORDER BY e.first_name, e.last_name, pi.id`,
      [companyId, runId],
    );
    const run = serializeRun(result.rows[0]);
    res.json({
      run,
      integrityError: run.integrityError,
      items: items.rows.map((row) => ({
        item: {
          id: Number(row.id), employeeId: Number(row.employee_id),
          baseSalary: row.base_salary, allowance: row.allowance,
          grossSalary: row.gross_salary, kasbonDeduction: row.kasbon_deduction,
          bpjsJhtEmployee: row.bpjs_jht_employee, bpjsKesEmployee: row.bpjs_kes_employee,
          pph21: row.pph21, otherDeductions: row.other_deductions,
          totalDeductions: row.total_deductions, netSalary: row.net_salary,
          isPaid: row.is_paid === true, paidAt: row.paid_at ?? null, paidBy: row.paid_by ?? null,
        },
        employee: { firstName: row.first_name, lastName: row.last_name },
      })),
    });
  } catch (error) {
    req.log.error({ error, companyId, runId }, "Payroll run detail read failed");
    res.status(503).json({ message: "Rincian payroll tidak dapat dimuat." });
  }
});

// Approval preview is DEV-only; approval itself is separately gated on the
// selected run. Calculation, salary disbursement and posting remain closed.
router.get("/payroll/capabilities", (req: PayrollRequest, res) => {
  const prodDraft=req.payrollProdOtpVerified===true&&prodPayrollDraftActorAllowed(req.payrollActor)&&prodPayrollDraftReady();
  res.json({
    companyId: req.payrollCompanyId,
    canCreateDraft: prodDraft||(isDevelopmentEnvironment()
      && process.env.PAYROLL_DEV_DRAFT_ENABLED === "true"
      && ["admin", "owner", "super_admin"].includes(req.payrollActor?.role.toLowerCase() ?? "")),
    ...(prodDraft?{draftEnvironment:"production"}:{}),
    // The legacy master-salary import is retired even if its old flag is set.
    canGenerate: false,
    canEditItems: isDevelopmentEnvironment()
      && process.env.PAYROLL_DEV_ITEM_EDIT_ENABLED === "true"
      && ["admin", "owner", "super_admin"].includes(req.payrollActor?.role.toLowerCase() ?? ""),
    canPreviewSetup: prodDraft||canPreviewEffectiveSetup(req.payrollActor?.role),
    canPreviewRunAttendance: canPreviewRunAttendance(req),
    canReviewComponents: canReviewDevPayrollComponents(req.payrollActor?.role),
    canEditComponents: canWriteDevPayrollComponents(req.payrollActor?.role),
    previewSetupStatus: prodDraft?"ready":payrollPreviewAvailability(req.payrollActor?.role),
    canPreview: isDevelopmentEnvironment()
      && process.env.PAYROLL_DEV_CALC_PREVIEW_ENABLED === "true"
      && ["owner", "super_admin"].includes(req.payrollActor?.role.toLowerCase() ?? "")
      && (req.payrollActor?.role.toLowerCase() !== "owner" || req.payrollActor.companyId === req.payrollCompanyId)
      && payrollDedicatedEnabled(),
    canReviewApproval: canReviewDevPayrollApproval(req) || (req.payrollProdOtpVerified===true && prodPayrollApprovalReady()),
    canRegisterFinancialPeriod: process.env.APP_ENV === "development"
      && process.env.PAYROLL_DEV_FINANCIAL_SETUP_ENABLED === "true"
      && !!process.env.PAYROLL_DEV_FINANCIAL_SETUP_ALLOWED_ORIGIN?.trim()
      && isSignedOtpDevEnabled() && req.payrollSignedSession === true
      && req.payrollActor?.role === "super_admin" && payrollDedicatedEnabled(),
    canPostAccounting: (isDevelopmentEnvironment()
      && req.payrollActor?.role.toLowerCase() === "super_admin"
      && req.payrollSignedSession === true && payrollAtomicAccountingReady())
      || (req.payrollProdOtpVerified === true && prodPayrollAccountingReady()),
    canCalculate: false,
    canApprove: false,
    canPay: false,
  });
});

/**
 * DEV-only opt-in. No payroll_items, cash-advance, payment or journal writes.
 * Serializes duplicate period creation with a transaction-scoped advisory lock.
 */
router.post("/payroll/runs", async (req: PayrollRequest, res): Promise<void> => {
  if (!isDevelopmentEnvironment() || process.env.PAYROLL_DEV_DRAFT_ENABLED !== "true") {
    res.status(501).json({ message: "Pembuatan draft payroll belum diaktifkan untuk lingkungan ini." });
    return;
  }
  if (!["admin", "owner", "super_admin"].includes(req.payrollActor?.role.toLowerCase() ?? "")) {
    res.status(403).json({ message: "Tidak berwenang membuat periode payroll." });
    return;
  }
  const { month, year, notes } = req.body ?? {};
  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(year) || year < 2020 || year > 2100
    || (notes !== undefined && (typeof notes !== "string" || notes.length > 500 || notes.includes(PAYROLL_SUPER_ADMIN_APPROVAL_MARKER)))) {
    res.status(400).json({ message: "Bulan, tahun, atau catatan tidak valid." });
    return;
  }
  const companyId = req.payrollCompanyId!;
  try {
    const client = await getPayrollPool().connect();
    let activeTransaction = false;
    try {
      await client.query("BEGIN");
      activeTransaction = true;
      await setPayrollCompanyScope(client, companyId);
      const created=await createPayrollDraftInTransaction(client,{companyId,month,year,notes});
      if(created.kind==="exists"){
        await client.query("ROLLBACK");
        activeTransaction=false;
        res.status(409).json({ message: "Periode payroll perusahaan ini sudah ada." });return;
      }
      await client.query("COMMIT");
      activeTransaction = false;
      res.status(201).json({ run: serializeRun(created.row) });
    } catch (error) {
      if (activeTransaction) {
        try { await client.query("ROLLBACK"); } catch (rollbackError) {
          req.log.error({ rollbackError }, "Payroll draft rollback failed");
        }
      }
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    req.log.error({ error, companyId }, "Payroll draft create failed");
    res.status(503).json({ message: "Draft payroll tidak dapat dibuat." });
  }
});
/** DEV-only, opt-in: create missing employee items without rewriting existing amounts. */
router.post("/payroll/runs/:id/generate-items", (req: PayrollRequest, res): void => {
  res.setHeader("Cache-Control", "no-store");
  // Preserve the existing closed PROD contract; restore the retired DEV path.
  if (!isDevelopmentEnvironment()) {
    res.status(501).json({ message: "Generate payroll belum diaktifkan di lingkungan ini." });
    return;
  }
  if (!["admin", "owner", "super_admin"].includes(req.payrollActor?.role.toLowerCase() ?? "")) {
    res.status(403).json({ message: "Tidak berwenang memuat karyawan ke payroll." });
    return;
  }
  // employees.salary may include meal allowance or a historical daily-rate total.
  // Never convert it into base_salary or imply that unknown deductions are zero.
  // No SQL, no shared pool, and no legacy flag can reopen this retired endpoint.
  res.status(410).json({
    code: "PAYROLL_LEGACY_GENERATE_RETIRED",
    message: "Muat Karyawan Aktif dari master gaji lama telah dinonaktifkan. Lengkapi Gaji, Tunjangan dan Potongan, lalu periksa Pratinjau Gaji & Kasbon. Tidak ada data yang diubah.",
  });
});
/**
 * DEV-only edits to non-kasbon salary fields. Recompute net in one transaction.
 * Do not settle advances or post any ledger changes.
 */
router.patch("/payroll/runs/:id/items/:itemId", async (req: PayrollRequest, res): Promise<void> => {
  if (!isDevelopmentEnvironment() || process.env.PAYROLL_DEV_ITEM_EDIT_ENABLED !== "true") {
    res.status(501).json({ message: "Edit komponen gaji belum diaktifkan." }); return;
  }
  if (!["admin", "owner", "super_admin"].includes(req.payrollActor?.role.toLowerCase() ?? "")) {
    res.status(403).json({ message: "Tidak berwenang mengubah gaji." }); return;
  }
  const runId = positiveId(req.params.id);
  const itemId = positiveId(req.params.itemId);
  if (!runId || !itemId) { res.status(400).json({ message: "ID payroll/item tidak valid." }); return; }

  const fields = ["baseSalary", "allowance", "bpjsJhtEmployee", "bpjsKesEmployee", "pph21", "otherDeductions"] as const;
  const data = req.body;
  if (!data || typeof data !== "object" || Array.isArray(data) ||
      Object.keys(data).length === 0 || Object.keys(data).some((key) => !fields.includes(key as typeof fields[number]))) {
    res.status(400).json({ message: "Hanya komponen gaji yang diizinkan dapat diubah." }); return;
  }
  const updates: Record<string, number> = {};
  for (const field of fields) {
    if (!(field in data)) continue;
    const raw = data[field];
    if ((typeof raw !== "number" && typeof raw !== "string") ||
        (typeof raw === "string" && !/^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,2})?$/.test(raw)) ||
        raw === "") {
      res.status(400).json({ message: `Nilai ${field} tidak valid.` }); return;
    }
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000_000_000 ||
        Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001) {
      res.status(400).json({ message: `Nilai ${field} harus positif dan maksimal dua desimal.` }); return;
    }
    updates[field] = amount;
  }

  const companyId = req.payrollCompanyId!;
  try {
    const client = await pool.connect();
    let activeTransaction = false;
    try {
      await client.query("BEGIN");
      activeTransaction = true;
      await client.query("SELECT pg_advisory_xact_lock($1::integer, $2::integer)", [companyId, -runId]);
      const run = await client.query(
        "SELECT id, status FROM public.payroll_runs WHERE company_id = $1 AND id = $2 FOR UPDATE", [companyId, runId],
      );
      if (!run.rowCount) {
        await client.query("ROLLBACK"); activeTransaction = false;
        res.status(404).json({ message: "Periode bukan milik perusahaan ini." }); return;
      }
      if (run.rows[0].status !== "draft") {
        await client.query("ROLLBACK"); activeTransaction = false;
        res.status(409).json({ message: "Item hanya dapat diubah ketika periode Draft." }); return;
      }
      const itemResult = await client.query(
        `SELECT pi.id, pi.base_salary, pi.allowance, pi.bpjs_jht_employee, pi.bpjs_kes_employee,
                pi.pph21, pi.other_deductions, pi.kasbon_deduction
         FROM public.payroll_items pi
         JOIN public.employees e ON e.id = pi.employee_id AND e.company_id = $1
         WHERE pi.id = $2 AND pi.run_id = $3 FOR UPDATE OF pi`,
        [companyId, itemId, runId],
      );
      if (!itemResult.rowCount) {
        await client.query("ROLLBACK"); activeTransaction = false;
        res.status(404).json({ message: "Item bukan milik perusahaan ini." }); return;
      }
      const item = itemResult.rows[0];
      const take = (field: typeof fields[number], column: string) => updates[field] ?? Number(item[column]);
      const base = take("baseSalary", "base_salary");
      const allowance = take("allowance", "allowance");
      const bpjsJht = take("bpjsJhtEmployee", "bpjs_jht_employee");
      const bpjsKes = take("bpjsKesEmployee", "bpjs_kes_employee");
      const pph21 = take("pph21", "pph21");
      const other = take("otherDeductions", "other_deductions");
      const kasbon = Number(item.kasbon_deduction);
      const gross = base + allowance;
      const deductions = bpjsJht + bpjsKes + pph21 + other + kasbon;
      const net = gross - deductions;
      if (![gross, deductions, net].every(Number.isFinite) || net < 0) {
        await client.query("ROLLBACK"); activeTransaction = false;
        res.status(409).json({ message: "Potongan lebih besar dari gaji kotor." }); return;
      }
      const result = await client.query(
        `UPDATE public.payroll_items
         SET base_salary=$1, allowance=$2, bpjs_jht_employee=$3, bpjs_kes_employee=$4,
             pph21=$5, other_deductions=$6, gross_salary=$7, total_deductions=$8, net_salary=$9
         WHERE id=$10 AND run_id=$11 RETURNING id, base_salary, allowance, gross_salary,
             total_deductions, net_salary, kasbon_deduction`,
        [base, allowance, bpjsJht, bpjsKes, pph21, other, gross, deductions, net, itemId, runId],
      );
      await client.query("COMMIT");
      activeTransaction = false;
      res.json({ item: result.rows[0] });
    } catch (error) {
      if (activeTransaction) {
        try { await client.query("ROLLBACK"); } catch (rollbackError) {
          req.log.error({ rollbackError }, "Payroll item edit rollback failed");
        }
      }
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    req.log.error({ error, companyId, runId, itemId }, "Payroll item edit failed");
    res.status(503).json({ message: "Item payroll tidak dapat diubah." });
  }
});

/** DEV-only pure salary arithmetic preview. Not Calculate/Review/Approval.
 * Reuses the persisted item arithmetic with integer cents. No deductions are
 * invented; no advance, reservation, journal or salary table is modified.
 */
router.get("/payroll/runs/:id/calculation-preview", async (req: PayrollRequest, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  if (!isDevelopmentEnvironment() || process.env.PAYROLL_DEV_CALC_PREVIEW_ENABLED !== "true") {
    res.status(404).json({ message: "Pratinjau perhitungan Payroll tidak tersedia." });
    return;
  }
  if (!["owner", "super_admin"].includes(req.payrollActor?.role.toLowerCase() ?? "")) {
    res.status(403).json({ message: "Pratinjau komponen gaji memerlukan Super Admin." });
    return;
  }
  if (req.payrollActor?.role.toLowerCase() === "owner" &&
      req.payrollActor.companyId !== req.payrollCompanyId) {
    res.status(403).json({ message: "Akses pratinjau perusahaan ini ditolak." });
    return;
  }
  if (!payrollDedicatedEnabled()) {
    res.status(503).json({ message: "Koneksi Payroll baca-saja khusus belum tersedia." });
    return;
  }
  const runId = positiveId(req.params.id);
  if (!runId) { res.status(400).json({ message: "ID Payroll tidak valid." }); return; }
  const companyId = req.payrollCompanyId!;
  try {
    const run = await payrollScopedQuery(companyId,
      "SELECT id,status FROM public.payroll_runs WHERE company_id=$1 AND id=$2 LIMIT 1",
      [companyId, runId]);
    if (run.rowCount !== 1) {
      res.status(404).json({ message: "Payroll tidak ditemukan di perusahaan ini." });
      return;
    }
    if (!["draft", "calculated", "reviewed"].includes(String(run.rows[0].status))) {
      res.status(409).json({ message: "Periode tidak dapat dipratinjau untuk penghitungan." });
      return;
    }
    const result = await payrollScopedQuery(companyId, `
      SELECT pi.id,pi.employee_id AS "employeeId",pi.base_salary::text AS "baseSalary",
        pi.allowance::text AS allowance,pi.gross_salary::text AS "grossSalary",
        pi.bpjs_jht_employee::text AS "bpjsJhtEmployee",
        pi.bpjs_kes_employee::text AS "bpjsKesEmployee",pi.pph21::text AS pph21,
        pi.other_deductions::text AS "otherDeductions",
        pi.kasbon_deduction::text AS "kasbonDeduction",
        pi.total_deductions::text AS "totalDeductions",pi.net_salary::text AS "netSalary"
      FROM public.payroll_items pi
      JOIN public.employees e ON e.id=pi.employee_id AND e.company_id=$1
      WHERE pi.run_id=$2 ORDER BY pi.id LIMIT 1000`, [companyId, runId]);
    const items: PayrollPreviewItem[] = result.rows.map(row => ({
      id:Number(row.id),employeeId:Number(row.employeeId),
      baseSalary:String(row.baseSalary),allowance:String(row.allowance),
      grossSalary:String(row.grossSalary),bpjsJhtEmployee:String(row.bpjsJhtEmployee),
      bpjsKesEmployee:String(row.bpjsKesEmployee),pph21:String(row.pph21),
      otherDeductions:String(row.otherDeductions),kasbonDeduction:String(row.kasbonDeduction),
      totalDeductions:String(row.totalDeductions),netSalary:String(row.netSalary),
    }));
    if (!items.length || items.length===1000) {
      res.status(409).json({ message: "Roster Payroll belum lengkap atau terlalu besar." });
      return;
    }
    const preview = buildPayrollPreview(items);
    res.status(200).json({ companyId, runId, status:run.rows[0].status,
      ...preview, readOnly:true, canCalculate:false, canApprove:false, canPostJournal:false, canPay:false });
  } catch {
    res.status(503).json({ message: "Pratinjau Payroll tidak tersedia. Data tidak diubah." });
  }
});

router.post("/payroll/runs/:id/calculate", (_req, res) => {
  res.status(501).json({ message: "Perhitungan kasbon belum diporting dan belum diverifikasi." });
});

export default router;
