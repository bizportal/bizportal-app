export type SmtpFailureCategory =
  | "configuration"
  | "sender_or_address"
  | "connection"
  | "tls"
  | "timeout"
  | "provider_auth_or_rejection"
  | "invalid_message"
  | "unknown";

// This allowlist never returns the original exception or SMTP reply.
const knownCategories = new Map<string, SmtpFailureCategory>([
  ["Managed SMTP configuration is unavailable", "configuration"],
  ["Managed SMTP configuration is invalid", "configuration"],
  ["SMTP email configuration is incomplete", "configuration"],
  ["SMTP sender configuration is invalid", "sender_or_address"],
  ["SMTP sender address is invalid", "sender_or_address"],
  ["SMTP address is invalid", "sender_or_address"],
  ["SMTP connection failed", "connection"],
  ["SMTP connection closed unexpectedly", "connection"],
  ["SMTP TLS negotiation failed", "tls"],
  ["SMTP TLS connection failed", "tls"],
  ["SMTP server does not offer STARTTLS", "tls"],
  ["SMTP response timed out", "timeout"],
  ["SMTP server does not offer authentication", "provider_auth_or_rejection"],
  ["OTP format is invalid", "invalid_message"],
]);

export function classifySmtpFailure(error: unknown): SmtpFailureCategory {
  if (!(error instanceof Error)) return "unknown";
  const known = knownCategories.get(error.message);
  if (known) return known;
  if (/^SMTP (?:command|message) rejected \([45]\d{2}\)$/.test(error.message)) {
    return "provider_auth_or_rejection";
  }
  return "unknown";
}
