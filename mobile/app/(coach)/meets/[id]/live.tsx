import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '@/theme/ThemeProvider';
import { useProgrammeData } from '@/hooks/useProgrammeData';
import { repository } from '@/data/repository';
import type { Athlete, Meet, MeetEntry } from '@/data/types';
import {
  EVENT_GROUP_DIRECTION,
  attemptWording,
  eventUsesWind,
  formatAttemptsSummary,
  formatPerformance,
  inferEventGroup,
  performanceNoun,
  type EventGroup,
  type PerformanceUnit,
} from '@/lib/formatPerformance';
import { bestLegalAttempt, deriveMeetEntryResult } from '@/engine/meetEntry';
import { MEET_ATTEMPT_SLOTS, compareByBib, nextAttemptNumber, recordNextAttempt, recordedCount, undoLastAttempt } from '@/engine/meetDay';
import { PerformanceTextInput } from '@/components/PerformanceTextInput';
import { ScreenHeader } from '@/components/ScreenHeader';
import { Card } from '@/components/Card';
import { Button } from '@/components/Button';
import { LoadingState } from '@/components/LoadingState';
import { Sheet } from '@/components/Sheet';

function groupFor(entry: MeetEntry, athlete: Athlete | undefined): EventGroup {
  return inferEventGroup(entry.event) ?? athlete?.eventGroup ?? 'throws';
}

/**
 * Competition Day Mode — a fast, one-handed view for recording results at the track:
 * athletes grouped by event in bib order, tap one, key the next attempt (or tap the foul
 * button) and it saves immediately and advances. The per-athlete detail screen stays the
 * place for notes and corrections.
 */
