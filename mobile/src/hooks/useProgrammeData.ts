import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { repository } from '@/data/repository';
import { supabase } from '@/lib/supabase';
import type { Athlete, Meet, AppNotification, StrengthTest, WeeklyLog } from '@/data/types';

export interface ProgrammeData {
  /** Active squad only — archived (status 'inactive') athletes are in archivedAthletes. */
  athletes: Athlete[];
  archivedAthletes: Athlete[];
  weeklyLogs: Record<string, WeeklyLog[]>;
  strengthTests: Record<string, StrengthTest[]>;
  meets: Meet[];
  notifications: AppNotification[];
}

const EMPTY: ProgrammeData = { athletes: [], archivedAthletes: [], weeklyLogs: {}, strengthTests: {}, meets: [], notifications: [] };
const CACHE_KEY = 'tru.cache.programmeData.v1';

type RawProgrammeData = Omit<ProgrammeData, 'archivedAthletes'> & { archivedAthletes?: Athlete[] };

/** Splits archived athletes out once, so every screen reading `data.athletes` gets the active squad. */
function partitionArchived(raw: RawProgrammeData): ProgrammeData {
  const all = [...raw.athletes, ...(raw.archivedAthletes ?? [])];
  return { ...raw, athletes: all.filter((a) => a.status !== 'inactive'), archivedAthletes: all.filter((a) => a.status === 'inactive') };
}

/** Loads the coach's squad data, with realtime updates and an offline cache fallback. */
export function useProgrammeData() {
  const [data, setData] = useState<ProgrammeData>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [isStale, setIsStale] = useState(false);
  // Only set when the load fails AND there's no cache to fall back on — distinct from a
  // genuinely empty account, so a cold-start network failure never reads as "no athletes yet".
  const [error, setError] = useState<string | null>(null);
  const programmeIdRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [ctx, notifications] = await Promise.all([repository.getFullContext(), repository.getNotifications()]);
      const fresh = partitionArchived({ ...ctx, notifications });
      setData(fresh);
      setIsStale(false);
      setError(null);
      AsyncStorage.setItem(CACHE_KEY, JSON.stringify(fresh)).catch(() => {});
    } catch (err) {
      const cached = await AsyncStorage.getItem(CACHE_KEY);
      if (cached) {
        setData(partitionArchived(JSON.parse(cached)));
        setIsStale(true);
        setError(null);
      } else {
        setError(err instanceof Error ? err.message : 'Could not load your squad');
        throw err;
      }
    }
  }, []);

  useEffect(() => {
    load()
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [load]);

  useEffect(() => {
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let cancelled = false;

    repository.getMyProgrammeId().then((programmeId) => {
      if (cancelled || !programmeId) return;
      programmeIdRef.current = programmeId;

      // supabase.channel() returns the *same* cached instance for a topic
      // that's already subscribed (e.g. a prior Fast Refresh run whose
      // cleanup hasn't finished) — calling .on() on an already-subscribed
      // channel throws. Drop any stale instance for this topic first.
      const topic = `realtime:programme-${programmeId}-weekly-logs`;
      const stale = supabase.getChannels().find((c) => c.topic === topic);
      if (stale) supabase.removeChannel(stale);

      channel = supabase
        .channel(`programme-${programmeId}-weekly-logs`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'weekly_logs', filter: `programme_id=eq.${programmeId}` },
          () => load(),
        )
        .subscribe();
    });

    return () => {
      cancelled = true;
      if (channel) supabase.removeChannel(channel);
    };
  }, [load]);

  // Active + archived, for screens that resolve an athlete from a stored id (meet history, notes) and
  // must keep showing the name of someone who has since been archived.
  const allAthletes = useMemo(() => [...data.athletes, ...data.archivedAthletes], [data.athletes, data.archivedAthletes]);

  return { data, loading, isStale, error, refresh: load, allAthletes };
}
