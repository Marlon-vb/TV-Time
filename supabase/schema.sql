-- TV Time — social backend schema (Supabase / Postgres)
--
-- Run this in your Supabase project: Dashboard → SQL Editor → New query →
-- paste this whole file → Run. Safe to re-run.
--
-- Security model: the app uses the public "anon"/publishable key; every table
-- is protected by Row Level Security. Private data (contact hashes) is only
-- reachable through SECURITY DEFINER functions, never selected directly.

-- =====================================================================
-- Tables
-- =====================================================================

create table if not exists public.profiles (
  id uuid primary key references auth.users on delete cascade,
  username text unique not null,
  display_name text,
  avatar_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.profile_contacts (
  id uuid primary key references public.profiles(id) on delete cascade,
  phone_hash text,
  email_hash text
);
create index if not exists idx_profile_contacts_phone on public.profile_contacts(phone_hash);
create index if not exists idx_profile_contacts_email on public.profile_contacts(email_hash);

create table if not exists public.follows (
  follower_id uuid not null references public.profiles(id) on delete cascade,
  followee_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_id, followee_id),
  check (follower_id <> followee_id)
);
create index if not exists idx_follows_followee on public.follows(followee_id);

-- Activity feed events (watched / rated / finished / started / commented).
create table if not exists public.activities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  type text not null check (type in ('watched','rated','finished','started','commented',
                                     'added','movie_added','movie_watched','movie_rated')),
  show_id integer,
  show_name text,
  poster_url text,
  season integer,
  episode integer,
  episode_name text,
  rating real,
  created_at timestamptz not null default now()
);
create index if not exists idx_activities_user_time on public.activities(user_id, created_at desc);
-- Widen the type check for existing installs (additive; safe to re-run).
alter table public.activities drop constraint if exists activities_type_check;
alter table public.activities add constraint activities_type_check
  check (type in ('watched','rated','finished','started','commented',
                  'added','movie_added','movie_watched','movie_rated'));

-- Watched log — one row per (user, episode) a friend has seen. Powers the
-- "friends who watched" indicator, per episode and per show.
create table if not exists public.watched_episodes (
  user_id uuid not null references public.profiles(id) on delete cascade,
  show_id integer not null,
  season integer not null,
  episode integer not null,
  rating real,
  created_at timestamptz not null default now(),
  primary key (user_id, show_id, season, episode)
);
create index if not exists idx_watched_show on public.watched_episodes(show_id);
create index if not exists idx_watched_episode on public.watched_episodes(show_id, season, episode);

-- Episode comments, now with an optional photo and upvotes.
create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  show_id integer not null,
  season integer not null,
  episode integer not null,
  body text check (body is null or char_length(body) <= 2000),
  image_url text,
  created_at timestamptz not null default now(),
  check (coalesce(body, '') <> '' or image_url is not null)
);
create index if not exists idx_comments_episode on public.comments(show_id, season, episode, created_at desc);
-- Set by the app owner from the dashboard to take a comment down while a
-- report is reviewed. Hidden comments stay visible to their author only.
alter table public.comments add column if not exists hidden_at timestamptz;
create index if not exists idx_comments_user_time on public.comments(user_id, created_at desc);

-- Upvotes on comments (one per user per comment).
create table if not exists public.comment_votes (
  comment_id uuid not null references public.comments(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (comment_id, user_id)
);

-- Per-episode character votes (one choice per user per episode).
create table if not exists public.character_votes (
  user_id uuid not null references public.profiles(id) on delete cascade,
  show_id integer not null,
  season integer not null,
  episode integer not null,
  character_id integer not null,     -- TMDB person/credit id
  character_name text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, show_id, season, episode)
);
create index if not exists idx_charvotes_episode on public.character_votes(show_id, season, episode);

-- Expo push tokens for social notifications.
create table if not exists public.push_tokens (
  user_id uuid not null references public.profiles(id) on delete cascade,
  token text not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, token)
);

-- User-generated-content reports (App Store Guideline 1.2). Reviewed by the
-- app owner in the Supabase dashboard.
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  comment_id uuid references public.comments(id) on delete set null,
  reported_user_id uuid references public.profiles(id) on delete cascade,
  reason text check (reason is null or char_length(reason) <= 500),
  created_at timestamptz not null default now()
);

