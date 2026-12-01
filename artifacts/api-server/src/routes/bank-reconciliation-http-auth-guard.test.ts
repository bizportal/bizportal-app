import { afterAll, beforeAll, afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";
import { once } from "node:events";

const calls = vi.hoisted(() => ({ connections: 0, role: null as string | null, signedRole: null as string | null, signedUserActive: true }));
vi.mock("@workspace/db", () => ({
  pool: {
    connect: async () => { calls.connections++; throw Error("DATABASE_MUST_NOT_BE_REACHED"); },
    query: async () => { calls.connections++; throw Error("DATABASE_MUST_NOT_BE_REACHED"); },
  },
}));
vi.mock("./dev-auth", () => ({
  getProductionSession: () => calls.signedRole ? { id: "synthetic-signed-session" } : null,
  getProductionUser: async () => calls.signedUserActive && calls.signedRole ? { email: "signed@example.invalid", role: calls.signedRole, companyId: 1 } : null,
  getDevSession: () => calls.role ? { id: "fixture", email: "fixture@example.invalid", role: calls.role, companyId: 1 } : null,
  isDevelopmentEnvironment: () => true,
  getFinanceCompanyScope: () => null,
  isApprovedFinanceGlobalSuperAdmin: () => false,
  isApprovedFinanceGlobalCompany: () => false,
}));

describe("bank reconciliation real HTTP router unauthorized mutation guard", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    const { default: router } = await import("./bank-reconciliation");
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.log = { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as unknown as typeof req.log;
      next();
    });
    app.use("/api", router);
    server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error("NO_TEST_LISTENER");
    base = `http://127.0.0.1:${addr.port}`;
  });
  afterEach(() => { calls.role = null; calls.signedRole = null; calls.signedUserActive = true; });
  afterAll(async () => {
    if (server) await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
  });
  it("rejects a signed-in non-finance role before database access", async () => {
    calls.role = "employee";
    const response = await fetch(`${base}/api/bank-reconciliation/33/post`, { method: "POST" });
    expect(response.status).toBe(401);
    expect(calls.connections).toBe(0);
  });
  it("accepts finance role for authorization then validates mutation ID before DB access", async () => {
    calls.role = "super_admin";
    const response = await fetch(`${base}/api/bank-reconciliation/not-an-id/post`, { method: "POST" });
    expect(response.status).toBe(400);
    const body = await response.json() as { error?: string };
    expect(body.error).toBeTruthy();
    expect(calls.connections).toBe(0);
  });
  it("accepts DB-verified signed super_admin identity before validating malformed ID", async () => {
    calls.signedRole = "super_admin";
    const response = await fetch(`${base}/api/bank-reconciliation/invalid/post`, { method: "POST" });
    expect(response.status).toBe(400);
    expect(calls.connections).toBe(0);
  });
  it("rejects signed session whose DB identity was revoked, even if DEV fallback is admin", async () => {
    calls.signedRole = "super_admin";
    calls.signedUserActive = false;
    calls.role = "admin";
    const response = await fetch(`${base}/api/bank-reconciliation/33/post`, { method: "POST" });
    expect(response.status).toBe(401);
    expect(calls.connections).toBe(0);
  });
  it("rejects DB-verified signed employee regardless of DEV admin fallback", async () => {
    calls.signedRole = "employee";
    calls.role = "admin";
    const response = await fetch(`${base}/api/bank-reconciliation/33/post`, { method: "POST" });
    expect(response.status).toBe(401);
    expect(calls.connections).toBe(0);
  });
  for (const action of ["approve", "post", "unmatch"]) {
    it(`rejects unauthenticated ${action} before any database access`, async () => {
      const response = await fetch(`${base}/api/bank-reconciliation/33/${action}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      expect(response.status).toBe(401);
      expect(calls.connections).toBe(0);
    });
  }
});
