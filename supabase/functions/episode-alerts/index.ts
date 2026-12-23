// New-episode and new-season pushes.
//
// pg_cron calls this every 15 minutes (see alerts-and-watch.sql). It refreshes
// air dates from TVmaze for shows people follow — the same source, and the
// same airstamp, as the on-device calendar — then pushes once per user per
// episode through Expo. A row in episode_alerts_sent is the de-dupe, claimed
// before the send and released if Expo never accepts the batch.
//
// The same run sends season alerts (announced, one week away, premiere) for
// those shows. Season dedupe lives in season_alerts_sent. There is no second
// cron job and no second token table. See ../../season-alerts.sql.
//
// Local notifications stay as the fallback for anyone signed out, or for a
// phone whose token we could not register. This job is the path that still
// works when the app has not been opened, and it is not capped at iOS's 64
// pending notifications. Season alerts are server-only: a signed-out phone
// does not learn that a season was added.
//
// Deploy:  supabase functions deploy episode-alerts --no-verify-jwt
// Secret:  NOTIFY_SECRET — the same shared secret the social `notify`
//          function already checks. pg_net sends it as x-notify-secret.
// Tables:  alerts-and-watch.sql, then season-alerts.sql. If the season tables
//          are missing, episode pushes still go out.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import {
  ALERT_LOOKBACK_MS,
  alertsDue,
  type AlertSend,
} from "../_shared/episode-due.ts";
import {
  mergeSeasonSnapshots,
  observeSeasons,
  seasonAlertsDue,
  type IncomingSeason,
  type SeasonAlertKind,
  type SeasonAlertSend,
  type SeasonObservation,
  type SeasonSnapshot,
} from "../_shared/season-due.ts";

const REFRESH_CAP = 20;
const STALE_MS = 12 * 60 * 60 * 1000;
const EXPO_CHUNK = 100;
// TVmaze allows about 20 calls per 10 seconds. Stay under that.
const TVMAZE_GAP_MS = 550;
// PostgREST returns at most 1000 rows per request, and long `in` lists can
// overflow the URL. Every list read pages and splits its filter values.
const PAGE = 1000;
const IN_CHUNK = 200;
// Sent markers only matter while the episode is inside the lookback window.
const SENT_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

type Row = Record<string, unknown>;
type PageResult = PromiseLike<{ data: Row[] | null; error: { message: string } | null }>;

/** Reads every row, PAGE at a time. The query must have a stable order. */
async function selectAll(page: (from: number, to: number) => PageResult): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

