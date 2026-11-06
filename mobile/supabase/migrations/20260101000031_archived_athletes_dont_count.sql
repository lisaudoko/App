-- Archived athletes (profiles.status = 'inactive') keep their data but no longer use up a slot
-- on the coach's plan. programme_athlete_count backs both the add-athlete limit check and the
-- athlete self-signup check, so changing it here covers both.
create or replace function programme_athlete_count(target_programme_id uuid) returns integer
language sql stable security definer set search_path = public as $$
  select count(*)::int from profiles
  where programme_id = target_programme_id and role = 'athlete' and status <> 'inactive';
$$;
