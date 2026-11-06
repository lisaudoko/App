import type { Athlete, Meet, WeeklyLog } from '@/data/types';
import { projectAtWeek } from '@/engine/projections';
import { EVENT_GROUP_DIRECTION, EVENT_GROUP_UNIT, computeGap, formatPerformance, type EventGroup } from './formatPerformance';
import { escapeHtml, PDF_BASE_CSS, sharePdfFromHtml } from './sharePdf';

/** Same bands as the Standards panel on the Meets tab, so the printout matches the screen. */
const BORDERLINE_GAP = 0.3;

function statusFor(gap: number | null): { label: string; color: string } {
  if (gap == null) return { label: 'No data', color: '#6A6963' };
  if (gap <= 0) return { label: 'On track', color: '#0A7050' };
  if (gap <= BORDERLINE_GAP) return { label: 'Borderline', color: '#B56B08' };
  return { label: 'Off track', color: '#BF2D2D' };
}

export function buildStandardsReportHtml(meet: Meet, athletes: Athlete[], weeklyLogs: Record<string, WeeklyLog[]>): string {
  const events = Array.from(new Set(athletes.map((a) => a.event))).filter((event) => meet.standards[event] != null);

  const sections = events
    .map((event) => {
      const group = athletes.filter((a) => a.event === event);
      const eventGroup: EventGroup = group[0]?.eventGroup ?? 'throws';
      const direction = EVENT_GROUP_DIRECTION[eventGroup];
      const unit = EVENT_GROUP_UNIT[eventGroup];
      const suffix = unit === 'seconds' ? 's' : 'm';
      const standard = meet.standards[event];

      const rows = [...group]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((athlete) => {
          const projection = projectAtWeek(weeklyLogs[athlete.id] ?? [], 6, direction);
          const gap = projection ? computeGap(projection.mark, standard, direction) : null;
          const status = statusFor(gap);
          return `<tr>
            <td>${escapeHtml(athlete.name)}</td>
            <td>${formatPerformance(athlete.personalBest, unit)}</td>
            <td>${projection ? formatPerformance(projection.mark, unit) : '—'}</td>
            <td>${gap == null ? '—' : gap <= 0 ? 'Met' : `${gap.toFixed(2)}${suffix}`}</td>
            <td style="color:${status.color};font-weight:600">${status.label}</td>
          </tr>`;
        })
        .join('');

      return `<h2>${escapeHtml(event)} · Standard ${formatPerformance(standard, unit)}</h2>
        <table><thead><tr><th>Athlete</th><th>Season best</th><th>Projected</th><th>Gap to standard</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table>`;
    })
    .join('');

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  ${PDF_BASE_CSS}
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { text-align: left; color: #6A6963; font-weight: 600; padding: 4px 6px; border-bottom: 1px solid #DDD9D0; }
  td { padding: 6px; border-bottom: 1px solid #EFECEA; }
  tr { break-inside: avoid; }
</style></head><body>
<h1>Qualifying standards — ${escapeHtml(meet.name)}</h1>
<div class="sub">${escapeHtml(meet.date)} · Generated ${new Date().toISOString().slice(0, 10)}</div>
${sections || '<p>No standards for this meet match your athletes’ events yet.</p>'}
</body></html>`;
}

export async function shareStandardsReportPdf(meet: Meet, athletes: Athlete[], weeklyLogs: Record<string, WeeklyLog[]>): Promise<void> {
  await sharePdfFromHtml(buildStandardsReportHtml(meet, athletes, weeklyLogs), `Standards-${meet.name}`);
}
