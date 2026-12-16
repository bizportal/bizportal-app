import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CorrectionReviewPreview } from "@/pages/accounting/CorrectionReviewPreview";

const synthetic = {
  purpose: "sc-bayu-80-historical-projection-finance-review-candidate-v1",
  version: "v10-candidate",
  status: "PROJECTION_DRAFT_READY_FOR_INDEPENDENT_REVIEW_ONLY",
  readOnly: true,
  decision: "NO_GO",
  executionAllowed: false,
  decisionRecordingEnabled: false,
  ownerOtpIssuanceEnabled: false,
  financeDecisionVerified: false,
  postingDateApprovedForExecution: false,
  freshVersionedReviewRequired: true,
  candidateDigest: "a".repeat(64),
  draft: { synthetic: true },
  requiredDecisions: [
    "DUPLICATE_NO_BANK_OUTFLOW",
    "TAX_TREATMENT_AND_HISTORICAL_POSTING_PERIOD",
    "AUTHORIZED_MIRROR_REVIEW_FINALIZATION",
    "REPORT_PAIR_RECONCILIATION",
    "DISTINCT_HISTORICAL_FLEET_PROJECTION_REVERSAL",
  ],
};

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("unmounted DEV correction review panel", () => {
  it("disconnected display has no approval control", () => {
    render(<CorrectionReviewPreview packet={null} />);
    expect(screen.getByText("Belum terhubung")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("valid synthetic packet shows five review items but never sends a request", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render(<CorrectionReviewPreview packet={synthetic}/>);
    expect(screen.getByText("Kandidat siap diperiksa")).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("inconsistent packet is held and cannot display requirements", () => {
    render(<CorrectionReviewPreview packet={{ ...synthetic, executionAllowed: true }} />);
    expect(screen.getByText("Koreksi ditahan")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
