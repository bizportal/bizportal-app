import { type IRouter, type Request, type Response } from "express";
import { getPayrollPool, payrollDedicatedEnabled, setPayrollCompanyScope } from "./payroll-db";
import { isDevelopmentEnvironment, isSignedOtpDevEnabled, type DevAuthUser } from "./dev-auth";

const STATUSES = ["present", "late", "sick", "permitted", "leave", "absent"] as const;
export type PayrollAttendanceStatus = typeof STATUSES[number];

type AttendanceRequest = Request & {
  payrollActor?: DevAuthUser;
  payrollCompanyId?: number;
  payrollSignedSession?: boolean;
};

type AttendanceInput = {
  status: PayrollAttendanceStatus;
  checkIn: string | null;
  checkOut: string | null;
  notes: string | null;
};

export function validAttendanceDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^20\d{2}-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/.test(value)) return false;
  const date = new Date(value + "T00:00:00.000Z");
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function validTime(value: unknown): value is string {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function validateAttendanceInput(raw: unknown): AttendanceInput | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const allowed = ["status", "checkIn", "checkOut", "notes"];
  if (Object.keys(body).some((key) => !allowed.includes(key))) return null;
  if (typeof body.status !== "string" || !STATUSES.includes(body.status as PayrollAttendanceStatus)) return null;

  const attended = body.status === "present" || body.status === "late";
  const checkIn = body.checkIn === "" || body.checkIn == null ? null : body.checkIn;
  const checkOut = body.checkOut === "" || body.checkOut == null ? null : body.checkOut;
  if (attended) {
    if (!validTime(checkIn) || !validTime(checkOut) || checkOut <= checkIn) return null;
  } else if (checkIn !== null || checkOut !== null) {
    return null;
  }

  let notes: string | null = null;
  if (body.notes !== undefined && body.notes !== null && body.notes !== "") {
    if (typeof body.notes !== "string" || body.notes.trim().length > 500) return null;
    notes = body.notes.trim();
  }
  return { status: body.status as PayrollAttendanceStatus, checkIn, checkOut, notes };
}

export function attendanceIsPayrollEligible(employee: { firstName: string; lastName: string }): boolean {
  return `${employee.firstName} ${employee.lastName}`.trim().toLowerCase() !== "test kasbon";
}

/** DEV attendance is on by default; an explicit "false" is the emergency kill switch. */
export function payrollAttendanceFeatureFlagEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.PAYROLL_DEV_ATTENDANCE_ENABLED?.trim().toLowerCase() !== "false";
}

function enabled(): boolean {
  return process.env.APP_ENV?.trim().toLowerCase() === "development"
    && isDevelopmentEnvironment()
    && payrollAttendanceFeatureFlagEnabled()
    && payrollDedicatedEnabled();
}

function canEdit(req: AttendanceRequest): boolean {
  return enabled()
    && req.payrollSignedSession === true
    && isSignedOtpDevEnabled()
    && ["owner", "super_admin"].includes(req.payrollActor?.role?.trim().toLowerCase() ?? "");
}

function unavailable(res: Response, write = false): void {
  res.status(write ? 501 : 404).json({
    message: "Register Absensi Payroll hanya tersedia setelah fitur DEV dan koneksi Payroll khusus diaktifkan.",
  });
}

function invalidRequest(res: Response): void {
  res.status(400).json({ message: "Tanggal, status, atau jam absensi tidak valid." });
}

function jakartaToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

