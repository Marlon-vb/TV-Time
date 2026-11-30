-- New-season alerts.
--
-- Run in the Supabase SQL editor after alerts-and-watch.sql. Idempotent.
-- Does not add a cron job: the existing episode-alerts schedule calls the
-- same Edge Function, which sends these too.
--
-- Three pushes per followed show, each once per user per season:
--   announced  a season number appeared after we had snapshotted the show
--   week       the premiere is about seven days away
--   premiere   the first episode has aired
--
-- The phone's notification_prefs row gains three switches, on by default.
-- Turning one off and back on moves only that switch's clock, so it cannot
-- be backdated to replay old seasons. Existing rows inherit the episode-alert
-- clock, and the function's first snapshot of a show is backlog, so the first
-- runs do not announce seasons that were already listed.

-- ---------------------------------------------------------------- preferences

alter table public.notification_prefs
  add column if not exists season_announced boolean not null default true,
  add column if not exists season_week boolean not null default true,
  add column if not exists season_premiere boolean not null default true;

alter table public.notification_prefs
  add column if not exists season_announced_at timestamptz,
  add column if not exists season_week_at timestamptz,
  add column if not exists season_premiere_at timestamptz;

-- The episode clock still moves only on the off -> on transition. Each season
-- switch has its own clock. A null clock is the backfill below, and is the
-- only moment a written timestamp is kept. After that the client cannot move
-- one earlier.
create or replace function public.notification_prefs_stamp_enabled()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.episode_alerts then
      new.enabled_at := now();
    end if;
    new.season_announced_at := now();
    new.season_week_at := now();
    new.season_premiere_at := now();
  else
    if new.episode_alerts and not old.episode_alerts then
      new.enabled_at := now();
    else
      new.enabled_at := old.enabled_at;
    end if;

    if old.season_announced_at is null then
      new.season_announced_at := coalesce(new.season_announced_at, now());
    elsif new.season_announced and not old.season_announced then
      new.season_announced_at := now();
    else
      new.season_announced_at := old.season_announced_at;
    end if;

    if old.season_week_at is null then
      new.season_week_at := coalesce(new.season_week_at, now());
    elsif new.season_week and not old.season_week then
      new.season_week_at := now();
    else
      new.season_week_at := old.season_week_at;
    end if;

    if old.season_premiere_at is null then
      new.season_premiere_at := coalesce(new.season_premiere_at, now());
    elsif new.season_premiere and not old.season_premiere then
      new.season_premiere_at := now();
    else
      new.season_premiere_at := old.season_premiere_at;
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;

revoke all on function public.notification_prefs_stamp_enabled() from public, anon, authenticated;

-- People who already opted into episode alerts keep that opt-in time, so a
-- premiere inside the lookback still qualifies. Anything earlier than that
-- stays quiet, same as episodes. Re-running this finds no null clocks.
update public.notification_prefs
set
  season_announced = true,
  season_week = true,
  season_premiere = true,
  season_announced_at = coalesce(season_announced_at, enabled_at, now()),
  season_week_at = coalesce(season_week_at, enabled_at, now()),
  season_premiere_at = coalesce(season_premiere_at, enabled_at, now())
where season_announced_at is null
   or season_week_at is null
   or season_premiere_at is null;

alter table public.notification_prefs
  alter column season_announced_at set default now(),
  alter column season_announced_at set not null,
  alter column season_week_at set default now(),
  alter column season_week_at set not null,
  alter column season_premiere_at set default now(),
  alter column season_premiere_at set not null;

-- ------------------------------------------------------------------- seasons
-- What we have seen for each followed show. Service role only.
-- baseline seasons were already listed the first time we fetched the season
-- list (or, before that fetch, were already in the episode table). They are
-- never announced.

create table if not exists public.show_seasons (
  show_id integer not null check (show_id > 0),
  season integer not null check (season >= 1),
  premiere_at timestamptz,
  first_seen_at timestamptz not null default now(),
  baseline boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (show_id, season)
);

-- seasons_fetched_at is set once a TVmaze season list has been applied.
-- Until then, newly learned seasons are still backlog.
create table if not exists public.show_season_sync (
  show_id integer primary key check (show_id > 0),
  synced_at timestamptz not null default now(),
  seasons_fetched_at timestamptz
);

-- One row per user per show per season per kind. The claim inserts this
-- before the Expo call, so a second run of the job does not send again.
create table if not exists public.season_alerts_sent (
  user_id uuid not null references public.profiles(id) on delete cascade,
  show_id integer not null check (show_id > 0),
  season integer not null check (season >= 1),
  kind text not null check (kind in ('announced', 'week', 'premiere')),
  sent_at timestamptz not null default now(),
  primary key (user_id, show_id, season, kind)
);

create index if not exists idx_season_alerts_sent_show
  on public.season_alerts_sent (show_id);

-- Premiere lookups are episode 1. The primary key is (show_id, season, episode),
-- which does not serve "episode = 1 across these shows" on its own.
create index if not exists idx_tracked_episodes_premiere
  on public.tracked_episodes (show_id, season, airstamp)
  where episode = 1;

-- --------------------------------------------------------------------- claim

create or replace function public.claim_season_alerts(p_rows jsonb)
returns table (user_id uuid, show_id integer, season integer, kind text)
language sql
security definer
set search_path = public
as $$
  insert into public.season_alerts_sent as s (user_id, show_id, season, kind)
  select x.user_id, x.show_id, x.season, x.kind
  from jsonb_to_recordset(p_rows) as x(
    user_id uuid,
    show_id integer,
    season integer,
    kind text
  )
  where x.kind in ('announced', 'week', 'premiere')
  on conflict on constraint season_alerts_sent_pkey do nothing
  returning s.user_id, s.show_id, s.season, s.kind;
$$;

create or replace function public.release_season_alerts(p_rows jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.season_alerts_sent as s
  using jsonb_to_recordset(p_rows) as x(
    user_id uuid,
    show_id integer,
    season integer,
    kind text
  )
  where s.user_id = x.user_id
    and s.show_id = x.show_id
    and s.season = x.season
    and s.kind = x.kind;
end $$;

revoke all on function public.claim_season_alerts(jsonb) from public, anon, authenticated;
revoke all on function public.release_season_alerts(jsonb) from public, anon, authenticated;
grant execute on function public.claim_season_alerts(jsonb) to service_role;
grant execute on function public.release_season_alerts(jsonb) to service_role;

-- ----------------------------------------------------------------------- RLS
-- No policies. The publishable key cannot read these. The Edge Function uses
-- the service role, which bypasses RLS but still needs the grants below.

alter table public.show_seasons enable row level security;
alter table public.show_season_sync enable row level security;
alter table public.season_alerts_sent enable row level security;

revoke all on public.show_seasons from anon, authenticated;
revoke all on public.show_season_sync from anon, authenticated;
revoke all on public.season_alerts_sent from anon, authenticated;

grant select, insert, update, delete on public.show_seasons to service_role;
grant select, insert, update, delete on public.show_season_sync to service_role;
grant select, insert, update, delete on public.season_alerts_sent to service_role;
