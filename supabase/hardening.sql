-- Hardening for 1.3.1. Run after every other file in this folder.
-- Idempotent: safe to re-run. Each section stands alone.

-- ------------------------------------------------------------------------
-- 1. One phone, one account for push.
-- A push token identifies a phone. When a second account registers the same
-- token (someone else signs in on that phone), the first account must stop
-- receiving pushes there. The app also deletes its own row on sign-out; this
-- trigger covers the cases where that request never reached the server.

create or replace function public.push_token_claim()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.push_tokens
   where token = new.token
     and user_id <> new.user_id;
  return new;
end;
$$;

drop trigger if exists push_token_claim on public.push_tokens;
create trigger push_token_claim
  before insert or update of token on public.push_tokens
  for each row execute function public.push_token_claim();

-- Clean up phones that are already shared: keep the most recent account.
delete from public.push_tokens p
 using public.push_tokens q
 where p.token = q.token
   and p.user_id <> q.user_id
   and (p.updated_at, p.user_id::text) < (q.updated_at, q.user_id::text);

create index if not exists idx_push_tokens_token on public.push_tokens(token);

-- ------------------------------------------------------------------------
-- 2. Activities carry only what the app would send.
-- Clients write activities, and their show names and posters end up in
-- Trending and in pushes to other people. Force the timestamp to now (a
-- future date kept a row on top forever), trim text, keep posters to the
-- image hosts the app actually uses, and bound ratings to 0-5 stars.

create or replace function public.activities_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
  else
    new.created_at := old.created_at;
  end if;
  new.show_name := nullif(left(btrim(new.show_name), 200), '');
  new.episode_name := nullif(left(btrim(new.episode_name), 200), '');
  if new.poster_url is not null and new.poster_url !~
     '^https://(static\.tvmaze\.com|image\.tmdb\.org|[a-z0-9-]+\.mzstatic\.com)/' then
    new.poster_url := null;
  end if;
  if new.rating is not null and (new.rating < 0 or new.rating > 5) then
    raise exception 'rating must be between 0 and 5' using errcode = '22003';
  end if;
  return new;
end;
$$;

drop trigger if exists activities_guard on public.activities;
create trigger activities_guard
  before insert or update on public.activities
  for each row execute function public.activities_guard();

-- Watch dates cannot be in the future either (Trending counts by them).
do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'watched_episodes'
       and column_name = 'watched_at'
  ) then
    execute $f$
      create or replace function public.watched_episodes_guard()
      returns trigger language plpgsql set search_path = public as $g$
      begin
        if new.watched_at is not null and new.watched_at > now() then
          new.watched_at := now();
        end if;
        return new;
      end;
      $g$;
    $f$;
    execute 'drop trigger if exists watched_episodes_guard on public.watched_episodes';
    execute 'create trigger watched_episodes_guard
               before insert or update on public.watched_episodes
               for each row execute function public.watched_episodes_guard()';
  end if;
end $$;

-- Ratings are 0-5 stars. NOT VALID: enforced on every new or changed row
-- without failing on anything already stored.
alter table public.watched_episodes drop constraint if exists watched_rating_range;
alter table public.watched_episodes add constraint watched_rating_range
  check (rating is null or (rating >= 0 and rating <= 5)) not valid;
alter table public.activities drop constraint if exists activities_rating_range;
alter table public.activities add constraint activities_rating_range
  check (rating is null or (rating >= 0 and rating <= 5)) not valid;

-- Character names appear in a public tally.
alter table public.character_votes drop constraint if exists charvote_name_length;
alter table public.character_votes add constraint charvote_name_length
  check (char_length(character_name) between 1 and 100) not valid;

-- Trending and push lookups by show.
create index if not exists idx_activities_show_time
  on public.activities (show_id, created_at desc);

-- ------------------------------------------------------------------------
-- 3. Comment images come from our own bucket or a GIF provider.
-- Any other URL bypassed GIPHY's pg-13 filter and the photo size limit.

alter table public.comments drop constraint if exists comments_image_host;
alter table public.comments add constraint comments_image_host
  check (
    image_url is null
    or image_url ~ '^https://[a-z0-9-]+\.supabase\.co/storage/v1/object/public/comment-photos/'
    or image_url ~ '^https://(media[0-9]*\.giphy\.com|i\.giphy\.com|media\.tenor\.com)/'
  ) not valid;

-- ------------------------------------------------------------------------
-- 4. Server-side rate limits.
-- The app already limits itself, but anyone holding the public key can call
-- the API directly. Generous enough that no real person notices.

