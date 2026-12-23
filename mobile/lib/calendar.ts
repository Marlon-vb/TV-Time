/**
 * Pure month-grid math for the Upcoming calendar view. Weeks start on the
 * locale's first day (Sunday in the US, Monday in most of Europe), padded with the adjacent months' days so every row is exactly 7 cells.
 * No React Native imports — unit-tested in lib/__tests__/calendar.test.ts.
 */

export interface CalendarDay {
  iso: string; // YYYY-MM-DD, local time
  day: number; // 1..31
  inMonth: boolean; // false for the padding days of adjacent months
}

export interface CalendarMonth {
  year: number;
  month: number; // 0-based, matching Date#getMonth
  title: string; // "July 2026"
  weeks: CalendarDay[][]; // rows of exactly 7 days
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** YYYY-MM-DD in *local* time — toISOString would shift the date near midnight. */
export function localDateIso(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/**
 * The calendar day a stored timestamp falls on for the person holding the
 * phone. Stamps are stored in UTC, so cutting the first ten characters puts a
 * 9pm New York episode on tomorrow. A bare date (no time) is already a day and
 * is returned as is.
 */
export function localDayOf(stamp: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(stamp)) return stamp;
  const t = Date.parse(stamp);
  return Number.isNaN(t) ? stamp.slice(0, 10) : localDateIso(new Date(t));
}

// Regions whose weeks start on Sunday or Saturday (from Unicode CLDR).
// Everywhere else starts on Monday.
const SUNDAY_REGIONS = new Set(
  (
    "AG AS BD BR BS BT BW BZ CA CO DM DO ET GT GU HK HN ID IL IN JM JP KE KH " +
    "KR LA MH MM MO MT MX MZ NI NP PA PE PH PK PR PT PY SA SG SV TH TT TW UM " +
    "US VE VI WS YE ZA ZW"
  ).split(" ")
);
const SATURDAY_REGIONS = new Set(
  "AE AF BH DJ DZ EG IQ IR JO KW LY OM QA SD SY".split(" ")
);

/**
 * First day of the week for a locale, 0 = Sunday .. 6 = Saturday. Uses the
 * engine's week info when it has it, else the region list above. A locale
 * with no region keeps the old Sunday start.
 */
export function firstDayOfWeek(locale?: string): number {
  let tag = locale;
  try {
    tag = tag ?? Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return 0;
  }
  if (!tag) return 0;
  try {
    const loc = new Intl.Locale(tag) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const info = loc.getWeekInfo?.() ?? loc.weekInfo;
    // Week info counts Monday = 1 .. Sunday = 7.
    if (info && info.firstDay >= 1 && info.firstDay <= 7) return info.firstDay % 7;
  } catch {
    // Fall through to the region list.
  }
  const region = tag
    .split(/[-_]/)
    .slice(1)
    .find((part) => /^[A-Za-z]{2}$/.test(part))
    ?.toUpperCase();
  if (!region) return 0;
  if (SUNDAY_REGIONS.has(region)) return 0;
  if (SATURDAY_REGIONS.has(region)) return 6;
  return 1;
}

const WEEKDAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];

/** Column headers for a grid that starts on firstDay. */
export function weekdayLetters(firstDay = 0): string[] {
  return WEEKDAY_LETTERS.map((_, i) => WEEKDAY_LETTERS[(i + firstDay) % 7]);
}

/** The full grid for a month: leading/trailing pad days included. */
export function monthGrid(year: number, month: number, firstDay = 0): CalendarMonth {
  const first = new Date(year, month, 1);
  // Rewind to the week's first day on or before the 1st.
  const lead = (first.getDay() - firstDay + 7) % 7;
  const cursor = new Date(year, month, 1 - lead);
  const weeks: CalendarDay[][] = [];
  do {
    const week: CalendarDay[] = [];
    for (let i = 0; i < 7; i++) {
      week.push({
        iso: localDateIso(cursor),
        day: cursor.getDate(),
        inMonth: cursor.getMonth() === month,
      });
      cursor.setDate(cursor.getDate() + 1);
    }
    weeks.push(week);
  } while (cursor.getMonth() === month);
  return { year, month, title: `${MONTH_NAMES[month]} ${year}`, weeks };
}

/** Month arithmetic that carries across year boundaries. */
export function shiftMonth(
  year: number,
  month: number,
  delta: number
): { year: number; month: number } {
  const d = new Date(year, month + delta, 1);
  return { year: d.getFullYear(), month: d.getMonth() };
}