export function registerPayrollAttendanceRoutes(router: IRouter): void {
  router.get("/payroll/attendance", async (req: AttendanceRequest, res: Response): Promise<void> => {
    if (!enabled()) return unavailable(res);
    if (!canEdit(req)) {
      res.status(req.payrollSignedSession ? 403 : 401).json({ message: "Sesi OTP Owner/Super Admin DEV diperlukan." });
      return;
    }
    const selectedDate = req.query.date;
    if (!validAttendanceDate(selectedDate) || selectedDate > jakartaToday()) return invalidRequest(res);
    const companyId = req.payrollCompanyId!;
    const monthStart = selectedDate.slice(0, 7) + "-01";
    const nextMonth = new Date(Date.UTC(Number(selectedDate.slice(0, 4)), Number(selectedDate.slice(5, 7)), 1))
      .toISOString().slice(0, 10);
    let client;
    try {
      client = await getPayrollPool().connect();
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await setPayrollCompanyScope(client, companyId);
      const employees = await client.query(
        `SELECT e.id, e.first_name AS "firstName", e.last_name AS "lastName",
                e.position, e.hire_date::text AS "hireDate",
                (lower(btrim(e.first_name || ' ' || coalesce(e.last_name,''))) = 'test kasbon') AS "isTestAccount",
                a.id AS "attendanceId", a.status, to_char(a.check_in, 'HH24:MI') AS "checkIn",
                to_char(a.check_out, 'HH24:MI') AS "checkOut", a.notes
           FROM public.employees e
           LEFT JOIN public.payroll_attendance_days a
             ON a.company_id=e.company_id AND a.employee_id=e.id AND a.attendance_date=$2::date
          WHERE e.company_id=$1 AND e.status='active' AND e.deleted_at IS NULL
          ORDER BY e.first_name,e.last_name,e.id`,
        [companyId, selectedDate],
      );
      const summaries = await client.query(
        `SELECT employee_id,
                count(*) FILTER (WHERE status IN ('present','late'))::integer AS "attendedDays",
                count(*) FILTER (WHERE status='late')::integer AS "lateDays",
                count(*) FILTER (WHERE status='sick')::integer AS "sickDays",
                count(*) FILTER (WHERE status='permitted')::integer AS "permittedDays",
                count(*) FILTER (WHERE status='leave')::integer AS "leaveDays",
                count(*) FILTER (WHERE status='absent')::integer AS "absentDays",
                count(*)::integer AS "recordedDays"
           FROM public.payroll_attendance_days
          WHERE company_id=$1 AND attendance_date >= $2::date AND attendance_date < $3::date
          GROUP BY employee_id`,
        [companyId, monthStart, nextMonth],
      );
      await client.query("COMMIT");
      const summaryMap = new Map(summaries.rows.map((row) => [Number(row.employee_id), row]));
      res.setHeader("Cache-Control", "no-store");
      res.json({
        companyId, date: selectedDate, monthStart, nextMonth,
        employees: employees.rows.map((row) => {
          const employeeId = Number(row.id);
          const employeeName = { firstName: String(row.firstName ?? ""), lastName: String(row.lastName ?? "") };
          const summary = summaryMap.get(employeeId) ?? {
            attendedDays: 0, lateDays: 0, sickDays: 0, permittedDays: 0,
            leaveDays: 0, absentDays: 0, recordedDays: 0,
          };
          return {
            id: employeeId, ...employeeName, position: row.position ?? null,
            hireDate: row.hireDate ?? null, isTestAccount: row.isTestAccount === true,
            payrollEligible: attendanceIsPayrollEligible(employeeName),
            attendance: row.attendanceId ? {
              status: row.status, checkIn: row.checkIn, checkOut: row.checkOut, notes: row.notes ?? null,
            } : null,
            monthly: summary,
          };
        }),
        statuses: STATUSES,
        canSave: true,
        payrollCalculated: false,
        postingEnabled: false,
      });
    } catch (error) {
      if (client) try { await client.query("ROLLBACK"); } catch { /* keep original error */ }
      req.log?.error?.({ error, companyId, date: selectedDate }, "DEV Payroll attendance read failed");
      res.status(503).json({ message: "Register absensi tidak dapat dimuat. Tidak ada data yang diubah." });
    } finally {
      client?.release();
    }
  });

  router.put("/payroll/attendance/:employeeId/:date", async (req: AttendanceRequest, res: Response): Promise<void> => {
    if (!enabled()) return unavailable(res, true);
    if (!canEdit(req)) {
      res.status(req.payrollSignedSession ? 403 : 401).json({ message: "Sesi OTP Owner/Super Admin DEV diperlukan." });
      return;
    }
    const rawId = req.params.employeeId;
    const rawDate = req.params.date;
    const employeeId = typeof rawId === "string" && /^[1-9][0-9]*$/.test(rawId) ? Number(rawId) : NaN;
    const date = typeof rawDate === "string" ? rawDate : "";
    const input = validateAttendanceInput(req.body);
    if (!Number.isSafeInteger(employeeId) || !validAttendanceDate(date) || date > jakartaToday() || !input) {
      return invalidRequest(res);
    }
    const companyId = req.payrollCompanyId!;
    const actor = req.payrollActor?.email?.trim();
    if (!actor) {
      res.status(403).json({ message: "Identitas sesi tidak tersedia untuk audit absensi." });
      return;
    }
    let client;
    let active = false;
    try {
      client = await getPayrollPool().connect();
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      active = true;
      await setPayrollCompanyScope(client, companyId);
      await client.query("SELECT pg_advisory_xact_lock($1::integer,$2::integer)", [companyId, employeeId]);
      // Employee master data is SELECT-only for the dedicated Payroll role.
      // SERIALIZABLE provides the eligibility snapshot; the advisory lock
      // serializes attendance submissions without requesting employee UPDATE
      // privileges, which PostgreSQL FOR SHARE would require.
      const employee = await client.query(
        `SELECT id, first_name AS "firstName", last_name AS "lastName", hire_date::text AS "hireDate"
           FROM public.employees
          WHERE id=$1 AND company_id=$2 AND status='active' AND deleted_at IS NULL`,
        [employeeId, companyId],
      );
      if (!employee.rowCount) {
        await client.query("ROLLBACK"); active = false;
        res.status(404).json({ message: "Karyawan aktif tidak ditemukan pada perusahaan ini." });
        return;
      }
      const hireDate = employee.rows[0].hireDate as string | null;
      if (hireDate && date < hireDate) {
        await client.query("ROLLBACK"); active = false;
        res.status(409).json({ message: "Absensi tidak boleh dibuat sebelum tanggal masuk karyawan." });
        return;
      }
      const result = await client.query(
        `INSERT INTO public.payroll_attendance_days
          (company_id,employee_id,attendance_date,status,check_in,check_out,notes,created_by,updated_by)
         VALUES ($1,$2,$3::date,$4,$5::time,$6::time,$7,$8,$8)
         ON CONFLICT(company_id,employee_id,attendance_date) DO UPDATE
           SET status=EXCLUDED.status,check_in=EXCLUDED.check_in,check_out=EXCLUDED.check_out,
               notes=EXCLUDED.notes,updated_by=EXCLUDED.updated_by,updated_at=now()
         RETURNING id,status,to_char(check_in,'HH24:MI') AS "checkIn",
                   to_char(check_out,'HH24:MI') AS "checkOut",notes,updated_at AS "updatedAt"`,
        [companyId, employeeId, date, input.status, input.checkIn, input.checkOut, input.notes, actor],
      );
      await client.query("COMMIT"); active = false;
      const employeeName = {
        firstName: String(employee.rows[0].firstName ?? ""),
        lastName: String(employee.rows[0].lastName ?? ""),
      };
      res.setHeader("Cache-Control", "no-store");
      res.json({
        companyId, employeeId, date, attendance: result.rows[0],
        payrollEligible: attendanceIsPayrollEligible(employeeName),
        payrollCalculated: false, payrollItemsChanged: false,
        journalCreated: false, salaryPaid: false,
      });
    } catch (error) {
      if (active && client) try { await client.query("ROLLBACK"); } catch { /* keep original error */ }
      req.log?.error?.({ error, companyId, employeeId, date }, "DEV Payroll attendance save failed");
      res.status(503).json({ message: "Absensi gagal disimpan. Transaksi dibatalkan." });
    } finally {
      client?.release();
    }
  });
}