/** selectAll for an `in` filter, split into IN_CHUNK values per request. */
async function selectIn<V>(
  values: V[],
  page: (chunk: V[], from: number, to: number) => PageResult
): Promise<Row[]> {
  const out: Row[] = [];
  for (let i = 0; i < values.length; i += IN_CHUNK) {
    const chunk = values.slice(i, i + IN_CHUNK);
    out.push(...(await selectAll((from, to) => page(chunk, from, to))));
  }
  return out;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface ExpoPushTicket {
  status: "ok" | "error";
  details?: { error?: string };
}

interface ExpoMessage {
  to: string;
  sound: "default";
  title: string;
  body: string;
  data: { url: string };
}

async function postExpo(
  messages: ExpoMessage[]
): Promise<{ ok: boolean; tickets: ExpoPushTicket[] | null }> {
  const res = await fetch("https://exp.host/--/api/v2/push/send", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(messages),
  });
  if (!res.ok) return { ok: false, tickets: null };
  const body = (await res.json().catch(() => null)) as { data?: ExpoPushTicket[] } | null;
  return { ok: true, tickets: body?.data ?? null };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function epCode(season: number, episode: number): string {
  return `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
}

interface EpisodeRow {
  show_id: number;
  season: number;
  episode: number;
  name: string;
  airstamp: string;
  fetched_at: string;
}

function parseEpisodes(showId: number, body: unknown, fetchedAt: string): EpisodeRow[] {
  if (!Array.isArray(body)) return [];
  const byKey = new Map<string, EpisodeRow>();
  for (const raw of body) {
    if (!raw || typeof raw !== "object") continue;
    const e = raw as Record<string, unknown>;
    const season = e.season;
    const number = e.number;
    const airstamp = e.airstamp;
    if (typeof season !== "number" || !Number.isInteger(season) || season < 0) continue;
    if (typeof number !== "number" || !Number.isInteger(number) || number < 0) continue;
    if (typeof airstamp !== "string" || !Number.isFinite(Date.parse(airstamp))) continue;
    const name = typeof e.name === "string" ? e.name.slice(0, 300) : "";
    byKey.set(`${season}:${number}`, {
      show_id: showId,
      season,
      episode: number,
      name,
      airstamp: new Date(airstamp).toISOString(),
      fetched_at: fetchedAt,
    });
  }
  return [...byKey.values()];
}

interface ShowEmbed {
  network?: { country?: { timezone?: string } | null } | null;
  webChannel?: { country?: { timezone?: string } | null } | null;
  _embedded?: { episodes?: unknown; seasons?: unknown };
}

interface RefreshResult {
  episodes: EpisodeRow[];
  /** Null on a 404: do not treat an empty season list as a real snapshot. */
  seasons: SeasonObservation[] | null;
}

function timezoneOf(show: ShowEmbed): string | null {
  const tz = show.network?.country?.timezone ?? show.webChannel?.country?.timezone;
  return typeof tz === "string" && tz.length > 0 ? tz : null;
}

async function refreshShow(showId: number): Promise<RefreshResult | null> {
  const res = await fetch(
    `https://api.tvmaze.com/shows/${showId}?embed[]=episodes&embed[]=seasons`,
    {
      headers: {
        Accept: "application/json",
        "User-Agent": "TVApp/episode-alerts",
      },
    }
  );
  if (res.status === 404) return { episodes: [], seasons: null };
  if (!res.ok) return null;
  const body = (await res.json()) as ShowEmbed | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  // A 200 without the episode embed must not wipe the schedule we already have.
  if (!Array.isArray(body._embedded?.episodes)) return null;
  const fetchedAt = new Date().toISOString();
  return {
    episodes: parseEpisodes(showId, body._embedded.episodes, fetchedAt),
    seasons: observeSeasons(body._embedded.episodes, body._embedded.seasons, timezoneOf(body)),
  };
}

async function replaceShowEpisodes(
  db: SupabaseClient,
  showId: number,
  rows: EpisodeRow[]
): Promise<void> {
  // Write the new list first, then drop rows this fetch did not return. A
  // failure halfway leaves the old dates in place instead of an empty show.
  const stamp = rows[0]?.fetched_at ?? new Date().toISOString();
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db
      .from("tracked_episodes")
      .upsert(rows.slice(i, i + 500), { onConflict: "show_id,season,episode" });
    if (error) throw new Error(error.message);
  }
  const { error: cleared } = await db
    .from("tracked_episodes")
    .delete()
    .eq("show_id", showId)
    .lt("fetched_at", stamp);
  if (cleared) throw new Error(cleared.message);
  const { error: stamped } = await db.from("show_schedule_fetches").upsert({
    show_id: showId,
    fetched_at: new Date().toISOString(),
  });
  if (stamped) throw new Error(stamped.message);
}

interface Claimed {
  user_id: string;
  show_id: number;
  season: number;
  episode: number;
}

async function claim(db: SupabaseClient, sends: AlertSend[]): Promise<Set<string>> {
  const { data, error } = await db.rpc("claim_episode_alerts", {
    p_rows: sends.map((s) => ({
      user_id: s.userId,
      show_id: s.showId,
      season: s.season,
      episode: s.episode,
    })),
  });
  if (error) throw new Error(error.message);
  const keys = new Set<string>();
  for (const row of (data ?? []) as Claimed[]) {
    keys.add(`${row.user_id}:${row.show_id}:${row.season}:${row.episode}`);
  }
  return keys;
}

async function release(db: SupabaseClient, sends: AlertSend[]): Promise<void> {
  if (sends.length === 0) return;
  await db.rpc("release_episode_alerts", {
    p_rows: sends.map((s) => ({
      user_id: s.userId,
      show_id: s.showId,
      season: s.season,
      episode: s.episode,
    })),
  });
}

interface Outbound {
  send: AlertSend;
  token: string;
}

