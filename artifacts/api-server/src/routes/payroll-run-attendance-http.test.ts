import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";
import { once } from "node:events";

const state = vi.hoisted(() => ({
  actor: null as null | { id: string; email: string; role: string; companyId: number | null },
  signed: true, otp: true, environment: "development", released: 0, shared: 0,
  readError: null as Error | null, connectError: false, runStatus: "approved", postingStatus: "posted",
  sql: [] as Array<{ text: string; args: unknown[] }>,
}));
vi.mock("./dev-auth", () => ({
  isDevelopmentEnvironment: () => state.environment === "development",
  isSignedOtpDevEnabled: () => state.otp,
  getProductionSession: () => state.signed ? {} : null,
  getProductionUser: async () => state.actor,
  getDevSession: () => state.actor,
}));
vi.mock("@workspace/db", () => ({
  pool: { query: async () => { state.shared++; throw Error("SHARED_POOL_FORBIDDEN"); },
    connect: async () => { state.shared++; throw Error("SHARED_POOL_FORBIDDEN"); } },
  createDedicatedPayrollPool: () => ({ end: async () => {}, connect: async () => {
    if (state.connectError) throw Error("SYNTHETIC_CONNECTION_FAILURE");
    return { release: () => { state.released++; }, query: async (text: string, args: unknown[] = []) => {
      state.sql.push({ text, args });
      const result = (rows: unknown[]) => ({ rows, rowCount: rows.length });
      if (text.startsWith("BEGIN") || text === "COMMIT" || text === "ROLLBACK" || text.includes("set_config")) return result([]);
      if (text.includes("SELECT id,month,year,status,posting_status")) return result(args[0] === 1 && args[1] === 8 ?
        [{ id: 8, year: 2026, month: 11, status: state.runStatus, posting_status: state.postingStatus }] : []);
      if (state.readError) throw state.readError;
      if (text.startsWith("WITH roster")) return result([{ employeeId: 101, scopedEmployeeId: 101,
        employeeName: "Synthetic Employee", recordedDays: 4, attendedDays: 2, lateDays: 1,
        sickDays: 1, permittedDays: 0, leaveDays: 1, absentDays: 0, simulatedDays: 1 }]);
      throw Error("UNEXPECTED_QUERY");
    } };
  } }),
}));

