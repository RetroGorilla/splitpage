import "./_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import "./_preferences-started.mjs";
import {
  clockCycle,
  formatClock,
  formatDateClock,
  savedStatusText,
  savedWhenText
} from "../../shared/clock.ts";
import { preferences } from "../bootstrap/wiring/preferences-owner.ts";

const CLOCK_KEY = "splitpage-clock";

const AFTERNOON = new Date(2026, 8, 24, 14, 52);
const MORNING = new Date(2026, 8, 24, 9, 5);
const MIDNIGHT = new Date(2026, 8, 24, 0, 15);

function expectedClock(when, options = {}) {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", ...options }).format(when);
}

test("the clock uses the local language and time zone", () => {
  execFileSync(process.execPath, [fileURLToPath(new URL("./_clock-local-defaults.mjs", import.meta.url))], {
    env: { ...process.env, TZ: "America/Los_Angeles" }
  });
});

test("12-hour: local times in the morning, afternoon and after midnight", () => {
  for (const when of [AFTERNOON, MORNING, MIDNIGHT]) {
    assert.equal(formatClock(when, "12"), expectedClock(when, { hourCycle: "h12" }));
  }
});

test("24-hour: local times with midnight at hour zero", () => {
  for (const when of [AFTERNOON, MORNING, MIDNIGHT]) {
    assert.equal(formatClock(when, "24"), expectedClock(when, { hourCycle: "h23" }));
  }
});

test("system: exactly what Intl gives with no hour12 forced", () => {
  assert.equal(formatClock(AFTERNOON, "system"), expectedClock(AFTERNOON));
  assert.deepEqual(clockCycle("system"), {});
});

test("dates with a clock follow the same setting", () => {
  const date = { month: "short", day: "numeric" };
  assert.equal(formatDateClock(AFTERNOON, null, "12"), expectedClock(AFTERNOON, { ...date, hourCycle: "h12" }));
  assert.equal(formatDateClock(AFTERNOON, null, "24"), expectedClock(AFTERNOON, { ...date, hourCycle: "h23" }));
  assert.equal(formatDateClock(AFTERNOON, { year: true }, "24"),
    expectedClock(AFTERNOON, { ...date, year: "numeric", hourCycle: "h23" }));
});

test("garbage in is an empty string, not Invalid Date", () => {
  assert.equal(formatClock("not a date"), "");
  assert.equal(formatClock(""), "");
  assert.equal(formatDateClock(undefined), "");
});

test("the save status (#208): just now for a minute, then all saved — never an age", () => {
  const saved = AFTERNOON.getTime();
  assert.equal(savedStatusText(saved, saved + 20 * 1000), "Saved just now");
  assert.equal(savedStatusText(saved, saved + 59 * 1000), "Saved just now");
  assert.equal(savedStatusText(saved, saved + 60 * 1000), "All changes saved");
  assert.equal(savedStatusText(saved, saved + 43 * 60000), "All changes saved");
  assert.equal(savedStatusText(0, saved), "All changes saved");
  for (const n of [1, 12, 43, 65]) assert.doesNotMatch(savedStatusText(saved, saved + n * 60000), /ago|min/);
});

test("the save status's tooltip time: the clock the same day, a date after midnight", () => {
  const saved = AFTERNOON.getTime();
  assert.equal(savedWhenText(0, saved), "");
  const later = saved + 65 * 60000;
  assert.equal(savedWhenText(saved, later, "12"), expectedClock(AFTERNOON, { hourCycle: "h12" }));
  assert.equal(savedWhenText(saved, later, "24"), expectedClock(AFTERNOON, { hourCycle: "h23" }));
  assert.equal(savedWhenText(saved, later, "system"), expectedClock(AFTERNOON));
  const nextDay = saved + 12 * 3600000;
  assert.equal(savedWhenText(saved, nextDay, "24"),
    expectedClock(AFTERNOON, { month: "short", day: "numeric", hourCycle: "h23" }));
});

test("the preference: system unless it says 12 or 24", () => {
  localStorage.removeItem(CLOCK_KEY);
  assert.equal(preferences().clock(), "system");
  localStorage.setItem(CLOCK_KEY, "12");
  assert.equal(preferences().clock(), "12");
  assert.equal(formatClock(AFTERNOON, preferences().clock()), expectedClock(AFTERNOON, { hourCycle: "h12" }));
  localStorage.setItem(CLOCK_KEY, "24");
  assert.equal(formatClock(AFTERNOON, preferences().clock()), expectedClock(AFTERNOON, { hourCycle: "h23" }));
  localStorage.setItem(CLOCK_KEY, "13");
  assert.equal(preferences().clock(), "system");
  localStorage.removeItem(CLOCK_KEY);
});

const nextTurn = () => new Promise(resolve => setImmediate(resolve));

function inZone(t, zone) {
  const before = process.env.TZ;
  t.after(() => { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; });
  process.env.TZ = zone;
}

function fresh(when, mode) {
  const cycle = clockCycle(mode);
  return [
    new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", ...cycle }).format(when),
    new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...cycle }).format(when),
    new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", year: "numeric", ...cycle }).format(when)
  ];
}

const kept = (when, mode) => [formatClock(when, mode), formatDateClock(when, null, mode), formatDateClock(when, { year: true }, mode)];

test("kept formatters give what new ones give, across zones, daylight saving and settings", async t => {
  const instants = ["2026-01-15T00:30:00Z", "2026-03-08T09:59:00Z", "2026-03-08T10:00:00Z", "2026-07-04T23:05:00Z",
    "2026-11-01T08:30:00Z", "2026-12-31T23:59:00Z", "1999-06-01T12:00:00Z"].map(iso => new Date(iso));
  for (const zone of ["UTC", "America/Los_Angeles", "America/Phoenix", "Europe/London", "Asia/Kolkata", "Australia/Lord_Howe"]) {
    inZone(t, zone);
    await nextTurn();
    const got = [], want = [];
    for (const mode of ["12", "24", "system"]) for (const when of instants) {
      got.push(...kept(when, mode));
      want.push(...fresh(when, mode));
    }
    assert.deepEqual(got, want, zone);
  }
});

test("a second row builds no new formatter", async t => {
  await nextTurn();
  const Real = Intl.DateTimeFormat;
  let built = 0;
  Intl.DateTimeFormat = new Proxy(Real, { construct(target, args) { built++; return new target(...args); } });
  t.after(() => { Intl.DateTimeFormat = Real; });
  kept(AFTERNOON, "12");
  assert.equal(built, 3);
  for (const when of [MORNING, MIDNIGHT]) kept(when, "12");
  assert.equal(built, 3);
  formatClock(MORNING, "24");
  assert.equal(built, 4);
});

test("a time zone change is followed, also between zones that share today's offset", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-07-01T12:00:00Z") });
  const winter = new Date("2026-01-15T20:00:00Z");
  inZone(t, "America/Phoenix");
  await nextTurn();
  const phoenix = formatDateClock(winter, null, "24");
  process.env.TZ = "America/Los_Angeles";
  await nextTurn();
  assert.notEqual(formatDateClock(winter, null, "24"), phoenix);
  assert.deepEqual(kept(winter, "24"), fresh(winter, "24"));
});