create or replace function public.rate_limit_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  recent int;
begin
  if tg_table_name = 'comments' then
    select count(*) into recent from public.comments
     where user_id = new.user_id and created_at > now() - interval '1 minute';
    if recent >= 5 then
      raise exception 'Slow down: too many comments in a minute' using errcode = 'P0001';
    end if;
    select count(*) into recent from public.comments
     where user_id = new.user_id and created_at > now() - interval '1 day';
    if recent >= 200 then
      raise exception 'Daily comment limit reached' using errcode = 'P0001';
    end if;
  elsif tg_table_name = 'follows' then
    select count(*) into recent from public.follows
     where follower_id = new.follower_id and created_at > now() - interval '1 hour';
    if recent >= 60 then
      raise exception 'Slow down: too many follows in an hour' using errcode = 'P0001';
    end if;
  elsif tg_table_name = 'reports' then
    select count(*) into recent from public.reports
     where reporter_id = new.reporter_id and created_at > now() - interval '1 day';
    if recent >= 30 then
      raise exception 'Daily report limit reached' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists rate_limit_comments on public.comments;
create trigger rate_limit_comments
  before insert on public.comments
  for each row execute function public.rate_limit_guard();
drop trigger if exists rate_limit_follows on public.follows;
create trigger rate_limit_follows
  before insert on public.follows
  for each row execute function public.rate_limit_guard();
drop trigger if exists rate_limit_reports on public.reports;
create trigger rate_limit_reports
  before insert on public.reports
  for each row execute function public.rate_limit_guard();

create index if not exists idx_follows_follower_time
  on public.follows (follower_id, created_at desc);
create index if not exists idx_reports_reporter_time
  on public.reports (reporter_id, created_at desc);
create index if not exists idx_comment_votes_user on public.comment_votes (user_id);
create index if not exists idx_blocks_blocked on public.blocks (blocked_id);

-- ------------------------------------------------------------------------
-- 5. Reports survive and reach you.
-- A report used to vanish when the reported person deleted their account,
-- and nothing told you one had arrived. Keep a copy of the comment, keep the
-- report when either account goes, and push it to every moderator.
-- To become a moderator, run once with your own user id:
--   insert into public.moderators (user_id) values ('<your user id>');
-- To take a comment down while you review it:
--   update public.comments set hidden_at = now() where id = '<comment id>';

alter table public.reports alter column reporter_id drop not null;
alter table public.reports add column if not exists comment_body text;
alter table public.reports add column if not exists comment_image_url text;
alter table public.reports add column if not exists comment_author_id uuid;
alter table public.reports add column if not exists resolved_at timestamptz;

alter table public.reports drop constraint if exists reports_reporter_id_fkey;
alter table public.reports add constraint reports_reporter_id_fkey
  foreign key (reporter_id) references public.profiles(id) on delete set null;
alter table public.reports drop constraint if exists reports_reported_user_id_fkey;
alter table public.reports add constraint reports_reported_user_id_fkey
  foreign key (reported_user_id) references public.profiles(id) on delete set null;

create table if not exists public.moderators (
  user_id uuid primary key references public.profiles(id) on delete cascade
);
alter table public.moderators enable row level security;
revoke all on public.moderators from anon, authenticated;

create or replace function public.report_snapshot()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
begin
  if new.comment_id is not null then
    select body, image_url, user_id into c
      from public.comments where id = new.comment_id;
    if found then
      new.comment_body := c.body;
      new.comment_image_url := c.image_url;
      new.comment_author_id := c.user_id;
      new.reported_user_id := coalesce(new.reported_user_id, c.user_id);
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists report_snapshot on public.reports;
create trigger report_snapshot
  before insert on public.reports
  for each row execute function public.report_snapshot();

create or replace function public.report_alert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  m record;
begin
  for m in select user_id from public.moderators loop
    begin
      perform public.notify_push(
        m.user_id,
        'New report',
        coalesce(left(new.comment_body, 80), left(new.reason, 80), 'A user was reported')
          || ' (review within 24 hours)',
        null
      );
    exception when others then
      null; -- notifications.sql not run: the report itself still saves
    end;
  end loop;
  return new;
end;
$$;

drop trigger if exists report_alert on public.reports;
create trigger report_alert
  after insert on public.reports
  for each row execute function public.report_alert();

-- Open reports, newest first, for the dashboard.
create or replace view public.open_reports
with (security_invoker = true) as
  select r.id, r.created_at, r.reason, r.comment_id, r.comment_body,
         r.comment_image_url, r.comment_author_id, r.reported_user_id,
         r.reporter_id, c.hidden_at
    from public.reports r
    left join public.comments c on c.id = r.comment_id
   where r.resolved_at is null
   order by r.created_at desc;
revoke all on public.open_reports from anon, authenticated;

-- ------------------------------------------------------------------------
-- 6. Housekeeping functions are for the scheduler, not the public.

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.prune_gif_cache()',
    'public.prune_movie_cache()',
    'public.prune_show_artwork_cache()'
  ] loop
    begin
      execute format('revoke all on function %s from public, anon, authenticated', fn);
    exception when undefined_function then
      null;
    end;
  end loop;
end $$;