describe("Payroll run attendance GET behind canonical authorization", () => {
  let server: Server, base: string;
  const actor = { id: "synthetic-owner", email: "ci@example.invalid", role: "super_admin", companyId: null };
  const get = (run: string | number = 8, company: string | number = 1, extra = "") =>
    fetch(`${base}/payroll/runs/${run}/attendance-preview?companyId=${company}${extra}`);
  const capability = async () => {
    const response = await fetch(base + "/payroll/capabilities?companyId=1");
    return await response.json() as Record<string, unknown>;
  };
  beforeAll(async () => {
    const { default: router } = await import("./payroll");
    const app = express();
    app.use((req, _res, next) => { req.log = { error: vi.fn() } as unknown as typeof req.log; next(); });
    app.use("/api", router);
    server = createServer(app); server.listen(0, "127.0.0.1"); await once(server, "listening");
    const address = server.address(); if (!address || typeof address === "string") throw Error("NO_TEST_LISTENER");
    base = `http://127.0.0.1:${address.port}/api`;
  });
  beforeEach(() => {
    Object.assign(state, { actor, signed: true, otp: true, environment: "development", released: 0,
      shared: 0, readError: null, connectError: false, runStatus: "approved", postingStatus: "posted", sql: [] });
    vi.stubEnv("APP_ENV", "development");
    vi.stubEnv("PAYROLL_DEV_ATTENDANCE_ENABLED", "true");
    vi.stubEnv("PAYROLL_DATABASE_URL_DEV", "postgresql://bizportal_payroll_dev.xssrfshdrtdfupgqwfdw:ci_only@127.0.0.1:65432/payroll_ci");
  });
  afterEach(async () => {
    const { closeDedicatedPayrollPool } = await import("./payroll-db");
    await closeDedicatedPayrollPool(); vi.unstubAllEnvs();
  });
  afterAll(async () => { if (server) await new Promise<void>(resolve => server.close(() => resolve())); });

  it("rejects missing sessions, legacy DEV cookies, wrong roles and unauthorized company scopes before SQL", async () => {
    state.actor = null; expect((await get()).status).toBe(401);
    state.actor = actor; state.signed = false; expect((await get()).status).toBe(401);
    expect(await capability()).toMatchObject({ canPreviewRunAttendance: false });
    state.signed = true; state.actor = { ...actor, role: "finance", companyId: 1 };
    expect((await get()).status).toBe(403);
    state.actor = { ...actor, role: "admin", companyId: 1 }; expect((await get(8, 2)).status).toBe(403);
    state.actor = actor; expect((await get(8, "all")).status).toBe(403);
    expect(state.sql).toEqual([]); expect(state.shared).toBe(0);
  });
  it("keeps PROD and the attendance kill switch closed without opening a connection", async () => {
    state.environment = "production"; vi.stubEnv("APP_ENV", "production");
    expect((await get()).status).toBe(404); expect(await capability()).toMatchObject({ canPreviewRunAttendance: false });
    state.environment = "development"; vi.stubEnv("APP_ENV", "development");
    vi.stubEnv("PAYROLL_DEV_ATTENDANCE_ENABLED", "false");
    expect((await get()).status).toBe(404); expect(await capability()).toMatchObject({ canPreviewRunAttendance: false });
    expect(state.sql).toEqual([]); expect(state.shared).toBe(0);
  });
  it("requires signed OTP mode and a valid dedicated reader without a shared fallback", async () => {
    state.otp = false; expect((await get()).status).toBe(403);
    expect(await capability()).toMatchObject({ canPreviewRunAttendance: false });
    state.otp = true; vi.stubEnv("PAYROLL_DATABASE_URL_DEV", "");
    expect((await get()).status).toBe(503); expect(await capability()).toMatchObject({ canPreviewRunAttendance: false });
    vi.stubEnv("PAYROLL_DATABASE_URL_DEV", "postgresql://wrong_role:private_fixture@127.0.0.1:65432/payroll_ci");
    const response = await get(); expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private_fixture");
    expect(await capability()).toMatchObject({ canPreviewRunAttendance: false });
    expect(state.sql).toEqual([]); expect(state.shared).toBe(0);
  });
  it.each(["super_admin", "owner"])("allows %s to read an approved posted run in one read-only tenant snapshot", async role => {
    state.actor = { ...actor, role, companyId: 1 };
    expect(await capability()).toMatchObject({ canPreviewRunAttendance: true });
    const response = await get(); expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ companyId: 1, runId: 8, year: 2026, month: 11,
      runStatus: "approved", postingStatus: "posted", readOnly: true, isApprovalSnapshot: false,
      attendanceIsPayEvidence: false, attendanceAffectsSalaryCalculation: false,
      totals: { employeeCount: 1, employeesWithRecords: 1, recordedDays: 4, attendedDays: 2, lateDays: 1 } });
    expect(state.sql[0].text).toBe("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    expect(state.sql[1].args).toEqual(["1"]);
    expect(state.sql.find(q => q.text.startsWith("WITH roster"))?.args).toEqual([1, 8, "2026-11-01", "2026-12-01"]);
    expect(state.sql.every(q => /^(BEGIN|SELECT|WITH|COMMIT)/.test(q.text))).toBe(true);
    expect(state.sql.at(-1)?.text).toBe("COMMIT"); expect(state.released).toBe(1); expect(state.shared).toBe(0);
  });
  it("refuses caller-supplied dates/rosters and malformed run IDs", async () => {
    expect((await get("8x")).status).toBe(400);
    expect((await get(8, 1, "&month=12")).status).toBe(400);
    expect((await get(8, 1, "&sampleEmployeeIds=999")).status).toBe(400);
    expect(state.sql).toEqual([]);
  });
  it("returns no roster for a missing or foreign-company run", async () => {
    expect((await get(99)).status).toBe(404);
    expect((await get(8, 2)).status).toBe(404);
    expect(state.sql.some(q => q.text.startsWith("WITH roster"))).toBe(false);
    expect(state.shared).toBe(0);
  });
  it("reports unavailable attendance as an error, never as zero counts", async () => {
    state.readError = Object.assign(new Error("synthetic private relation text"), { code: "42P01" });
    const response = await get(); expect(response.status).toBe(503);
    const payload = await response.json();
    expect(payload).toMatchObject({ code: "PAYROLL_RUN_ATTENDANCE_READ_UNAVAILABLE" });
    expect(payload).not.toHaveProperty("rows"); expect(payload).not.toHaveProperty("totals");
    expect(JSON.stringify(payload)).not.toContain("private relation");
    expect(state.sql.at(-1)?.text).toBe("ROLLBACK"); expect(state.released).toBe(1); expect(state.shared).toBe(0);
  });
  it("fails closed on reader connection errors without fabricating records", async () => {
    state.connectError = true;
    const response = await get(); expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty("totals");
    expect(state.sql).toEqual([]); expect(state.released).toBe(0); expect(state.shared).toBe(0);
  });
});
