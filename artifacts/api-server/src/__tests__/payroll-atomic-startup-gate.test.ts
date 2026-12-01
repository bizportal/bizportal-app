import { describe, expect, it } from "vitest";
import { readPayrollAtomicStartupGate } from "../routes/payroll-atomic-startup-gate";

describe("DEV Payroll atomic startup gate diagnostics", () => {
  it("reports only booleans and recognizes the complete APP_ENV opt-in gate", () => {
    const gate = readPayrollAtomicStartupGate({
      APP_ENV: "development",
      PAYROLL_DEV_ATOMIC_ROUTE_MOUNT_ENABLED: "true",
      PAYROLL_DEV_ATOMIC_POSTING_ENABLED: "true",
      BIZPORTAL_SIGNED_OTP_ENABLED_DEV: "true",
      BIZPORTAL_SESSION_SECRET: "s".repeat(32),
    });

    expect(gate).toEqual({
      runtimeEnvironmentDevelopment: true,
      atomicRouteMountEnabled: true,
      atomicPostingEnabled: true,
      signedOtpPolicyEnabled: true,
      sessionSigningSecretPresent: true,
      bootstrapAttempted: true,
    });
    expect(Object.values(gate).every((value) => typeof value === "boolean")).toBe(true);
  });

  it("uses NODE_ENV only when APP_ENV is not configured", () => {
    const gate = readPayrollAtomicStartupGate({
      NODE_ENV: "development",
      PAYROLL_DEV_ATOMIC_ROUTE_MOUNT_ENABLED: "true",
      PAYROLL_DEV_ATOMIC_POSTING_ENABLED: "true",
    });

    expect(gate.runtimeEnvironmentDevelopment).toBe(true);
    expect(gate.bootstrapAttempted).toBe(true);
  });

  it("does not allow NODE_ENV to override an explicitly configured APP_ENV", () => {
    const gate = readPayrollAtomicStartupGate({
      APP_ENV: "production",
      NODE_ENV: "development",
      PAYROLL_DEV_ATOMIC_ROUTE_MOUNT_ENABLED: "true",
      PAYROLL_DEV_ATOMIC_POSTING_ENABLED: "true",
    });

    expect(gate.runtimeEnvironmentDevelopment).toBe(false);
    expect(gate.bootstrapAttempted).toBe(false);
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
