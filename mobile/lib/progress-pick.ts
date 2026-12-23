/**
 * The "Where are you up to?" question asked right after a show is added.
 * Pure, so the season and episode lists can be tested without React Native.
 *
 * Only aired, regular episodes are offered: season 0 is specials, and an
 * episode that has not aired yet cannot have been watched. markUpTo applies
 * the same aired-only rule when it writes.
 */

export interface PickEpisode {
  id: number;
  season: number;
  number: number;
  airstamp: string | null;
  watched_at: string | null;
}

export interface PickSeason {
  season: number;
  episodes: { id: number; number: number }[];
}

function aired(e: PickEpisode, now: number): boolean {
  if (e.season < 1 || !e.airstamp) return false;
  const t = Date.parse(e.airstamp);
  return Number.isFinite(t) && t <= now;
}

/** Seasons with at least one aired episode, in order, episodes in order. */
export function pickSeasons(
  episodes: PickEpisode[],
  now: number = Date.now()
): PickSeason[] {
  const bySeason = new Map<number, { id: number; number: number }[]>();
  for (const e of episodes) {
    if (!aired(e, now)) continue;
    const list = bySeason.get(e.season) ?? [];
    list.push({ id: e.id, number: e.number });
    bySeason.set(e.season, list);
  }
  return [...bySeason.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([season, eps]) => ({
      season,
      episodes: eps.sort((a, b) => a.number - b.number),
    }));
}

/**
 * Worth asking only when there is a real choice: at least two aired episodes
 * and nothing marked yet. A brand-new show (one episode out) starts at the
 * start anyway, and a show that already has progress (a re-add after an
 * import, say) should not have it questioned.
 */
export function shouldAskProgress(
  episodes: PickEpisode[],
  now: number = Date.now()
): boolean {
  if (episodes.some((e) => e.watched_at)) return false;
  let count = 0;
  for (const e of episodes) {
    if (aired(e, now) && ++count >= 2) return true;
  }
  return false;
}
