import { Share } from 'react-native';
import { DAY_LABELS, type BlockExercise, type EventGroup, type LiftMaxes, type Workout, type WorkoutBlock } from '@/data/types';
import { blockTypeDef, inferLiftForExercise } from '@/data/workoutBlocks';
import { roundToIncrement } from '@/engine/workoutWeight';
import { lbsToPrescribedDisplay, type WeightUnit } from '@/lib/weightUnits';
import { escapeHtml, PDF_BASE_CSS, sharePdfFromHtml } from '@/lib/sharePdf';

function describeForExport(ex: BlockExercise, blockType: WorkoutBlock['type'], roundingIncrement: number, maxes: LiftMaxes | null, unit: WeightUnit): string {
  const isDuration = blockType === 'warm_up' || blockType === 'cool_down';
  const parts: string[] = [];

  if (blockType === 'olympic_lifts' || blockType === 'weightlifting' || blockType === 'strength') {
    if (ex.sets != null) parts.push(`${ex.sets} sets`);
    if (ex.repsPattern) parts.push(ex.repsPattern);
    let weight = ex.weightLbs;
    if (weight == null && ex.pctOfMax != null && maxes) {
      const lift = inferLiftForExercise(ex.name);
      if (lift) weight = roundToIncrement(ex.pctOfMax * maxes[lift], roundingIncrement);
    }
    if (weight != null) parts.push(`@ ${lbsToPrescribedDisplay(weight, unit)} ${unit}`);
    else if (ex.pctOfMax != null) parts.push(`@ ${Math.round(ex.pctOfMax * 100)}%`);
    if (ex.restSeconds != null) parts.push(`${ex.restSeconds}s rest`);
  } else if (blockType === 'speed_work' || blockType === 'speed_endurance' || blockType === 'tempo' || blockType === 'conditioning') {
    const reps = ex.repsPattern ? `${ex.repsPattern} ×` : null;
    const dist = ex.distanceMetres != null ? `${ex.distanceMetres}m` : null;
    if (reps || dist) parts.push([reps, dist].filter(Boolean).join(' '));
    if (ex.intensityPct != null) parts.push(`@ ${Math.round(ex.intensityPct * 100)}%`);
    if (ex.restSeconds != null) parts.push(`${ex.restSeconds}s rest`);
  } else if (blockType === 'core_glutes') {
    if (ex.sets != null) parts.push(ex.timeSeconds != null ? `${ex.sets} × ${ex.timeSeconds}s` : `${ex.sets} × ${ex.repsPattern ?? ''}`.trim());
  } else if (blockType === 'plyometrics') {
    const reps = ex.repsPattern ? `${ex.sets != null ? `${ex.sets} × ` : ''}${ex.repsPattern}` : null;
    if (reps) parts.push(reps);
    if (ex.distanceMetres != null) parts.push(`${ex.distanceMetres}m`);
    if (ex.restSeconds != null) parts.push(`${ex.restSeconds}s rest`);
  } else if (isDuration) {
    if (ex.timeSeconds != null) parts.push(`${Math.round(ex.timeSeconds / 60)} min`);
  } else if (blockType === 'jump_reps') {
    if (ex.repsPattern) parts.push(`${ex.repsPattern} reps`);
  } else if (blockType === 'technical_drills') {
    if (ex.sets != null && ex.repsPattern) parts.push(`${ex.sets} × ${ex.repsPattern}`);
    if (ex.distanceMetres != null) parts.push(`${ex.distanceMetres}m`);
  } else {
    if (ex.sets != null) parts.push(`${ex.sets} ×`);
    if (ex.repsPattern) parts.push(ex.repsPattern);
  }

  const line = parts.filter(Boolean).join(' · ');
  const cue = ex.coachingCue ? ` (${ex.coachingCue})` : '';
  return `${ex.name}${line ? ` — ${line}` : ''}${cue}`;
}

export interface WorkoutSection {
  /** Day heading ("Mon"…), or null for general blocks that apply every day. */
  heading: string | null;
  blocks: { label: string; lines: string[] }[];
}

/** Shared by the text share and the PDF so the two never drift apart. */
function buildSections(workout: Workout, group: EventGroup, maxes: LiftMaxes | null, unit: WeightUnit): WorkoutSection[] {
  const sections: WorkoutSection[] = [];
  // General (day: null) blocks apply to every day, so they're listed first, unlabeled — then
  // each day that has blocks gets its own heading, in Mon–Sun order.
  const byDay = [null, 1, 2, 3, 4, 5, 6, 7] as const;
  for (const day of byDay) {
    const blocksForDay = workout.blocks.filter((b) => (b.day ?? null) === day).sort((a, b) => a.order - b.order);
    const blocks = blocksForDay
      .filter((b) => b.exercises.length > 0)
      .map((block) => ({
        label: block.label || blockTypeDef(block.type, group)?.label || block.type,
        lines: block.exercises.map((ex) => describeForExport(ex, block.type, workout.roundingIncrement, maxes, unit)),
      }));
    if (blocks.length === 0) continue;
    sections.push({ heading: day != null ? DAY_LABELS[day - 1] : null, blocks });
  }
  return sections;
}

/** Formats a week's plan as plain text and opens the native share sheet (email, messages, save to files, etc). */
export async function shareWorkout(title: string, workout: Workout, group: EventGroup, maxes: LiftMaxes | null, unit: WeightUnit = 'lbs'): Promise<void> {
  const lines = [title, `Week ${workout.weekNumber} · ${Math.round(workout.intensityPct * 100)}% intensity`, ''];
  for (const section of buildSections(workout, group, maxes, unit)) {
    if (section.heading) lines.push(section.heading, '');
    for (const block of section.blocks) {
      lines.push(`${block.label}:`);
      for (const line of block.lines) lines.push(`  ${line}`);
      lines.push('');
    }
  }

  try {
    await Share.share({ message: lines.join('\n').trim(), title });
  } catch {
    // user cancelled or share sheet failed — nothing to recover
  }
}

export function buildWorkoutHtml(title: string, workout: Workout, group: EventGroup, maxes: LiftMaxes | null, unit: WeightUnit): string {
  const body = buildSections(workout, group, maxes, unit)
    .map((section) => {
      const blocks = section.blocks
        .map(
          (b) =>
            `<div class="block"><h3>${escapeHtml(b.label)}</h3><ul>${b.lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul></div>`,
        )
        .join('');
      return `<section>${section.heading ? `<h2>${escapeHtml(section.heading)}</h2>` : ''}${blocks}</section>`;
    })
    .join('');

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  ${PDF_BASE_CSS}
  h3 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.5px; color: #6A6963; margin: 10px 0 4px; }
  .block { break-inside: avoid; }
  ul { margin: 0; padding-left: 18px; } li { font-size: 14px; line-height: 1.5; }
</style></head><body>
<h1>${escapeHtml(title)}</h1>
<div class="sub">Week ${workout.weekNumber} · ${Math.round(workout.intensityPct * 100)}% intensity</div>
${body}
</body></html>`;
}

/** Renders the week's plan to a PDF and opens the share sheet (print, AirDrop, save to Files). */
export async function shareWorkoutPdf(title: string, workout: Workout, group: EventGroup, maxes: LiftMaxes | null, unit: WeightUnit = 'lbs'): Promise<void> {
  await sharePdfFromHtml(buildWorkoutHtml(title, workout, group, maxes, unit), title);
}
