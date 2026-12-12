import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isProtectedForDifferentOpenSettlementDate, describeUnexplainedQrisBankShortfall, wrongDayCorrectionState } from "../lib/reconciliation/qrisReviewDiagnostics";

const routeSource = readFileSync(
  resolve(process.cwd(), "src/routes/bank-reconciliation.ts"),
  "utf8",
);
const diagnosticSource = readFileSync(
  resolve(process.cwd(), "src/lib/reconciliation/qrisReviewDiagnostics.ts"),
  "utf8",
);

describe("QRIS bank settlement shortfall remains unverified and not assigned to payment MDR", () => {
  it("classifies the actual Mandiri 14 November variance without creating a fake Rp700 MDR", () => {
    const result = describeUnexplainedQrisBankShortfall(506_850, 510_000, 2_450);
    expect(result.bankShortfall).toBe(700);
    expect(result.evidenceRequired).toBe(true);
    expect(result.reason).toContain("BELUM TERIDENTIFIKASI");
    expect(result.reason).toContain("YOKKE/Mandiri");
    expect(diagnosticSource).toContain('diagnostic_variance_classification: unexplained.evidenceRequired');
    expect(diagnosticSource).toContain('other_fee_amount: 0');
    expect(diagnosticSource).toContain('current_evidence_valid: false');
    expect(diagnosticSource).toContain('status: "candidate_review"');
  });

  it("does not flag fully explained MDR or larger bank credits", () => {
    expect(describeUnexplainedQrisBankShortfall(506_850, 510_000, 3_150).evidenceRequired).toBe(false);
    expect(describeUnexplainedQrisBankShortfall(510_000, 510_000, 2_450).evidenceRequired).toBe(false);
    expect(describeUnexplainedQrisBankShortfall(-1, 510_000, 2_450).evidenceRequired).toBe(false);
  });
});

