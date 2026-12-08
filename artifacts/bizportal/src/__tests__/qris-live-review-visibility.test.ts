import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  resolve(process.cwd(), "src/pages/accounting/bank-reconciliation.tsx"),
  "utf8",
);

describe("QRIS live review visibility", () => {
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

describe("Mandiri November 14 bank shortfall instructions", () => {
  it("shows the Rp700 as unverified YOKKE deduction, not extra MDR on Rp100k payment", () => {
    expect(source).toContain("const isMandiriUnexplained700 =");
    expect(source).toContain("Number(m.id) === 434494");
    expect(source).toContain("snapshotGross === 510_000");
    expect(source).toContain("mdr === 2_450");
    expect(source).toContain("bankAmount === 506_850");
    expect(source).toContain("difference === -700");
    expect(source).toContain("Transaksi QRIS tepat Rp100.000 memiliki MDR 0%");
    expect(source).toContain("Jangan mengubah MDR pembayaran Rp100.000 menjadi Rp700 tanpa bukti.");
    expect(source).toContain("Jika pemotongan salah, ajukan koreksi atau pengembalian dana kepada YOKKE/Mandiri.");
    expect(source).toContain("jangan approve kandidat hanya demi menghilangkan selisih.");
    expect(source).toContain("const canSelect = !isReadOnlyEvidence");
  });
});

describe("YOKKE 434494 exception placement and session feedback", () => {
  it("places approval in live review panel, not inside failed auto-post condition", () => {
    const marker="isMandiriUnexplained700 && <Yokke434494ExceptionApproval mutationId={m.id}/>";
    const button=source.indexOf(marker);
    const failed=source.indexOf('audit.auto_post_status === "failed" && !canonicalStateResolved && (');
    const failedEnd=source.indexOf('audit.auto_post_status === "running" && (',failed);
    const review=source.indexOf('isReadOnlyEvidence || (differenceAbs != null && differenceAbs >= 0.5)',failedEnd);
    const reviewEnd=source.indexOf('isPartialSettlement && (',review);
    expect(button).toBeGreaterThan(failedEnd);
    expect(button).toBeGreaterThan(review);
    expect(button).toBeLessThan(reviewEnd);
  });
  it("explains session authorization problems instead of silently hiding controls", () => {
    expect(source).toContain('response.status===403');
    expect(source).toContain('setAccessStatus("forbidden")');
    expect(source).toContain("Akun atau sesi saat ini belum memenuhi otorisasi Super Admin.");
    expect(source).toContain('setAccessStatus("authorized")');
  });
});
