/**
 * Read-only presentation adapter for the Sport Center #930 proposal.
 * This does not authenticate the source, grant access, or authorize any action.
 * Mount only behind an independently reviewed authenticated DEV transport.
 */
const PURPOSE = "sc-bayu-80-historical-projection-finance-review-candidate-v1";
const VERSION = "v10-candidate";
const READY = "PROJECTION_DRAFT_READY_FOR_INDEPENDENT_REVIEW_ONLY";

const DECISIONS = {
  DUPLICATE_NO_BANK_OUTFLOW: "Duplikasi tanpa pengeluaran bank",
  TAX_TREATMENT_AND_HISTORICAL_POSTING_PERIOD: "Perlakuan pajak dan periode jurnal",
  AUTHORIZED_MIRROR_REVIEW_FINALIZATION: "Finalisasi review kedua ledger",
  REPORT_PAIR_RECONCILIATION: "Rekonsiliasi laporan pasangan jurnal",
  DISTINCT_HISTORICAL_FLEET_PROJECTION_REVERSAL: "Pemeriksaan pembalik proyeksi historis terpisah",
} as const;
type DecisionKey = keyof typeof DECISIONS;
const REQUIRED = Object.keys(DECISIONS) as DecisionKey[];

export type CorrectionReviewDisplay =
  | { state: "unavailable" | "held"; title: string; detail: string }
  | { state: "review-only"; title: string; detail: string; requirements: readonly string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function toCorrectionReviewDisplay(packet: unknown): CorrectionReviewDisplay {
  const held = (): CorrectionReviewDisplay => ({
    state: "held",
    title: "Koreksi ditahan",
    detail: "Bukti kandidat tidak lengkap atau belum sesuai. Tidak ada persetujuan atau posting.",
  });
  if (packet == null) {
    return { state: "unavailable", title: "Belum terhubung", detail: "Pratinjau DEV belum tersedia. Jangan gunakan reversal umum untuk koreksi lintas ledger." };
  }
  if (!isRecord(packet) || packet.purpose !== PURPOSE || packet.version !== VERSION ||
    packet.readOnly !== true || packet.decision !== "NO_GO" ||
    packet.executionAllowed !== false || packet.decisionRecordingEnabled !== false ||
    packet.ownerOtpIssuanceEnabled !== false || packet.financeDecisionVerified !== false ||
    packet.postingDateApprovedForExecution !== false) return held();

  const requested = packet.requiredDecisions;
  if (packet.status !== READY || packet.freshVersionedReviewRequired !== true ||
      typeof packet.candidateDigest !== "string" || !/^[a-f0-9]{64}$/i.test(packet.candidateDigest) ||
      !isRecord(packet.draft) || !Array.isArray(requested) || requested.length !== REQUIRED.length ||
      new Set(requested).size !== REQUIRED.length ||
      !REQUIRED.every((key) => requested.includes(key))) return held();

  return {
    state: "review-only",
    title: "Kandidat siap diperiksa",
    detail: "Baca-saja. Keputusan Finance dan OTP Owner belum tersedia; posting tetap ditahan.",
    requirements: REQUIRED.map((key) => DECISIONS[key]),
  };
}

export type CorrectionReviewLifecycleDisplay = {
  state: "unavailable" | "held" | "request-pending" | "proposal-pending" | "assessment-reviewed" | "assessment-rejected";
  title: string;
  detail: string;
};

const isDigest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const isId = (value: unknown): value is string => typeof value === "string" && /^[1-9][0-9]{0,18}$/.test(value);
const NO_AUTHORITY = ["executionAllowed", "financePostingAllowed", "ownerOtpVerified", "ownerOtpIssuanceEnabled", "cashOutflowAllowed", "novemberReceiptCreationAllowed"] as const;

/**
 * Display adapter for non-posting SC record responses. The parent is responsible
 * for obtaining fresh responses from an authorized DEV session. This function
 * makes no requests, grants no access and is not proof of authorization.
 */
export function toCorrectionReviewLifecycleDisplay(preview: unknown, records?: unknown): CorrectionReviewLifecycleDisplay {
  const unavailable = (): CorrectionReviewLifecycleDisplay => ({state:"unavailable",title:"Status review belum tersedia",detail:"Belum ada respons review dari jalur DEV yang berwenang."});
  const held = (): CorrectionReviewLifecycleDisplay => ({state:"held",title:"Status review ditahan",detail:"Respons tidak sesuai dengan kandidat terkini. Tidak ada akses, persetujuan, OTP atau posting yang dianggap sah."});
  if (records == null) return unavailable();
  if (toCorrectionReviewDisplay(preview).state !== "review-only" || !isRecord(preview) || !isDigest(preview.candidateDigest) || !isDigest(preview.parentSnapshotDigest) || preview.candidateDigest === preview.parentSnapshotDigest || !isRecord(records) || Object.keys(records).some(key => !["request","proposal","assessment"].includes(key))) return held();
  const {request, proposal, assessment} = records;
  if (request == null && proposal == null && assessment == null) return unavailable();
  if (!isRecord(request) || !isId(request.requestId)) return held();
  const matches = (record: unknown): record is Record<string, unknown> => isRecord(record) && record.caseId === "SC-BAYU-80-20261214" && record.version === VERSION && record.requestId === request.requestId && record.candidateDigest === preview.candidateDigest && record.parentSnapshotDigest === preview.parentSnapshotDigest && NO_AUTHORITY.every(flag => record[flag] === false);
  if (!matches(request) || request.status !== "pending" || request.reviewDecisionStatus !== "NOT_VERIFIED" || typeof request.reused !== "boolean") return held();
  if (proposal != null && (!matches(proposal) || !isId(proposal.proposalId) || proposal.proposalId === request.requestId || proposal.status !== "pending" || typeof proposal.reused !== "boolean" || !isDigest(proposal.contextDigest) || proposal.scope !== "DEV_CASE_80_ONLY" || proposal.permission !== "PROJECTION_DRAFT_ASSESSMENT_ONLY" || proposal.grantActive !== false || proposal.otpIssuanceAllowed !== false)) return held();
  if (assessment != null) {
    if (!matches(assessment) || !isId(assessment.assessmentId) || assessment.assessmentId === request.requestId || (isRecord(proposal) && assessment.assessmentId === proposal.proposalId) || assessment.status !== "reviewed" || assessment.reviewDecisionStatus !== "PROJECTION_DRAFT_ASSESSED_ONLY") return held();
    if (assessment.decision === "REJECT_PROJECTION_DRAFT") return {state:"assessment-rejected",title:"Draft ditolak Finance",detail:"Penilaian draft saja; tidak ada persetujuan posting, OTP atau pembatalan pembayaran."};
    if (assessment.decision === "ACCEPT_PROJECTION_DRAFT_FOR_REVIEW") return {state:"assessment-reviewed",title:"Draft dinilai untuk review lanjutan",detail:"Bukan keputusan posting. Finalisasi Finance dan OTP Owner tetap diperlukan."};
    return held();
  }
  if (proposal != null) return {state:"proposal-pending",title:"Usulan reviewer menunggu keputusan",detail:"Usulan saja. Hak reviewer belum aktif; OTP dan posting ditahan."};
  return {state:"request-pending",title:"Permintaan review menunggu Finance",detail:"Belum ada keputusan Finance; posting dan OTP ditahan."};
}
