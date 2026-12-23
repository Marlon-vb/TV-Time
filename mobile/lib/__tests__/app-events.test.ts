import { describe, expect, it } from "vitest";
import {
  RESUME_SYNC_AFTER_MS,
  emitDataChanged,
  onDataChanged,
  shouldSyncOnResume,
} from "../app-events";

describe("data-changed signal", () => {
  it("reaches every listener until it unsubscribes", () => {
    const calls: string[] = [];
    const offA = onDataChanged(() => calls.push("a"));
    const offB = onDataChanged(() => calls.push("b"));
    emitDataChanged();
    offA();
    emitDataChanged();
    offB();
    emitDataChanged();
    expect(calls).toEqual(["a", "b", "b"]);
  });

  it("keeps going when one listener throws", () => {
    const calls: string[] = [];
    const offA = onDataChanged(() => {
      throw new Error("broken screen");
    });
    const offB = onDataChanged(() => calls.push("b"));
    emitDataChanged();
    offA();
    offB();
    expect(calls).toEqual(["b"]);
  });
});

describe("shouldSyncOnResume", () => {
  it("skips a quick app switch and syncs after a long absence", () => {
    expect(shouldSyncOnResume(60_000)).toBe(false);
    expect(shouldSyncOnResume(RESUME_SYNC_AFTER_MS)).toBe(true);
    expect(shouldSyncOnResume(8 * 60 * 60 * 1000)).toBe(true);
  });
});
