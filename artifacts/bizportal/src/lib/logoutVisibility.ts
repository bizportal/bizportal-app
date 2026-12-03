/** Logout follows the verified application session, not the build environment.
 * The existing signOut action clears the server-side cookie via /api/logout.
 */
export function shouldShowLogout(isAuthenticated: boolean): boolean {
  return isAuthenticated;
}
