/**
 * A tiny signal for "the local data changed underneath you": a background
 * sync finished, or the app came back to the foreground. Screens that load
 * from SQLite on focus also listen here, so a refresh lands without the user
 * having to switch tabs. No React Native imports, so it is unit-testable.
 */

type Listener = () => void;
const listeners = new Set<Listener>();

export function onDataChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitDataChanged(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      /* one broken screen must not stop the others refreshing */
    }
  }
}

/** Minimum time away before coming back triggers a network sync. */
export const RESUME_SYNC_AFTER_MS = 30 * 60 * 1000;

/** Whether a return to the foreground after `awayMs` should sync. */
export function shouldSyncOnResume(awayMs: number): boolean {
  return awayMs >= RESUME_SYNC_AFTER_MS;
}
