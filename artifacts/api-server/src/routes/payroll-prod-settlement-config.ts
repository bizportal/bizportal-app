import { isAbsolute } from "node:path";

/**
 * Staged, pure production settlement configuration contract.
 * NOT wired into bootstrap or a writer. No environment is read implicitly,
 * no secrets are retrieved, no pool is created, no permission is granted.
 * PROD must use its own independently provisioned, project-pinned identity.
 * Keep the existing DEV runtime and the existing PROD reader unchanged.
 */
export const PROD_SETTLEMENT_ROLE = "bizportal_payroll_settlement_prod";
export const PROD_SETTLEMENT_PROJECT = "nzdweipzckfszczzqtuw";
export const PROD_SETTLEMENT_ORIGIN = "https://bizportal.cstlogistic.co.id";
// Independently reproduced PROD-gated artifact, built twice on isolated VPS
// checkout 2629f1511b35. DEV hash/bytes are unchanged. This pin is not a
// substitute for runtime byte verification.
export const PROD_SETTLEMENT_NATIVE_PIN = "3517da378f41cc7d583f0979db26dffc107a880eefd775f5f15f4359e591f279";

type Env = Readonly<Record<string, string | undefined>>;
export type ProdSettlementConfig = Readonly<{
  secretName: string;
  allowedOrigin: string;
  artifactPath: string;
  expectedSha256: string;
  role: typeof PROD_SETTLEMENT_ROLE;
  projectRef: typeof PROD_SETTLEMENT_PROJECT;
}>;

function invalidConfig(): never { throw Error("PAYROLL_PROD_SETTLEMENT_CONFIG_REJECTED"); }
function invalidDsn(): never { throw Error("PAYROLL_PROD_SETTLEMENT_DSN_REJECTED"); }

export function readProdSettlementConfig(env: Env): ProdSettlementConfig | null {
  const mount = env.PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED;
  const posting = env.PAYROLL_PROD_ATOMIC_POSTING_ENABLED;
  // Explicit default OFF. Malformed values must not silently become true.
  if ([mount,posting].some(v => v !== undefined && v !== "true" && v !== "false")) invalidConfig();
  if (mount !== "true" && posting !== "true") return null;
  if (env.APP_ENV !== "production" || mount !== "true" || posting !== "true" ||
      env.PAYROLL_DEV_ATOMIC_ROUTE_MOUNT_ENABLED === "true" ||
      env.PAYROLL_DEV_ATOMIC_POSTING_ENABLED === "true" ||
      env.PAYROLL_SETTLEMENT_DATABASE_URL_PROD !== undefined) invalidConfig();

  const secretName = env.PAYROLL_SETTLEMENT_GCP_SECRET_NAME_PROD;
  const artifactPath = env.PAYROLL_PROD_ATOMIC_NATIVE_ARTIFACT_PATH;
  const expectedSha256 = env.PAYROLL_PROD_ATOMIC_NATIVE_SHA256;
  const allowedOrigin = env.PAYROLL_PROD_ATOMIC_ALLOWED_ORIGIN;
  if (secretName !== "bizportal-payroll-settlement-prod" ||
      !artifactPath || !isAbsolute(artifactPath) || !artifactPath.endsWith("/native-accrual.mjs") ||
      artifactPath.split("/").some(part => part === "." || part === ".." || part.includes("\u0000")) ||
      expectedSha256 !== PROD_SETTLEMENT_NATIVE_PIN || allowedOrigin !== PROD_SETTLEMENT_ORIGIN)
    invalidConfig();
  return Object.freeze({
    secretName, artifactPath, expectedSha256, allowedOrigin,
    role: PROD_SETTLEMENT_ROLE, projectRef: PROD_SETTLEMENT_PROJECT,
  });
}

/** Validate managed-secret contents before any future connection. Never echo the
 * credential in results or errors. Direct and session-pooler 5432 only.
 * Actual driver TLS/CA, connected identity and ACL checks remain mandatory.
 */
export function validateProdSettlementDsn(raw: unknown): void {
  if (typeof raw !== "string" || raw.length > 16384 || /[\s\u0000]/.test(raw)) invalidDsn();
  let u: URL, login: string;
  try { u = new URL(raw); login = decodeURIComponent(u.username); }
  catch { invalidDsn(); }
  const direct = u.hostname === "db." + PROD_SETTLEMENT_PROJECT + ".supabase.co" &&
    login === PROD_SETTLEMENT_ROLE;
  const sessionPooler = /^aws-[0-9]+-ap-southeast-2\.pooler\.supabase\.com$/.test(u.hostname) &&
    login === PROD_SETTLEMENT_ROLE + "." + PROD_SETTLEMENT_PROJECT;
  if (!["postgres:", "postgresql:"].includes(u.protocol) || !(direct || sessionPooler) ||
      (u.port || "5432") !== "5432" || !u.password || u.pathname !== "/postgres" || u.hash ||
      [...u.searchParams.keys()].some(key => key !== "sslmode") ||
      u.searchParams.getAll("sslmode").length !== 1 ||
      u.searchParams.get("sslmode") !== "verify-full") invalidDsn();
}
