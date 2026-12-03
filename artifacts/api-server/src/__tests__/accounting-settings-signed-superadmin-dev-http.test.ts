import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  dev: true,
  signed: true,
  sessionPresent: true,
  role: "super_admin",
  companyId: null as number | null,
  queries: [] as Array<{ sql: string; values: unknown[] }>,
}));
vi.mock("../routes/dev-auth", () => ({
  isDevelopmentEnvironment: () => state.dev,
  getDevSession: () => state.signed ? null : { id: "legacy-dev", email: "legacy@example.test", role: "admin", companyId: null },
  getProductionSession: () => state.sessionPresent ? { id: "signed-id", email: "owner@example.test" } : null,
  getProductionUser: async () => state.sessionPresent
    ? { id: "signed-id", email: "owner@example.test", role: state.role, companyId: state.companyId }
    : null,
}));
vi.mock("@workspace/db", () => ({
  pool: {
    query: async (sql: string, values: unknown[] = []) => {
      state.queries.push({ sql, values });
      if (sql.includes("insert into public.chart_of_accounts")) return {
        rows: [{
          id: 901, company_id: 3, code: "QA-901", name: "Synthetic QA asset",
          type: "asset", normal_balance: "DEBIT", parent_id: null,
          is_active: true, is_postable: true, is_header: false,
          created_at: new Date("2026-12-03T00:00:00Z"),
        }], rowCount: 1,
      };
      if (sql.includes("public.accounting_settings s")) return {
        rows: [{
          id: 3, company_name: "PT Diva Servis", company_address: null,
          company_npwp: null, company_logo_url: null,
          updated_at: "2026-11-21T00:00:00.000Z",
        }], rowCount: 1,
      };
      if (sql.includes("public.accounting_general_ledger_v")) return {
        rows: [{
          account_id: 301, company_id: 3, company_code: "DIVA",
          code: "301", name: "Synthetic asset", type: "asset",
          debit: "1200", credit: "1200", balance: "0",
        }], rowCount: 1,
      };
      if (sql.includes("public.chart_of_accounts") || sql.includes("public.accounting_journals")
        || sql.includes("public.accounting_taxes")) return { rows: [], rowCount: 0 };
      throw Error("Unknown synthetic accounting query");
    },
  },
}));
import router from "../routes/accounting";
const originalOtpFlag = process.env.BIZPORTAL_SIGNED_OTP_ENABLED_DEV;
let server: Server;
let base: string;
beforeEach(async () => {
  state.dev = true;
  state.signed = true;
  state.sessionPresent = true;
  state.role = "super_admin";
  state.companyId = null;
  state.queries = [];
  process.env.BIZPORTAL_SIGNED_OTP_ENABLED_DEV = "true";
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { error: () => {} }; next(); });
  app.use("/api", router);
  server = await new Promise(resolve => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No test port");
  base = "http://127.0.0.1:" + address.port;
});
afterEach(async () => {
  if (originalOtpFlag === undefined) delete process.env.BIZPORTAL_SIGNED_OTP_ENABLED_DEV;
  else process.env.BIZPORTAL_SIGNED_OTP_ENABLED_DEV = originalOtpFlag;
  await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
});
async function call(path: string, method = "GET", data?: Record<string, unknown>, qs = "company=3") {
  const response = await fetch(base + "/api/accounting/" + path + "?" + qs, {
    method, ...(data ? { body: JSON.stringify(data), headers: { "Content-Type": "application/json" } } : {}),
  });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}
describe("Accounting signed-OTP Super Admin/Owner authorization parity", () => {
  it("allows the original four metadata GET resources", async () => {
    const a = await call("settings");
    expect(a.status).toBe(200);
    expect(a.body.companyName).toBe("PT Diva Servis");
    for (const path of ["accounts", "journals", "taxes"]) {
      expect((await call(path)).status).toBe(200);
    }
    expect(state.queries).toHaveLength(4);
  });
  it.each(["super_admin", "owner"])("grants %s the same company-scoped financial read", async role => {
    state.role = role;
    const result = await call("reports/trial-balance");
    expect(result.status).toBe(200);
    expect(result.body.totalDebit).toBe(1200);
    expect(result.body.totalCredit).toBe(1200);
    expect(state.queries).toHaveLength(1);
    expect(state.queries[0].sql).toContain("gl.status::text = 'posted'");
    expect(state.queries[0].values).toEqual([3]);
  });
  it.each(["super_admin", "owner"])("grants %s the same COA-create route while retaining validation", async role => {
    state.role = role;
    const result = await call("accounts", "POST", { companyId: 3, code: "QA-901", name: "Synthetic QA asset", type: "asset" });
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({ id: 901, companyId: 3, code: "QA-901" });
    expect(state.queries).toHaveLength(2);
    expect(state.queries[1].sql).toContain("insert into public.chart_of_accounts");
    expect(state.queries[1].values[0]).toBe(3);
  });
  it("keeps company-id mismatch blocked for reports and writes", async () => {
    state.companyId = 1;
    const wrongReport = await call("reports/trial-balance", "GET", undefined, "company=3");
    expect(wrongReport.status).toBe(400);
    const wrongWrite = await call("accounts", "POST", { companyId: 3, code: "BAD", name: "No", type: "asset" });
    expect(wrongWrite.status).toBe(403);
    expect(state.queries).toHaveLength(0);
  });
  it("retains payload validation for Super Admin, with no database write", async () => {
    expect((await call("accounts", "POST", { companyId: 3, name: "No code" })).status).toBe(400);
    expect(state.queries).toHaveLength(0);
  });
  it("requires an authenticated session before granting full privileges", async () => {
    state.sessionPresent = false;
    expect((await call("reports/trial-balance")).status).toBe(401);
    expect(state.queries).toHaveLength(0);
  });
  it("keeps unrelated roles blocked", async () => {
    state.role = "logistics";
    expect((await call("reports/trial-balance")).status).toBe(403);
    expect((await call("accounts", "POST", { companyId: 3 })).status).toBe(403);
    expect(state.queries).toHaveLength(0);
  });
  it("uses the same authenticated role parity in production when deployed there", async () => {
    state.dev = false;
    state.signed = false;
    expect((await call("reports/trial-balance")).status).toBe(200);
  });
  it("preserves the legacy DEV admin path when signed OTP is explicitly disabled", async () => {
    state.signed = false;
    process.env.BIZPORTAL_SIGNED_OTP_ENABLED_DEV = "false";
    expect((await call("settings")).status).toBe(200);
  });
});