async function sendChunk(
  db: SupabaseClient,
  chunk: Outbound[]
): Promise<{ delivered: number; dead: string[] }> {
  const messages: ExpoMessage[] = chunk.map((item) => ({
    to: item.token,
    sound: "default",
    title: item.send.showName,
    body: `${epCode(item.send.season, item.send.episode)} · ${item.send.episodeName || "New episode"} is out now`,
    data: { url: `/show/${item.send.showId}` },
  }));
  const posted = await postExpo(messages);
  if (!posted.ok) {
    await release(
      db,
      chunk.map((item) => item.send)
    );
    return { delivered: 0, dead: [] };
  }
  const dead: string[] = [];
  posted.tickets?.forEach((ticket, i) => {
    if (ticket.status === "error" && ticket.details?.error === "DeviceNotRegistered") {
      dead.push(chunk[i].token);
    }
  });
  return { delivered: chunk.length, dead };
}

interface TrackedShow {
  userId: string;
  showId: number;
  showName: string;
  trackedAt: string;
}

function tokensByUserFrom(
  rows: { user_id: string; token: string }[] | null
): Map<string, string[]> {
  const tokensByUser = new Map<string, string[]>();
  for (const row of rows ?? []) {
    const token = row.token;
    if (!token.startsWith("ExponentPushToken")) continue;
    const list = tokensByUser.get(row.user_id) ?? [];
    list.push(token);
    tokensByUser.set(row.user_id, list);
  }
  return tokensByUser;
}

async function claimSeasons(
  db: SupabaseClient,
  sends: SeasonAlertSend[]
): Promise<Set<string>> {
  const { data, error } = await db.rpc("claim_season_alerts", {
    p_rows: sends.map((send) => ({
      user_id: send.userId,
      show_id: send.showId,
      season: send.season,
      kind: send.kind,
    })),
  });
  if (error) throw new Error(error.message);
  const keys = new Set<string>();
  for (const row of (data ?? []) as {
    user_id: string;
    show_id: number;
    season: number;
    kind: SeasonAlertKind;
  }[]) {
    keys.add(`${row.user_id}:${row.show_id}:${row.season}:${row.kind}`);
  }
  return keys;
}

async function releaseSeasons(db: SupabaseClient, sends: SeasonAlertSend[]): Promise<void> {
  if (sends.length === 0) return;
  await db.rpc("release_season_alerts", {
    p_rows: sends.map((send) => ({
      user_id: send.userId,
      show_id: send.showId,
      season: send.season,
      kind: send.kind,
    })),
  });
}

async function deleteTokens(db: SupabaseClient, dead: string[]): Promise<void> {
  const unique = [...new Set(dead)];
  for (let i = 0; i < unique.length; i += IN_CHUNK) {
    await db.from("push_tokens").delete().in("token", unique.slice(i, i + IN_CHUNK));
  }
}

function readTokens(db: SupabaseClient, userIds: string[]): Promise<Row[]> {
  return selectIn(userIds, (chunk, from, to) =>
    db
      .from("push_tokens")
      .select("user_id, token")
      .in("user_id", chunk)
      .order("user_id")
      .order("token")
      .range(from, to)
  );
}

/**
 * Season pushes for the shows this run already loaded. A missing table or
 * column is reported and swallowed so episode alerts still go out before
 * season-alerts.sql has been applied.
 */
