/** Explicit production-only email OTP pin for the initial CST Payroll lane.
 * Pure policy; no secret, network, role grant, cookie signing or login occurs here.
 * No password, WA, legacy cookie or Supabase-exchange session is equivalent.
 */
export const PROD_PAYROLL_COMPANY_ID = 1;
export const PROD_PAYROLL_OTP_METHOD = "payroll_email_otp" as const;
export type ProdPayrollAuthorityRole = "super_admin" | "owner";
type Identity = { id?: unknown; email?: unknown; role?: unknown };
type Session = Identity & { authMethod?: unknown; payrollAuthRole?: unknown; issuedAt?: unknown; expiresAt?: unknown };
type Env = Readonly<Record<string,string|undefined>>;

export function prodPayrollOtpAccount(env: Env = process.env) {
  if (env.APP_ENV !== "production" || env.PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED !== "true") return null;
  // Legacy installations default to the existing Super Admin contract.
  // Owner requires an explicit role pin; no user or global role is modified.
  const role=env.BIZPORTAL_SIGNED_OTP_ACCOUNT_ROLE_PROD ?? "super_admin";
  if(role!=="super_admin" && role!=="owner")return null;
  const id=env.BIZPORTAL_SIGNED_OTP_ACCOUNT_ID_PROD?.trim();
  const email=env.BIZPORTAL_SIGNED_OTP_ACCOUNT_EMAIL_PROD?.trim().toLowerCase();
  if(!id || id.length>128 || !/^[A-Za-z0-9_-]+$/.test(id) ||
      !email || email.length>254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))return null;
  return Object.freeze({id,email,role});
}

export function isPinnedProdPayrollAuthority(actor: Identity | null | undefined, env: Env = process.env): boolean {
  const account=prodPayrollOtpAccount(env);
  return !!account && actor?.id===account.id && typeof actor.email==="string" &&
    actor.email.trim().toLowerCase()===account.email &&
    typeof actor.role==="string" && actor.role.trim().toLowerCase()===account.role;
}

/** Must be called with an already cryptographically verified server cookie,
 * not with a request body or an unsigned token.
 */
export function isProdPayrollOtpSession(session: Session | null | undefined, env: Env = process.env, now=Date.now()): boolean {
  const account=prodPayrollOtpAccount(env);
  return !!account && session?.authMethod===PROD_PAYROLL_OTP_METHOD &&
    session.id===account.id && session.email===account.email &&
    // A pre-existing Super Admin OTP marker remains compatible only with
    // the original Super Admin pin. Owner always needs a role-bound cookie.
    (session.payrollAuthRole===account.role ||
      (account.role==="super_admin" && session.payrollAuthRole===undefined)) &&
    typeof session.issuedAt==="number" && Number.isSafeInteger(session.issuedAt) &&
    typeof session.expiresAt==="number" && Number.isSafeInteger(session.expiresAt) &&
    session.issuedAt<=now && session.expiresAt>now && session.expiresAt>session.issuedAt &&
    session.expiresAt-session.issuedAt<=8*60*60*1000;
}

/** Independent HTTP release switch. OTP eligibility by itself never enables writes. */
export function prodPayrollHttpEnabled(env: Env = process.env): boolean {
  return env.PAYROLL_PROD_HTTP_ENABLED === "true" && prodPayrollOtpAccount(env) !== null;
}
