-- Update for 1.3.1: only the parts of schema.sql that changed, so a live
-- project can take them without re-running schema.sql (which drops and
-- recreates functions that later files, such as watch-time.sql, replaced).
-- Idempotent. Run order for 1.3.1: this file, notifications.sql,
-- trending.sql, hardening.sql.

-- Set by the app owner from the dashboard to take a comment down while a
-- report is reviewed. Hidden comments stay visible to their author only.
alter table public.comments add column if not exists hidden_at timestamptz;
create index if not exists idx_comments_user_time on public.comments(user_id, created_at desc);

drop policy if exists "comments readable" on public.comments;
create policy "comments readable" on public.comments for select to authenticated using (
  user_id = (select auth.uid())
  or (
    hidden_at is null
    and user_id not in (select blocked_id from public.blocks where blocker_id = (select auth.uid()))
  )
);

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

-- Photos only, at most 10 MB each (a full-size iPhone photo at the app's
-- 0.7 quality stays well under it).
update storage.buckets
   set file_size_limit = 10 * 1024 * 1024,
       allowed_mime_types = array['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/gif']
 where id = 'comment-photos';

drop policy if exists "upload own comment photos" on storage.objects;
create policy "upload own comment photos" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'comment-photos'
    and owner = auth.uid()
    -- Each account uploads into its own folder, named after its user id.
    and (storage.foldername(name))[1] = auth.uid()::text
  );
