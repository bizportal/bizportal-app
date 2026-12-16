import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/layout/AppShell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/layout/ModuleHub", () => ({ ModuleHub: () => <div>Finance modules</div> }));
vi.mock("@/components/layout/PageHeader", () => ({ PageHeader: () => <h1>Finance</h1> }));
vi.mock("@/lib/sportCenterDevMemberUrl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sportCenterDevMemberUrl")>();
  return { ...actual, sportCenterDevMemberUrl: vi.fn(actual.sportCenterDevMemberUrl) };
});

import { sportCenterDevMemberUrl } from "@/lib/sportCenterDevMemberUrl";
import FinanceHubPage from "@/pages/finance/index";

const devOrigin = "https://dev-bizportal.cstlogistic.co.id";
const target = "https://dev.cstlogistic.co.id:8443/admin/memberships";
const label = "Buka Detail Member Sport Center DEV";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("Sport Center DEV Finance navigation", () => {
  it.each([
    [undefined, devOrigin], ["false", devOrigin], ["", devOrigin], [true, devOrigin],
    ["true", "https://bizportal.cstlogistic.co.id"], ["true", "http://dev-bizportal.cstlogistic.co.id"],
    ["true", "https://dev-bizportal.cstlogistic.co.id:8443"], ["true", "http://localhost:5173"],
    ["true", undefined], ["true", "https://dev-bizportal.cstlogistic.co.id.example.test"],
    ["true", devOrigin + "/"], ["TRUE", devOrigin],
  ])("denies non-opt-in or incorrect origin (%s, %s)", (flag, origin) => {
    expect(sportCenterDevMemberUrl(flag, origin)).toBeNull();
  });

  it("returns only the official route for exact DEV opt-in", () => {
    const href = sportCenterDevMemberUrl("true", devOrigin);
    expect(href).toBe(target);
    const url = new URL(href!);
    expect([url.username, url.password, url.search, url.hash]).toEqual(["", "", "", ""]);
  });

  it("leaves Finance modules intact with the link disabled by default", () => {
    vi.stubEnv("VITE_SC_FINANCE_REVIEW_NAV", "");
    render(<FinanceHubPage />);
    expect(screen.queryByRole("link", { name: label })).toBeNull();
    expect(screen.getByText("Finance modules")).toBeTruthy();
  });

  it("renders the verified link with separate-tab and no-referrer attributes when eligible", () => {
    vi.stubEnv("VITE_SC_FINANCE_REVIEW_NAV", "true");
    // Eligibility itself is covered above; this synthetic stub exercises the UI wiring.
    vi.mocked(sportCenterDevMemberUrl).mockReturnValueOnce(target);
    render(<FinanceHubPage />);
    expect(sportCenterDevMemberUrl).toHaveBeenCalledWith("true", window.location.origin);
    const link = screen.getByRole("link", { name: label });
    expect(link.getAttribute("href")).toBe(target);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByText("Finance modules")).toBeTruthy();
  });
});
