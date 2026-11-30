/**
 * Which new-season pushes to send, and how a TVmaze season list becomes one.
 *
 * Three alerts, each once per user per show per season:
 *   announced  — a season number showed up after we had already snapshotted
 *                that show's season list
 *   week       — the premiere is about seven days away
 *   premiere   — the first episode's air time has passed, inside the lookback
 *
 * The first snapshot of a show is backlog. Seasons already listed then are
 * marked baseline and never produce an "announced" push, so the job's first
 * runs do not tell everyone that old seasons are official. Week and premiere
 * alerts do not need that snapshot: they only fire inside a short window, so
 * a season that aired last year stays quiet on its own.
 *
 * Air times are absolute instants. An airstamp from TVmaze is used as-is, so
 * "one week" is seven days of real time and "out now" is the moment the
 * episode airs, in every timezone. A date with no time (TVmaze premiereDate
 * or airdate, and no airstamp) is treated as unknown unless the show's
 * network timezone is known. In that case the premiere instant is the start
 * of the next calendar day in that zone: the listed day has ended, and the
 * alert is not sent at UTC midnight, which would be early for a lot of the US.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;

/** How long after we first see a season we will still send "is official". */
export const SEASON_ANNOUNCE_LOOKBACK_MS = 7 * DAY_MS;

/** Same window as episode alerts: a missed run still catches premiere night. */
export const SEASON_PREMIERE_LOOKBACK_MS = 36 * 60 * 60 * 1000;

/** "Starts in one week" is seven days before the premiere instant. */
export const WEEK_BEFORE_MS = 7 * DAY_MS;

/**
 * The cron is every 15 minutes, but a stalled job should still land the
 * alert. Inside this slack the copy stays honest: six to eight days out.
 */
export const WEEK_SLACK_MS = DAY_MS;

export type SeasonAlertKind = "announced" | "week" | "premiere";

export interface SeasonObservation {
  season: number;
  /** UTC ISO of the premiere, or null when TVmaze has no usable air time. */
  premiereAt: string | null;
}

export interface IncomingSeason extends SeasonObservation {
  showId: number;
  /**
   * True when this row came from a fresh TVmaze fetch. A null premiere then
   * means the date is unknown now, and replaces a date we stored earlier.
   * A non-authoritative null (the episode row simply is not in the table)
   * must not wipe a date the seasons list already gave us.
   */
  authoritative: boolean;
}

export interface SeasonSnapshot {
  showId: number;
  season: number;
  premiereAt: string | null;
  firstSeenAt: string;
  /** Already on the schedule the first time we looked. Never announced. */
  baseline: boolean;
}

export interface SeasonSubscriber {
  userId: string;
  showId: number;
  showName: string;
  /** When they followed the show. */
  trackedAt: string;
  announced: boolean;
  /** When they last turned this alert on. */
  announcedAt: string;
  week: boolean;
  premiere: boolean;
  /** When they last turned the "season is out" alert on. */
  premiereEnabledAt: string;
}

export interface SentSeasonAlert {
  userId: string;
  showId: number;
  season: number;
  kind: SeasonAlertKind;
}

export interface SeasonAlertSend {
  userId: string;
  showId: number;
  showName: string;
  season: number;
  kind: SeasonAlertKind;
  premiereAt: string | null;
  title: string;
  body: string;
  /** Existing notification tap handler opens this route. */
  url: string;
}

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

export function seasonAlertCopy(kind: SeasonAlertKind, season: number): string {
  switch (kind) {
    case "announced":
      return `Season ${season} is official`;
    case "week":
      return `Season ${season} starts in one week`;
    case "premiere":
      return `Season ${season} is out now`;
  }
}

export function seasonAlertUrl(showId: number): string {
  return `/show/${showId}`;
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function nextCalendarDay(
  year: number,
  month: number,
  day: number
): { year: number; month: number; day: number } | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return null;
  }
  const next = new Date(utc.getTime() + DAY_MS);
  return {
    year: next.getUTCFullYear(),
    month: next.getUTCMonth() + 1,
    day: next.getUTCDate(),
  };
}

