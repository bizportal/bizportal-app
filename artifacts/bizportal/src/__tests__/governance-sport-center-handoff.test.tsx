import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { sportCenterGovernanceReviewUrl } from "@/lib/sportCenterDevMemberUrl";
import { SportCenterHistoricalReviewHandoff } from "@/pages/accounting/governance";

const devOrigin = "https://dev-bizportal.cstlogistic.co.id";
const target = "https://dev.cstlogistic.co.id:8443/admin/memberships";
afterEach(cleanup);

describe("Governance Sport Center DEV review handoff (no authority)", () => {
  it.each([null, undefined, 0, 2, -1, "1", "all"])(
    "does not expose the handoff outside CST company 1 (%s)",
    (companyId) => {
      expect(sportCenterGovernanceReviewUrl(companyId, "true", devOrigin)).toBeNull();
      render(<SportCenterHistoricalReviewHandoff companyId={companyId} enabled="true" origin={devOrigin} />);
      expect(screen.queryByRole("link", { name: "Buka Detail Member Sport Center DEV" })).toBeNull();
    },
  );
  it.each([
    [undefined, devOrigin],
    ["false", devOrigin],
    [true, devOrigin],
    ["true", "https://bizportal.cstlogistic.co.id"],
    ["true", "http://localhost:5173"],
    ["true", "https://dev-bizportal.cstlogistic.co.id:8443"],
  ])("remains absent without exact DEV opt-in (%s, %s)", (enabled, origin) => {
    expect(sportCenterGovernanceReviewUrl(1, enabled, origin)).toBeNull();
    render(<SportCenterHistoricalReviewHandoff companyId={1} enabled={enabled} origin={origin} />);
    expect(screen.queryByRole("link", { name: "Buka Detail Member Sport Center DEV" })).toBeNull();
  });
  it("shows only the existing separate-tab review link, no approval or posting action", () => {
    render(<SportCenterHistoricalReviewHandoff companyId={1} enabled="true" origin={devOrigin} />);
    const link = screen.getByRole("link", { name: "Buka Detail Member Sport Center DEV" });
    expect(link.getAttribute("href")).toBe(target);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/bukan jalur koreksi histori lintas ledger/i)).toBeTruthy();
    expect(screen.getByText(/tidak membuat permintaan, menyetujui koreksi, atau memposting jurnal/i)).toBeTruthy();
  });
});