async function deliverSeasonAlerts(
  db: SupabaseClient,
  shows: TrackedShow[],
  freshSeasons: Map<number, SeasonObservation[]>,
  now: Date
): Promise<Record<string, unknown>> {
  if (shows.length === 0) return { sent: 0 };
  const userIds = [...new Set(shows.map((show) => show.userId))];
  const showIds = [...new Set(shows.map((show) => show.showId))];

  let prefRows: Row[];
  let syncRows: Row[];
  let storedRows: Row[];
  try {
    prefRows = await selectIn(userIds, (chunk, from, to) =>
      db
        .from("notification_prefs")
        .select(
          "user_id, season_announced, season_announced_at, season_week, season_premiere, season_premiere_at"
        )
        .in("user_id", chunk)
        .order("user_id")
        .range(from, to)
    );
    syncRows = await selectIn(showIds, (chunk, from, to) =>
      db
        .from("show_season_sync")
        .select("show_id, seasons_fetched_at")
        .in("show_id", chunk)
        .order("show_id")
        .range(from, to)
    );
    storedRows = await selectIn(showIds, (chunk, from, to) =>
      db
        .from("show_seasons")
        .select("show_id, season, premiere_at, first_seen_at, baseline")
        .in("show_id", chunk)
        .order("show_id")
        .order("season")
        .range(from, to)
    );
  } catch (err) {
    return { skipped: errorText(err) };
  }

  const prefs = new Map(prefRows.map((row) => [row.user_id as string, row]));
  const fetchedBefore = new Set(
    syncRows
      .filter((row) => row.seasons_fetched_at)
      .map((row) => row.show_id as number)
  );
  const existing: SeasonSnapshot[] = storedRows.map((row) => ({
    showId: row.show_id as number,
    season: row.season as number,
    premiereAt: (row.premiere_at as string | null) ?? null,
    firstSeenAt: row.first_seen_at as string,
    baseline: row.baseline === true,
  }));

  const needsEpisodes = showIds.some((id) => !freshSeasons.has(id));
  const episodePremieres = new Map<number, { season: number; airstamp: string }[]>();
  if (needsEpisodes) {
    let data: Row[];
    try {
      data = await selectIn(showIds, (chunk, from, to) =>
        db
          .from("tracked_episodes")
          .select("show_id, season, airstamp")
          .in("show_id", chunk)
          .eq("episode", 1)
          .order("show_id")
          .order("season")
          .range(from, to)
      );
    } catch (err) {
      return { skipped: errorText(err) };
    }
    for (const row of data) {
      const showId = row.show_id as number;
      const list = episodePremieres.get(showId) ?? [];
      list.push({ season: row.season as number, airstamp: row.airstamp as string });
      episodePremieres.set(showId, list);
    }
  }

  const incoming: IncomingSeason[] = [];
  for (const showId of showIds) {
    const fresh = freshSeasons.get(showId);
    if (fresh) {
      for (const season of fresh) {
        incoming.push({
          showId,
          season: season.season,
          premiereAt: season.premiereAt,
          authoritative: true,
        });
      }
      continue;
    }
    for (const episode of episodePremieres.get(showId) ?? []) {
      incoming.push({
        showId,
        season: episode.season,
        premiereAt: episode.airstamp,
        authoritative: false,
      });
    }
  }

  const merged = mergeSeasonSnapshots(existing, incoming, fetchedBefore, now);
  const wroteAt = now.toISOString();
  for (let i = 0; i < merged.upserts.length; i += 200) {
    const chunk = merged.upserts.slice(i, i + 200).map((row) => ({
      show_id: row.showId,
      season: row.season,
      premiere_at: row.premiereAt,
      first_seen_at: row.firstSeenAt,
      baseline: row.baseline,
      updated_at: wroteAt,
    }));
    const { error } = await db.from("show_seasons").upsert(chunk, {
      onConflict: "show_id,season",
    });
    if (error) return { skipped: error.message, upserts: merged.upserts.length };
  }

  // Flag the seasons list only after the rows are stored. Setting the flag
  // first would turn a crashed run's backlog into announcements next time.
  if (freshSeasons.size > 0) {
    const { error } = await db.from("show_season_sync").upsert(
      [...freshSeasons.keys()].map((showId) => ({
        show_id: showId,
        synced_at: wroteAt,
        seasons_fetched_at: wroteAt,
      })),
      { onConflict: "show_id" }
    );
    if (error) return { skipped: error.message, upserts: merged.upserts.length };
  }

  const subscribers = shows.map((show) => {
    const pref = prefs.get(show.userId);
    const clock = (value: unknown) =>
      typeof value === "string" && value ? value : now.toISOString();
    return {
      userId: show.userId,
      showId: show.showId,
      showName: show.showName,
      trackedAt: show.trackedAt,
      announced: pref ? pref.season_announced === true : true,
      announcedAt: clock(pref?.season_announced_at),
      week: pref ? pref.season_week === true : true,
      premiere: pref ? pref.season_premiere === true : true,
      premiereEnabledAt: clock(pref?.season_premiere_at),
    };
  });

  let already: { user_id: string; show_id: number; season: number; kind: SeasonAlertKind }[] = [];
  if (showIds.length > 0) {
    try {
      already = (await selectIn(showIds, (chunk, from, to) =>
        db
          .from("season_alerts_sent")
          .select("user_id, show_id, season, kind")
          .in("show_id", chunk)
          .order("show_id")
          .order("user_id")
          .order("season")
          .order("kind")
          .range(from, to)
      )) as unknown as typeof already;
    } catch (err) {
      return { skipped: errorText(err), upserts: merged.upserts.length };
    }
  }

  const due = seasonAlertsDue(
    merged.seasons,
    subscribers,
    already.map((row) => ({
      userId: row.user_id,
      showId: row.show_id,
      season: row.season,
      kind: row.kind,
    })),
    now
  );
  if (due.length === 0) {
    return { sent: 0, due: 0, upserts: merged.upserts.length, snapshotted: freshSeasons.size };
  }

  const dueUserIds = [...new Set(due.map((send) => send.userId))];
  let tokenRows: Row[];
  try {
    tokenRows = await readTokens(db, dueUserIds);
  } catch (err) {
    return { skipped: errorText(err), due: due.length };
  }
  const tokensByUser = tokensByUserFrom(
    tokenRows as unknown as { user_id: string; token: string }[]
  );
  const deliverable = due.filter((send) => (tokensByUser.get(send.userId) ?? []).length > 0);
  if (deliverable.length === 0) {
    return {
      sent: 0,
      due: due.length,
      waitingForToken: due.length,
      upserts: merged.upserts.length,
    };
  }

  let claimed: Set<string>;
  try {
    claimed = await claimSeasons(db, deliverable);
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err), due: due.length };
  }
  const mine = deliverable.filter((send) =>
    claimed.has(`${send.userId}:${send.showId}:${send.season}:${send.kind}`)
  );
  if (mine.length === 0) {
    return { sent: 0, due: due.length, claimed: 0, upserts: merged.upserts.length };
  }

  const dead: string[] = [];
  let delivered = 0;
  let batch: { send: SeasonAlertSend; token: string }[] = [];
  let batchSends: SeasonAlertSend[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    const chunk = batch;
    const sends = batchSends;
    batch = [];
    batchSends = [];
    const messages: ExpoMessage[] = chunk.map((item) => ({
      to: item.token,
      sound: "default",
      title: item.send.title,
      body: item.send.body,
      data: { url: item.send.url },
    }));
    try {
      const posted = await postExpo(messages);
      if (!posted.ok) {
        await releaseSeasons(db, sends);
        return;
      }
      delivered += chunk.length;
      posted.tickets?.forEach((ticket, index) => {
        if (ticket.status === "error" && ticket.details?.error === "DeviceNotRegistered") {
          dead.push(chunk[index].token);
        }
      });
    } catch {
      await releaseSeasons(db, sends);
    }
  };
  for (const send of mine) {
    const tokens = tokensByUser.get(send.userId) ?? [];
    if (batch.length + tokens.length > EXPO_CHUNK && batch.length > 0) await flush();
    for (const token of tokens) batch.push({ send, token });
    batchSends.push(send);
  }
  await flush();

  if (dead.length > 0) {
    await deleteTokens(db, dead);
  }

  const counts = { announced: 0, week: 0, premiere: 0 };
  for (const send of mine) counts[send.kind] += 1;
  return {
    sent: delivered,
    due: due.length,
    claimed: mine.length,
    waitingForToken: due.length - deliverable.length,
    upserts: merged.upserts.length,
    snapshotted: freshSeasons.size,
    ...counts,
  };
}

