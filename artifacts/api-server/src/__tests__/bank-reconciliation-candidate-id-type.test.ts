import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

describe("bank reconciliation QRIS settlement candidate joins", () => {
  it("compares canonical IDs across bigint and text DEV schema versions", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../routes/bank-reconciliation.ts", import.meta.url)),
      "utf8",
    );

    const typedJoins = src.match(/settlement_batch\.id::text\s*=\s*settlement_match\.candidate_id::text/g) ?? [];
    expect(typedJoins).toHaveLength(2);
    expect(src).not.toContain("settlement_batch.id = settlement_match.candidate_id");
    expect(src).toContain("rule_match.candidate_id::text = rule.id::text");
    expect(src).not.toContain("rule_match.candidate_id = rule.id");
  });
});
