/**
 * Season-alert switches. Unset means on, so existing installs pick them up
 * without a stored key. Only an explicit "0" turns one off.
 */

export const SEASON_ALERT_OPTIONS = [
  {
    kind: "announced",
    setting: "season_alert_announced",
    label: "New season announced",
  },
  {
    kind: "week",
    setting: "season_alert_week",
    label: "Starts in one week",
  },
  {
    kind: "premiere",
    setting: "season_alert_premiere",
    label: "Season is out",
  },
] as const;

export type SeasonAlertKind = (typeof SEASON_ALERT_OPTIONS)[number]["kind"];

export interface SeasonAlertPrefs {
  announced: boolean;
  week: boolean;
  premiere: boolean;
}

export function seasonAlertPrefs(
  read: (key: string) => string | null
): SeasonAlertPrefs {
  const on = (setting: string) => read(setting) !== "0";
  return {
    announced: on(SEASON_ALERT_OPTIONS[0].setting),
    week: on(SEASON_ALERT_OPTIONS[1].setting),
    premiere: on(SEASON_ALERT_OPTIONS[2].setting),
  };
}
