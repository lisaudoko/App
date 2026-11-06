// Pure alert-pattern checks, kept free of Deno/npm imports so they can be unit tested directly.
export type Direction = 'higher_better' | 'lower_better';

export interface LogPoint {
  week_number: number;
  best_performance: number | null;
  rpe: number | null;
}

/** A decline of at least this fraction of the earlier mark counts as "dropping" (1%). */
export const OVERREACH_MIN_DECLINE = 0.01;
/** RPE must have risen by at least this many points across the window… */
export const OVERREACH_MIN_RPE_RISE = 1;
/** …and the latest RPE must be at least this high, so 3 → 4 on an easy week doesn't fire. */
export const OVERREACH_MIN_LATEST_RPE = 7;
export const OVERREACH_WINDOW = 3;

/**
 * Performance getting worse while perceived effort climbs over the last few logs — the
 * "possible overtraining, act before it becomes an injury" signal. Direction-aware (a
 * sprinter's time getting bigger is a decline). Needs a mark and RPE on every log in the window.
 */
export function detectOverreach(logs: LogPoint[], direction: Direction): boolean {
  const window = [...logs]
    .sort((a, b) => a.week_number - b.week_number)
    .filter((l) => l.best_performance != null && l.rpe != null)
    .slice(-OVERREACH_WINDOW);
  if (window.length < OVERREACH_WINDOW) return false;

  const first = window[0];
  const last = window[window.length - 1];
  const firstMark = first.best_performance as number;
  const lastMark = last.best_performance as number;
  if (firstMark <= 0) return false;

  const worseBy = direction === 'higher_better' ? firstMark - lastMark : lastMark - firstMark;
  const declined = worseBy / firstMark >= OVERREACH_MIN_DECLINE;
  const rpeRise = (last.rpe as number) - (first.rpe as number);
  return declined && rpeRise >= OVERREACH_MIN_RPE_RISE && (last.rpe as number) >= OVERREACH_MIN_LATEST_RPE;
}

export function meetsStandard(mark: number, standard: number, direction: Direction): boolean {
  return direction === 'higher_better' ? mark >= standard : mark <= standard;
}

/** True when `mark` reaches the standard and no earlier mark already had — i.e. the first time. */
export function isFirstTimeAtStandard(mark: number, priorMarks: number[], standard: number, direction: Direction): boolean {
  return meetsStandard(mark, standard, direction) && !priorMarks.some((m) => meetsStandard(m, standard, direction));
}
