/**
 * When to show Apple's "Enjoying TV App?" rating sheet.
 *
 * Only after a happy moment the person made themselves: finishing a show, or
 * passing a round number of watched episodes with a single tap. Never in the
 * first days, and rarely. Apple also caps the sheet at three times a year and
 * may show nothing at all, so this only decides when it is worth asking.
 */

export type ReviewTrigger = "finish" | "milestone";

/** Watched-episode counts worth a "nice, that's a lot of TV" moment. */
export const REVIEW_MILESTONES = [25, 50, 100, 250, 500, 1000];
/** New installs settle in first; a fresh import is not a happy moment. */
export const REVIEW_MIN_AGE_DAYS = 3;
/** Space between asks, so a busy week of finishes asks once. */
export const REVIEW_GAP_DAYS = 120;
/** Lifetime cap. After three asks the answer is clear either way. */
export const REVIEW_MAX_ASKS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

export function shouldAskForReview(input: {
  trigger: ReviewTrigger;
  now: Date;
  firstSeenAt: string | null;
  lastAskedAt: string | null;
  askCount: number;
  /** Watched episodes after this mark. Only read for "milestone". */
  watchedCount: number;
}): boolean {
  const now = input.now.getTime();
  const firstSeen = input.firstSeenAt ? Date.parse(input.firstSeenAt) : NaN;
  if (Number.isNaN(firstSeen)) return false;
  if (now - firstSeen < REVIEW_MIN_AGE_DAYS * DAY_MS) return false;
  if (input.askCount >= REVIEW_MAX_ASKS) return false;
  if (input.lastAskedAt) {
    const last = Date.parse(input.lastAskedAt);
    if (!Number.isNaN(last) && now - last < REVIEW_GAP_DAYS * DAY_MS) return false;
  }
  if (input.trigger === "milestone") {
    return REVIEW_MILESTONES.includes(input.watchedCount);
  }
  return true;
}
