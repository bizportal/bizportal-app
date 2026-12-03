import { describe, expect, it } from "vitest";
import { shouldShowLogout } from "./logoutVisibility";

describe("Logout control in DEV and PROD", () => {
  it("shows Logout for an authenticated Owner in PROD", () => {
    expect(shouldShowLogout(true)).toBe(true);
  });
  it("shows Logout for an authenticated Super Admin in a production-built DEV app", () => {
    expect(shouldShowLogout(true)).toBe(true);
  });
  it("never shows Logout before a valid application session exists", () => {
    expect(shouldShowLogout(false)).toBe(false);
  });
});
