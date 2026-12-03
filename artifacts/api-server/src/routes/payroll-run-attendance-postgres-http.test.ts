import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import type { Pool } from "pg";

/** Real SQL, RLS and HTTP on the existing explicitly guarded disposable CI DB.
 * Only session verification is synthetic; no attendance/financial SQL is mocked. */
const enabled = Boolean(process.env.PAYROLL_PG_E2E_URL);
function expectResponseObject(value: unknown): asserts value is Record<string, unknown> {
  expect(value).not.toBeNull();
  expect(typeof value).toBe("object");
  expect(Array.isArray(value)).toBe(false);
}
const state = vi.hoisted(() => ({ sharedCalls: 0, originalPool: null as null | { end(): Promise<void> } }));
vi.mock("./dev-auth", () => ({
  isDevelopmentEnvironment: () => process.env.APP_ENV === "development",
  isSignedOtpDevEnabled: () => process.env.APP_ENV === "development",
  getProductionSession: (req: { headers: { cookie?: string } }) => req.headers.cookie === "attendance-ci=signed-fixture" ? {} : null,
  getProductionUser: async () => ({ id: "attendance-ci-owner", email: "attendance-ci@example.invalid", role: "super_admin", companyId: null }),
  getDevSession: () => null,
}));
vi.mock("@workspace/db", async importOriginal => {
  const actual = await importOriginal<typeof import("@workspace/db")>();
  state.originalPool = actual.pool;
  return { ...actual, pool: {
    query: async () => { state.sharedCalls++; throw Error("SHARED_POOL_FORBIDDEN"); },
    connect: async () => { state.sharedCalls++; throw Error("SHARED_POOL_FORBIDDEN"); },
  } };
});

