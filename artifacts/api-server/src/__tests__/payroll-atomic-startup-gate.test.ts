import { describe, expect, it } from "vitest";
import { readPayrollAtomicStartupGate } from "../routes/payroll-atomic-startup-gate";

describe("DEV Payroll atomic startup gate diagnostics", () => {
  it("reports only booleans and recognizes the complete opt-in gate", () => {
    const gate = readPayrollAtomicStartupGate({
      APP_ENV: "development",
      PAYROLL_DEV_ATOMIC_ROUTE_MOUNT_ENABLED: "true",
      PAYROLL_DEV_ATOMIC_POSTING_ENABLED: "true",
      BIZPORTAL_SIGNED_OTP_ENABLED_DEV: "true",
      BIZPORTAL_SESSION_SECRET: "s".repeat(32),
    });

    expect(gate).toEqual({
      appEnvDevelopment: true,
      atomicRouteMountEnabled: true,
      atomicPostingEnabled: true,
      signedOtpPolicyEnabled: true,
      sessionSigningSecretPresent: true,
      bootstrapAttempted: true,
    });
    expect(Object.values(gate).every((value) => typeof value === "boolean")).toBe(true);
  });

  it("identifies an APP_ENV guard that prevents bootstrap from being attempted", () => {
    const gate = readPayrollAtomicStartupGate({
      APP_ENV: "production",
      PAYROLL_DEV_ATOMIC_ROUTE_MOUNT_ENABLED: "true",
      PAYROLL_DEV_ATOMIC_POSTING_ENABLED: "true",
      BIZPORTAL_SIGNED_OTP_ENABLED_DEV: "true",
      SESSION_SECRET: "s".repeat(32),
    });

    expect(gate.bootstrapAttempted).toBe(false);
    expect(gate.appEnvDevelopment).toBe(false);
  });

  it("identifies signed-OTP readiness blockers without disclosing secret values", () => {
    const gate = readPayrollAtomicStartupGate({
      APP_ENV: "development",
      PAYROLL_DEV_ATOMIC_ROUTE_MOUNT_ENABLED: "true",
      PAYROLL_DEV_ATOMIC_POSTING_ENABLED: "true",
      BIZPORTAL_SIGNED_OTP_ENABLED_DEV: "false",
      BIZPORTAL_SESSION_SECRET: "short",
      SESSION_SECRET: "",
    });

    expect(gate.bootstrapAttempted).toBe(true);
    expect(gate.signedOtpPolicyEnabled).toBe(false);
    expect(gate.sessionSigningSecretPresent).toBe(false);
    expect(JSON.stringify(gate)).not.toContain("short");
  });
});
