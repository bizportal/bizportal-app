import { describe, expect, it } from "vitest";
import { toCorrectionReviewDisplay } from "../lib/correctionReviewPreview";

const synthetic = () => ({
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
});

describe("read-only correction review preview", () => {
  it("does not imply approval when disconnected", () => {
    expect(toCorrectionReviewDisplay(null).state).toBe("unavailable");
  });
  it("renders five review requirements for a synthetic candidate", () => {
    const result = toCorrectionReviewDisplay(synthetic());
    expect(result.state).toBe("review-only");
    if (result.state === "review-only") expect(result.requirements).toHaveLength(5);
  });
  it("holds a different version or purpose", () => {
    expect(toCorrectionReviewDisplay({ ...synthetic(), version: "old" }).state).toBe("held");
    expect(toCorrectionReviewDisplay({ ...synthetic(), purpose: "unrelated" }).state).toBe("held");
  });
  it("holds missing evidence and incomplete decision lists", () => {
    expect(toCorrectionReviewDisplay({ ...synthetic(), candidateDigest: "" }).state).toBe("held");
    expect(toCorrectionReviewDisplay({ ...synthetic(), requiredDecisions: [] }).state).toBe("held");
  });
  it("holds if any approval or execution flag is changed", () => {
    for (const flag of ["executionAllowed", "decisionRecordingEnabled", "ownerOtpIssuanceEnabled", "financeDecisionVerified", "postingDateApprovedForExecution"]) {
      expect(toCorrectionReviewDisplay({ ...synthetic(), [flag]: true }).state).toBe("held");
    }
  });
  it("does not leak the input draft or digest into the presentation", () => {
    const result = JSON.stringify(toCorrectionReviewDisplay(synthetic()));
    expect(result).not.toContain("a".repeat(64));
    expect(result).not.toContain("synthetic");
  });
});
