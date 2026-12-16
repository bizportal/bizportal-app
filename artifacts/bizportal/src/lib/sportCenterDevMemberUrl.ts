// Navigation only; does not confer permission or initiate financial operations.
export function sportCenterDevMemberUrl(enabled: unknown, origin: unknown): string | null {
  return enabled === "true" && origin === "https://dev-bizportal.cstlogistic.co.id"
    ? "https://dev.cstlogistic.co.id:8443/admin/memberships"
    : null;
}
