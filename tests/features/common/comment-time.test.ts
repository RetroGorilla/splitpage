import test from "node:test";
import assert from "node:assert/strict";
import { formatClock, formatDateClock } from "../../../shared/clock.ts";
import { formatEditAge, formatTimestamp } from "../../../src/features/common/comment-time.ts";

test("formatTimestamp: shows only the clock time for a moment today", () => {
  const now = new Date();
  assert.equal(formatTimestamp(now.toISOString()), formatClock(now));
  assert.equal(formatTimestamp(now.toISOString(), "24"), formatClock(now, "24"));
  assert.equal(formatTimestamp(now.toISOString(), "12"), formatClock(now, "12"));
});

test("formatTimestamp: shows the date and clock time for an earlier day", () => {
  const iso = "2001-03-04T15:30:00.000Z";
  const d = new Date(iso);
  assert.equal(formatTimestamp(iso), formatDateClock(d, null, undefined));
  assert.equal(formatTimestamp(iso, "24"), formatDateClock(d, null, "24"));
  assert.notEqual(formatTimestamp(iso), formatClock(d));
});

test("formatTimestamp: returns an empty string for values that are not dates", () => {
  assert.equal(formatTimestamp("not a date"), "");
  assert.equal(formatTimestamp(undefined), "");
  assert.equal(formatTimestamp({ toString() { throw new Error("boom"); } }), "");
});

test("formatEditAge: clock time today, then hours, then days", () => {
  const now = new Date(2026, 11, 17, 9, 0).getTime();
  const earlier = new Date(2026, 11, 17, 7, 15);
  assert.equal(formatEditAge(earlier.toISOString(), "12", now), formatClock(earlier, "12"));
  assert.equal(formatEditAge(new Date(2026, 11, 16, 23, 30).toISOString(), undefined, now), "9 hrs");
  assert.equal(formatEditAge(new Date(2026, 11, 16, 8, 30).toISOString(), undefined, now), "1 day");
  assert.equal(formatEditAge(new Date(2026, 11, 12, 9, 0).toISOString(), undefined, now), "5 days");
  assert.equal(formatEditAge(new Date(2026, 11, 16, 23, 0).toISOString(), undefined, new Date(2026, 11, 17, 0, 10).getTime()), "1 hr");
  assert.equal(formatEditAge("not a date"), "");
});
