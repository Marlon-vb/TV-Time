import { describe, expect, it } from "vitest";
import { pickSeasons, shouldAskProgress, type PickEpisode } from "../progress-pick";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const PAST = "2026-01-01T00:00:00Z";
const FUTURE = "2027-06-01T00:00:00Z";

function ep(
  id: number,
  season: number,
  number: number,
  airstamp: string | null = PAST,
  watched_at: string | null = null
): PickEpisode {
  return { id, season, number, airstamp, watched_at };
}

describe("pickSeasons", () => {
  it("groups aired episodes by season, in order", () => {
    const seasons = pickSeasons(
      [ep(5, 2, 2), ep(1, 1, 1), ep(4, 2, 1), ep(2, 1, 2)],
      NOW
    );
    expect(seasons).toEqual([
      { season: 1, episodes: [{ id: 1, number: 1 }, { id: 2, number: 2 }] },
      { season: 2, episodes: [{ id: 4, number: 1 }, { id: 5, number: 2 }] },
    ]);
  });

  it("leaves out specials, unaired and undated episodes", () => {
    const seasons = pickSeasons(
      [ep(1, 1, 1), ep(2, 0, 1), ep(3, 1, 2, FUTURE), ep(4, 1, 3, null), ep(5, 2, 1, FUTURE)],
      NOW
    );
    expect(seasons).toEqual([{ season: 1, episodes: [{ id: 1, number: 1 }] }]);
  });
});

describe("shouldAskProgress", () => {
  it("asks when two or more episodes have aired", () => {
    expect(shouldAskProgress([ep(1, 1, 1), ep(2, 1, 2)], NOW)).toBe(true);
  });

  it("skips a show with only one aired episode", () => {
    expect(shouldAskProgress([ep(1, 1, 1), ep(2, 1, 2, FUTURE)], NOW)).toBe(false);
  });

  it("skips a show that already has progress", () => {
    expect(
      shouldAskProgress([ep(1, 1, 1, PAST, PAST), ep(2, 1, 2), ep(3, 1, 3)], NOW)
    ).toBe(false);
  });

  it("does not count specials", () => {
    expect(shouldAskProgress([ep(1, 0, 1), ep(2, 0, 2), ep(3, 1, 1)], NOW)).toBe(false);
  });
});