describe("QRIS historical review diagnostics", () => {
  it("hydrates review diagnostics on mutation list and detail responses", () => {
    expect(routeSource).toContain("hydrateQrisReviewDiagnostics(rows)");
    expect(routeSource).toContain(
      "hydrateQrisReviewDiagnostics(result.rows as MutationCandidateRow[])",
    );
  });

  it("binds QRIS diagnostic filters and limit as PostgreSQL parameters", () => {
    expect(diagnosticSource).toContain('qris.company_id = $' + '${values.length}');
    expect(diagnosticSource).toContain('qris.mutation_id = any($' + '${values.length}' + '::int[])');
    expect(diagnosticSource).toContain('limit $' + '${values.length}');
  });
  it("binds canonical QRIS company and account filters as PostgreSQL parameters", () => {
    expect(routeSource).toMatch(/filters\.push\(`ebs\.company_id = \$\$\{values\.length\}`\)/);
    expect(routeSource).toMatch(/const accountPlaceholder = `\$\$\{values\.length\}`/);
    expect(routeSource).toContain("where cba.id = ${accountPlaceholder}::int");
  });
  it("keeps historical snapshots read-only and outside canonical approval authority", () => {
    expect(diagnosticSource).toContain("public.qris_mutation_batch_candidates");
    expect(diagnosticSource).toContain("candidate_auto_matched");
    expect(diagnosticSource).toContain("candidate_review");
    expect(diagnosticSource).not.toMatch(/\b(insert|update|delete)\s+(into|public\.qris_mutation_batch_candidates|from)/i);
    expect(diagnosticSource).toContain("current_evidence_valid: false");
    expect(diagnosticSource).toContain('const HISTORICAL_SOURCE = "historical_qris_review_snapshot"');
    expect(diagnosticSource).toContain('const LIVE_SOURCE = "live_qris_review_snapshot"');
    expect(diagnosticSource).toContain("diagnostic_amount_difference");
    expect(routeSource).toContain("listQrisReviewDiagnostics({ companyId, bankAccountId, limit })");
    expect(routeSource).toContain("candidates: reviewDiagnostics");
  });

  it("scopes canonical and diagnostic QRIS reads to the selected reconciliation account", () => {
    expect(routeSource).toContain("bank_account_id tidak valid");
    expect(routeSource).toContain(
      "listQrisCanonicalSettlements(companyId, bankAccountId, includeCompleted, limit)",
    );
    expect(routeSource).toContain(
      "listQrisReviewDiagnostics({ companyId, bankAccountId, limit })",
    );
    expect(diagnosticSource).toContain("bankAccountId?: number | null");
    expect(diagnosticSource).toContain("bm.bank_account_id::text = $2::text");
    expect(diagnosticSource).toContain("cba.id = $4");
    expect(diagnosticSource).toContain(
      "nullif(btrim(cba.account_number::text), '') = nullif(btrim(sp.bank_account_id::text), '')",
    );
  });

  it("keeps live QRIS candidates on the exact bank settlement date", () => {
    expect(diagnosticSource).toContain(
      "dateOnly(payment.expected_settlement_date) === mutationDate",
    );
    expect(diagnosticSource).toContain(
      "expectedDates.every((date) => date === settlementDate)",
    );
    expect(diagnosticSource).toContain(
      "exactHistorical && exactHistorical.diagnostic_date_match === true",
    );
    expect(diagnosticSource).not.toContain(
      "dateOnly(payment.expected_settlement_date) === previousDate",
    );
    expect(diagnosticSource).not.toContain(
      "date === settlementDate || date === addCalendarDays(settlementDate, -1)",
    );
  });

  it("orders mutations before applying live-vs-historical source priority", () => {
    const sortBlock = diagnosticSource.slice(
      diagnosticSource.indexOf("return [...merged.values()]"),
      diagnosticSource.indexOf(".slice(0, limit)", diagnosticSource.indexOf("return [...merged.values()]")),
    );
    expect(sortBlock.indexOf("if (leftMutation !== rightMutation) return rightMutation - leftMutation;"))
      .toBeLessThan(sortBlock.indexOf("const sourcePriority ="));
    expect(sortBlock).toContain("priorityDifference");
  });

  it("prioritizes live diagnostic snapshots over persisted historical snapshots for the primary UI audit", () => {
    expect(diagnosticSource).toContain("if (source === LIVE_SOURCE) return 0;");
    expect(diagnosticSource).toContain("if (source === HISTORICAL_SOURCE) return 1;");
    expect(diagnosticSource).toContain("const liveDiagnostic = mutationDiagnostics.find(");
    expect(diagnosticSource).toContain("record.qris_candidate_audit = liveDiagnostic ?? mutationDiagnostics[0] ?? null;");
    expect(diagnosticSource).toContain("record.qris_candidate_audits = mutationDiagnostics;");
  });

  it("synthesizes a read-only live candidate when an open QRIS mutation has no saved review", () => {
    expect(diagnosticSource).toContain("loadOpenQrisMutations");
    expect(diagnosticSource).toContain("loadLiveQrisPayments");
    expect(diagnosticSource).toContain("findExactPaymentSubset");
    expect(diagnosticSource).toContain("synthesizeLiveReviewDiagnostics");
    expect(diagnosticSource).toContain("nullif(sp.expected_settlement_date, '')::date between $2::date and $3::date");
    expect(diagnosticSource).toContain("lower(coalesce(sp.payment_method, '')) = 'qris'");
    expect(diagnosticSource).toContain("candidate_source: LIVE_SOURCE");
    expect(diagnosticSource).toContain('status: "candidate_review"');
    expect(diagnosticSource).toContain('reconciliation_status: "REVIEW"');
  });

  it("does not borrow a payment from another date that has its own open QRIS mutation", () => {
    const protectedDates = new Set(["2026-10-01", "2026-10-02"]);

    expect(
      isProtectedForDifferentOpenSettlementDate(
        "2026-10-02",
        "2026-10-01",
        protectedDates,
      ),
    ).toBe(true);
    expect(
      isProtectedForDifferentOpenSettlementDate(
        "2026-10-01",
        "2026-10-01",
        protectedDates,
      ),
    ).toBe(false);
    expect(
      isProtectedForDifferentOpenSettlementDate(
        "2026-10-03",
        "2026-10-01",
        protectedDates,
      ),
    ).toBe(false);
  });

  it("guards the paid-window fallback with open settlement dates", () => {
    expect(diagnosticSource).toContain("openMutationDatesByCompany");
    expect(diagnosticSource).toContain(
      "isProtectedForDifferentOpenSettlementDate(",
    );
    expect(diagnosticSource).toContain(
      "protectedMutationDates.get(payment.company_id)",
    );
  });
});

describe("Issue 886 posted compensation remains review only",()=>{
 const p={posted_wrong_day_batch_id:5738,posted_correction_batch_id:5738,posted_correction_bank_mutation_id:434462,posted_correction_ledger_id:1};
 it("binds correction to exactly one mutation and original batch",()=>{
  expect(wrongDayCorrectionState(434462,p)).toBe("compensation_recorded");
  expect(wrongDayCorrectionState(434463,p)).toBe("uncorrected");
  expect(wrongDayCorrectionState(434462,{...p,posted_correction_batch_id:5739})).toBe("uncorrected");
  expect(wrongDayCorrectionState(434462,{...p,posted_correction_ledger_id:null})).toBe("uncorrected");
  expect(wrongDayCorrectionState(434462,{posted_wrong_day_batch_id:null})).toBe("none");
 });
 it("never creates a canonical approval from an append-only compensation",()=>{
  expect(diagnosticSource).toContain("to_regclass('sport_center.posted_settlement_correction_ledger')");
  expect(diagnosticSource).toContain("reverse_j.status='posted' and restate_j.status='posted'");
  expect(diagnosticSource).toContain("posted_correction_match_authorized: false");
  expect(diagnosticSource).toContain("current_evidence_valid: false");
  expect(diagnosticSource).toContain('reconciliation_status: "REVIEW"');
  expect(diagnosticSource).toContain('status: "candidate_review"');
 });
});
