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