/**
 * Deletes files queued in storage_cleanup (photos of deleted comments and
 * deleted accounts). SQL can no longer remove storage files directly, so the
 * database queues the paths and this job removes them through the Storage
 * API. Best effort: a failure leaves the rows queued for the next run.
 */
async function processStorageCleanup(db: SupabaseClient): Promise<number> {
  const { data, error } = await db
    .from("storage_cleanup")
    .select("bucket_id, name")
    .order("queued_at", { ascending: true })
    .limit(500);
  if (error || !data || data.length === 0) return 0;
  const byBucket = new Map<string, string[]>();
  for (const row of data) {
    const list = byBucket.get(row.bucket_id as string) ?? [];
    list.push(row.name as string);
    byBucket.set(row.bucket_id as string, list);
  }
  let removed = 0;
  for (const [bucket, names] of byBucket) {
    for (let i = 0; i < names.length; i += 100) {
      const chunk = names.slice(i, i + 100);
      const { error: removeErr } = await db.storage.from(bucket).remove(chunk);
      if (removeErr) continue;
      const { error: dequeueErr } = await db
        .from("storage_cleanup")
        .delete()
        .eq("bucket_id", bucket)
        .in("name", chunk);
      if (!dequeueErr) removed += chunk.length;
    }
  }
  return removed;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  const secret = Deno.env.get("NOTIFY_SECRET");
  if (!secret || req.headers.get("x-notify-secret") !== secret) {
    return json({ error: "unauthorized" }, 401);
  }

  const db = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  try {
    await processStorageCleanup(db);
  } catch {
    // Never block alerts on file cleanup. The queue is retried next run.
  }

  try {
    // Markers older than the lookback can never block a send again.
    await db
      .from("episode_alerts_sent")
      .delete()
      .lt("sent_at", new Date(Date.now() - SENT_KEEP_MS).toISOString());
  } catch {
    // Pruning is housekeeping only.
  }

  let prefs: Row[];
  try {
    prefs = await selectAll((from, to) =>
      db
        .from("notification_prefs")
        .select("user_id, enabled_at")
        .eq("episode_alerts", true)
        .order("user_id")
        .range(from, to)
    );
  } catch (err) {
    return json({ error: errorText(err) }, 500);
  }
  if (prefs.length === 0) return json({ sent: 0, refreshed: 0 });

  const enabledAt = new Map(prefs.map((p) => [p.user_id as string, p.enabled_at as string]));
  const userIds = [...enabledAt.keys()];

  let shows: Row[];
  try {
    shows = await selectIn(userIds, (chunk, from, to) =>
      db
        .from("tracked_shows")
        .select("user_id, show_id, name, tracked_at")
        .in("user_id", chunk)
        .order("user_id")
        .order("show_id")
        .range(from, to)
    );
  } catch (err) {
    return json({ error: errorText(err) }, 500);
  }
  if (shows.length === 0) return json({ sent: 0, refreshed: 0 });

  const trackedShows: TrackedShow[] = shows.map((show) => ({
    userId: show.user_id as string,
    showId: show.show_id as number,
    showName: (show.name as string) || "A show you follow",
    trackedAt: show.tracked_at as string,
  }));
  const freshSeasons = new Map<number, SeasonObservation[]>();
  const finish = async (body: Record<string, unknown>, status = 200) => {
    let seasons: Record<string, unknown>;
    try {
      seasons = await deliverSeasonAlerts(db, trackedShows, freshSeasons, new Date());
    } catch (err) {
      seasons = { error: err instanceof Error ? err.message : String(err) };
    }
    return json({ ...body, seasons }, status);
  };

  const showIds = [...new Set(shows.map((s) => s.show_id as number))];
  let fetches: Row[] = [];
  try {
    fetches = await selectIn(showIds, (chunk, from, to) =>
      db
        .from("show_schedule_fetches")
        .select("show_id, fetched_at")
        .in("show_id", chunk)
        .order("show_id")
        .range(from, to)
    );
  } catch {
    // Unknown fetch times count as stale; REFRESH_CAP still bounds the work.
  }
  const fetchedAt = new Map(
    fetches.map((f) => [f.show_id as number, Date.parse(f.fetched_at as string)])
  );
  const staleBefore = Date.now() - STALE_MS;
  const stale = showIds
    .filter((id) => (fetchedAt.get(id) ?? 0) < staleBefore)
    .sort((a, b) => (fetchedAt.get(a) ?? 0) - (fetchedAt.get(b) ?? 0))
    .slice(0, REFRESH_CAP);

  let refreshed = 0;
  for (const showId of stale) {
    try {
      const rows = await refreshShow(showId);
      if (rows) {
        await replaceShowEpisodes(db, showId, rows.episodes);
        if (rows.seasons) freshSeasons.set(showId, rows.seasons);
        refreshed += 1;
      }
    } catch {
      // One show failing leaves last time's dates in place. The next run retries.
    }
    await new Promise((r) => setTimeout(r, TVMAZE_GAP_MS));
  }

  const now = new Date();
  const since = new Date(now.getTime() - ALERT_LOOKBACK_MS).toISOString();
  let aired: Row[];
  try {
    aired = await selectAll((from, to) =>
      db
        .from("tracked_episodes")
        .select("show_id, season, episode, name, airstamp")
        .gte("airstamp", since)
        .lte("airstamp", now.toISOString())
        .order("show_id")
        .order("season")
        .order("episode")
        .range(from, to)
    );
  } catch (err) {
    return finish({ error: errorText(err), refreshed }, 500);
  }

  const airedShows = [...new Set(aired.map((e) => e.show_id as number))];
  let already: { user_id: string; show_id: number; season: number; episode: number }[] = [];
  if (airedShows.length > 0) {
    // A marker is written after its episode airs, so anything sent before
    // the lookback (less a day of slack) cannot match an episode in it.
    const sentSince = new Date(now.getTime() - ALERT_LOOKBACK_MS - 86_400_000).toISOString();
    try {
      already = (await selectIn(airedShows, (chunk, from, to) =>
        db
          .from("episode_alerts_sent")
          .select("user_id, show_id, season, episode")
          .in("show_id", chunk)
          .gte("sent_at", sentSince)
          .order("show_id")
          .order("user_id")
          .order("season")
          .order("episode")
          .range(from, to)
      )) as unknown as typeof already;
    } catch {
      // The claim step still blocks repeats, so carry on without markers.
    }
  }

  const due = alertsDue(
    aired.map((e) => ({
      showId: e.show_id as number,
      season: e.season as number,
      episode: e.episode as number,
      name: (e.name as string) ?? "",
      airstamp: e.airstamp as string,
    })),
    shows.map((s) => ({
      userId: s.user_id as string,
      showId: s.show_id as number,
      showName: (s.name as string) || "A show you follow",
      enabledAt: enabledAt.get(s.user_id as string) ?? now.toISOString(),
      trackedAt: s.tracked_at as string,
    })),
    already.map((s) => ({
      userId: s.user_id,
      showId: s.show_id,
      season: s.season,
      episode: s.episode,
    })),
    now
  );
  if (due.length === 0) return finish({ sent: 0, refreshed, due: 0 });

  const dueUserIds = [...new Set(due.map((s) => s.userId))];
  let tokenRows: Row[];
  try {
    tokenRows = await readTokens(db, dueUserIds);
  } catch (err) {
    return finish({ error: errorText(err), refreshed }, 500);
  }
  const tokensByUser = new Map<string, string[]>();
  for (const row of tokenRows) {
    const token = row.token as string;
    if (!token.startsWith("ExponentPushToken")) continue;
    const list = tokensByUser.get(row.user_id as string) ?? [];
    list.push(token);
    tokensByUser.set(row.user_id as string, list);
  }

  // No token yet: don't claim. The next run retries until the episode
  // leaves the lookback, which covers a phone that registers a few minutes late.
  const deliverable = due.filter((s) => (tokensByUser.get(s.userId) ?? []).length > 0);
  if (deliverable.length === 0) {
    return finish({ sent: 0, refreshed, due: due.length, waitingForToken: due.length });
  }

  let claimed: Set<string>;
  try {
    claimed = await claim(db, deliverable);
  } catch (err) {
    return finish({ error: String(err), refreshed }, 500);
  }
  const mine = deliverable.filter((s) =>
    claimed.has(`${s.userId}:${s.showId}:${s.season}:${s.episode}`)
  );
  if (mine.length === 0) return finish({ sent: 0, refreshed, due: due.length });

  const dead: string[] = [];
  let delivered = 0;
  let batch: Outbound[] = [];
  let batchSends: AlertSend[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    const chunk = batch;
    const sends = batchSends;
    batch = [];
    batchSends = [];
    try {
      const result = await sendChunk(db, chunk);
      delivered += result.delivered;
      dead.push(...result.dead);
    } catch {
      await release(db, sends);
    }
  };
  for (const send of mine) {
    const tokens = tokensByUser.get(send.userId) ?? [];
    if (batch.length + tokens.length > EXPO_CHUNK && batch.length > 0) await flush();
    for (const token of tokens) batch.push({ send, token });
    batchSends.push(send);
  }
  await flush();

  if (dead.length > 0) {
    await deleteTokens(db, dead);
  }

  return finish({
    sent: delivered,
    refreshed,
    due: due.length,
    claimed: mine.length,
    waitingForToken: due.length - deliverable.length,
  });
});
