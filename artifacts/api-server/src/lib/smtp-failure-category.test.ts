import { describe, expect, it } from "vitest";
import { classifySmtpFailure } from "./smtp-failure-category";

describe("classifySmtpFailure", () => {
  it.each([
  [
    "Managed SMTP configuration is unavailable",
    "configuration"
  ],
  [
    "Managed SMTP configuration is invalid",
    "configuration"
  ],
  [
    "SMTP email configuration is incomplete",
    "configuration"
  ],
  [
    "SMTP sender configuration is invalid",
    "sender_or_address"
  ],
  [
    "SMTP sender address is invalid",
    "sender_or_address"
  ],
  [
    "SMTP address is invalid",
    "sender_or_address"
  ],
  [
    "SMTP connection failed",
    "connection"
  ],
  [
    "SMTP connection closed unexpectedly",
    "connection"
  ],
  [
    "SMTP TLS negotiation failed",
    "tls"
  ],
  [
    "SMTP TLS connection failed",
    "tls"
  ],
  [
    "SMTP server does not offer STARTTLS",
    "tls"
  ],
  [
    "SMTP response timed out",
    "timeout"
  ],
  [
    "SMTP server does not offer authentication",
    "provider_auth_or_rejection"
  ],
  [
    "OTP format is invalid",
    "invalid_message"
  ],
  [
    "SMTP command rejected (535)",
    "provider_auth_or_rejection"
  ],
  [
    "SMTP message rejected (550)",
    "provider_auth_or_rejection"
  ],
  [
    "SMTP message rejected (451)",
    "provider_auth_or_rejection"
  ],
  [
    "database query failed",
    "unknown"
  ],
  [
    "SMTP message rejected (550) synthetic private content",
    "unknown"
  ],
  [
    "synthetic sensitive value 123456",
    "unknown"
  ]
] as const)("classifies a fixed diagnostic case", (message, expected) => {
    expect(classifySmtpFailure(new Error(message))).toBe(expected);
  });

  it("does not log arbitrary non-Error values", () => {
    expect(classifySmtpFailure({ message: "SMTP response timed out", secret: "synthetic" })).toBe("unknown");
    expect(classifySmtpFailure("synthetic secret")).toBe("unknown");
  });
});