describe.skipIf(!enabled)("Payroll run attendance real disposable PostgreSQL HTTP", () => {
  let admin: Pool, server: Server, base: string;
  const role = "bizportal_payroll_dev.xssrfshdrtdfupgqwfdw";
  const quotedRole = '"' + role + '"';
  const createdTables: string[] = [];
  let createdRole = false;
  const cookie = { cookie: "attendance-ci=signed-fixture" };
  const get = (run = 8, company = 1) => fetch(`${base}/api/payroll/runs/${run}/attendance-preview?companyId=${company}`, { headers: cookie });
  const save = (employee = 101, company = 1) => fetch(`${base}/api/payroll/attendance/${employee}/2026-11-30?companyId=${company}`, {
    method: "PUT", headers: { ...cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "present", checkIn: "09:00", checkOut: "17:00", notes: "SIMULASI DEV: disposable attendance verification" }),
  });
  const zero = { recordedDays: 0, attendedDays: 0, lateDays: 0, sickDays: 0,
    permittedDays: 0, leaveDays: 0, absentDays: 0, simulatedDays: 0 };
  async function financialSnapshot() {
    const result: Record<string, unknown> = {};
    for (const table of ["payroll_runs", "payroll_items", "accounting_entries", "accounting_entry_lines",
      "cash_advances", "payroll_kasbon_auto_reservations", "salary_payments"])
      result[table] = (await admin.query(`SELECT * FROM public.${table} ORDER BY id`)).rows;
    return result;
  }
  beforeAll(async () => {
    const url = new URL(process.env.PAYROLL_PG_E2E_URL!);
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.port !== "65432" ||
        url.pathname !== "/payroll_ci" || url.username !== "postgres.xssrfshdrtdfupgqwfdw")
      throw Error("REFUSE_NON_DISPOSABLE_DATABASE");
    vi.stubEnv("APP_ENV", "development"); vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("SUPABASE_DATABASE_URL_DEV", process.env.PAYROLL_PG_E2E_URL!);
    vi.stubEnv("PAYROLL_DEV_ATTENDANCE_ENABLED", "true");
    vi.stubEnv("PAYROLL_DATABASE_URL_DEV", `postgresql://${role}:ci_only_disposable@127.0.0.1:65432/payroll_ci`);
    const { Pool: PgPool } = await import("pg");
    admin = new PgPool({ connectionString: process.env.PAYROLL_PG_E2E_URL, max: 2 });
    const existing = await admin.query("SELECT rolsuper,rolbypassrls,rolcanlogin FROM pg_roles WHERE rolname=$1", [role]);
    if (!existing.rowCount) {
      await admin.query(`CREATE ROLE ${quotedRole} LOGIN PASSWORD 'ci_only_disposable' NOSUPERUSER NOBYPASSRLS NOINHERIT`);
      createdRole = true;
    } else if (existing.rows[0].rolsuper || existing.rows[0].rolbypassrls || !existing.rows[0].rolcanlogin) {
      throw Error("DISPOSABLE_READER_ROLE_NOT_RESTRICTED");
    }
    const ddl: Array<[string, string]> = [
      ["payroll_runs", "id integer PRIMARY KEY,company_id integer,year integer,month integer,status text,posting_status text,accounting_entry_id integer,payment_entry_id integer,approved_at timestamptz,notes text"],
      ["employees", "id integer PRIMARY KEY,company_id integer,first_name text,last_name text,status text,deleted_at timestamptz,hire_date date,position text"],
      ["payroll_items", "id integer PRIMARY KEY,run_id integer,employee_id integer,net_salary numeric(16,2),is_paid boolean"],
      ["payroll_attendance_days", "id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,company_id integer,employee_id integer,attendance_date date,status text,check_in time,check_out time,notes text,created_by text,updated_by text,updated_at timestamptz DEFAULT now(),UNIQUE(company_id,employee_id,attendance_date)"],
      ["accounting_entries", "id integer PRIMARY KEY,company_id integer,status text,total_debit numeric(16,2),total_credit numeric(16,2)"],
      ["accounting_entry_lines", "id integer PRIMARY KEY,entry_id integer,company_id integer,debit numeric(16,2),credit numeric(16,2)"],
      ["cash_advances", "id integer PRIMARY KEY,company_id integer,remaining_amount numeric(16,2)"],
      ["payroll_kasbon_auto_reservations", "id integer PRIMARY KEY,company_id integer,run_id integer,state text,amount numeric(16,2)"],
      ["salary_payments", "id integer PRIMARY KEY,company_id integer,amount numeric(16,2)"],
    ];
    // Never replace existing fixture objects: a collision fails rather than
    // clearing a database outside this test's newly created table set.
    for (const [table, columns] of ddl) {
      await admin.query(`CREATE TABLE public.${table} (${columns})`); createdTables.push(table);
    }
    await admin.query(`GRANT USAGE ON SCHEMA public TO ${quotedRole}`);
    await admin.query(`GRANT SELECT ON public.payroll_runs,public.employees,public.payroll_items,public.payroll_attendance_days TO ${quotedRole}`);
    await admin.query(`GRANT INSERT,UPDATE ON public.payroll_attendance_days TO ${quotedRole}`);
    await admin.query(`GRANT USAGE ON SEQUENCE public.payroll_attendance_days_id_seq TO ${quotedRole}`);
    const scope = "company_id=NULLIF(current_setting('app.payroll_company_id',true),'')::integer";
    for (const table of ["payroll_runs", "employees", "payroll_attendance_days"]) {
      await admin.query(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`);
      // Successful run reads additionally prove that the HTTP handler reached
      // PostgreSQL inside its declared read-only repeatable-read transaction.
      const readProof = table === "payroll_runs" ? " AND current_setting('transaction_read_only')='on' AND current_setting('transaction_isolation')='repeatable read'" : "";
      await admin.query(`CREATE POLICY ci_attendance_scope ON public.${table} TO ${quotedRole} USING (${scope}${readProof}) WITH CHECK (${scope})`);
    }
    await admin.query("ALTER TABLE public.payroll_items ENABLE ROW LEVEL SECURITY");
    await admin.query(`CREATE POLICY ci_run_items_scope ON public.payroll_items FOR SELECT TO ${quotedRole}
      USING (EXISTS(SELECT 1 FROM public.payroll_runs r WHERE r.id=run_id AND r.company_id=NULLIF(current_setting('app.payroll_company_id',true),'')::integer))`);
    const { default: router } = await import("./payroll");
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => { req.log = { error: vi.fn() } as unknown as typeof req.log; next(); });
    app.use("/api", router);
    server = createServer(app); server.listen(0, "127.0.0.1"); await once(server, "listening");
    const address = server.address(); if (!address || typeof address === "string") throw Error("NO_TEST_LISTENER");
    base = `http://127.0.0.1:${address.port}`;
  });
  beforeEach(async () => {
    state.sharedCalls = 0;
    await admin.query("TRUNCATE " + createdTables.map(t => "public." + t).join(",") + " RESTART IDENTITY");
    await admin.query(`
      INSERT INTO public.payroll_runs VALUES
        (8,1,2026,11,'approved','posted',688,NULL,'2026-12-01','UNCHANGED_APPROVAL'),
        (9,2,2026,11,'approved','posted',689,NULL,'2026-12-01','FOREIGN_APPROVAL'),
        (10,1,2026,12,'draft','pending',NULL,NULL,NULL,NULL),
        (11,1,2026,10,'approved','posted',690,NULL,'2026-11-01','EMPTY_ROSTER');
      INSERT INTO public.employees VALUES
        (101,1,'Active','Employee','active',NULL,'2020-01-01',NULL),
        (102,1,'Historical','Employee','inactive','2026-12-01','2020-01-01',NULL),
        (103,1,'Test','Kasbon','active',NULL,'2020-01-01',NULL),
        (104,1,'Other','Run','active',NULL,'2020-01-01',NULL),
        (105,1,'No','Attendance','active',NULL,'2020-01-01',NULL),
        (201,2,'Foreign','Private Name','active',NULL,'2020-01-01',NULL);
      INSERT INTO public.payroll_items VALUES
        (1,8,101,5000000,false),(2,8,102,1000000,false),(3,8,101,100000,false),
        (4,10,104,2000000,false),(5,9,201,3000000,false),(6,8,105,500000,false);
      INSERT INTO public.payroll_attendance_days(company_id,employee_id,attendance_date,status,notes) VALUES
        (1,101,'2026-11-01','present','Manual'),(1,101,'2026-11-02','late','SIMULASI DEV: fixture'),
        (1,101,'2026-11-03','sick',NULL),(1,101,'2026-11-04','permitted',NULL),
        (1,101,'2026-11-05','leave',NULL),(1,101,'2026-11-06','absent',NULL),
        (1,101,'2026-10-31','present',NULL),(1,101,'2026-12-01','present',NULL),
        (1,102,'2026-11-30','present','SIMULASI DEV: historical'),
        (1,103,'2026-11-30','present','SIMULASI DEV: excluded test account'),
        (1,104,'2026-11-30','late',NULL),(2,201,'2026-11-30','present',NULL),
        (2,101,'2026-11-05','present','Wrong company record');
      INSERT INTO public.accounting_entries VALUES (688,1,'posted',6600000,6600000);
      INSERT INTO public.accounting_entry_lines VALUES (1,688,1,6600000,0),(2,688,1,0,6600000);
      INSERT INTO public.cash_advances VALUES (1,1,400000);
      INSERT INTO public.payroll_kasbon_auto_reservations VALUES (1,1,8,'confirmed',100000);
      INSERT INTO public.salary_payments VALUES (1,1,123);`);
  });
  afterAll(async () => {
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    if (admin) {
      const { closeDedicatedPayrollPool } = await import("./payroll-db");
      await closeDedicatedPayrollPool();
      for (const table of [...createdTables].reverse()) await admin.query(`DROP TABLE public.${table}`);
      if (createdRole) { await admin.query(`REVOKE USAGE ON SCHEMA public FROM ${quotedRole}`); await admin.query(`DROP ROLE ${quotedRole}`); }
      await admin.end();
    }
    await state.originalPool?.end(); vi.unstubAllEnvs();
  });

  it("reads the distinct persisted posted roster, including historical employees, with exact monthly status counts", async () => {
    const before = await financialSnapshot();
    const attendanceBefore = (await admin.query("SELECT * FROM public.payroll_attendance_days ORDER BY id")).rows;
    const response = await get(); expect(response.status).toBe(200);
    const payload = await response.json();
    expectResponseObject(payload);
    expect(payload).toMatchObject({ companyId: 1, runId: 8, year: 2026, month: 11, runStatus: "approved", postingStatus: "posted",
      readOnly: true, attendanceIsPayEvidence: false, attendanceAffectsSalaryCalculation: false, isApprovalSnapshot: false,
      totals: { employeeCount: 3, employeesWithRecords: 2, recordedDays: 7, attendedDays: 3, lateDays: 1,
        sickDays: 1, permittedDays: 1, leaveDays: 1, absentDays: 1, simulatedDays: 2 } });
    expect(payload.rows).toEqual([
      { employeeId: 101, employeeName: "Active Employee", recordedDays: 6, attendedDays: 2, lateDays: 1,
        sickDays: 1, permittedDays: 1, leaveDays: 1, absentDays: 1, simulatedDays: 1 },
      { employeeId: 102, employeeName: "Historical Employee", ...zero, recordedDays: 1, attendedDays: 1, simulatedDays: 1 },
      { employeeId: 105, employeeName: "No Attendance", ...zero },
    ]);
    expect(JSON.stringify(payload)).not.toMatch(/Test Kasbon|Other Run|Foreign Private Name/);
    expect(await financialSnapshot()).toEqual(before);
    expect((await admin.query("SELECT * FROM public.payroll_attendance_days ORDER BY id")).rows).toEqual(attendanceBefore);
    expect(state.sharedCalls).toBe(0);
  });
  it("distinguishes a real empty roster or no monthly records from an unavailable read", async () => {
    const empty = await get(11); expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({ rows: [], totals: { employeeCount: 0, employeesWithRecords: 0, ...zero } });
    const otherMonth = await get(10); expect(otherMonth.status).toBe(200);
    expect(await otherMonth.json()).toMatchObject({ year: 2026, month: 12,
      rows: [{ employeeId: 104, employeeName: "Other Run", ...zero }], totals: { employeeCount: 1, employeesWithRecords: 0, ...zero } });
  });
  it("keeps tenant scope in PostgreSQL and refuses invalid cross-company roster references without leaking names", async () => {
    expect((await get(8, 2)).status).toBe(404); expect((await get(9, 1)).status).toBe(404);
    const other = await get(9, 2); expect(other.status).toBe(200);
    expect(await other.json()).toMatchObject({ companyId: 2, runId: 9, rows: [{ employeeId: 201, recordedDays: 1 }] });
    await admin.query("INSERT INTO public.payroll_items VALUES(99,8,201,1,false)");
    const before = await financialSnapshot();
    const corrupted = await get(); expect(corrupted.status).toBe(503);
    const payload = await corrupted.json(); expect(payload).not.toHaveProperty("rows");
    expect(JSON.stringify(payload)).not.toContain("Foreign"); expect(await financialSnapshot()).toEqual(before);
  });
  it("returns 503 for missing attendance data and recovers after the read-only transaction rolls back", async () => {
    await admin.query("ALTER TABLE public.payroll_attendance_days RENAME TO ci_run_attendance_hidden");
    try {
      const response = await get(); expect(response.status).toBe(503);
      const payload = await response.json(); expect(payload).not.toHaveProperty("totals"); expect(payload).not.toHaveProperty("rows");
    } finally { await admin.query("ALTER TABLE public.ci_run_attendance_hidden RENAME TO payroll_attendance_days"); }
    expect((await get()).status).toBe(200);
  });
  it("saves and replays simulated attendance with SELECT-only employee privileges and no financial mutation", async () => {
    const acl = (await admin.query("SELECT has_any_column_privilege($1,'public.employees','UPDATE') employee_update,has_table_privilege($1,'public.employees','SELECT') employee_select", [role])).rows[0];
    expect(acl).toEqual({ employee_update: false, employee_select: true });
    const { getPayrollPool, setPayrollCompanyScope } = await import("./payroll-db");
    const client = await getPayrollPool().connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE"); await setPayrollCompanyScope(client, 1);
      // Reproduce the prior permission failure with the same restricted role.
      await expect(client.query("SELECT id FROM public.employees WHERE id=101 AND company_id=1 FOR SHARE")).rejects.toMatchObject({ code: "42501" });
    } finally { await client.query("ROLLBACK"); client.release(); }
    const before = await financialSnapshot();
    const first = await save(); expect(first.status).toBe(200);
    const posted = await first.json();
    expectResponseObject(posted);
    expect(posted).toMatchObject({ companyId: 1, employeeId: 101, date: "2026-11-30",
      attendance: { status: "present", checkIn: "09:00", checkOut: "17:00", notes: "SIMULASI DEV: disposable attendance verification" },
      payrollCalculated: false, payrollItemsChanged: false, journalCreated: false, salaryPaid: false });
    const replay = await save(); expect(replay.status).toBe(200);
    const replayed = await replay.json();
    expectResponseObject(replayed);
    expectResponseObject(replayed.attendance);
    expectResponseObject(posted.attendance);
    expect(replayed.attendance.id).toBe(posted.attendance.id);
    expect((await admin.query("SELECT count(*)::integer n FROM public.payroll_attendance_days WHERE company_id=1 AND employee_id=101 AND attendance_date='2026-11-30'")).rows[0].n).toBe(1);
    expect((await save(201, 1)).status).toBe(404);
    expect((await save(102, 1)).status).toBe(404);
    expect(await financialSnapshot()).toEqual(before); expect(state.sharedCalls).toBe(0);
  });
});