-- Blocks: hide a user's content from the blocker (App Store Guideline 1.2).
create table if not exists public.blocks (
  blocker_id uuid not null references public.profiles(id) on delete cascade,
  blocked_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

-- =====================================================================
-- Row Level Security
-- =====================================================================
alter table public.profiles enable row level security;
alter table public.profile_contacts enable row level security;
alter table public.follows enable row level security;
alter table public.activities enable row level security;
alter table public.watched_episodes enable row level security;
alter table public.comments enable row level security;
alter table public.comment_votes enable row level security;
alter table public.character_votes enable row level security;
alter table public.push_tokens enable row level security;
alter table public.reports enable row level security;
alter table public.blocks enable row level security;

drop policy if exists "profiles readable" on public.profiles;
create policy "profiles readable" on public.profiles for select to authenticated using (true);
drop policy if exists "insert own profile" on public.profiles;
create policy "insert own profile" on public.profiles for insert to authenticated with check (id = auth.uid());
drop policy if exists "update own profile" on public.profiles;
create policy "update own profile" on public.profiles for update to authenticated using (id = auth.uid());

drop policy if exists "own contact hashes" on public.profile_contacts;
create policy "own contact hashes" on public.profile_contacts for all to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "follows readable" on public.follows;
create policy "follows readable" on public.follows for select to authenticated using (true);
-- Following requires that neither side has blocked the other — otherwise a
-- blocked user could simply re-follow and regain access to the blocker's
-- follower-scoped history.
drop policy if exists "create own follow" on public.follows;
create policy "create own follow" on public.follows for insert to authenticated with check (
  follower_id = auth.uid()
  and not exists (
    select 1 from public.blocks b
    where (b.blocker_id = followee_id and b.blocked_id = auth.uid())
       or (b.blocker_id = auth.uid() and b.blocked_id = followee_id)
  )
);
drop policy if exists "delete own follow" on public.follows;
create policy "delete own follow" on public.follows for delete to authenticated using (follower_id = auth.uid());
-- You may also remove one of your own followers (used when blocking someone).
drop policy if exists "remove follower" on public.follows;
create policy "remove follower" on public.follows for delete to authenticated using (followee_id = auth.uid());

drop policy if exists "read own and followed activities" on public.activities;
create policy "read own and followed activities" on public.activities for select to authenticated using (
  user_id = auth.uid()
  or user_id in (select followee_id from public.follows where follower_id = auth.uid())
);
drop policy if exists "insert own activities" on public.activities;
create policy "insert own activities" on public.activities for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "delete own activities" on public.activities;
create policy "delete own activities" on public.activities for delete to authenticated using (user_id = auth.uid());

-- watched_episodes: your watch history is visible to you and people you let
-- follow you — NOT to every signed-in stranger. Community aggregates
-- (episode_stats, also_watched) go through SECURITY DEFINER functions that
-- return only counts, never rows.
drop policy if exists "watched readable" on public.watched_episodes;
create policy "watched readable" on public.watched_episodes for select to authenticated using (
  user_id = auth.uid()
  or user_id in (select followee_id from public.follows where follower_id = auth.uid())
);
drop policy if exists "write own watched" on public.watched_episodes;
create policy "write own watched" on public.watched_episodes for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Comments are public, except from users you've blocked (enforced here so
-- every present and future comment surface honors the block).
drop policy if exists "comments readable" on public.comments;
create policy "comments readable" on public.comments for select to authenticated using (
  user_id = (select auth.uid())
  or (
    hidden_at is null
    and user_id not in (select blocked_id from public.blocks where blocker_id = (select auth.uid()))
  )
);
drop policy if exists "insert own comment" on public.comments;
create policy "insert own comment" on public.comments for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "delete own comment" on public.comments;
create policy "delete own comment" on public.comments for delete to authenticated using (user_id = auth.uid());

drop policy if exists "votes readable" on public.comment_votes;
create policy "votes readable" on public.comment_votes for select to authenticated using (true);
drop policy if exists "write own vote" on public.comment_votes;
create policy "write own vote" on public.comment_votes for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- character_votes rows reveal watch history, so the same follower scoping
-- applies; the public tally goes through the SECURITY DEFINER function.
drop policy if exists "charvotes readable" on public.character_votes;
create policy "charvotes readable" on public.character_votes for select to authenticated using (
  user_id = auth.uid()
  or user_id in (select followee_id from public.follows where follower_id = auth.uid())
);
drop policy if exists "write own charvote" on public.character_votes;
create policy "write own charvote" on public.character_votes for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "own push tokens" on public.push_tokens;
create policy "own push tokens" on public.push_tokens for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "create own report" on public.reports;
create policy "create own report" on public.reports for insert to authenticated
  with check (reporter_id = auth.uid());
drop policy if exists "read own reports" on public.reports;
create policy "read own reports" on public.reports for select to authenticated
  using (reporter_id = auth.uid());

drop policy if exists "own blocks" on public.blocks;
create policy "own blocks" on public.blocks for all to authenticated
  using (blocker_id = auth.uid()) with check (blocker_id = auth.uid());

-- =====================================================================
-- Functions
-- =====================================================================

