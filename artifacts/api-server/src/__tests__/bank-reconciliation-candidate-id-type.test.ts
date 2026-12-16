import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

describe("bank reconciliation candidate ID joins", () => {
  const src = readFileSync(
    fileURLToPath(new URL("../routes/bank-reconciliation.ts", import.meta.url)),
    "utf8",
  );
  const listProjection = src.split("const mutationListColumns = `")[1]?.split("`;")[0] ?? "";

  it("uses exact textual IDs on both sides of both settlement joins", () => {
    expect(listProjection).not.toBe("");
    expect(listProjection.match(/settlement_batch\.id::text\s*=\s*settlement_match\.candidate_id::text/g) ?? []).toHaveLength(2);
    expect(listProjection).not.toMatch(/settlement_batch\.id\s*=\s*settlement_match\.candidate_id/);
  });

  it("uses exact textual IDs for the reconciliation rule join", () => {
    expect(listProjection.match(/rule_match\.candidate_id::text\s*=\s*rule\.id::text/g) ?? []).toHaveLength(1);
    expect(listProjection).not.toMatch(/rule_match\.candidate_id\s*=\s*rule\.id\b/);
  });
});
