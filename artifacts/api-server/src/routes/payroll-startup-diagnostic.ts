/** Server-only, bounded diagnostic categories. Never log raw exceptions,
 * connection strings, SQL, file paths, identities, or secret payloads. */
const stages = [
  "signed_session", "configuration", "artifact_open", "artifact_read",
  "artifact_hash", "artifact_import", "artifact_contract", "artifact",
  "gcp_secret_read", "secret_dsn", "pool_config", "db_connect",
  "db_readonly_begin", "db_identity", "db_catalog", "db_rollback",
  "runtime_bind", "configuration_changed", "unknown",
] as const;
export type PayrollStartupStage = typeof stages[number];
const reasons = [
  "rejected", "not_found", "permission_denied", "invalid_hash",
  "auth_failed", "network_unreachable", "dns_failed", "connection_refused",
  "connection_timeout", "connection_reset", "tls_verification_failed",
  "database_unavailable", "sql_failed", "unexpected",
] as const;
export type PayrollStartupReason = typeof reasons[number];

export class PayrollStartupDiagnosticError extends Error {
  constructor(message: string, readonly stage: PayrollStartupStage,
    readonly reason: PayrollStartupReason = "rejected") {
    super(message);
  }
}
export function payrollStartupReason(error: unknown): PayrollStartupReason {
  const code = (error as {code?:unknown} | null)?.code;
  switch (code) {
    case "ENOENT": return "not_found";
    case "EACCES": case "EPERM": case "42501": return "permission_denied";
    case "28P01": case "28000": return "auth_failed";
    case "ENETUNREACH": case "EHOSTUNREACH": return "network_unreachable";
    case "ENOTFOUND": case "EAI_AGAIN": return "dns_failed";
    case "ECONNREFUSED": return "connection_refused";
    case "ETIMEDOUT": case "ETIME": return "connection_timeout";
    case "ECONNRESET": case "EPIPE": return "connection_reset";
    case "ERR_TLS_CERT_ALTNAME_INVALID": case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
    case "SELF_SIGNED_CERT_IN_CHAIN": case "DEPTH_ZERO_SELF_SIGNED_CERT":
    case "CERT_HAS_EXPIRED": case "UNABLE_TO_GET_ISSUER_CERT_LOCALLY":
      return "tls_verification_failed";
    case "57P01": case "57P03": case "53300": return "database_unavailable";
    case "57014": case "42601": case "42P01": case "42703": case "42883":
      return "sql_failed";
    default:
      // PostgreSQL SQLSTATE classes are standardized and safe to classify.
      // Never expose the raw error, SQL text, identifiers, or connection data.
      if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) {
        if (code.startsWith("28")) return "auth_failed";
        if (code.startsWith("08")) return "database_unavailable";
        if (["22", "23", "25", "2F", "3D", "3F", "42", "44", "0A"].some(prefix => code.startsWith(prefix)))
          return "sql_failed";
      }
      // pg can report its own bounded connection timeout without a SQLSTATE.
      if (error instanceof Error && ["timeout expired", "Connection terminated due to connection timeout"].includes(error.message))
        return "connection_timeout";
      if (error instanceof Error && error.message === "PAYROLL_RUNTIME_PREFLIGHT_REJECTED")
        return "rejected";
      return "unexpected";
  }
}
export function payrollStartupDiagnostic(error: unknown,
    fallback: PayrollStartupStage = "unknown") {
  if (error instanceof PayrollStartupDiagnosticError &&
      stages.includes(error.stage) && reasons.includes(error.reason)) {
    return { stage: error.stage, reason: error.reason };
  }
  return { stage: fallback, reason: payrollStartupReason(error) };
}
