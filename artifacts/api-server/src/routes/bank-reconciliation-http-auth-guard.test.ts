import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";
import { once } from "node:events";

const calls = vi.hoisted(() => ({ connections: 0 }));
vi.mock("@workspace/db", () => ({
  pool: {
    connect: async () => { calls.connections++; throw Error("DATABASE_MUST_NOT_BE_REACHED"); },
    query: async () => { calls.connections++; throw Error("DATABASE_MUST_NOT_BE_REACHED"); },
  },
}));
vi.mock("./dev-auth", () => ({
  getProductionSession: () => null,
  getProductionUser: async () => null,
  getDevSession: () => null,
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
  afterAll(async () => {
    if (server) await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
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
