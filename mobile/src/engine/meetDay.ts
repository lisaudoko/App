import type { MeetAttempt } from '@/data/types';

export const MEET_ATTEMPT_SLOTS = 6;

const isRecorded = (a: MeetAttempt) => a.foul || a.mark != null;

/** Always exactly MEET_ATTEMPT_SLOTS attempts, numbered 1..N — stored entries can be sparse or empty. */
export function padAttempts(attempts: MeetAttempt[]): MeetAttempt[] {
  const byNumber = new Map(attempts.map((a) => [a.attempt, a]));
  return Array.from({ length: MEET_ATTEMPT_SLOTS }, (_, i) => byNumber.get(i + 1) ?? { attempt: i + 1, mark: null, wind: null, foul: false, notes: '' });
}

/** The attempt number the next result goes into, or null once every slot is used. */
export function nextAttemptNumber(attempts: MeetAttempt[]): number | null {
  const slot = padAttempts(attempts).find((a) => !isRecorded(a));
  return slot ? slot.attempt : null;
}

/** How many attempts have a result (a mark or a foul). */
export function recordedCount(attempts: MeetAttempt[]): number {
  return attempts.filter(isRecorded).length;
}

/** Fills the next open slot. A foul stores no mark; a normal attempt needs one. Returns null when the entry is full. */
export function recordNextAttempt(
  attempts: MeetAttempt[],
  result: { mark: number | null; wind?: string | null; foul: boolean },
): MeetAttempt[] | null {
  const number = nextAttemptNumber(attempts);
  if (number == null) return null;
  if (!result.foul && result.mark == null) return null;
  return padAttempts(attempts).map((a) =>
    a.attempt === number ? { ...a, mark: result.foul ? null : result.mark, wind: result.wind?.trim() || null, foul: result.foul } : a,
  );
}

/** Clears the most recently recorded attempt (for a mis-keyed mark). Returns null when there's nothing to undo. */
export function undoLastAttempt(attempts: MeetAttempt[]): MeetAttempt[] | null {
  const padded = padAttempts(attempts);
  const lastRecorded = [...padded].reverse().find(isRecorded);
  if (!lastRecorded) return null;
  return padded.map((a) => (a.attempt === lastRecorded.attempt ? { ...a, mark: null, wind: null, foul: false } : a));
}

/** Bib numbers are free text ("7", "12", "A3") — sort numerically where possible, entries without a bib last. */
export function compareByBib(a: { bibNumber: string | null; name: string }, b: { bibNumber: string | null; name: string }): number {
  if (a.bibNumber && !b.bibNumber) return -1;
  if (!a.bibNumber && b.bibNumber) return 1;
  if (a.bibNumber && b.bibNumber) {
    const byBib = a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true });
    if (byBib !== 0) return byBib;
  }
  return a.name.localeCompare(b.name);
}
