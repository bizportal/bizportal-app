type ReadKind = "mutations" | "summary";
type ReadStage = "auth" | "count_query" | "list_query" | "summary_query";

export type BankReconReadTimingFields = {
  kind: ReadKind;
  status: number;
  total_ms: number;
  auth_ms?: number;
  count_query_ms?: number;
  list_query_ms?: number;
  summary_query_ms?: number;
};

/** Fixed, numeric telemetry only; disabled outside DEV. Query durations include pool wait. */
export function createBankReconReadTiming(
  kind: ReadKind,
  enabled: boolean,
  emit: (fields: BankReconReadTimingFields) => void,
  now: () => number = () => performance.now(),
) {
  const totalStart = enabled ? now() : null;
  const stages: Partial<Record<ReadStage, number>> = {};
  let finished = false;
  const elapsed = (start: number) => Math.round(Math.max(0, now() - start) * 10) / 10;

  return {
    start(): number | null {
      return enabled && !finished ? now() : null;
    },
    mark(stage: ReadStage, start: number | null): void {
      if (!enabled || finished || start === null) return;
      stages[stage] = elapsed(start);
    },
    finish(status: number): void {
      if (!enabled || finished || totalStart === null) return;
      finished = true;
      const fields: BankReconReadTimingFields = {
        kind,
        status,
        total_ms: elapsed(totalStart),
        ...(stages.auth === undefined ? {} : { auth_ms: stages.auth }),
        ...(stages.count_query === undefined ? {} : { count_query_ms: stages.count_query }),
        ...(stages.list_query === undefined ? {} : { list_query_ms: stages.list_query }),
        ...(stages.summary_query === undefined ? {} : { summary_query_ms: stages.summary_query }),
      };
      // Observability must never affect the request lifecycle.
      try { emit(fields); } catch { /* ignore telemetry sink failure */ }
    },
  };
}
