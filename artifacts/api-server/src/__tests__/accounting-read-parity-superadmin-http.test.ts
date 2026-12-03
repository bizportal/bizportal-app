import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  dev: true, role: "super_admin", session: true,
  companyId: null as number | null,
  legacySessionCalls: 0,
  queries: [] as Array<{ sql: string; values: unknown[] }>,
}));
vi.mock("../routes/dev-auth", () => ({
  isDevelopmentEnvironment: () => state.dev,
  getDevSession: () => { state.legacySessionCalls++; return null; },
  getProductionSession: () => state.session ? { id: "signed-actor", email: "owner@example.test" } : null,
  getProductionUser: async () => ({
    id: "signed-actor", email: "owner@example.test",
    role: state.role, companyId: state.companyId,
  }),
}));
vi.mock("@workspace/db", () => ({
  pool: { query: async (sql: string, values: unknown[] = []) => {
    state.queries.push({ sql, values });
    return { rows: [] };
  }},
}));
import router from "../routes/accounting-settings-read-parity";
const original = process.env.BIZPORTAL_SIGNED_OTP_ENABLED_DEV;
let server: Server;
let base: string;
beforeEach(async () => {
  state.dev = true; state.role = "super_admin"; state.session = true;
  state.companyId = null; state.legacySessionCalls = 0; state.queries = [];
  process.env.BIZPORTAL_SIGNED_OTP_ENABLED_DEV = "true";
  const app = express();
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
  if (original === undefined) delete process.env.BIZPORTAL_SIGNED_OTP_ENABLED_DEV;
  else process.env.BIZPORTAL_SIGNED_OTP_ENABLED_DEV = original;
  await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
});
async function get(path: string) {
  const r = await fetch(base + "/api/accounting/" + path);
  return { status: r.status, body: await r.json() as Record<string, unknown> };
}
describe("Secondary Accounting read router uses the same signed session", () => {
  it.each(["super_admin", "owner"])("allows signed %s to read company-scoped revenue mappings", async role => {
    state.role = role;
    const r = await get("revenue-mappings?companyId=3");
    expect(r.status).toBe(200);
    expect(state.legacySessionCalls).toBe(0);
    expect(state.queries).toHaveLength(1);
    expect(state.queries[0].values).toEqual([3]);
  });
  it("denies company mismatch before querying", async () => {
    state.companyId = 1;
    expect((await get("revenue-mappings?companyId=3")).status).toBe(400);
    expect(state.queries).toHaveLength(0);
  });
  it("requires a signed session", async () => {
    state.session = false;
    expect((await get("wa-report/settings")).status).toBe(401);
    expect(state.queries).toHaveLength(0);
  });
  it("denies an unrelated role", async () => {
    state.role = "logistics";
    expect((await get("wa-report/settings")).status).toBe(403);
    expect(state.queries).toHaveLength(0);
  });
  it("allows production role parity only with a valid production session", async () => {
    state.dev = false;
    expect((await get("revenue-mappings?companyId=3")).status).toBe(200);
    state.session = false;
    expect((await get("revenue-mappings?companyId=3")).status).toBe(401);
  });
});