/**
 * Wall-clock parts of an instant in an IANA zone. Returns null for a zone
 * Intl does not recognize. Some engines report midnight as hour 24 on the
 * previous date; that is folded into 00:00 on the next calendar day.
 */
function wallClock(instant: Date, timeZone: string): WallClock | null {
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return null;
  }
  const map: Record<string, string> = {};
  for (const part of fmt.formatToParts(instant)) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  let year = Number(map.year);
  let month = Number(map.month);
  let day = Number(map.day);
  let hour = Number(map.hour);
  const minute = Number(map.minute);
  const second = Number(map.second);
  if (![year, month, day, hour, minute, second].every((n) => Number.isFinite(n))) {
    return null;
  }
  if (hour === 24) {
    hour = 0;
    const rolled = nextCalendarDay(year, month, day);
    if (!rolled) return null;
    year = rolled.year;
    month = rolled.month;
    day = rolled.day;
  }
  return { year, month, day, hour, minute, second };
}

function zoneOffsetMs(instant: Date, timeZone: string): number | null {
  const wall = wallClock(instant, timeZone);
  if (!wall) return null;
  const asUtc = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second
  );
  return asUtc - instant.getTime();
}

/** Interpret a wall clock in `timeZone` as a UTC instant. */
function wallClockToUtc(wall: WallClock, timeZone: string): Date | null {
  const desired = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second
  );
  let utc = desired;
  for (let i = 0; i < 3; i++) {
    const offset = zoneOffsetMs(new Date(utc), timeZone);
    if (offset == null) return null;
    const next = desired - offset;
    if (next === utc) break;
    utc = next;
  }
  const result = new Date(utc);
  const back = wallClock(result, timeZone);
  if (
    !back ||
    back.year !== wall.year ||
    back.month !== wall.month ||
    back.day !== wall.day ||
    back.hour !== wall.hour ||
    back.minute !== wall.minute ||
    back.second !== wall.second
  ) {
    return null;
  }
  return result;
}

/**
 * Premiere instant for a calendar date that has no air time.
 * Null when the zone is missing, the date is not a real day, or the zone
 * name is not one Intl knows. Callers then leave the premiere unknown.
 */
export function premiereInstantFromDate(
  ymd: string,
  timeZone: string | null
): string | null {
  if (!timeZone) return null;
  const match = YMD.exec(ymd);
  if (!match) return null;
  const next = nextCalendarDay(Number(match[1]), Number(match[2]), Number(match[3]));
  if (!next) return null;
  const utc = wallClockToUtc(
    { ...next, hour: 0, minute: 0, second: 0 },
    timeZone
  );
  return utc ? utc.toISOString() : null;
}