-- Drop first so re-running works even when a function's return type changed
-- (Postgres won't let CREATE OR REPLACE change the return type).
drop function if exists public.find_friends(text[], text[]);
drop function if exists public.feed(integer, timestamptz);
drop function if exists public.friends_who_watched(integer, integer, integer);
drop function if exists public.episode_stats(integer, integer, integer);
drop function if exists public.character_vote_tally(integer, integer, integer);
drop function if exists public.also_watched(integer[], integer);
drop function if exists public.delete_account();
drop function if exists public.profile_watch_summary(uuid);

create or replace function public.find_friends(phone_hashes text[], email_hashes text[])
returns setof public.profiles
language sql security definer set search_path = public as $$
  select p.* from public.profiles p
  join public.profile_contacts c on c.id = p.id
  where p.id <> auth.uid()
    -- An address book, not a list of every email anyone has: one call checks
    -- at most 2,000 hashes of each kind.
    and coalesce(cardinality(phone_hashes), 0) <= 2000
    and coalesce(cardinality(email_hashes), 0) <= 2000
    and (
      (array_length(phone_hashes, 1) is not null and c.phone_hash = any(phone_hashes))
      or (array_length(email_hashes, 1) is not null and c.email_hash = any(email_hashes))
    );
$$;

-- Signature changed (added before_id) — drop the old overload or PostgREST
-- sees two ambiguous feed() functions.
drop function if exists public.feed(integer, timestamptz);
create or replace function public.feed(
  limit_count integer default 50,
  before timestamptz default now(),
  before_id uuid default null
)
returns table (
  id uuid, user_id uuid, username text, display_name text, avatar_url text,
  type text, show_id integer, show_name text, poster_url text,
  season integer, episode integer, episode_name text, rating real, created_at timestamptz
)
language sql stable security invoker set search_path = public as $$
  select a.id, a.user_id, p.username, p.display_name, p.avatar_url,
         a.type, a.show_id, a.show_name, a.poster_url,
         a.season, a.episode, a.episode_name, a.rating, a.created_at
  from public.activities a
  join public.profiles p on p.id = a.user_id
  where (a.user_id = auth.uid()
         or a.user_id in (select followee_id from public.follows where follower_id = auth.uid()))
    and a.user_id not in (select blocked_id from public.blocks where blocker_id = auth.uid())
    -- created_at isn't unique; the id tiebreaker keeps pagination from
    -- skipping the rest of a same-timestamp run at a page boundary.
    and (a.created_at < before
         or (before_id is not null and a.created_at = before and a.id < before_id))
  order by a.created_at desc, a.id desc
  limit least(limit_count, 100);
$$;

-- Friends (people you follow) who have watched a given show — optionally a
-- specific episode when season/episode are provided.
create or replace function public.friends_who_watched(
  p_show_id integer, p_season integer default null, p_episode integer default null
)
returns setof public.profiles
language sql stable security invoker set search_path = public as $$
  select distinct p.*
  from public.watched_episodes w
  join public.profiles p on p.id = w.user_id
  where w.show_id = p_show_id
    and w.user_id in (select followee_id from public.follows where follower_id = auth.uid())
    and (p_season is null or w.season = p_season)
    and (p_episode is null or w.episode = p_episode);
$$;

-- A profile's shows with watched-episode counts, most-watched first.
-- SECURITY INVOKER on purpose: watched_episodes RLS is follower-scoped, so
-- this returns rows only for yourself and people you follow — a stranger's
-- profile stays private without any extra checks here.
create or replace function public.profile_watch_summary(p_user_id uuid)
returns table (show_id integer, episodes integer)
language sql stable security invoker set search_path = public as $$
  select show_id, count(*)::integer as episodes
  from public.watched_episodes
  where user_id = p_user_id
  group by show_id
  order by episodes desc;
$$;

-- Community rating for an episode: average + count across everyone.
-- SECURITY DEFINER: watch rows are follower-scoped by RLS, but these
-- anonymous aggregates are intentionally community-wide.
create or replace function public.episode_stats(
  p_show_id integer, p_season integer, p_episode integer
)
returns table (avg_rating real, rating_count integer, watch_count integer)
language sql stable security definer set search_path = public as $$
  select
    (select avg(rating)::real from public.watched_episodes
       where show_id = p_show_id and season = p_season and episode = p_episode and rating is not null),
    (select count(*)::integer from public.watched_episodes
       where show_id = p_show_id and season = p_season and episode = p_episode and rating is not null),
    (select count(*)::integer from public.watched_episodes
       where show_id = p_show_id and season = p_season and episode = p_episode);
$$;

-- Community collaborative filtering: shows that people who watch the same
-- shows as you also watch, ranked by how many of those "taste neighbors"
-- watch them. Show ids are TVmaze ids. Grows smarter as the user base grows.
-- SECURITY DEFINER: returns only anonymous per-show counts, never rows.
create or replace function public.also_watched(
  p_show_ids integer[], p_limit integer default 30
)
returns table (show_id integer, watchers integer)
language sql stable security definer set search_path = public as $$
  select w.show_id, count(distinct w.user_id)::integer as watchers
  from public.watched_episodes w
  where w.user_id in (
      select distinct user_id from public.watched_episodes
      where show_id = any(p_show_ids) and user_id <> auth.uid()
    )
    and w.show_id <> all(p_show_ids)
  group by w.show_id
  order by watchers desc
  limit least(p_limit, 100);
$$;

-- Tally of character votes for an episode. SECURITY DEFINER: anonymous
-- community-wide counts over follower-scoped rows.
create or replace function public.character_vote_tally(
  p_show_id integer, p_season integer, p_episode integer
)
returns table (character_id integer, character_name text, votes integer)
language sql stable security definer set search_path = public as $$
  select character_id, character_name, count(*)::integer as votes
  from public.character_votes
  where show_id = p_show_id and season = p_season and episode = p_episode
  group by character_id, character_name
  order by votes desc;
$$;

-- Photos waiting to be removed from storage. Supabase no longer allows SQL to
-- delete from storage.objects (it must go through the Storage API), so the
-- database queues the paths and the episode-alerts Edge Function, which runs
-- every 15 minutes with the service role, removes the files.
create table if not exists public.storage_cleanup (
  bucket_id text not null,
  name text not null,
  queued_at timestamptz not null default now(),
  primary key (bucket_id, name)
);
alter table public.storage_cleanup enable row level security;
revoke all on public.storage_cleanup from anon, authenticated;
grant select, insert, delete on public.storage_cleanup to service_role;

-- Full account deletion (App Store Guideline 5.1.1(v)). Removes the auth
-- user; every social row cascades via profiles, and uploaded photos are
-- queued for removal from storage. Callable only by the signed-in user, for
-- themselves.
create or replace function public.delete_account()
returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in';
  end if;
  insert into public.storage_cleanup (bucket_id, name)
    select bucket_id, name from storage.objects
     where bucket_id = 'comment-photos'
       and (owner = auth.uid() or name like auth.uid()::text || '/%')
  on conflict do nothing;
  delete from auth.users where id = auth.uid();
end;
$$;
revoke all on function public.delete_account() from public;
grant execute on function public.delete_account() to authenticated;

-- Blocking severs the follow relationship in both directions atomically —
-- the invariant lives in the database, not in whichever client created the
-- block row.
create or replace function public.handle_new_block()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.follows
   where (follower_id = new.blocker_id and followee_id = new.blocked_id)
      or (follower_id = new.blocked_id and followee_id = new.blocker_id);
  return new;
end;
$$;
drop trigger if exists on_block_created on public.blocks;
create trigger on_block_created
  after insert on public.blocks for each row execute function public.handle_new_block();

-- Deleting a comment always cleans up its photo, no matter which path
-- deleted it (user action, moderation, account-deletion cascade).
create or replace function public.handle_comment_deleted()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.image_url is not null and position('/comment-photos/' in old.image_url) > 0 then
    insert into public.storage_cleanup (bucket_id, name)
    values ('comment-photos', split_part(old.image_url, '/comment-photos/', 2))
    on conflict do nothing;
  end if;
  return old;
end;
$$;
drop trigger if exists on_comment_deleted on public.comments;
create trigger on_comment_deleted
  after delete on public.comments for each row execute function public.handle_comment_deleted();

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, username, display_name)
  values (
    new.id,
    'user_' || substr(replace(new.id::text, '-', ''), 1, 10),
    nullif(new.raw_user_meta_data->>'full_name', '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users for each row execute function public.handle_new_user();

-- (Auto-follow-the-owner on signup was removed. Existing follows are kept.)
drop function if exists public.owner_username();

-- =====================================================================
-- Storage: a public bucket for comment photos
-- =====================================================================
insert into storage.buckets (id, name, public)
values ('comment-photos', 'comment-photos', true)
on conflict (id) do nothing;
-- Photos only, at most 10 MB each (a full-size iPhone photo at the app's
-- 0.7 quality stays well under it).
update storage.buckets
   set file_size_limit = 10 * 1024 * 1024,
       allowed_mime_types = array['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/gif']
 where id = 'comment-photos';

drop policy if exists "comment photos readable" on storage.objects;
create policy "comment photos readable" on storage.objects for select
  using (bucket_id = 'comment-photos');
drop policy if exists "upload own comment photos" on storage.objects;
create policy "upload own comment photos" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'comment-photos'
    and owner = auth.uid()
    -- Each account uploads into its own folder, named after its user id.
    and (storage.foldername(name))[1] = auth.uid()::text
  );
drop policy if exists "delete own comment photos" on storage.objects;
create policy "delete own comment photos" on storage.objects for delete to authenticated
  using (bucket_id = 'comment-photos' and owner = auth.uid());
