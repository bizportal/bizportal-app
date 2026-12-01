import type { PoolConfig } from "pg";
import { SUPABASE_CA } from "./payroll-dev-direct-tls";

/** A separate production-only transport contract. The URL is supplied only
 * by the trusted managed-secret bootstrap, never by an HTTP request.
 * Recheck at the pool boundary before pg sees the URL; remove sslmode so
 * the driver cannot replace explicit CA and hostname verification options.
 */
export function payrollProdSettlementConnectionConfig(raw: unknown,
  env: Readonly<Record<string, string | undefined>>): Pick<PoolConfig, "connectionString" | "ssl"> {
  const fail = (): never => { throw Error("PAYROLL_PROD_SETTLEMENT_TLS_REJECTED"); };
  if (env.APP_ENV !== "production" ||
      env.PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED !== "true" ||
      env.PAYROLL_PROD_ATOMIC_POSTING_ENABLED !== "true" ||
      env.PAYROLL_DEV_ATOMIC_ROUTE_MOUNT_ENABLED === "true" ||
      env.PAYROLL_DEV_ATOMIC_POSTING_ENABLED === "true" ||
      env.PAYROLL_SETTLEMENT_DATABASE_URL_PROD !== undefined ||
      typeof raw !== "string" || raw.length > 16384 || /[\s\u0000]/.test(raw)) return fail();
  let url: URL, login: string;
  try { url = new URL(raw); login = decodeURIComponent(url.username); }
  catch { return fail(); }
  const project = "nzdweipzckfszczzqtuw";
  const role = "bizportal_payroll_settlement_prod";
  const direct = url.hostname === "db." + project + ".supabase.co" && login === role;
  const pooler = /^aws-[0-9]+-ap-southeast-2\.pooler\.supabase\.com$/.test(url.hostname) &&
    login === role + "." + project;
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !(direct || pooler) ||
      (url.port || "5432") !== "5432" || !url.password || url.pathname !== "/postgres" ||
      url.hash || [...url.searchParams.keys()].some(k => k !== "sslmode") ||
      url.searchParams.getAll("sslmode").length !== 1 ||
      url.searchParams.get("sslmode") !== "verify-full") return fail();
  url.searchParams.delete("sslmode");
  return {
    connectionString: url.toString(),
    ssl: { ca: SUPABASE_CA, rejectUnauthorized: true, servername: url.hostname },
  };
}
