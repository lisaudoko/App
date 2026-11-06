import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import type { Athlete, WeeklyLog } from '@/data/types';
import { EVENT_GROUP_UNIT, formatAttemptsSummary, type EventGroup } from './formatPerformance';

const HEADERS = [
  'Athlete',
  'Event',
  'Event group',
  'Week',
  'Week label',
  'Mark',
  'Unit',
  'RPE',
  'Volume load',
  'Sleep',
  'Soreness',
  'Energy',
  'Motivation',
  'Body weight',
  'Competition',
  'Meet',
  'Attempts',
  'Logged at',
];

/** Quotes a field per RFC 4180. Text starting with = + - @ would be run as a formula by Excel/Sheets
 *  (athlete names and meet names are user-typed), so those get a leading apostrophe. */
function csvField(value: string | number | boolean | null | undefined): string {
  if (value == null) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One row per athlete per logged week, athletes alphabetical, weeks ascending. `Mark` is the raw number
 *  (metres or seconds — see `Unit`) so it sorts and charts in a spreadsheet; `Attempts` is the readable detail. */
export function buildResultsCsv(athletes: Athlete[], weeklyLogs: Record<string, WeeklyLog[]>): string {
  const rows: (string | number | boolean | null)[][] = [];
  const sorted = [...athletes].sort((a, b) => a.name.localeCompare(b.name));

  for (const athlete of sorted) {
    const group: EventGroup = athlete.eventGroup ?? 'throws';
    const unit = EVENT_GROUP_UNIT[group];
    const logs = [...(weeklyLogs[athlete.id] ?? [])].sort((a, b) => a.week - b.week);
    for (const log of logs) {
      rows.push([
        athlete.name,
        athlete.event,
        group,
        log.week,
        log.label,
        log.mark,
        unit === 'seconds' ? 's' : 'm',
        log.rpe,
        log.volumeLoad,
        log.sleep,
        log.soreness,
        log.energy,
        log.motivation,
        log.bodyWeight,
        log.isCompetition ? 'Yes' : 'No',
        log.meetName ?? '',
        log.attempts?.length ? formatAttemptsSummary(log.attempts, unit, group) : '',
        log.loggedAt,
      ]);
    }
  }

  // BOM so Excel opens it as UTF-8 (accented names, the "—" in attempt summaries).
  return '﻿' + [HEADERS, ...rows].map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}

/** Writes the CSV to the cache directory and opens the native share sheet. Returns the row count
 *  (excluding the header) so the caller can tell the coach when there was nothing to export. */
export async function exportResultsAsCsv(athletes: Athlete[], weeklyLogs: Record<string, WeeklyLog[]>): Promise<number> {
  const csv = buildResultsCsv(athletes, weeklyLogs);
  const rowCount = csv.split('\r\n').length - 2;
  if (rowCount === 0) return 0;

  const stamp = new Date().toISOString().slice(0, 10);
  const file = new File(Paths.cache, `tru-results-${stamp}.csv`);
  if (file.exists) file.delete();
  file.create();
  file.write(csv);

  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(file.uri, { mimeType: 'text/csv', dialogTitle: 'Export results', UTI: 'public.comma-separated-values-text' });
  }
  return rowCount;
}
