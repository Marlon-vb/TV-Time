import { describe, expect, it } from "vitest";
import {
  SEASON_ALERT_OPTIONS,
  seasonAlertPrefs,
} from "../season-alert-prefs";

describe("seasonAlertPrefs", () => {
  it("leaves every season alert on when the setting has never been stored", () => {
    expect(seasonAlertPrefs(() => null)).toEqual({
      announced: true,
      week: true,
      premiere: true,
    });
  });

  it("turns off only the switch stored as 0", () => {
    expect(
      seasonAlertPrefs((key) => (key === "season_alert_week" ? "0" : "1"))
    ).toEqual({
      announced: true,
      week: false,
      premiere: true,
    });
  });

  it("keeps the settings labels short and free of em dashes", () => {
    expect(SEASON_ALERT_OPTIONS.map((option) => option.label)).toEqual([
      "New season announced",
      "Starts in one week",
      "Season is out",
    ]);
    for (const option of SEASON_ALERT_OPTIONS) {
      expect(option.label).not.toMatch(/[—–]/);
    }
  });
});
