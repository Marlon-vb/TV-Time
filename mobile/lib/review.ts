import { getSetting, setSetting } from "./db";
import { countWatchedEpisodes } from "./repo";
import { shouldAskForReview, type ReviewTrigger } from "./review-prompt";

const FIRST_SEEN_KEY = "review_first_seen";
const LAST_ASKED_KEY = "review_last_asked";
const ASK_COUNT_KEY = "review_ask_count";

/** Call once per launch. Starts the "settle in first" clock. */
export function noteFirstSeen(): void {
  try {
    if (!getSetting(FIRST_SEEN_KEY)) setSetting(FIRST_SEEN_KEY, new Date().toISOString());
  } catch {
    // Settings not ready; the next launch tries again.
  }
}

/**
 * Show Apple's rating sheet if this moment earns it. Never throws: a rating
 * prompt must not get in the way of marking an episode.
 */
export async function maybeAskForReview(trigger: ReviewTrigger): Promise<void> {
  try {
    const askCount = Number(getSetting(ASK_COUNT_KEY) ?? "0") || 0;
    const ask = shouldAskForReview({
      trigger,
      now: new Date(),
      firstSeenAt: getSetting(FIRST_SEEN_KEY),
      lastAskedAt: getSetting(LAST_ASKED_KEY),
      askCount,
      watchedCount: trigger === "milestone" ? countWatchedEpisodes() : 0,
    });
    if (!ask) return;
    // Loaded here so a build without the native module still runs.
    const StoreReview = await import("expo-store-review");
    if (!(await StoreReview.isAvailableAsync())) return;
    setSetting(LAST_ASKED_KEY, new Date().toISOString());
    setSetting(ASK_COUNT_KEY, String(askCount + 1));
    // Let the checkmark animation land before the sheet slides up.
    await new Promise((resolve) => setTimeout(resolve, 800));
    await StoreReview.requestReview();
  } catch {
    // No sheet this time.
  }
}
