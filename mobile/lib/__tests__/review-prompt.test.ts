import { describe, expect, it } from "vitest";
import { shouldAskForReview } from "../review-prompt";

const now = new Date("2026-12-23T20:00:00Z");
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
const base = {
  trigger: "finish" as const,
  now,
  firstSeenAt: daysAgo(10),
  lastAskedAt: null,
  askCount: 0,
  watchedCount: 0,
};

describe("shouldAskForReview", () => {
  it("asks after a finish once settled in", () => {
    expect(shouldAskForReview(base)).toBe(true);
  });
  it("waits for the first days", () => {
    expect(shouldAskForReview({ ...base, firstSeenAt: daysAgo(1) })).toBe(false);
    expect(shouldAskForReview({ ...base, firstSeenAt: null })).toBe(false);
  });
  it("spaces asks out and stops after three", () => {
    expect(shouldAskForReview({ ...base, lastAskedAt: daysAgo(30), askCount: 1 })).toBe(false);
    expect(shouldAskForReview({ ...base, lastAskedAt: daysAgo(200), askCount: 1 })).toBe(true);
    expect(shouldAskForReview({ ...base, lastAskedAt: daysAgo(400), askCount: 3 })).toBe(false);
  });
  it("only asks on round episode counts", () => {
    const m = { ...base, trigger: "milestone" as const };
    expect(shouldAskForReview({ ...m, watchedCount: 50 })).toBe(true);
    expect(shouldAskForReview({ ...m, watchedCount: 51 })).toBe(false);
  });
});
