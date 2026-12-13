import { describe, expect, it } from "vite-plus/test";

import {
  formatDayAwareTimestamp,
  formatMessageTimestamp,
  formatUpcomingTimestamp,
} from "./timestampFormat";

describe("timestamps in an explicit time zone", () => {
  // 23:00 UTC on July 1 is 7 PM on July 1 in New York, whatever the host zone.
  const now = Date.parse("2026-07-01T23:00:00.000Z");
  const zone = "America/New_York";

  it("picks relative days from the calendar in that zone", () => {
    expect(formatUpcomingTimestamp("2026-07-02T00:30:00.000Z", "12-hour", now, zone)).not.toMatch(
      /tomorrow/,
    );
    expect(formatUpcomingTimestamp("2026-07-02T05:30:00.000Z", "12-hour", now, zone)).toMatch(
      /^tomorrow at /,
    );
    expect(formatDayAwareTimestamp("2026-07-01T03:30:00.000Z", "12-hour", now, zone)).toMatch(
      /^yesterday at /,
    );
  });
});

it("labels recent messages by local calendar day across midnight and New Year", () => {
  const now = new Date(2027, 0, 1, 0, 2).getTime();
  const label = (date: Date) => formatMessageTimestamp(date.toISOString(), "24-hour", now);
  expect(label(new Date(2027, 0, 1, 0, 1))).toMatch(/^Today · (0|00|24):01/);
  expect(label(new Date(2026, 11, 31, 23, 59))).toBe("Yesterday · 23:59");
  expect(label(new Date(2026, 11, 30, 23, 59))).toBe("2 days ago · 23:59");
  expect(label(new Date(2026, 11, 25, 23, 59))).toContain("2026");
});
