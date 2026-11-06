import React, { useCallback, useState } from 'react';
import { Pressable, Share, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useFocusEffect } from 'expo-router/react-navigation';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '@/theme/ThemeProvider';
import { repository } from '@/data/repository';
import { ATHLETE_STATUS_LABEL, type Athlete } from '@/data/types';
import { Screen } from '@/components/Screen';
import { ScreenHeader } from '@/components/ScreenHeader';
import { Card } from '@/components/Card';
import { Button } from '@/components/Button';
import { LoadingState } from '@/components/LoadingState';

export default function ManageSquadScreen() {
  const { colors } = useAppTheme();
  const [athletes, setAthletes] = useState<Athlete[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [resetResult, setResetResult] = useState<{ name: string; email: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmResetId, setConfirmResetId] = useState<string | null>(null);
  const [archivingId, setArchivingId] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    repository
      .getFullContext()
      .then((ctx) => setAthletes(ctx.athletes))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  async function handleRemove(athleteId: string) {
    if (confirmId !== athleteId) {
      setConfirmId(athleteId);
      setError(null);
      setTimeout(() => setConfirmId((cur) => (cur === athleteId ? null : cur)), 3000);
      return;
    }
    setRemovingId(athleteId);
    setError(null);
    try {
      await repository.removeAthlete(athleteId);
      setAthletes((prev) => prev.filter((a) => a.id !== athleteId));
      setConfirmId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove that athlete');
    } finally {
      setRemovingId(null);
    }
  }

  async function handleResetPassword(athlete: Athlete) {
    // Resetting locks out the athlete's current password, so require a second tap.
    if (confirmResetId !== athlete.id) {
      setConfirmResetId(athlete.id);
      setError(null);
      setTimeout(() => setConfirmResetId((cur) => (cur === athlete.id ? null : cur)), 3000);
      return;
    }
    setConfirmResetId(null);
    setResettingId(athlete.id);
    setError(null);
    try {
      const { email, password } = await repository.resetAthletePassword(athlete.id);
      setResetResult({ name: athlete.name, email, password });
      setCopied(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset that password');
    } finally {
      setResettingId(null);
    }
  }

  /** Archive = status 'inactive': the athlete and all their data are kept, but they drop out of the
   *  active squad, alerts, reminders and the plan's athlete count. Fully reversible, so no confirm step. */
  async function handleSetArchived(athlete: Athlete, archived: boolean) {
    const status = archived ? 'inactive' : 'active';
    setArchivingId(athlete.id);
    setError(null);
    try {
      await repository.updateProfile(athlete.id, { status });
      setAthletes((prev) => prev.map((a) => (a.id === athlete.id ? { ...a, status } : a)));
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not ${archived ? 'archive' : 'restore'} that athlete`);
    } finally {
      setArchivingId(null);
    }
  }

  const activeAthletes = athletes.filter((a) => a.status !== 'inactive');
  const archivedAthletes = athletes.filter((a) => a.status === 'inactive');

  function resetMessage(r: { email: string; password: string }) {
    return `Your TRU Performance password has been reset.

Email: ${r.email}
Temporary password: ${r.password}

Sign in with these, then choose a new password.`;
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title="Manage squad" subtitle={`${activeAthletes.length} athlete${activeAthletes.length === 1 ? '' : 's'}${archivedAthletes.length > 0 ? ` · ${archivedAthletes.length} archived` : ''}`} onBack={() => router.back()} />
      {loading ? (
        <LoadingState />
      ) : (
        <Screen onRefresh={async () => load()}>
          {error && <Text style={{ color: colors.danger, fontSize: 13, marginBottom: 8 }}>{error}</Text>}
          {resetResult && (
            <Card>
              <Text style={{ fontSize: 16, fontWeight: '600', color: colors.text }}>Password reset for {resetResult.name}</Text>
              <Text style={{ fontSize: 14, color: colors.textMuted, marginTop: 4, lineHeight: 20 }}>
                Send them this temporary password. It won&apos;t be shown again, and they&apos;ll be asked to choose their own when they sign in.
              </Text>
              <Text selectable style={{ fontSize: 18, fontWeight: '600', color: colors.text, marginTop: 8 }}>{resetResult.password}</Text>
              <Button label="Share with athlete" onPress={() => Share.share({ message: resetMessage(resetResult) }).catch(() => {})} />
              <Button
                label={copied ? 'Copied!' : 'Copy login details'}
                variant="outline"
                onPress={async () => {
                  await Clipboard.setStringAsync(resetMessage(resetResult));
                  setCopied(true);
                }}
              />
              <Button label="Done" variant="outline" onPress={() => setResetResult(null)} />
            </Card>
          )}
          {athletes.length === 0 && (
            <Text style={{ fontSize: 15, color: colors.textMuted, textAlign: 'center', marginTop: 40 }}>No athletes yet.</Text>
          )}
          {activeAthletes.map((athlete) => renderRow(athlete, false))}
          {archivedAthletes.length > 0 && (
            <>
              <Text style={{ fontSize: 13, fontWeight: '600', color: colors.textMuted, marginBottom: 8, marginTop: 16, textTransform: 'uppercase', letterSpacing: 0.4 }}>
                Archived ({archivedAthletes.length})
              </Text>
              <Text style={{ fontSize: 13, color: colors.textMuted, marginBottom: 8, lineHeight: 18 }}>
                Kept with all their results, but hidden from your squad and not counted toward your plan&apos;s athlete limit.
              </Text>
              {archivedAthletes.map((athlete) => renderRow(athlete, true))}
            </>
          )}
        </Screen>
      )}
    </View>
  );

  function renderRow(athlete: Athlete, archived: boolean) {
    const confirming = confirmId === athlete.id;
    return (
              <Card key={athlete.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 16, fontWeight: '500', color: colors.text }}>{athlete.name}</Text>
                  <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 1 }}>
                    {athlete.event || 'No event set'} · {ATHLETE_STATUS_LABEL[athlete.status]}
                  </Text>
                </View>
                {!archived && (
                <Pressable
                  onPress={() => handleResetPassword(athlete)}
                  disabled={resettingId === athlete.id}
                  accessibilityRole="button"
                  accessibilityLabel={confirmResetId === athlete.id ? `Confirm reset password for ${athlete.name}` : `Reset password for ${athlete.name}`}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: 8,
                    backgroundColor: confirmResetId === athlete.id ? colors.accent : 'transparent',
                    opacity: resettingId === athlete.id ? 0.5 : 1,
                  }}
                >
                  <Ionicons name="key-outline" size={16} color={confirmResetId === athlete.id ? colors.accentText : colors.textMuted} />
                  {confirmResetId === athlete.id && (
                    <Text style={{ fontSize: 13, fontWeight: '600', color: colors.accentText }}>Reset?</Text>
                  )}
                </Pressable>
                )}
                <Pressable
                  onPress={() => handleSetArchived(athlete, !archived)}
                  disabled={archivingId === athlete.id}
                  accessibilityRole="button"
                  accessibilityLabel={archived ? `Restore ${athlete.name} to the squad` : `Archive ${athlete.name}`}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: 8,
                    borderWidth: archived ? 1 : 0,
                    borderColor: colors.accent,
                    opacity: archivingId === athlete.id ? 0.5 : 1,
                  }}
                >
                  <Ionicons name={archived ? 'arrow-undo-outline' : 'archive-outline'} size={16} color={archived ? colors.accent : colors.textMuted} />
                  {archived && <Text style={{ fontSize: 13, fontWeight: '600', color: colors.accent }}>Restore</Text>}
                </Pressable>
                <Pressable
                  onPress={() => handleRemove(athlete.id)}
                  disabled={removingId === athlete.id}
                  accessibilityRole="button"
                  accessibilityLabel={confirming ? `Confirm remove ${athlete.name}` : `Remove ${athlete.name}`}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: 8,
                    backgroundColor: confirming ? colors.danger : 'transparent',
                    borderWidth: confirming ? 0 : 1,
                    borderColor: colors.danger,
                    opacity: removingId === athlete.id ? 0.5 : 1,
                  }}
                >
                  <Ionicons name="trash-outline" size={14} color={confirming ? colors.accentText : colors.danger} />
                  <Text style={{ fontSize: 13, fontWeight: '600', color: confirming ? colors.accentText : colors.danger }}>
                    {confirming ? 'Confirm' : 'Remove'}
                  </Text>
                </Pressable>
              </Card>
    );
  }
}
