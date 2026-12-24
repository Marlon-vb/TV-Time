# TV Time — social backend (Supabase)

The friends/activity-feed layer runs on [Supabase](https://supabase.com)
(a hosted Postgres database with built-in auth). This is the one piece you
need to set up; it's free to start and stays free until you have real scale.

## One-time setup (~10 minutes)

### 1. Create the project
1. Sign up at [supabase.com](https://supabase.com) (free).
2. **New Project** → name it `tv-time`, pick a region near you, set a database
   password (save it somewhere, though the app won't need it).
3. Wait ~2 minutes for it to provision.

### 2. Create the database tables
1. In the project → **SQL Editor** → **New query**.
2. Open [`schema.sql`](./schema.sql), copy the whole file, paste it in, **Run**.
3. It should say success.

> Upgrading from an earlier version of the schema? `CREATE TABLE IF NOT
> EXISTS` won't add new columns to tables that already exist, so run
> [`reset.sql`](./reset.sql) first (it drops the social tables — safe on a
> project with no real users yet), then run `schema.sql`.

### 3. Turn on Sign in with Apple
1. In the project → **Authentication** → **Providers** → **Apple** → enable it.
2. In the **Client IDs** field, add the app's bundle ID: `app.tvtime.personal`
   (native Sign in with Apple needs only this — no secret required).
3. Save.

### 4. Get the two values the app needs
1. Project → **Project Settings** → **API**.
2. Copy the **Project URL** (looks like `https://abcd1234.supabase.co`).
3. Copy the **anon / public** API key (a long token labeled `anon` `public`).
4. Send me both — I'll wire them into the app.

## Favourite shows (~1 minute)

Lets people star shows and show them off on their profile. One extra table,
because favourites are shared and the rest of the library is local-only.

1. In the project → **SQL Editor** → **New query**.
2. Open [`favorites.sql`](./favorites.sql), paste the whole file, **Run**.

Two tables, one for shows and one for films. Re-run the whole file after
updating — it is idempotent, and the film table was added after the first
version.

Skipping this doesn't break the app: starring still works and still shows in
your own Library, it just won't reach anyone else's profile.

## Movie search (~5 minutes)

TV comes from TVmaze, which needs no key. Film has no key-free source worth
shipping — Apple's iTunes Search API was the one, and it stopped answering — so
movies and documentaries come from TMDB through an Edge Function that keeps the
key server-side. The app never holds it.

1. Get a free key: [themoviedb.org](https://www.themoviedb.org) → sign up →
   **Settings → API** → request a key (personal use, approved instantly).
   Either the **v3 API key** or the **v4 read access token** works.
2. Store it as a secret:
   ```bash
   supabase secrets set TMDB_KEY=<your key>
   ```
3. Deploy the function:
   ```bash
   supabase functions deploy movies
   ```
4. In **SQL Editor** → **New query**, paste [`movies.sql`](./movies.sql), **Run**.
   That is the shared cache: one TMDB call per query per week, however many
   people search it.

Skipping this leaves TV search working and film search reporting that it is
unavailable, rather than silently returning nothing.

## Show artwork (~2 minutes)

TVmaze serves a poster and no wide art at all, so a show's backdrop can only
come from TMDB. It used to need a key each user pasted into Settings
themselves, which meant almost no show had one and the profile hero banner had
nothing to draw for anybody. Same fix as movie search: the key stays on the
server.

Needs `TMDB_KEY` from the section above — it is one secret per project, so if
you did movie search there is nothing new to set.

1. Deploy the function:
   ```bash
   supabase functions deploy artwork
   ```
2. In **SQL Editor** → **New query**, paste
   [`show-artwork.sql`](./show-artwork.sql), **Run**. That is the cache, keyed
   by IMDb or TVDB id, and it stores misses too — plenty of shows are not in
   TMDB and without that every sync of one costs an upstream call forever.

Skipping this leaves posters as TVmaze serves them and profiles without a hero
banner, which is what the app did before.

## Push notifications (optional, ~5 minutes)

Sends a real iPhone push when someone follows you, likes your comment, or
comments on an episode you commented on. Three pieces: an Edge Function that
talks to Expo's push API, database triggers that call it, and a shared
secret between the two.

You'll need the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started)
(`brew install supabase/tap/supabase`), logged in with `supabase login`.

```bash
# from the repo root — <project-ref> is the id in your project's URL
supabase link --project-ref <project-ref>

# 1. Make up a long random secret and store it for the function
supabase secrets set NOTIFY_SECRET=<paste a long random string>

# 2. Deploy the function (no JWT check — the secret gates it instead)
supabase functions deploy notify --no-verify-jwt
```

Then in the **SQL Editor**:

1. Run [`notifications.sql`](./notifications.sql) (safe to re-run any time).
2. Point it at your function with the SAME secret from step 1:

```sql
insert into public.notify_config (function_url, secret)
values (
  'https://<project-ref>.supabase.co/functions/v1/notify',
  '<the same random string>'
)
on conflict (single) do update
  set function_url = excluded.function_url, secret = excluded.secret;
```

That's it — pushes go out to any device that has signed in and allowed
notifications. Until `notify_config` has a row, the triggers silently do
nothing, so you can run `notifications.sql` early without breaking anything.

> The Edge Function uses the service-role key **inside Supabase's own
> servers** (they inject it into the function's environment). You never
> copy or paste it anywhere, and it's never in the app.

## New episode alerts (~10 minutes)

A push when a new episode of a show you follow airs. This is separate from
the social pushes above, and it reuses the same Expo token and the same
`NOTIFY_SECRET`.

Signed out, the phone still schedules alerts itself (iOS only keeps about 60
pending, and only until the next time the app opens). Signed in, the phone
uploads the shows the calendar already tracks and a job on the server sends
the push, one per episode, even if the app has not been opened.

1. In **Database → Extensions**, enable **pg_cron** and **pg_net** if they
   are not already on. Social notifications already use pg_net.
2. **SQL Editor** → paste [`alerts-and-watch.sql`](./alerts-and-watch.sql) →
   **Run**. Safe to re-run. If the cron block prints a notice, enable pg_cron
   and run the file again.
3. Deploy the function (no JWT check; the shared secret gates it):

```bash
supabase functions deploy episode-alerts --no-verify-jwt
```

4. Point the job at it with the **same** `NOTIFY_SECRET` you set for social
   pushes. If you never set one:

```bash
supabase secrets set NOTIFY_SECRET=<paste a long random string>
```

```sql
insert into public.episode_alert_config (function_url, secret)
values (
  'https://dvrnfqyrljcuosjspyab.supabase.co/functions/v1/episode-alerts',
  '<the same NOTIFY_SECRET>'
)
on conflict (single) do update
  set function_url = excluded.function_url, secret = excluded.secret;
```

Until that row exists the scheduled job wakes up and does nothing.

The show list only reaches the server after someone turns **notifications**
on in Settings (that is also when iOS asks for permission) and the app is
signed in. Ship the app update after this is in place. Before the tables
exist, the app keeps scheduling alerts on the phone, so nothing goes quiet.

## New season alerts

Three more pushes for the same followed shows, sent by the same
`episode-alerts` function on the same 15-minute schedule. No new secret and
no new cron job.

1. A new season is announced (a season number shows up on the show after we have already snapshotted its season list).
2. A new season starts in one week (the first episode's air time is about seven days away).
3. A new season is out (that air time has passed).

Each one is delivered once per person per show per season. The first snapshot of a show is backlog, so the job does not announce seasons that were already listed, and the one-week and premiere alerts only fire inside a short window.

1. **SQL Editor** → paste [`season-alerts.sql`](./season-alerts.sql) → **Run**. Safe to re-run. Run it after `alerts-and-watch.sql`. It does not schedule anything.
2. Redeploy the function that is already on the cron job:

```bash
supabase functions deploy episode-alerts --no-verify-jwt
```

Run the SQL before the deploy. If the function goes out first, episode alerts still send and season alerts wait until the tables exist.

The server can go live before the App Store build. People who already turned notifications on get the three season alerts (they default on, and a tap opens the show on the current app). The Settings switches that turn each one off ship in 1.3.0. Until that build is installed, turning notifications off entirely is what stops them. Signed-out phones do not get season alerts; those need the server.

## Where to watch (~2 minutes)

Show and movie pages list subscription, rent, and buy services from TMDB's
watch providers, with the JustWatch credit TMDB requires. Needs the
`TMDB_KEY` secret from movie search. Nothing new to set if that is already
there.

The cache table is in [`alerts-and-watch.sql`](./alerts-and-watch.sql), so
running that file for episode alerts covers this too.

```bash
supabase functions deploy watch
```

JWT verification stays **on**. Signed-out phones with no personal TMDB key
simply hide the row. A key pasted in Settings talks to TMDB directly and
works signed out.

## GIF search (~5 minutes)

Comments can carry a GIF. The app holds **no key** — it calls an Edge Function
that keeps the key server-side and caches results in a shared table, so a
popular search costs one upstream call for the whole user base instead of one
per person. That is what makes this viable at scale, and it means nobody can
pull a key out of the app binary and spend your quota.

The function accepts **GIPHY, Tenor, or both**. Use GIPHY — it is the one you
can actually get in two minutes.

1. **Get a key.** [developers.giphy.com](https://developers.giphy.com) → Create
   an App → choose **API** (not SDK). Copy the API key.
2. **Create the cache table.** Paste `gifs.sql` into the SQL editor and run it.
3. **Store the key and deploy:**

```bash
# from the repo root — <project-ref> is the id in your project's URL
supabase link --project-ref <project-ref>
supabase secrets set GIPHY_KEY=<your giphy key>
supabase functions deploy gifs
```

JWT verification stays **on** for this one (unlike `notify`), so only signed-in
users can call it and it can't be used as an open proxy.

Whichever provider answers is recorded with the cached results, and the picker
shows that provider's attribution — both require it.

> **On rate limits.** GIPHY's signup key is a *beta* key, historically ~42
> requests/hour and ~1,000/day. The cache is what makes that survivable: with a
> 1-hour TTL on trending and 6 hours on searches, a thousand users hammering
> the picker still produce only a handful of upstream calls. Before a public
> launch, apply for a **production key** in the GIPHY dashboard (free, human
> review — they check the attribution is shown, which it is).
>
> If the provider rate-limits or goes down, the function serves the last cached
> results rather than an error screen.

> **Tenor.** Nominally the better free tier — no beta-key cliff — but it is a
> Google Cloud API and is **not offered in every project**; it may simply not
> appear in your API Library. The function supports it if it ever does: set
> `TENOR_KEY` and redeploy, and Tenor is tried first with GIPHY as the fallback.
> No app release needed.
>
> **But update the legal pages in the same change.** `site/privacy`,
> `site/terms` and `site/support` name GIPHY specifically — who hosts the GIF,
> whose terms apply, where to report one. Setting that secret on its own makes
> all three false, and they are the pages filed with Apple.

## Hardening (v1.3.1, ~10 minutes)

Closes abuse and privacy gaps: push tokens that followed a phone to its next
owner, spammy pushes, oversized or foreign uploads, report handling, and
comment photos left behind after a delete. All files are idempotent.

1. **SQL Editor**, run these files in this order (each one whole):
   `update-1.3.1.sql`, `notifications.sql`, `trending.sql`, then
   `hardening.sql`. On a live project do not re-run `schema.sql` for this:
   it drops and recreates functions that later files replaced (for example
   `profile_watch_summary` from `watch-time.sql`). `update-1.3.1.sql` holds
   only the parts of `schema.sql` that changed.
2. **Add yourself as a moderator** so new reports reach your phone:

   ```sql
   insert into public.moderators (user_id) values ('<your user id>')
   on conflict do nothing;
   ```

   Your user id is in **Authentication > Users**. Open reports are in the
   `open_reports` view (SQL Editor or Table Editor, service role only).
3. **Redeploy** the functions that changed:

   ```bash
   supabase functions deploy gifs
   supabase functions deploy watch
   supabase functions deploy episode-alerts --no-verify-jwt
   ```

   `gifs` and `watch` now answer signed-in users only (the app only calls
   them when signed in). `episode-alerts` now also deletes queued comment
   photos every 15 minutes.
4. **Test account deletion once** on a test account: delete it in the app,
   then check its photos are gone from the `comment-photos` bucket within
   15 minutes and its row is gone from `storage_cleanup`.

The new checks on ratings, names and image links are added as `NOT VALID`,
so old rows are left alone and only new writes are checked.

## Security notes (important)

- The **anon / public key is meant to be embedded in the app.** It's safe to
  ship; every table is locked down by Row Level Security so users can only
  touch their own data (and their friends' activity). Sharing it with me is
  fine.
- The **`service_role` key is the opposite** — it bypasses all security. Never
  put it in the app, never paste it anywhere, never share it. We don't use it.
- Contact matching only ever stores **one-way SHA-256 hashes** of phone
  numbers/emails, never the raw values, and they're readable only through the
  `find_friends` function — not directly queryable.

## What the schema gives us

- `profiles` — one per user (username, display name, avatar)
- `follows` — the follow graph
- `activities` — the feed (watched / reacted / finished / started events)
- `comments` — per-episode discussion threads
- `find_friends(phone_hashes, email_hashes)` — privacy-preserving friend
  discovery from your contacts
- `feed(limit, before)` — your activity feed, paginated
- a trigger that auto-creates a profile the first time someone signs in
