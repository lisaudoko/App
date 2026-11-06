// Fires on weekly_logs insert (via DB trigger, see
// supabase/migrations/20260101000001_notification_wiring.sql) and on a
// weekly pg_cron sweep. Runs as the service role — bypasses RLS by design,
// since this is invoked by Postgres/cron, not a signed-in user.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { Expo } from 'npm:expo-server-sdk@3';
import { corsHeaders } from '../_shared/cors.ts';
import { projectToWeek, computeGap, isBetter, formatPerformance, type Direction } from '../_shared/projections.ts';
import { detectOverreach, isFirstTimeAtStandard } from '../_shared/patterns.ts';

const HIGH_RPE_THRESHOLD = 8;
const STRENGTH_INCREASE_THRESHOLD = 0.1; // 10%
const FLAT_PERFORMANCE_WEEKS = 3;
const FLAT_PERFORMANCE_RANGE = 0.3; // metres, or seconds for sprints
const QUALIFYING_HORIZON_WEEKS = 4;
// Pattern alerts (anomaly, qualifying risk) are re-evaluated on every log and every weekly sweep,
// so while the condition holds they'd re-notify the coach each time. Suppress repeats inside this window.
const REPEAT_ALERT_WINDOW_DAYS = 6;

const EVENT_GROUP_DIRECTION: Record<string, Direction> = {
  throws: 'higher_better',
  jumps: 'higher_better',
  sprints: 'lower_better',
};

function directionFor(eventGroup: string | null): Direction {
  return EVENT_GROUP_DIRECTION[eventGroup ?? 'throws'] ?? 'higher_better';
}

const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
// EXPO_ACCESS_TOKEN is optional but raises Expo's push rate limits and improves
// receipt/error reporting — set it as a Supabase Edge Function secret in production.
const expo = new Expo({ accessToken: Deno.env.get('EXPO_ACCESS_TOKEN') });

type NotificationType = 'pb' | 'missing_log' | 'high_rpe' | 'anomaly' | 'qualifying_risk' | 'meet_pb' | 'meet_qualified' | 'meet_added';

interface WeeklyLogRow {
  id: string;
  athlete_id: string;
  programme_id: string;
  week_number: number;
  best_performance: number | null;
  rpe: number | null;
}

interface MeetEntryRow {
  id: string;
  meet_id: string;
  athlete_id: string;
  programme_id: string;
  event: string;
  final_mark: number | null;
  qualified: boolean;
}

interface MeetEntryCreatedRow {
  id: string;
  meet_id: string;
  athlete_id: string;
  programme_id: string;
}

async function pushToUser(userId: string, title: string, body: string, data: Record<string, unknown>) {
  const { data: profile } = await supabase.from('profiles').select('expo_push_token').eq('id', userId).single();
  const token = profile?.expo_push_token;
  if (!token || !Expo.isExpoPushToken(token)) return;
  try {
    await expo.sendPushNotificationsAsync([{ to: token, sound: 'default', title, body, data }]);
  } catch (err) {
    console.error('Push send failed', userId, err);
  }
}

