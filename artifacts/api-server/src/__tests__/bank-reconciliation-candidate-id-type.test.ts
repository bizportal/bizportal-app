import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

describe("bank reconciliation QRIS settlement candidate joins", () => {
  it("compares integer settlement IDs with integer candidate IDs", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../routes/bank-reconciliation.ts", import.meta.url)),
      "utf8",
    );

    const typedJoins = src.match(/settlement_batch\.id\s*=\s*settlement_match\.candidate_id/g) ?? [];
    expect(typedJoins).toHaveLength(2);
    expect(src).not.toContain("settlement_batch.id::text = settlement_match.candidate_id");
  });
});
