import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";
import { resolveDatabaseUrl } from "./connection";
import { payrollDedicatedConnectionConfig, type DevPayrollDirectRole } from "./payroll-dev-direct-tls";

import { payrollProdSettlementConnectionConfig } from "./payroll-prod-settlement-tls";
import { payrollProdApprovalConnectionConfig } from "./payroll-prod-approval-tls";
import { payrollProdDraftConnectionConfig, payrollProdDraftPreflightConnectionConfig } from "./payroll-prod-draft-tls";

const { Pool } = pg;

let concretePoolPromise: Promise<InstanceType<typeof Pool>> | null = null;
let resolvedRuntimeDatabaseUrl: string | null = null;

async function createConcretePool(): Promise<InstanceType<typeof Pool>> {
  const databaseUrl = await resolveDatabaseUrl();
  resolvedRuntimeDatabaseUrl = databaseUrl;

  const isProduction = process.env.NODE_ENV === "production";
  const configuredPoolMax = Number(process.env.DB_POOL_MAX);
  const poolMax =
    Number.isFinite(configuredPoolMax) && configuredPoolMax > 0
      ? Math.max(1, Math.min(5, Math.floor(configuredPoolMax)))
      : isProduction
        ? 2
        : 5;

  return new Pool({
    connectionString: databaseUrl,
    // Tenant POS, BizPortal, Sport Center, dan AI Core berbagi project Supabase
    // production yang sama. Default pg-pool=10 per Hostinger process dapat
    // menghabiskan limit session Supavisor saat rolling deploy.
    max: poolMax,
    idleTimeoutMillis: Number(process.env.DB_IDLE_TIMEOUT_MS ?? (isProduction ? 5_000 : 30_000)),
    connectionTimeoutMillis: Number(process.env.DB_CONNECTION_TIMEOUT_MS ?? 8_000),
    // Supabase's transaction pooler rejects statement_timeout as a startup
    // parameter. Keep the timeout client-side instead of breaking every connection.
    query_timeout: Number(process.env.DB_QUERY_TIMEOUT_MS ?? 30_000),
    // Keep PROD's existing label unchanged; distinguish DEV-only failures
    // when multiple Hostinger apps share a Supavisor project.
    application_name: process.env.APP_ENV?.trim().toLowerCase() === "development"
      ? "cst-bizportal-dev"
      : "cst-bizportal",
  });
}

async function getConcretePool(): Promise<InstanceType<typeof Pool>> {
  if (!concretePoolPromise) {
    concretePoolPromise = createConcretePool().catch((error) => {
      // Allow a later request to retry after an environment/configuration fix.
      concretePoolPromise = null;
      throw error;
    });
  }
  return concretePoolPromise;
}

const lazyPool = {
  query: async (...args: unknown[]) => {
    const concretePool = await getConcretePool();
    return (concretePool.query as (...queryArgs: unknown[]) => unknown)(...args);
  },
  connect: async (...args: unknown[]) => {
    const concretePool = await getConcretePool();
    return (concretePool.connect as (...connectArgs: unknown[]) => unknown)(...args);
  },
  end: async () => {
    if (!concretePoolPromise) return;
    const concretePool = await concretePoolPromise;
    concretePoolPromise = null;
    resolvedRuntimeDatabaseUrl = null;
    await concretePool.end();
  },
} as unknown as InstanceType<typeof Pool>;

/**
 * Lazy database pool.
 *
 * Importing the API must not require GCP/database connectivity. The concrete
 * pool is created on the first DB-backed request instead, so liveness/static
 * frontend can start even when readiness is degraded.
 */
export const pool = lazyPool;
export type PayrollDbClient = import("pg").PoolClient;
export type PayrollDbQueryResult = import("pg").QueryResult;


/** Dedicated DEV Payroll connection with a restricted PostgreSQL role.
 * Never use this credential for the general BizPortal application pool.
 */
export function createDedicatedPayrollPool(connectionString: string, devRole: DevPayrollDirectRole = "bizportal_payroll_dev"): InstanceType<typeof Pool> {
  return new Pool({
    ...payrollDedicatedConnectionConfig(connectionString, process.env.APP_ENV, devRole),
    application_name: devRole === "bizportal_payroll_settlement_dev" ? "bizportal-payroll-settlement-dev" : devRole === "bizportal_payroll_approver_dev" ? "bizportal-payroll-approver-dev" : "bizportal-payroll-dev",
    max: 2,
    idleTimeoutMillis: 5_000,
    connectionTimeoutMillis: 8_000,
    query_timeout: 15_000,
  });
}

/** Construct a separate bounded, lazy production settlement pool. No shared
 * BizPortal credentials or fallback. The caller must preflight the actual
 * connected role and own cleanup before publishing a runtime binding.
 */
export function createProdPayrollSettlementPool(connectionString: unknown): InstanceType<typeof Pool> {
  return new Pool({
    ...payrollProdSettlementConnectionConfig(connectionString, process.env),
    application_name: "bizportal-payroll-settlement-prod",
    max: 2,
    idleTimeoutMillis: 5_000,
    connectionTimeoutMillis: 8_000,
    query_timeout: 25_000,
  });
}

/** Separate pool for the existing scoped production approval identity. */
export function createProdPayrollApprovalPool(connectionString: unknown): InstanceType<typeof Pool> {
  return new Pool({
    ...payrollProdApprovalConnectionConfig(connectionString, process.env),
    application_name: "bizportal-payroll-approver-prod",
    max: 2,
    idleTimeoutMillis: 5_000,
    connectionTimeoutMillis: 8_000,
    query_timeout: 25_000,
  });
}

/** Dedicated existing PROD setup/draft login; never shared or approval-only. */
export function createProdPayrollDraftPool(connectionString: unknown): InstanceType<typeof Pool> {
  return new Pool({
    ...payrollProdDraftConnectionConfig(connectionString, process.env),
    application_name: "bizportal-payroll-draft-prod",
    max: 2, idleTimeoutMillis: 5_000, connectionTimeoutMillis: 8_000, query_timeout: 25_000,
  });
}

/** One connection maximum; used solely by a one-shot READ ONLY / ROLLBACK
 * startup check. Never returned to an HTTP route or a financial writer. */
export function createProdPayrollDraftPreflightPool(connectionString: unknown): InstanceType<typeof Pool> {
  return new Pool({
    ...payrollProdDraftPreflightConnectionConfig(connectionString, process.env),
    application_name: "bizportal-payroll-draft-preflight-prod",
    max: 1, idleTimeoutMillis: 2_000, connectionTimeoutMillis: 8_000, query_timeout: 15_000,
  });
}

export const db = drizzle(pool, { schema });

export async function getRuntimeDatabaseUrl(): Promise<string> {
  await getConcretePool();
  if (!resolvedRuntimeDatabaseUrl) {
    throw new Error("Database URL was not resolved");
  }
  return resolvedRuntimeDatabaseUrl;
}

export * from "./schema";
export { getDatabaseUrl, resolveDatabaseUrl } from "./connection";
export { withMarketplaceFinanceDevTransaction, onMarketplaceFinanceCommit, resolveMarketplaceFinanceDevDatabaseUrl } from "./marketplace-finance-dev";
export { getDatabaseSecretName, readSecret } from "./gcp-database-secret";