export default function CompetitionDayScreen() {
  const { colors } = useAppTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: squad, loading: squadLoading, allAthletes } = useProgrammeData();

  const [meet, setMeet] = useState<Meet | null>(null);
  const [entries, setEntries] = useState<MeetEntry[]>([]);
  const [loading, setLoading] = useState(true);

  const [activeId, setActiveId] = useState<string | null>(null);
  const [mark, setMark] = useState<number | null>(null);
  const [wind, setWind] = useState('');
  const [place, setPlace] = useState('');
  const [bib, setBib] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!id) return;
    Promise.all([repository.getMeet(id), repository.getMeetEntries(id)])
      .then(([m, e]) => {
        setMeet(m);
        setEntries(e);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  const athletesById = useMemo(() => new Map(allAthletes.map((a) => [a.id, a])), [allAthletes]);

  const groups = useMemo(() => {
    const byEvent = new Map<string, MeetEntry[]>();
    for (const entry of entries) {
      const list = byEvent.get(entry.event) ?? [];
      list.push(entry);
      byEvent.set(entry.event, list);
    }
    return Array.from(byEvent.entries()).map(([event, list]) => ({
      event,
      entries: [...list].sort((a, b) =>
        compareByBib(
          { bibNumber: a.bibNumber, name: athletesById.get(a.athleteId)?.name ?? '' },
          { bibNumber: b.bibNumber, name: athletesById.get(b.athleteId)?.name ?? '' },
        ),
      ),
    }));
  }, [entries, athletesById]);

  const active = entries.find((e) => e.id === activeId) ?? null;
  const activeAthlete = active ? athletesById.get(active.athleteId) : undefined;
  const activeGroup = active ? groupFor(active, activeAthlete) : 'throws';
  const activeUnit: PerformanceUnit = activeGroup === 'sprints' ? 'seconds' : 'metres';
  const activeDirection = EVENT_GROUP_DIRECTION[activeGroup];
  const activeStandard = active ? (meet?.standards[active.event] ?? activeAthlete?.qualifyingStandard ?? null) : null;
  const wording = active ? attemptWording(activeGroup, active.event) : null;
  const showWind = active ? eventUsesWind(active.event) : false;
  const nextNumber = active ? nextAttemptNumber(active.attempts) : null;
  const activeBest = active ? bestLegalAttempt(active.attempts, activeDirection) : null;

  function openEntry(entry: MeetEntry) {
    setActiveId(entry.id);
    setMark(null);
    setWind('');
    setPlace(entry.place != null ? String(entry.place) : '');
    setBib(entry.bibNumber ?? '');
    setError(null);
  }

  /** Persists a new attempts list; local state only moves forward once the save succeeded, so a
   *  dropped connection at the track never leaves the screen showing a result that wasn't stored. */
  async function commit(nextAttempts: MeetEntry['attempts']) {
    if (!active) return;
    setBusy(true);
    setError(null);
    try {
      const { finalMark, qualified } = deriveMeetEntryResult(nextAttempts, activeDirection, activeStandard);
      await repository.updateMeetEntry(active.id, { attempts: nextAttempts, finalMark, qualified });
      setEntries((prev) => prev.map((e) => (e.id === active.id ? { ...e, attempts: nextAttempts, finalMark, qualified } : e)));
      setMark(null);
      setWind('');
    } catch {
      setError('Could not save — check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveMark() {
    if (!active) return;
    const next = recordNextAttempt(active.attempts, { mark, wind, foul: false });
    if (next) await commit(next);
  }

  async function handleFoul() {
    if (!active) return;
    const next = recordNextAttempt(active.attempts, { mark: null, wind, foul: true });
    if (next) await commit(next);
  }

  async function handleUndo() {
    if (!active) return;
    const next = undoLastAttempt(active.attempts);
    if (next) await commit(next);
  }

  async function handleSavePlace() {
    if (!active) return;
    const parsed = place.trim() === '' ? null : Number.parseInt(place, 10);
    if (parsed != null && (!Number.isFinite(parsed) || parsed < 1)) {
      setError('Place must be a number, 1 or higher.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await repository.updateMeetEntry(active.id, { place: parsed });
      setEntries((prev) => prev.map((e) => (e.id === active.id ? { ...e, place: parsed } : e)));
    } catch {
      setError('Could not save the place — try again.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveBib() {
    if (!active) return;
    const next = bib.trim() === '' ? null : bib.trim();
    if (next === active.bibNumber) return;
    setBusy(true);
    setError(null);
    try {
      await repository.updateMeetEntry(active.id, { bibNumber: next });
      setEntries((prev) => prev.map((e) => (e.id === active.id ? { ...e, bibNumber: next } : e)));
    } catch {
      setError('Could not save the bib number — try again.');
    } finally {
      setBusy(false);
    }
  }

  if (loading || squadLoading) return <LoadingState />;
  if (!meet) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        <ScreenHeader title="Competition day" onBack={() => router.back()} />
        <Text style={{ fontSize: 15, color: colors.textMuted, textAlign: 'center', marginTop: 40 }}>This meet couldn&apos;t be found.</Text>
      </View>
    );
  }

  const qualifiedCount = entries.filter((e) => e.qualified).length;

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader
        title={meet.name}
        subtitle={`Competition day · ${entries.length} entered · ${qualifiedCount} qualified`}
        onBack={() => router.back()}
      />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        {entries.length === 0 && (
          <Text style={{ fontSize: 15, color: colors.textMuted, textAlign: 'center', marginTop: 40, lineHeight: 22 }}>
            No athletes are entered in this meet yet. Add them from the meet screen first.
          </Text>
        )}

        {groups.map(({ event, entries: list }) => {
          const standard = meet.standards[event];
          const unit: PerformanceUnit = inferEventGroup(event) === 'sprints' ? 'seconds' : 'metres';
          return (
            <View key={event} style={{ marginBottom: 16 }}>
              <Text style={{ fontSize: 12, fontWeight: '600', color: colors.textMuted, marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.4 }}>
                {event}
                {standard != null ? ` · Standard ${formatPerformance(standard, unit)}` : ''}
              </Text>
              {list.map((entry) => {
                const athlete = athletesById.get(entry.athleteId);
                const group = groupFor(entry, athlete);
                const entryUnit: PerformanceUnit = group === 'sprints' ? 'seconds' : 'metres';
                const recorded = entry.attempts.filter((a) => a.foul || a.mark != null).sort((a, b) => a.attempt - b.attempt);
                const done = recordedCount(entry.attempts) >= MEET_ATTEMPT_SLOTS;
                return (
                  <Pressable
                    key={entry.id}
                    onPress={() => openEntry(entry)}
                    accessibilityRole="button"
                    accessibilityLabel={`Record result for ${athlete?.name ?? 'athlete'}`}
                    style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}
                  >
                    <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                      <View style={{ width: 40, alignItems: 'center' }}>
                        <Text style={{ fontSize: 16, fontWeight: '700', color: colors.text }}>{entry.bibNumber ?? '—'}</Text>
                        <Text style={{ fontSize: 10, color: colors.textFaint }}>BIB</Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 16, fontWeight: '500', color: colors.text }} numberOfLines={1}>
                          {athlete?.name ?? 'Unknown athlete'}
                        </Text>
                        <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 1 }} numberOfLines={1}>
                          {recorded.length > 0 ? formatAttemptsSummary(recorded, entryUnit, group) : entry.seedMark != null ? `Seed ${formatPerformance(entry.seedMark, entryUnit)}` : 'No result yet'}
                        </Text>
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={{ fontSize: 16, fontWeight: '700', color: entry.qualified ? colors.success : colors.text }}>
                          {entry.finalMark != null ? formatPerformance(entry.finalMark, entryUnit) : '—'}
                        </Text>
                        <Text style={{ fontSize: 11, color: colors.textFaint }}>
                          {done ? 'Complete' : `${recorded.length}/${MEET_ATTEMPT_SLOTS}`}
                          {entry.place != null ? ` · P${entry.place}` : ''}
                        </Text>
                      </View>
                      {entry.qualified && <Ionicons name="checkmark-circle" size={20} color={colors.success} />}
                    </Card>
                  </Pressable>
                );
              })}
            </View>
          );
        })}
      </ScrollView>

      <Sheet visible={active != null} onClose={() => setActiveId(null)} maxHeightPct="90%">
        {active && wording && (
          <ScrollView contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 20, fontWeight: '700', color: colors.text }}>{activeAthlete?.name ?? 'Athlete'}</Text>
                <Text style={{ fontSize: 13, color: colors.textMuted, marginTop: 2 }}>
                  {active.event}
                  {active.bibNumber ? ` · Bib ${active.bibNumber}` : ''}
                  {activeStandard != null ? ` · Standard ${formatPerformance(activeStandard, activeUnit)}` : ''}
                </Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={{ fontSize: 22, fontWeight: '700', color: active.qualified ? colors.success : colors.text }}>
                  {activeBest != null ? formatPerformance(activeBest, activeUnit) : '—'}
                </Text>
                <Text style={{ fontSize: 11, color: colors.textFaint }}>BEST</Text>
              </View>
            </View>

            {active.qualified && (
              <View style={{ backgroundColor: colors.successBg, borderRadius: 10, paddingVertical: 10, alignItems: 'center', marginTop: 12 }}>
                <Text style={{ fontSize: 15, fontWeight: '700', color: colors.success }}>✓ Qualified</Text>
              </View>
            )}

            {active.attempts.some((a) => a.foul || a.mark != null) && (
              <Text style={{ fontSize: 14, color: colors.textMuted, marginTop: 12 }}>
                {formatAttemptsSummary(
                  active.attempts.filter((a) => a.foul || a.mark != null).sort((a, b) => a.attempt - b.attempt),
                  activeUnit,
                  activeGroup,
                )}
              </Text>
            )}

            {nextNumber != null ? (
              <>
                <Text style={{ fontSize: 13, fontWeight: '600', color: colors.textMuted, marginTop: 16, marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.4 }}>
                  {wording.unitNoun} {nextNumber} of {MEET_ATTEMPT_SLOTS}
                </Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <PerformanceTextInput
                    value={mark}
                    unit={activeUnit}
                    onChangeValue={setMark}
                    placeholder={performanceNoun(activeUnit)}
                    placeholderTextColor={colors.textFaint}
                    // Re-key per attempt so the field resets cleanly after each save.
                    key={`${active.id}-${nextNumber}`}
                    autoFocus
                    accessibilityLabel={`${wording.unitNoun} ${nextNumber} ${performanceNoun(activeUnit)}`}
                    style={{
                      flex: 1.4,
                      borderWidth: 1,
                      borderColor: colors.border,
                      borderRadius: 12,
                      paddingHorizontal: 14,
                      paddingVertical: 12,
                      fontSize: 30,
                      fontWeight: '600',
                      color: colors.text,
                    }}
                  />
                  {showWind && (
                    <TextInput
                      key={`wind-${active.id}-${nextNumber}`}
                      value={wind}
                      onChangeText={setWind}
                      placeholder="wind"
                      placeholderTextColor={colors.textFaint}
                      keyboardType="numbers-and-punctuation"
                      accessibilityLabel={`${wording.unitNoun} ${nextNumber} wind in metres per second`}
                      style={{
                        flex: 1,
                        borderWidth: 1,
                        borderColor: colors.border,
                        borderRadius: 12,
                        paddingHorizontal: 14,
                        paddingVertical: 12,
                        fontSize: 22,
                        color: colors.text,
                      }}
                    />
                  )}
                </View>
                <Button label={`Save ${performanceNoun(activeUnit)}`} onPress={handleSaveMark} loading={busy} disabled={mark == null} />
                <Button label={wording.failLabel} variant="danger" onPress={handleFoul} loading={busy} />
              </>
            ) : (
              <Text style={{ fontSize: 15, color: colors.textMuted, marginTop: 16 }}>
                All {MEET_ATTEMPT_SLOTS} {wording.unitNoun.toLowerCase()}s recorded. Use Undo to correct the last one.
              </Text>
            )}

            {recordedCount(active.attempts) > 0 && <Button label="Undo last" variant="outline" onPress={handleUndo} disabled={busy} />}

            <View style={{ flexDirection: 'row', gap: 16, marginTop: 16 }}>
              <View>
                <Text style={{ fontSize: 13, fontWeight: '600', color: colors.textMuted, marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.4 }}>Bib</Text>
                <TextInput
                  value={bib}
                  onChangeText={setBib}
                  onEndEditing={handleSaveBib}
                  placeholder="e.g. 12"
                  placeholderTextColor={colors.textFaint}
                  autoCapitalize="characters"
                  accessibilityLabel="Bib number"
                  style={{
                  width: 100,
                  borderWidth: 1,
                  borderColor: colors.border,
                  borderRadius: 12,
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  fontSize: 20,
                  color: colors.text,
                }}
                />
              </View>
              <View>
                <Text style={{ fontSize: 13, fontWeight: '600', color: colors.textMuted, marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.4 }}>Place</Text>
                <TextInput
                  value={place}
                  onChangeText={setPlace}
                  onEndEditing={handleSavePlace}
                  placeholder="e.g. 3"
                  placeholderTextColor={colors.textFaint}
                  keyboardType="number-pad"
                  accessibilityLabel="Finishing place"
                  style={{
                  width: 100,
                  borderWidth: 1,
                  borderColor: colors.border,
                  borderRadius: 12,
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  fontSize: 20,
                  color: colors.text,
                }}
                />
              </View>
            </View>
            <Text style={{ fontSize: 12, color: colors.textFaint, marginTop: 6 }}>Bib and place save when you leave the field.</Text>

            {error && <Text style={{ color: colors.danger, fontSize: 13, marginTop: 10 }}>{error}</Text>}
            <Button label="Done" variant="outline" onPress={() => setActiveId(null)} />
          </ScrollView>
        )}
      </Sheet>
    </View>
  );
}
