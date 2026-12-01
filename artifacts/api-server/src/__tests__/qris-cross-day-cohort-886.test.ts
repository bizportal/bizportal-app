import { describe, expect, it } from "vitest";
import { shouldUsePaidWindowFallback } from "../lib/reconciliation/qrisReviewDiagnostics";

describe("QRIS read-only cross-date candidate safety (SC-1707 / SC-1720)", () => {
  it("never borrows Hilmi from Nov 5 to complete an incomplete Nov 4 payment cohort", () => {
    // Nov 4 has Bayu, Ripan, Hazwan and IRVAN, but BUAN was incorrectly
    // committed to a historical posted Nov 5 batch. Do not borrow Hilmi
    // merely because the later payment happens to have the same gross amount.
    expect(shouldUsePaidWindowFallback(false, 4)).toBe(false);
    expect(shouldUsePaidWindowFallback(false, 1)).toBe(false);
  });

  it("does not need a cross-date fallback when an exact same-day group exists", () => {
    expect(shouldUsePaidWindowFallback(true, 5)).toBe(false);
  });

  it("retains read-only date-shift diagnosis if there is no same-date source at all", () => {
    expect(shouldUsePaidWindowFallback(false, 0)).toBe(true);
  });
});