async function log(
  athleteId: string,
  programmeId: string,
  type: NotificationType,
  message: string,
  notifyAthlete: boolean,
  notifyCoach: boolean,
  athleteTitle: string,
  coachTitle: string,
  // athleteId always rides along so the app can deep-link straight to that athlete's detail
  // screen (the original behavior) — extraData adds more without disturbing existing callers.
  extraData: Record<string, unknown> = {},
  // 'message' skips when the identical alert was already sent in the window; 'type' skips on any alert of
  // that type for the athlete (for alerts whose text carries changing numbers, like a projection).
  dedupe?: 'message' | 'type',
) {
  if (dedupe) {
    const since = new Date(Date.now() - REPEAT_ALERT_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
    let query = supabase
      .from('notifications_log')
      .select('id')
      .eq('athlete_id', athleteId)
      .eq('type', type)
      .gte('sent_at', since)
      .limit(1);
    if (dedupe === 'message') query = query.eq('message', message);
    const { data: recent } = await query;
    if (recent && recent.length > 0) return;
  }

  const { error } = await supabase
    .from('notifications_log')
    .insert({ athlete_id: athleteId, programme_id: programmeId, type, message });
  if (error) console.error('notifications_log insert failed', error);

  if (notifyAthlete) await pushToUser(athleteId, athleteTitle, message, { athleteId, ...extraData });
  if (notifyCoach) {
    const { data: coaches } = await supabase
      .from('profiles')
      .select('id')
      .eq('programme_id', programmeId)
      .eq('role', 'coach');
    for (const coach of coaches ?? []) {
      await pushToUser(coach.id, coachTitle, message, { athleteId, ...extraData });
    }
  }
}

/** Fires on every new meet_entries row (see 20260101000019_meet_added_notifications.sql) —
 *  distinct from checkMeetEntryEvent below, which only fires once a mark/qualified value
 *  exists. This is purely "you've been entered," athlete-only (no coach copy, matching the
 *  independent notify-flags pattern used elsewhere in this file). */
async function notifyMeetEntryCreated(record: MeetEntryCreatedRow) {
  const [{ data: athlete }, { data: meet }] = await Promise.all([
    supabase.from('profiles').select('full_name').eq('id', record.athlete_id).single(),
    supabase.from('meets').select('name, date').eq('id', record.meet_id).maybeSingle(),
  ]);
  const meetName = meet?.name ?? 'a meet';
  const message = `${athlete?.full_name ?? 'You'} ${meet?.date ? `were entered in ${meetName} on ${meet.date}` : `were entered in ${meetName}`} — add it to your calendar?`;
  await log(record.athlete_id, record.programme_id, 'meet_added', message, true, false, 'Added to a meet', '', {
    meetId: record.meet_id,
    kind: 'meet_added',
  });
}

async function checkMeetEntryEvent(record: MeetEntryRow, oldRecord: MeetEntryRow | null, athleteName: string, eventGroup: string | null) {
  const direction = directionFor(eventGroup);
  const unit = eventGroup === 'sprints' ? 'seconds' : 'metres';

  // Qualified just flipped true — notify both athlete and coach.
  if (record.qualified && !oldRecord?.qualified) {
    const message = `${athleteName} qualified ✓ — ${record.event}${record.final_mark != null ? ` (${formatPerformance(record.final_mark, unit)})` : ''}`;
    await log(record.athlete_id, record.programme_id, 'meet_qualified', message, true, true, 'Qualified! ✓', `Qualified — ${athleteName}`);
  }

  // final_mark changed — check if it beats every prior mark (training + other meets).
  if (record.final_mark == null || record.final_mark === oldRecord?.final_mark) return;

  const [{ data: priorLogs }, { data: priorEntries }] = await Promise.all([
    supabase.from('weekly_logs').select('best_performance').eq('athlete_id', record.athlete_id).not('best_performance', 'is', null),
    supabase
      .from('meet_entries')
      .select('final_mark')
      .eq('athlete_id', record.athlete_id)
      .neq('id', record.id)
      .not('final_mark', 'is', null),
  ]);
  const priorMarks = [
    ...((priorLogs ?? []).map((l) => l.best_performance as number)),
    ...((priorEntries ?? []).map((e) => e.final_mark as number)),
  ];
  if (priorMarks.length === 0) return;

  let priorBest: number | null = null;
  for (const v of priorMarks) {
    if (priorBest == null || isBetter(v, priorBest, direction)) priorBest = v;
  }
  if (priorBest != null && isBetter(record.final_mark, priorBest, direction)) {
    const { data: meet } = await supabase.from('meets').select('name').eq('id', record.meet_id).maybeSingle();
    const message = `${athleteName} PB — ${formatPerformance(record.final_mark, unit)} at ${meet?.name ?? 'a meet'}`;
    await log(record.athlete_id, record.programme_id, 'meet_pb', message, false, true, '', `New meet PB — ${athleteName}`);
  }
}

async function checkNewPB(row: WeeklyLogRow, athleteName: string, eventGroup: string | null) {
  if (row.best_performance == null) return;
  const direction = directionFor(eventGroup);
  const unit = eventGroup === 'sprints' ? 'seconds' : 'metres';

  const { data: priorLogs } = await supabase
    .from('weekly_logs')
    .select('best_performance')
    .eq('athlete_id', row.athlete_id)
    .lt('week_number', row.week_number)
    .not('best_performance', 'is', null);
  if (!priorLogs || priorLogs.length === 0) return;

  let priorBest: number | null = null;
  for (const l of priorLogs) {
    const v = l.best_performance as number;
    if (priorBest == null || isBetter(v, priorBest, direction)) priorBest = v;
  }
  if (priorBest != null && isBetter(row.best_performance, priorBest, direction)) {
    const message = `New PB — ${athleteName}: ${formatPerformance(row.best_performance, unit)} (was ${formatPerformance(priorBest, unit)})`;
    await log(row.athlete_id, row.programme_id, 'pb', message, true, true, 'New PB! 🎉', `New PB — ${athleteName}`);
  }
}

async function checkHighRpe(row: WeeklyLogRow, athleteName: string) {
  if (row.rpe == null || row.rpe <= HIGH_RPE_THRESHOLD) return;
  const message = `${athleteName} logged RPE ${row.rpe} in week ${row.week_number}`;
  await log(row.athlete_id, row.programme_id, 'high_rpe', message, false, true, '', `High RPE — ${athleteName}`);
}

async function checkAnomaly(athleteId: string, programmeId: string, athleteName: string) {
  const { data: strengthLogs } = await supabase
    .from('strength_logs')
    .select('logged_at, squat_1rm, bench_1rm, clean_1rm, deadlift_1rm')
    .eq('athlete_id', athleteId)
    .order('logged_at', { ascending: true });
  if (!strengthLogs || strengthLogs.length < 2) return;

  const first = strengthLogs[0];
  const last = strengthLogs[strengthLogs.length - 1];
  const lifts: (keyof typeof first)[] = ['squat_1rm', 'bench_1rm', 'clean_1rm', 'deadlift_1rm'];
  const strengthUp = lifts.some((lift) => {
    const a = first[lift] as number | null;
    const b = last[lift] as number | null;
    return a != null && b != null && a > 0 && (b - a) / a > STRENGTH_INCREASE_THRESHOLD;
  });
  if (!strengthUp) return;

  const { data: recentLogs } = await supabase
    .from('weekly_logs')
    .select('best_performance')
    .eq('athlete_id', athleteId)
    .not('best_performance', 'is', null)
    .order('week_number', { ascending: false })
    .limit(FLAT_PERFORMANCE_WEEKS);
  if (!recentLogs || recentLogs.length < FLAT_PERFORMANCE_WEEKS) return;

  // Flatness (small spread) is direction-agnostic, so this check applies the
  // same way whether the metric trends up (throws/jumps) or down (sprints).
  const marks = recentLogs.map((l) => l.best_performance as number);
  const range = Math.max(...marks) - Math.min(...marks);
  if (range > FLAT_PERFORMANCE_RANGE) return;

  const message = `${athleteName}: strength up >10% but performance flat for ${FLAT_PERFORMANCE_WEEKS}+ weeks — possible technique regression`;
  await log(athleteId, programmeId, 'anomaly', message, false, true, '', `Anomaly — ${athleteName}`, {}, 'message');
}

/** Performance dropping while RPE climbs over the last 3 logs — possible overreaching. Reuses the
 *  'anomaly' type (and its constant message makes the repeat-suppression exact). */
async function checkOverreach(athleteId: string, programmeId: string, athleteName: string, eventGroup: string | null) {
  const { data: logs } = await supabase
    .from('weekly_logs')
    .select('week_number, best_performance, rpe')
    .eq('athlete_id', athleteId)
    .not('best_performance', 'is', null)
    .not('rpe', 'is', null)
    .order('week_number', { ascending: false })
    .limit(6);
  if (!logs || !detectOverreach(logs, directionFor(eventGroup))) return;

  const message = `${athleteName}: performance is dropping while RPE is rising over the last 3 logs — possible overreaching, consider pulling back volume`;
  await log(athleteId, programmeId, 'anomaly', message, false, true, '', `Overreach risk — ${athleteName}`, {}, 'message');
}

/** First time a training log reaches the qualifying standard. meet_qualified is the existing
 *  "Qualified" success type, so this needs no schema change. */
async function checkStandardReached(row: WeeklyLogRow, athleteName: string, qualifyingStandard: number | null, eventGroup: string | null) {
  if (row.best_performance == null || qualifyingStandard == null) return;
  const direction = directionFor(eventGroup);
  const unit = eventGroup === 'sprints' ? 'seconds' : 'metres';

  const { data: priorLogs } = await supabase
    .from('weekly_logs')
    .select('best_performance')
    .eq('athlete_id', row.athlete_id)
    .lt('week_number', row.week_number)
    .not('best_performance', 'is', null);
  const priorMarks = (priorLogs ?? []).map((l) => l.best_performance as number);

  if (isFirstTimeAtStandard(row.best_performance, priorMarks, qualifyingStandard, direction)) {
    const message = `${athleteName} reached the qualifying standard in training ✓ — ${formatPerformance(row.best_performance, unit)} (standard ${formatPerformance(qualifyingStandard, unit)})`;
    await log(row.athlete_id, row.programme_id, 'meet_qualified', message, true, true, 'Standard reached! ✓', `Standard reached — ${athleteName}`);
  }
}

async function checkQualifyingRisk(
  athleteId: string,
  programmeId: string,
  athleteName: string,
  qualifyingStandard: number | null,
  eventGroup: string | null,
) {
  if (qualifyingStandard == null) return;
  const direction = directionFor(eventGroup);
  const unit = eventGroup === 'sprints' ? 'seconds' : 'metres';

  const { data: logs } = await supabase
    .from('weekly_logs')
    .select('week_number, performance:best_performance')
    .eq('athlete_id', athleteId)
    .order('week_number', { ascending: true });
  if (!logs || logs.length === 0) return;

  const lastWeek = logs[logs.length - 1].week_number;
  const projection = projectToWeek(logs, lastWeek + QUALIFYING_HORIZON_WEEKS, direction);
  if (!projection) return;

  const gap = computeGap(projection.projected, qualifyingStandard, direction);
  if (gap > 0) {
    const message = `${athleteName}: projected ${formatPerformance(projection.projected, unit)} vs standard ${formatPerformance(qualifyingStandard, unit)} — qualifying at risk`;
    await log(athleteId, programmeId, 'qualifying_risk', message, false, true, '', `Qualifying risk — ${athleteName}`, {}, 'type');
  }
}

async function checkMissingLogsForProgramme(programmeId: string) {
  const { data: athletes } = await supabase
    .from('profiles')
    .select('id, full_name')
    .eq('programme_id', programmeId)
    .eq('role', 'athlete')
    .neq('status', 'inactive'); // archived athletes aren't chased
  if (!athletes || athletes.length === 0) return;

  // An athlete's week_number is just how many logs they've made, so it can't be compared across
  // athletes (a late joiner or anyone who skipped a week would always look "behind"). Use the log's
  // date instead: has this athlete logged anything in the past 7 days?
  const sinceDate = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const { data: recentLogs } = await supabase
    .from('weekly_logs')
    .select('athlete_id')
    .eq('programme_id', programmeId)
    .gte('week_start', sinceDate);

  const loggedRecently = new Set((recentLogs ?? []).map((l) => l.athlete_id));

  for (const athlete of athletes) {
    if (loggedRecently.has(athlete.id)) continue;
    const message = `${athlete.full_name} hasn't logged in the past week`;
    await log(
      athlete.id,
      programmeId,
      'missing_log',
      message,
      true,
      true,
      "Don't forget to log this week",
      `Missing log — ${athlete.full_name}`,
    );
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({}));

    if (body.trigger === 'insert' && body.record) {
      const row = body.record as WeeklyLogRow;
      const { data: athlete } = await supabase
        .from('profiles')
        .select('full_name, qualifying_standard, event_group, status')
        .eq('id', row.athlete_id)
        .single();
      if (athlete?.status === 'inactive') {
        return new Response(JSON.stringify({ ok: true, mode: 'insert', skipped: 'archived' }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const athleteName = athlete?.full_name ?? 'Athlete';

      await checkNewPB(row, athleteName, athlete?.event_group ?? null);
      await checkStandardReached(row, athleteName, athlete?.qualifying_standard ?? null, athlete?.event_group ?? null);
      await checkHighRpe(row, athleteName);
      await checkAnomaly(row.athlete_id, row.programme_id, athleteName);
      await checkOverreach(row.athlete_id, row.programme_id, athleteName, athlete?.event_group ?? null);
      await checkQualifyingRisk(
        row.athlete_id,
        row.programme_id,
        athleteName,
        athlete?.qualifying_standard ?? null,
        athlete?.event_group ?? null,
      );

      return new Response(JSON.stringify({ ok: true, mode: 'insert' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (body.trigger === 'meet_entry' && body.record) {
      const record = body.record as MeetEntryRow;
      const oldRecord = (body.old_record ?? null) as MeetEntryRow | null;
      const { data: athlete } = await supabase.from('profiles').select('full_name, event_group').eq('id', record.athlete_id).single();
      await checkMeetEntryEvent(record, oldRecord, athlete?.full_name ?? 'Athlete', athlete?.event_group ?? null);

      return new Response(JSON.stringify({ ok: true, mode: 'meet_entry' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (body.trigger === 'meet_entry_created' && body.record) {
      await notifyMeetEntryCreated(body.record as MeetEntryCreatedRow);

      return new Response(JSON.stringify({ ok: true, mode: 'meet_entry_created' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Weekly cron sweep: missing logs + qualifying risk + anomalies, per programme.
    const { data: programmes } = await supabase.from('programmes').select('id');
    for (const programme of programmes ?? []) {
      await checkMissingLogsForProgramme(programme.id);

      const { data: athletes } = await supabase
        .from('profiles')
        .select('id, full_name, qualifying_standard, event_group')
        .eq('programme_id', programme.id)
        .eq('role', 'athlete')
        .neq('status', 'inactive');
      for (const athlete of athletes ?? []) {
        await checkAnomaly(athlete.id, programme.id, athlete.full_name);
        await checkOverreach(athlete.id, programme.id, athlete.full_name, athlete.event_group);
        await checkQualifyingRisk(athlete.id, programme.id, athlete.full_name, athlete.qualifying_standard, athlete.event_group);
      }
    }

    return new Response(JSON.stringify({ ok: true, mode: 'cron' }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error(err);
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Unknown error' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
