export type PayrollAtomicStartupGate = Readonly<{
  appEnvDevelopment: boolean;
  atomicRouteMountEnabled: boolean;
  atomicPostingEnabled: boolean;
  signedOtpPolicyEnabled: boolean;
  sessionSigningSecretPresent: boolean;
  bootstrapAttempted: boolean;
}>;

/**
 * Safe, value-free startup diagnostics for the opt-in DEV settlement runtime.
 * Never returns or logs any environment value, secret, or credential.
 */
export function readPayrollAtomicStartupGate(
  env: NodeJS.ProcessEnv = process.env,
): PayrollAtomicStartupGate {
  const appEnvDevelopment = env.APP_ENV === "development";
  const atomicRouteMountEnabled =
    env.PAYROLL_DEV_ATOMIC_ROUTE_MOUNT_ENABLED === "true";
  const atomicPostingEnabled =
    env.PAYROLL_DEV_ATOMIC_POSTING_ENABLED === "true";
  const signedOtpPolicyEnabled =
    env.BIZPORTAL_SIGNED_OTP_ENABLED_DEV === "true";
  const sessionSigningSecretPresent = [
    env.BIZPORTAL_SESSION_SECRET,
    env.SESSION_SECRET,
  ].some((value) => typeof value === "string" && value.trim().length >= 32);

  return Object.freeze({
    appEnvDevelopment,
    atomicRouteMountEnabled,
    atomicPostingEnabled,
    signedOtpPolicyEnabled,
    sessionSigningSecretPresent,
    bootstrapAttempted:
      appEnvDevelopment && atomicRouteMountEnabled && atomicPostingEnabled,
  });
}
