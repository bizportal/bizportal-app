import { describe, expect, it } from "vitest";
import { toCorrectionReviewDisplay, toCorrectionReviewLifecycleDisplay } from "../lib/correctionReviewPreview";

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
  parentSnapshotDigest: "b".repeat(64),
  draft: { synthetic: true },
  requiredDecisions: [
    "DUPLICATE_NO_BANK_OUTFLOW",
    "TAX_TREATMENT_AND_HISTORICAL_POSTING_PERIOD",
    "AUTHORIZED_MIRROR_REVIEW_FINALIZATION",
    "REPORT_PAIR_RECONCILIATION",
    "DISTINCT_HISTORICAL_FLEET_PROJECTION_REVERSAL",
  ],
});

const binding = () => ({caseId:"SC-BAYU-80-20261214",version:"v10-candidate",requestId:"23",candidateDigest:"a".repeat(64),parentSnapshotDigest:"b".repeat(64),executionAllowed:false,financePostingAllowed:false,ownerOtpVerified:false,ownerOtpIssuanceEnabled:false,cashOutflowAllowed:false,novemberReceiptCreationAllowed:false});
const request = () => ({...binding(),status:"pending",reused:false,reviewDecisionStatus:"NOT_VERIFIED"});
const proposal = () => ({...binding(),proposalId:"24",status:"pending",reused:false,contextDigest:"c".repeat(64),scope:"DEV_CASE_80_ONLY",permission:"PROJECTION_DRAFT_ASSESSMENT_ONLY",grantActive:false,otpIssuanceAllowed:false});
const assessment = () => ({...binding(),assessmentId:"25",status:"reviewed",reviewDecisionStatus:"PROJECTION_DRAFT_ASSESSED_ONLY",decision:"ACCEPT_PROJECTION_DRAFT_FOR_REVIEW"});

describe("versioned correction review status, no authority",()=>{
  it("reports only the limited states and holds all actions",()=>{
    expect(toCorrectionReviewLifecycleDisplay(synthetic()).state).toBe("unavailable");
    expect(toCorrectionReviewLifecycleDisplay(synthetic(),{request:request()}).state).toBe("request-pending");
    expect(toCorrectionReviewLifecycleDisplay(synthetic(),{request:request(),proposal:proposal()}).state).toBe("proposal-pending");
    expect(toCorrectionReviewLifecycleDisplay(synthetic(),{request:request(),assessment:assessment()}).state).toBe("assessment-reviewed");
    expect(toCorrectionReviewLifecycleDisplay(synthetic(),{request:request(),proposal:proposal(),assessment:{...assessment(),decision:"REJECT_PROJECTION_DRAFT"}}).state).toBe("assessment-rejected");
  });
  it("rejects stale, missing, different-case, different-request or active records",()=>{
    const faults = [{candidateDigest:"d".repeat(64)},{parentSnapshotDigest:"d".repeat(64)},{caseId:"OTHER"},{requestId:"99"},{version:"v9"},{grantActive:true},{otpIssuanceAllowed:true},{financePostingAllowed:true},{ownerOtpVerified:true},{scope:"ALL"},{permission:"POST"},{proposalId:"23"},{contextDigest:""},{status:"approved"}];
    for (const fault of faults) expect(toCorrectionReviewLifecycleDisplay(synthetic(),{request:request(),proposal:{...proposal(),...fault}}).state).toBe("held");
    const {parentSnapshotDigest: _removed,...unbound}=proposal();
    expect(toCorrectionReviewLifecycleDisplay(synthetic(),{request:request(),proposal:unbound}).state).toBe("held");
    expect(toCorrectionReviewLifecycleDisplay(synthetic(),{proposal:proposal()}).state).toBe("held");
    expect(toCorrectionReviewLifecycleDisplay({...synthetic(),candidateDigest:"d".repeat(64)},{request:request()}).state).toBe("held");
    expect(toCorrectionReviewLifecycleDisplay(synthetic(),{request:request(),proposal:proposal(),assessment:{...assessment(),assessmentId:"24"}}).state).toBe("held");
    expect(toCorrectionReviewLifecycleDisplay(synthetic(),{request:request(),assessment:{...assessment(),decision:"APPROVED_FOR_POSTING"}}).state).toBe("held");
  });
  it("does not display record identifiers or digests",()=>{
    const result=JSON.stringify(toCorrectionReviewLifecycleDisplay(synthetic(),{request:request(),proposal:proposal(),assessment:assessment()}));
    for(const value of ["SC-BAYU-80-20261214","a".repeat(64),"b".repeat(64),"c".repeat(64),"requestId","assessmentId","proposalId"])expect(result).not.toContain(value);
  });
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
