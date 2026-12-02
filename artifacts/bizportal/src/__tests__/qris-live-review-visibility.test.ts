import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  resolve(process.cwd(), "src/pages/accounting/bank-reconciliation.tsx"),
  "utf8",
);

describe("QRIS live review visibility", () => {
  it("labels expected settlement date as an estimate rather than a fixed H-1 rule", () => {
    expect(source).toContain("Estimasi settlement:");
    expect(source).not.toContain("Settlement H-1:");
  });
  it("renders live review snapshots as read-only candidate evidence", () => {
    expect(source).toContain('"live_qris_review_snapshot"');
    expect(source).toContain("isReadOnlyReviewSnapshot");
    expect(source).toContain("readOnlyReviewSnapshot");
  });

  it("never exposes live review snapshots through QRIS approval selection", () => {
    expect(source).toContain('"historical_qris_review_snapshot",\n      "live_qris_review_snapshot"');
    expect(source).toContain("candidate.current_evidence_valid !== false");
  });

  it("allows one-day-earlier payment evidence only for read-only diagnostics", () => {
    expect(source).toContain("readOnlyReviewSnapshot");
    expect(source).toContain("Canonical/approvable candidates keep the strict same-date contract.");
  });
});


describe("QRIS live review indicative arithmetic", () => {
  it("shows live diagnostic net and bank variance while keeping the snapshot read-only", () => {
    expect(source).toContain("const difference = expectedNet == null ? null : bankAmount - expectedNet;");
    expect(source).toContain("const hasIdentifiedSettlement = expectedNet != null;");
    expect(source).toContain('isLiveReviewSnapshot ? "Netto indikatif (read-only)" : "Netto yang diharapkan"');
    expect(source).toContain('isLiveReviewSnapshot ? "Potongan MDR/biaya (indikatif)" : "Potongan MDR/biaya"');
    expect(source).toContain("const canSelect = !isReadOnlyEvidence");
  });
});