function canonicalAirstamp(value: unknown): string | null {
  if (typeof value !== "string" || !value.includes("T")) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function dateOnlyInstant(value: unknown, timeZone: string | null): string | null {
  if (typeof value !== "string") return null;
  return premiereInstantFromDate(value, timeZone);
}

function premiereFromEpisode(
  episode: Record<string, unknown>,
  timeZone: string | null
): string | null {
  return (
    canonicalAirstamp(episode.airstamp) ?? dateOnlyInstant(episode.airdate, timeZone)
  );
}

/**
 * Season numbers worth alerting on, from a TVmaze embed.
 * Season 0 is specials and is ignored. The premiere is episode 1's airstamp
 * when it has one, otherwise the first regular episode's airstamp, otherwise
 * a date-only air date or the season's premiereDate in the network timezone.
 */
export function observeSeasons(
  episodes: unknown,
  seasons: unknown,
  timeZone: string | null
): SeasonObservation[] {
  const bySeason = new Map<number, { number: number; premiereAt: string | null }>();

  const consider = (season: number, number: number, premiereAt: string | null) => {
    if (!Number.isInteger(season) || season < 1) return;
    if (!Number.isInteger(number) || number < 1) return;
    const prev = bySeason.get(season);
    if (
      !prev ||
      number < prev.number ||
      (number === prev.number && premiereAt && !prev.premiereAt)
    ) {
      bySeason.set(season, { number, premiereAt });
    }
  };

  if (Array.isArray(episodes)) {
    for (const raw of episodes) {
      if (!raw || typeof raw !== "object") continue;
      const episode = raw as Record<string, unknown>;
      if (typeof episode.season !== "number" || typeof episode.number !== "number") {
        continue;
      }
      consider(
        episode.season,
        episode.number,
        premiereFromEpisode(episode, timeZone)
      );
    }
  }

  if (Array.isArray(seasons)) {
    for (const raw of seasons) {
      if (!raw || typeof raw !== "object") continue;
      const season = raw as Record<string, unknown>;
      if (typeof season.number !== "number" || !Number.isInteger(season.number)) continue;
      if (season.number < 1) continue;
      const fromSeason = dateOnlyInstant(season.premiereDate, timeZone);
      const prev = bySeason.get(season.number);
      if (!prev) {
        bySeason.set(season.number, {
          number: Number.POSITIVE_INFINITY,
          premiereAt: fromSeason,
        });
      } else if (!prev.premiereAt && fromSeason) {
        prev.premiereAt = fromSeason;
      }
    }
  }

  return [...bySeason.entries()]
    .map(([season, info]) => ({ season, premiereAt: info.premiereAt }))
    .sort((a, b) => a.season - b.season);
}

function sameInstant(a: string | null, b: string | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const left = Date.parse(a);
  const right = Date.parse(b);
  return Number.isFinite(left) && left === right;
}

function seasonKey(showId: number, season: number): string {
  return `${showId}:${season}`;
}

function collapseIncoming(incoming: IncomingSeason[]): IncomingSeason[] {
  const map = new Map<string, IncomingSeason>();
  for (const row of incoming) {
    if (!Number.isInteger(row.season) || row.season < 1) continue;
    if (!Number.isInteger(row.showId) || row.showId <= 0) continue;
    const key = seasonKey(row.showId, row.season);
    const prev = map.get(key);
    if (!prev) {
      map.set(key, row);
      continue;
    }
    if (row.authoritative && !prev.authoritative) {
      map.set(key, row);
      continue;
    }
    if (!row.authoritative && prev.authoritative) continue;
    if (row.premiereAt && !prev.premiereAt) map.set(key, row);
  }
  return [...map.values()];
}

function resolvePremiere(prev: string | null, row: IncomingSeason): string | null {
  if (row.authoritative) return row.premiereAt;
  if (row.premiereAt) return row.premiereAt;
  return prev;
}

export interface MergedSeasons {
  /** Every season we know for the shows in `existing` and `incoming`. */
  seasons: SeasonSnapshot[];
  /** New rows, and rows whose premiere instant changed. */
  upserts: SeasonSnapshot[];
}

/**
 * Merge this run's observations into the stored seasons.
 *
 * `seasonsFetchedBefore` is the set of shows whose TVmaze season list was
 * applied on an earlier run. Until that has happened, every season we learn
 * is baseline: the first look is the backlog, including a season that has a
 * number but no episodes yet. After that, a new season number is an
 * announcement.
 */
export function mergeSeasonSnapshots(
  existing: SeasonSnapshot[],
  incoming: IncomingSeason[],
  seasonsFetchedBefore: ReadonlySet<number>,
  now: Date
): MergedSeasons {
  // Seasons missing from this payload stay in `existing`. Deleting them would
  // announce the same season again the next time TVmaze listed it.
  const seasons: SeasonSnapshot[] = existing.map((row) => ({ ...row }));
  const byKey = new Map(seasons.map((row) => [seasonKey(row.showId, row.season), row]));
  const upserts: SeasonSnapshot[] = [];
  const seenAt = now.toISOString();

  for (const row of collapseIncoming(incoming)) {
    const key = seasonKey(row.showId, row.season);
    const prev = byKey.get(key);
    if (!prev) {
      const created: SeasonSnapshot = {
        showId: row.showId,
        season: row.season,
        premiereAt: row.premiereAt,
        firstSeenAt: seenAt,
        baseline: !seasonsFetchedBefore.has(row.showId),
      };
      seasons.push(created);
      byKey.set(key, created);
      upserts.push(created);
      continue;
    }
    const premiereAt = resolvePremiere(prev.premiereAt, row);
    if (sameInstant(prev.premiereAt, premiereAt)) continue;
    prev.premiereAt = premiereAt;
    upserts.push({ ...prev });
  }

  seasons.sort((a, b) => a.showId - b.showId || a.season - b.season);
  return { seasons, upserts };
}

const KIND_ORDER: Record<SeasonAlertKind, number> = {
  announced: 0,
  week: 1,
  premiere: 2,
};

function sentKey(
  userId: string,
  showId: number,
  season: number,
  kind: SeasonAlertKind
): string {
  return `${userId}:${showId}:${season}:${kind}`;
}

/**
 * One row per user per show per season per kind. Order is kind, then air
 * time, then show, then user, so a test can depend on it. The database claim
 * is still what stops a second send when two runs overlap.
 */
export function seasonAlertsDue(
  seasons: SeasonSnapshot[],
  subscribers: SeasonSubscriber[],
  alreadySent: SentSeasonAlert[],
  now: Date,
  announceLookbackMs = SEASON_ANNOUNCE_LOOKBACK_MS,
  premiereLookbackMs = SEASON_PREMIERE_LOOKBACK_MS
): SeasonAlertSend[] {
  const sent = new Set(
    alreadySent.map((row) => sentKey(row.userId, row.showId, row.season, row.kind))
  );
  const byShow = new Map<number, SeasonSubscriber[]>();
  for (const sub of subscribers) {
    const list = byShow.get(sub.showId);
    if (list) list.push(sub);
    else byShow.set(sub.showId, [sub]);
  }

  const nowMs = now.getTime();
  const out: SeasonAlertSend[] = [];

  for (const season of seasons) {
    const subs = byShow.get(season.showId);
    if (!subs) continue;
    const seenMs = Date.parse(season.firstSeenAt);
    const premiereMs = season.premiereAt ? Date.parse(season.premiereAt) : NaN;
    const premiereKnown = Number.isFinite(premiereMs);
    const alreadyAired = premiereKnown && premiereMs <= nowMs;

    for (const sub of subs) {
      const trackedMs = Date.parse(sub.trackedAt);
      if (!Number.isFinite(trackedMs)) continue;
      const showName = sub.showName || "A show you follow";

      const push = (kind: SeasonAlertKind) => {
        if (sent.has(sentKey(sub.userId, season.showId, season.season, kind))) return;
        out.push({
          userId: sub.userId,
          showId: season.showId,
          showName,
          season: season.season,
          kind,
          premiereAt: season.premiereAt,
          title: showName,
          body: seasonAlertCopy(kind, season.season),
          url: seasonAlertUrl(season.showId),
        });
      };

      if (
        sub.announced &&
        !season.baseline &&
        Number.isFinite(seenMs) &&
        seenMs <= nowMs &&
        nowMs - seenMs <= announceLookbackMs &&
        seenMs >= Date.parse(sub.announcedAt) &&
        seenMs >= trackedMs &&
        !alreadyAired
      ) {
        push("announced");
      }

      const untilPremiere = premiereMs - nowMs;
      // The switch's own clock is not consulted. The premiere is still in the
      // future, so turning this alert on during the window should still send.
      if (
        sub.week &&
        premiereKnown &&
        untilPremiere >= WEEK_BEFORE_MS - WEEK_SLACK_MS &&
        untilPremiere <= WEEK_BEFORE_MS + WEEK_SLACK_MS
      ) {
        push("week");
      }

      const enabledMs = Date.parse(sub.premiereEnabledAt);
      if (
        sub.premiere &&
        premiereKnown &&
        premiereMs <= nowMs &&
        nowMs - premiereMs <= premiereLookbackMs &&
        Number.isFinite(enabledMs) &&
        premiereMs >= enabledMs &&
        premiereMs >= trackedMs
      ) {
        push("premiere");
      }
    }
  }

  out.sort(
    (a, b) =>
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      (a.premiereAt ?? "").localeCompare(b.premiereAt ?? "") ||
      a.showId - b.showId ||
      a.season - b.season ||
      a.userId.localeCompare(b.userId)
  );
  return out;
}
