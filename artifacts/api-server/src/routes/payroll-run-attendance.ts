import type { IRouter, Request, Response } from "express";
import type { PayrollDbClient } from "@workspace/db";
import { isDevelopmentEnvironment, isSignedOtpDevEnabled, type DevAuthUser } from "./dev-auth";
import { getPayrollPool, payrollDedicatedEnabled, setPayrollCompanyScope } from "./payroll-db";
import { payrollAttendanceFeatureFlagEnabled } from "./payroll-attendance";
import { payrollDevReaderSafeReason } from "./payroll-dev-reader-safe-error";

type ScopedRequest = Request & {
  payrollActor?: DevAuthUser;
  payrollCompanyId?: number;
  payrollSignedSession?: boolean;
};
type Availability = "ready" | "disabled" | "unsigned" | "forbidden" | "reader_unavailable";
function availability(req: ScopedRequest): Availability {
  if (process.env.APP_ENV !== "development" || !isDevelopmentEnvironment() ||
      !payrollAttendanceFeatureFlagEnabled()) return "disabled";
  if (req.payrollSignedSession !== true) return "unsigned";
  if (!["owner", "super_admin"].includes(req.payrollActor?.role?.trim().toLowerCase() ?? "") ||
      !isSignedOtpDevEnabled()) return "forbidden";
  try { return payrollDedicatedEnabled() ? "ready" : "reader_unavailable"; }
  catch { return "reader_unavailable"; }
}

/** Read availability only; never creates a pool or enables a Payroll writer. */
export function canPreviewRunAttendance(req: ScopedRequest): boolean {
  return availability(req) === "ready";
}

const countFields = ["recordedDays", "attendedDays", "lateDays", "sickDays", "permittedDays",
  "leaveDays", "absentDays", "simulatedDays"] as const;
type AttendanceCounts = Record<typeof countFields[number], number>;
type AttendanceRow = AttendanceCounts & { employeeId: number; employeeName: string };
const emptyCounts = (): AttendanceCounts => ({ recordedDays: 0, attendedDays: 0, lateDays: 0,
  sickDays: 0, permittedDays: 0, leaveDays: 0, absentDays: 0, simulatedDays: 0 });

/** Mounted behind the existing signed actor/company authorization. All statuses
 * use the persisted run roster. This is current attendance context, never an
 * approval snapshot or a new salary calculation. No write endpoint is exposed. */
