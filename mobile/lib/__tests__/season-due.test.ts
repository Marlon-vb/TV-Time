import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  SEASON_ANNOUNCE_LOOKBACK_MS,
  SEASON_PREMIERE_LOOKBACK_MS,
  WEEK_BEFORE_MS,
  WEEK_SLACK_MS,
  mergeSeasonSnapshots,
  observeSeasons,
  premiereInstantFromDate,
  seasonAlertsDue,
  type IncomingSeason,
  type SeasonSnapshot,
  type SeasonSubscriber,
} from "../../../supabase/functions/_shared/season-due";

const now = new Date("2026-11-28T18:00:00.000Z");

function sub(extra: Partial<SeasonSubscriber> = {}): SeasonSubscriber {
  return {
    userId: "user-a",
    showId: 1,
    showName: "Example",
    trackedAt: "2026-01-01T00:00:00.000Z",
    announced: true,
    announcedAt: "2026-01-01T00:00:00.000Z",
    week: true,
    premiere: true,
    premiereEnabledAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

function snap(extra: Partial<SeasonSnapshot> = {}): SeasonSnapshot {
  return {
    showId: 1,
    season: 3,
    premiereAt: null,
    firstSeenAt: now.toISOString(),
    baseline: false,
    ...extra,
  };
}

function kinds(extra: Partial<SeasonSnapshot> = {}, sent: { kind: "announced" | "week" | "premiere" }[] = []) {
  return seasonAlertsDue(
    [snap(extra)],
    [sub()],
    sent.map((row) => ({ userId: "user-a", showId: 1, season: extra.season ?? 3, kind: row.kind })),
    now
  ).map((row) => row.kind);
}

describe("premiereInstantFromDate", () => {
  it("waits until the listed day has ended in the network timezone", () => {
    // July is EDT (UTC-4). The day after 15 July starts at 04:00 UTC.
    expect(premiereInstantFromDate("2026-07-15", "America/New_York")).toBe(
      "2026-07-16T04:00:00.000Z"
    );
    // January is EST (UTC-5).
    expect(premiereInstantFromDate("2026-01-15", "America/New_York")).toBe(
      "2026-01-16T05:00:00.000Z"
    );
    // Summer in London is BST (UTC+1): next midnight is 23:00 UTC the same calendar day.
    expect(premiereInstantFromDate("2026-07-15", "Europe/London")).toBe(
      "2026-07-15T23:00:00.000Z"
    );
    expect(premiereInstantFromDate("2026-01-15", "Europe/London")).toBe(
      "2026-01-16T00:00:00.000Z"
    );
  });

  it("follows the US daylight-saving transitions instead of a fixed offset", () => {
    // 2026-03-08 is the spring-forward. Midnight at the end of that day is already EDT.
    expect(premiereInstantFromDate("2026-03-08", "America/New_York")).toBe(
      "2026-03-09T04:00:00.000Z"
    );
    // The day before is still EST, so the next midnight is 05:00 UTC.
    expect(premiereInstantFromDate("2026-03-07", "America/New_York")).toBe(
      "2026-03-08T05:00:00.000Z"
    );
    // 2026-11-01 is the fall-back. The next midnight is EST.
    expect(premiereInstantFromDate("2026-11-01", "America/New_York")).toBe(
      "2026-11-02T05:00:00.000Z"
    );
    expect(premiereInstantFromDate("2026-10-31", "America/New_York")).toBe(
      "2026-11-01T04:00:00.000Z"
    );
  });

  it("leaves the premiere unknown without a timezone or a real date", () => {
    expect(premiereInstantFromDate("2026-07-15", null)).toBeNull();
    expect(premiereInstantFromDate("2026-02-31", "America/New_York")).toBeNull();
    expect(premiereInstantFromDate("15 July 2026", "America/New_York")).toBeNull();
    expect(premiereInstantFromDate("2026-07-15", "Not/AZone")).toBeNull();
  });
});

describe("observeSeasons", () => {
  const episodes = [
    { season: 0, number: 1, airstamp: "2026-01-01T00:00:00.000Z" },
    {
      season: 3,
      number: 1,
      airstamp: "2026-12-15T02:00:00.000Z",
      airdate: "2026-12-15",
    },
    { season: 3, number: 2, airstamp: "2026-12-22T02:00:00.000Z" },
    { season: 4, number: 1, airstamp: null, airdate: "2026-06-01" },
    { season: 4, number: 2, airstamp: "2026-06-08T02:00:00.000Z" },
  ];
  const seasons = [
    { number: 0, premiereDate: "2026-01-01" },
    { number: 3, premiereDate: "2026-12-14" },
    { number: 4, premiereDate: "2026-06-01" },
    { number: 5, premiereDate: null },
    { number: 6, premiereDate: "2026-09-01" },
  ];

  it("uses episode 1's airstamp and ignores specials", () => {
    const found = observeSeasons(episodes, seasons, "America/New_York");
    expect(found.find((row) => row.season === 3)?.premiereAt).toBe(
      "2026-12-15T02:00:00.000Z"
    );
    expect(found.some((row) => row.season === 0)).toBe(false);
  });

  it("does not borrow a later episode's air time when episode 1 is undated", () => {
    const found = observeSeasons(episodes, seasons, "America/New_York");
    // June 1 has ended at the start of June 2 in New York (EDT).
    expect(found.find((row) => row.season === 4)?.premiereAt).toBe(
      "2026-06-02T04:00:00.000Z"
    );
  });

  it("keeps a season that has a number but no date, and dates a shell from premiereDate", () => {
    const found = observeSeasons(episodes, seasons, "America/New_York");
    expect(found.find((row) => row.season === 5)?.premiereAt).toBeNull();
    // September 1 2026 is still EDT.
    expect(found.find((row) => row.season === 6)?.premiereAt).toBe(
      "2026-09-02T04:00:00.000Z"
    );
  });

  it("leaves a date-only premiere unknown when the show has no timezone", () => {
    const found = observeSeasons(episodes, seasons, null);
    expect(found.find((row) => row.season === 4)?.premiereAt).toBeNull();
    expect(found.find((row) => row.season === 6)?.premiereAt).toBeNull();
    expect(found.find((row) => row.season === 3)?.premiereAt).toBe(
      "2026-12-15T02:00:00.000Z"
    );
  });
});

describe("mergeSeasonSnapshots", () => {
  const incoming = (rows: IncomingSeason[]): IncomingSeason[] => rows;

  it("baselines every season on the first seasons fetch, including ones with no episodes", () => {
    const merged = mergeSeasonSnapshots(
      [],
      incoming([
        { showId: 1, season: 2, premiereAt: "2026-05-01T00:00:00.000Z", authoritative: true },
        { showId: 1, season: 3, premiereAt: null, authoritative: true },
      ]),
      new Set(),
      now
    );
    expect(merged.seasons.map((row) => row.baseline)).toEqual([true, true]);
    expect(merged.upserts).toHaveLength(2);
  });

  it("announces a season number that appears after the list was snapshotted", () => {
    const merged = mergeSeasonSnapshots(
      [snap({ season: 2, baseline: true, firstSeenAt: "2026-11-01T00:00:00.000Z" })],
      incoming([{ showId: 1, season: 3, premiereAt: null, authoritative: true }]),
      new Set([1]),
      now
    );
    const added = merged.seasons.find((row) => row.season === 3);
    expect(added?.baseline).toBe(false);
    expect(added?.firstSeenAt).toBe(now.toISOString());
  });

  it("keeps a known premiere when a partial episode read has no air time", () => {
    const merged = mergeSeasonSnapshots(
      [snap({ premiereAt: "2026-12-15T02:00:00.000Z", baseline: true })],
      incoming([{ showId: 1, season: 3, premiereAt: null, authoritative: false }]),
      new Set([1]),
      now
    );
    expect(merged.seasons[0]?.premiereAt).toBe("2026-12-15T02:00:00.000Z");
    expect(merged.upserts).toEqual([]);
  });

  it("replaces the premiere when a fresh fetch says the date moved or was cleared", () => {
    const moved = mergeSeasonSnapshots(
      [snap({ premiereAt: "2026-12-15T02:00:00.000Z", baseline: true })],
      incoming([{ showId: 1, season: 3, premiereAt: "2027-01-05T02:00:00.000Z", authoritative: true }]),
      new Set([1]),
      now
    );
    expect(moved.upserts[0]?.premiereAt).toBe("2027-01-05T02:00:00.000Z");
    expect(moved.seasons[0]?.baseline).toBe(true);

    const cleared = mergeSeasonSnapshots(
      [snap({ premiereAt: "2026-12-15T02:00:00.000Z", baseline: true })],
      incoming([{ showId: 1, season: 3, premiereAt: null, authoritative: true }]),
      new Set([1]),
      now
    );
    expect(cleared.seasons[0]?.premiereAt).toBeNull();
  });

  it("does not drop a season that is missing from one payload", () => {
    const merged = mergeSeasonSnapshots(
      [snap({ season: 2, baseline: true }), snap({ season: 3, baseline: true })],
      incoming([{ showId: 1, season: 2, premiereAt: null, authoritative: true }]),
      new Set([1]),
      now
    );
    expect(merged.seasons.map((row) => row.season)).toEqual([2, 3]);
  });
});

describe("seasonAlertsDue", () => {
  it("does not announce seasons that were already listed when we first looked", () => {
    const due = seasonAlertsDue(
      [
        snap({
          season: 3,
          baseline: true,
          premiereAt: new Date(now.getTime() + 90 * DAY_MS).toISOString(),
        }),
      ],
      [sub()],
      [],
      now
    );
    expect(due).toEqual([]);
  });

  it("announces a new season once, with copy that opens the show", () => {
    const due = seasonAlertsDue([snap({ premiereAt: null })], [sub()], [], now);
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({
      userId: "user-a",
      showId: 1,
      title: "Example",
      body: "Season 3 is official",
      url: "/show/1",
      kind: "announced",
    });
  });

  it("does not announce a season that has already aired, or one we saw too long ago", () => {
    expect(
      kinds({ premiereAt: new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString() })
    ).not.toContain("announced");
    expect(
      kinds({ firstSeenAt: new Date(now.getTime() - SEASON_ANNOUNCE_LOOKBACK_MS - 1).toISOString() })
    ).not.toContain("announced");
  });

  it("stays quiet about a season discovered before the person followed or turned alerts on", () => {
    const seen = "2026-11-20T00:00:00.000Z";
    const due = seasonAlertsDue(
      [snap({ firstSeenAt: seen, premiereAt: null })],
      [
        sub({ trackedAt: "2026-11-27T00:00:00.000Z" }),
        sub({ userId: "user-b", announcedAt: "2026-11-27T00:00:00.000Z" }),
      ],
      [],
      now
    );
    expect(due).toEqual([]);
  });

  it("announces a newly listed season and says it starts in one week when both are true", () => {
    const premiereAt = new Date(now.getTime() + WEEK_BEFORE_MS).toISOString();
    expect(kinds({ premiereAt, baseline: false })).toEqual(["announced", "week"]);
  });

  it("sends the one-week alert only inside the six-to-eight day window", () => {
    const at = (delta: number) =>
      kinds({
        baseline: true,
        premiereAt: new Date(now.getTime() + delta).toISOString(),
      });
    expect(at(WEEK_BEFORE_MS)).toEqual(["week"]);
    expect(at(WEEK_BEFORE_MS - WEEK_SLACK_MS)).toEqual(["week"]);
    expect(at(WEEK_BEFORE_MS + WEEK_SLACK_MS)).toEqual(["week"]);
    expect(at(WEEK_BEFORE_MS - WEEK_SLACK_MS - 1)).toEqual([]);
    expect(at(WEEK_BEFORE_MS + WEEK_SLACK_MS + 1)).toEqual([]);
    expect(at(3 * DAY_MS)).toEqual([]);
  });

  it("uses the updated premiere, and does not send the one-week alert twice", () => {
    const moved = new Date(now.getTime() + WEEK_BEFORE_MS).toISOString();
    expect(kinds({ premiereAt: moved, baseline: true })).toEqual(["week"]);
    expect(
      kinds({ premiereAt: moved, baseline: true }, [{ kind: "week" }])
    ).toEqual([]);
  });

  it("sends the premiere alert when the first episode's air time has passed", () => {
    const aired = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
    const due = seasonAlertsDue(
      [snap({ premiereAt: aired, baseline: true })],
      [sub()],
      [],
      now
    );
    expect(due.map((row) => row.kind)).toEqual(["premiere"]);
    expect(due[0]?.body).toBe("Season 3 is out now");
    expect(due[0]?.url).toBe("/show/1");
  });

  it("does not backfill a premiere that aired before alerts, before the follow, or outside the lookback", () => {
    const recent = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
    const old = new Date(now.getTime() - SEASON_PREMIERE_LOOKBACK_MS - 1).toISOString();
    expect(
      seasonAlertsDue(
        [snap({ premiereAt: recent, baseline: true })],
        [sub({ premiereEnabledAt: now.toISOString() })],
        [],
        now
      )
    ).toEqual([]);
    expect(
      seasonAlertsDue(
        [snap({ premiereAt: recent, baseline: true })],
        [sub({ trackedAt: now.toISOString() })],
        [],
        now
      )
    ).toEqual([]);
    expect(kinds({ premiereAt: old, baseline: true })).toEqual([]);
  });

  it("honors each toggle on its own and skips someone who does not follow the show", () => {
    const premiereAt = new Date(now.getTime() + WEEK_BEFORE_MS).toISOString();
    const season = snap({ premiereAt, baseline: false });
    expect(
      seasonAlertsDue([season], [sub({ announced: false, week: false, premiere: true })], [], now).map(
        (row) => row.kind
      )
    ).toEqual([]);
    expect(
      seasonAlertsDue([season], [sub({ showId: 99 })], [], now)
    ).toEqual([]);
    const aired = snap({
      premiereAt: new Date(now.getTime() - 60 * 60 * 1000).toISOString(),
      baseline: true,
    });
    expect(
      seasonAlertsDue([aired], [sub({ premiere: false })], [], now)
    ).toEqual([]);
  });

  it("sends each kind once per user, and still sends it to someone else", () => {
    const due = seasonAlertsDue(
      [snap({ premiereAt: null })],
      [sub(), sub({ userId: "user-b" })],
      [{ userId: "user-a", showId: 1, season: 3, kind: "announced" }],
      now
    );
    expect(due.map((row) => row.userId)).toEqual(["user-b"]);
  });

  it("does not treat an unknown premiere as a week-away or out alert", () => {
    expect(kinds({ premiereAt: null, baseline: true })).toEqual([]);
  });

  it("fires the week alert from the new date when an unknown premiere gets one", () => {
    const premiereAt = new Date(now.getTime() + WEEK_BEFORE_MS).toISOString();
    expect(kinds({ premiereAt, baseline: true, firstSeenAt: "2026-11-01T00:00:00.000Z" })).toEqual([
      "week",
    ]);
  });
});
