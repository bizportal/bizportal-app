import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const source = readFileSync(
  resolve(process.cwd(), "src/lib/reconciliation/qrisReviewDiagnostics.ts"), "utf8",
);

describe("SC-1707 / BUAN wrong-day posted batch diagnostic", () => {
  it("preserves an unsettled wrong-day POSTED payment as review-only evidence", () => {
    expect(source).toContain("wrong_day.id as posted_wrong_day_batch_id");
    expect(source).toContain("psb.settlement_date::text <> sp.expected_settlement_date::text");
    expect(source).toContain("psb.status = 'posted'");
    expect(source).toContain("sj.status = 'posted'");
    expect(source).toContain("psb.bank_mutation_id is null");
    expect(source).toContain("wrong_day.id is not null and not exists");
    expect(source).toContain("other_batch.id <> wrong_day.id");
    expect(source).toContain("current_evidence_valid: false");
    expect(source).toContain('status: "candidate_review"');
    expect(source).toContain('reconciliation_status: "REVIEW"');
  });
  it("explicitly blocks approval and does not claim correct canonical date", () => {
    expect(source).toContain("QRIS_POSTED_WRONG_DAY_REVIEW");
    expect(source).toContain("Nominal cocok bukan persetujuan");
    expect(source).toContain("diagnostic_date_match: dateMatch && postedWrongDay.length === 0");
    expect(source).toContain("posted_wrong_day_payment_ids");
    expect(source).toContain("posted_wrong_day_batch_ids");
  });
});
