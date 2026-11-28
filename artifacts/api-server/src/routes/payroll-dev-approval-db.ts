import { createDedicatedPayrollPool, readSecret, type PayrollDbClient } from "@workspace/db";

/**
 * Separate DEV Super Admin approval writer. A managed GCP secret is preferred;
 * direct environment DSN remains supported for controlled local/CI tests.
 * The pool always uses the canonical dedicated-role TLS policy.
 */
const DEV_REF = "xssrfshdrtdfupgqwfdw";
const LOGIN = "bizportal_payroll_approver_dev";
let dedicated: ReturnType<typeof createDedicatedPayrollPool> | null = null;
let connectedUrl: string | null = null;
let managedSecret: { name: string; url: string } | null = null;

function validateManagedApprovalUrl(raw: string, requireVerifiedTls = true): string | null {
  let parsed: URL;
  try { parsed = new URL(raw); } catch { return null; }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol) ||
      parsed.pathname !== "/postgres" || (parsed.port !== "" && parsed.port !== "5432") ||
      !parsed.password) return null;
  let username: string;
  try { username = decodeURIComponent(parsed.username); } catch { return null; }
  const host = parsed.hostname.toLowerCase();
  const direct = host === "db." + DEV_REF + ".supabase.co" && username === LOGIN;
  const pooler = host.endsWith(".pooler.supabase.com") &&
    /^aws-[0-9]+-[a-z0-9-]+$/.test(host.split(".")[0] ?? "") &&
    username === LOGIN + "." + DEV_REF;
  if (!direct && !pooler) return null;
  const modes = parsed.searchParams.getAll("sslmode");
  if (requireVerifiedTls
    ? modes.length !== 1 || modes[0] !== "verify-full"
    : modes.length > 1 || modes.some(mode => !["require", "verify-ca", "verify-full"].includes(mode))) return null;
  for (const key of parsed.searchParams.keys()) if (key !== "sslmode") return null;
  return raw;
}

/** Read GCP Secret Manager only when both DEV route and approval gates are on.
 * No secret value is logged or cached unless its project, role, port and TLS
 * transport have passed the exact same dedicated-connection contract.
 */
export async function prepareDevApprovalCredential(
  secretReader: (secretName: string) => Promise<string> = readSecret,
): Promise<boolean> {
  if (process.env.APP_ENV !== "development" ||
      process.env.PAYROLL_DEV_SUPER_ADMIN_ROUTE_MOUNT_ENABLED !== "true" ||
      process.env.PAYROLL_DEV_SUPER_ADMIN_APPROVAL_ENABLED !== "true") return false;
  const name = process.env.PAYROLL_APPROVAL_GCP_SECRET_NAME_DEV?.trim();
  if (!name) return false;
  if (process.env.PAYROLL_APPROVAL_DATABASE_URL_DEV?.trim())
    throw Error("PAYROLL_DEV_APPROVAL_CREDENTIAL_SOURCE_AMBIGUOUS");
  if (!/^bizportal-payroll-approver-dev(?:-[a-z0-9-]+)?$/.test(name))
    throw Error("PAYROLL_DEV_APPROVAL_SECRET_NAME_INVALID");
  const raw = (await secretReader(name)).trim();
  if (!validateManagedApprovalUrl(raw))
    throw Error("PAYROLL_DEV_APPROVAL_MANAGED_SECRET_INVALID");
  if (dedicated && connectedUrl !== raw)
    throw Error("PAYROLL_DEV_APPROVAL_DB_CHANGED_RESTART_REQUIRED");
  if (managedSecret && (managedSecret.name !== name || managedSecret.url !== raw))
    throw Error("PAYROLL_DEV_APPROVAL_SECRET_CHANGED_RESTART_REQUIRED");
  managedSecret = { name, url: raw };
  return true;
}

function approvalUrl(): string | null {
  if (process.env.APP_ENV !== "development") return null;
  const directCredential = process.env.PAYROLL_APPROVAL_DATABASE_URL_DEV?.trim();
  const managedName = process.env.PAYROLL_APPROVAL_GCP_SECRET_NAME_DEV?.trim();
  if (directCredential && managedName) return null;
  if (managedName) {
    const raw = managedSecret?.name === managedName ? managedSecret.url : null;
    return raw ? validateManagedApprovalUrl(raw, true) : null;
  }
  return directCredential ? validateManagedApprovalUrl(directCredential, false) : null;
}

export function devApprovalDedicatedEnabled(): boolean {
  return approvalUrl() !== null;
}

export function getDevApprovalPool() {
  const url = approvalUrl();
  if (!url) throw Error("PAYROLL_DEV_APPROVAL_DEDICATED_WRITER_REQUIRED");
  if (dedicated && connectedUrl !== url) throw Error("PAYROLL_DEV_APPROVAL_DB_CHANGED_RESTART_REQUIRED");
  if (!dedicated) { dedicated = createDedicatedPayrollPool(url, LOGIN); connectedUrl = url; }
  return dedicated;
}

export async function setDevApprovalCompanyScope(client: PayrollDbClient, companyId: number): Promise<void> {
  if (!Number.isSafeInteger(companyId) || companyId <= 0) throw Error("PAYROLL_INVALID_COMPANY_SCOPE");
  if (!devApprovalDedicatedEnabled()) throw Error("PAYROLL_DEV_APPROVAL_DEDICATED_WRITER_REQUIRED");
  await client.query("SELECT set_config('app.payroll_company_id',$1,true)", [String(companyId)]);
}

export async function closeDevApprovalPool(): Promise<void> {
  const previous = dedicated;
  dedicated = null;
  connectedUrl = null;
  managedSecret = null;
  if (previous) await previous.end();
}