export function registerPayrollRunAttendanceRoutes(router: IRouter): void {
  router.get("/payroll/runs/:id/attendance-preview", async (req: ScopedRequest, res: Response): Promise<void> => {
    res.setHeader("Cache-Control", "no-store");
    const available = availability(req);
    if (available !== "ready") {
      const status = available === "disabled" ? 404 : available === "unsigned" ? 401 :
        available === "forbidden" ? 403 : 503;
      res.status(status).json({ code: "PAYROLL_RUN_ATTENDANCE_UNAVAILABLE",
        message: available === "reader_unavailable" ? "Koneksi baca-saja Payroll DEV belum tersedia." :
          "Rekap absensi Payroll memerlukan sesi OTP Owner/Super Admin dan fitur DEV yang tersedia." });
      return;
    }
    const raw = req.params.id;
    const runId = typeof raw === "string" && /^[1-9][0-9]*$/.test(raw) ? Number(raw) : NaN;
    const companyId = req.payrollCompanyId;
    if (!Number.isSafeInteger(runId) || runId < 1 || !Number.isSafeInteger(companyId) ||
        !companyId || companyId < 1 || Object.keys(req.query).some(key => key !== "companyId")) {
      res.status(400).json({ code: "PAYROLL_RUN_ATTENDANCE_SCOPE_INVALID",
        message: "Periode atau lingkup perusahaan tidak valid." });
      return;
    }
    let client: PayrollDbClient | undefined;
    let started = false;
    try {
      client = await getPayrollPool().connect();
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      started = true;
      await setPayrollCompanyScope(client, companyId);
      const run = await client.query(
        `SELECT id,month,year,status,posting_status FROM public.payroll_runs
          WHERE company_id=$1 AND id=$2 LIMIT 1`, [companyId, runId]);
      if (run.rowCount !== 1) {
        await client.query("COMMIT"); started = false;
        res.status(404).json({ code: "PAYROLL_RUN_ATTENDANCE_RUN_NOT_FOUND",
          message: "Periode tidak ditemukan di perusahaan ini." });
        return;
      }
      const year = Number(run.rows[0].year), month = Number(run.rows[0].month);
      if (!Number.isInteger(year) || year < 2020 || year > 2100 ||
          !Number.isInteger(month) || month < 1 || month > 12 ||
          typeof run.rows[0].status !== "string" || typeof run.rows[0].posting_status !== "string")
        throw Error("PAYROLL_RUN_ATTENDANCE_PERIOD_INVALID");
      const monthStart = `${year}-${String(month).padStart(2, "0")}-01`;
      const nextMonth = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
      const records = await client.query(
        `WITH roster AS (
           SELECT DISTINCT pi.employee_id
             FROM public.payroll_items pi
             JOIN public.payroll_runs r ON r.id=pi.run_id AND r.company_id=$1
            WHERE pi.run_id=$2
         )
         SELECT roster.employee_id AS "employeeId",e.id AS "scopedEmployeeId",
                btrim(coalesce(e.first_name,'') || ' ' || coalesce(e.last_name,'')) AS "employeeName",
                count(a.id)::integer AS "recordedDays",
                count(a.id) FILTER (WHERE a.status IN ('present','late'))::integer AS "attendedDays",
                count(a.id) FILTER (WHERE a.status='late')::integer AS "lateDays",
                count(a.id) FILTER (WHERE a.status='sick')::integer AS "sickDays",
                count(a.id) FILTER (WHERE a.status='permitted')::integer AS "permittedDays",
                count(a.id) FILTER (WHERE a.status='leave')::integer AS "leaveDays",
                count(a.id) FILTER (WHERE a.status='absent')::integer AS "absentDays",
                count(a.id) FILTER (WHERE a.notes LIKE 'SIMULASI DEV:%')::integer AS "simulatedDays"
           FROM roster
           LEFT JOIN public.employees e ON e.id=roster.employee_id AND e.company_id=$1
           LEFT JOIN public.payroll_attendance_days a
             ON a.employee_id=roster.employee_id AND a.company_id=$1
            AND a.attendance_date >= $3::date AND a.attendance_date < $4::date
          GROUP BY roster.employee_id,e.id,e.first_name,e.last_name
          ORDER BY "employeeName",roster.employee_id`, [companyId, runId, monthStart, nextMonth]);
      const rows: AttendanceRow[] = records.rows.map(record => {
        const employeeId = Number(record.employeeId);
        // Preserve historical employees, but never borrow a name from another
        // company or silently report an incomplete/corrupt run roster.
        if (!Number.isSafeInteger(employeeId) || employeeId < 1 ||
            Number(record.scopedEmployeeId) !== employeeId)
          throw Error("PAYROLL_RUN_ATTENDANCE_ROSTER_INVALID");
        const counts = emptyCounts();
        for (const key of countFields) {
          const value = record[key];
          if (!Number.isSafeInteger(value) || value < 0) throw Error("PAYROLL_RUN_ATTENDANCE_COUNTS_INVALID");
          counts[key] = value;
        }
        if (counts.lateDays > counts.attendedDays || counts.simulatedDays > counts.recordedDays ||
            counts.recordedDays !== counts.attendedDays + counts.sickDays + counts.permittedDays + counts.leaveDays + counts.absentDays)
          throw Error("PAYROLL_RUN_ATTENDANCE_COUNTS_INVALID");
        return { employeeId, employeeName: String(record.employeeName || `Karyawan ${employeeId}`), ...counts };
      });
      const totals = rows.reduce((total, row) => {
        for (const key of countFields) {
          total[key] += row[key];
          if (!Number.isSafeInteger(total[key])) throw Error("PAYROLL_RUN_ATTENDANCE_COUNTS_INVALID");
        }
        if (row.recordedDays > 0) total.employeesWithRecords++;
        return total;
      }, { employeeCount: rows.length, employeesWithRecords: 0, ...emptyCounts() });
      await client.query("COMMIT"); started = false;
      res.json({ companyId, runId, year, month, runStatus: run.rows[0].status,
        postingStatus: run.rows[0].posting_status, rows, totals, readOnly: true,
        attendanceIsPayEvidence: false, attendanceAffectsSalaryCalculation: false, isApprovalSnapshot: false });
    } catch (error) {
      if (started && client) try { await client.query("ROLLBACK"); } catch { /* original failure wins */ }
      req.log?.error?.({ companyId, runId, reason: payrollDevReaderSafeReason(error) }, "Payroll run attendance read failed");
      res.status(503).json({ code: "PAYROLL_RUN_ATTENDANCE_READ_UNAVAILABLE",
        message: "Rekap absensi periode ini belum dapat dimuat. Tidak ada data yang diubah." });
    } finally { client?.release(); }
  });
}
