import { test } from "node:test";
import assert from "node:assert/strict";
import { SHOT_HIDE_GRACE_MS, createShotHiding } from "../../src/application/shot-hiding.ts";
import type { ShotHiding, ShotRow } from "../../src/application/shot-hiding.ts";

interface World {
  readonly hiding: ShotHiding;
  readonly seen: string[];
  readonly timers: Map<number, { readonly run: () => void; readonly ms: number }>;
  rows: readonly ShotRow[] | null;
  flag: boolean;
}

function world(rows: readonly ShotRow[] | null, flag = false): World {
  const seen: string[] = [];
  const timers = new Map<number, { readonly run: () => void; readonly ms: number }>();
  let next = 0;
  const w: World = {
    seen: seen,
    timers: timers,
    rows: rows,
    flag: flag,
    hiding: createShotHiding({
      flags: {
        hideShot: () => w.flag,
        setHideShot: (on) => { seen.push("flag " + String(on)); w.flag = on; }
      },
      remember: (on) => { seen.push("remember " + String(on)); },
      rows: () => w.rows,
      timers: {
        start: (run, ms) => { timers.set(++next, { run: run, ms: ms }); return next; },
        stop: (handle) => { seen.push("stop " + String(handle)); timers.delete(handle as number); }
      }
    })
  };
  w.hiding.onHiding(() => { seen.push("hiding"); });
  return w;
}

const ROWS: readonly ShotRow[] = [
  { id: "a", status: "todo" },
  { id: "b", status: "shot" },
  { id: "c", status: "shot" },
  { id: "d", status: "todo" },
  { id: "e", status: "shot" }
];

function shape(hiding: ShotHiding, rows: readonly ShotRow[]): string[] {
  return hiding.groups(rows).map((item) => ("strip" in item ? "[" + item.strip.join(",") + "]" : item.row.id + "@" + String(item.index)));
}

test("shot hiding: set turns the flag on, forgets opened strips, remembers the choice and announces once", () => {
  const w = world(ROWS);
  assert.equal(w.hiding.set(false), false);
  assert.deepEqual(w.seen, []);
  assert.equal(w.hiding.set(true), true);
  assert.deepEqual(w.seen, ["flag true", "remember true", "hiding"]);
  assert.equal(w.hiding.on(), true);
  w.hiding.expand(["b"]);
  w.hiding.set(false);
  w.hiding.set(true);
  assert.deepEqual(shape(w.hiding, ROWS), ["a@0", "[b,c]", "d@3", "[e]"]);
});

test("shot hiding: groups gathers runs of hidden shot rows into strips and keeps every other row with its index", () => {
  const w = world(ROWS);
  assert.deepEqual(shape(w.hiding, ROWS), ["a@0", "b@1", "c@2", "d@3", "e@4"]);
  w.flag = true;
  assert.deepEqual(shape(w.hiding, ROWS), ["a@0", "[b,c]", "d@3", "[e]"]);
  assert.equal(w.hiding.hidden({ id: "a", status: "todo" }), false);
  assert.equal(w.hiding.hidden({ id: "b", status: "shot" }), true);
});

test("shot hiding: expand opens the named strips, skipping empty ids, and announces", () => {
  const w = world(ROWS, true);
  w.hiding.expand(["b", "", "c"]);
  assert.deepEqual(shape(w.hiding, ROWS), ["a@0", "b@1", "c@2", "d@3", "[e]"]);
  assert.deepEqual(w.seen, ["hiding"]);
});

test("shot hiding: reveal opens the whole run of shot rows around a hidden row, and does nothing otherwise", () => {
  const w = world(ROWS, true);
  w.hiding.reveal("a");
  w.hiding.reveal("missing");
  assert.deepEqual(w.seen, []);
  w.hiding.reveal("c");
  assert.deepEqual(w.seen, ["hiding"]);
  assert.deepEqual(shape(w.hiding, ROWS), ["a@0", "b@1", "c@2", "d@3", "[e]"]);
  w.seen.length = 0;
  w.hiding.reveal("b");
  assert.deepEqual(w.seen, [], "an opened row is not revealed again");
  w.rows = null;
  w.hiding.reveal("e");
  w.flag = false;
  w.rows = ROWS;
  w.hiding.reveal("e");
  assert.deepEqual(w.seen, []);
});

test("shot hiding: a grace keeps a row open, restarts when armed again, and closes it after the grace", () => {
  const w = world(ROWS, true);
  w.hiding.armGrace("e");
  assert.deepEqual(shape(w.hiding, ROWS).slice(-1), ["e@4"]);
  assert.deepEqual([...w.timers.values()].map((t) => t.ms), [SHOT_HIDE_GRACE_MS]);
  w.hiding.armGrace("e");
  assert.deepEqual(w.seen, ["stop 1"]);
  assert.deepEqual([...w.timers.keys()], [2]);
  w.timers.get(2)?.run();
  assert.deepEqual(w.seen, ["stop 1", "hiding"]);
  assert.deepEqual(shape(w.hiding, ROWS).slice(-1), ["[e]"]);
});

test("shot hiding: clearing a grace stops its timer and leaves the row open", () => {
  const w = world(ROWS, true);
  w.hiding.armGrace("b");
  w.hiding.clearGrace("b");
  w.hiding.clearGrace("b");
  assert.deepEqual(w.seen, ["stop 1"]);
  assert.equal(w.timers.size, 0);
  assert.deepEqual(shape(w.hiding, ROWS).slice(0, 3), ["a@0", "b@1", "[c]"]);
});

test("shot hiding: a listener can unsubscribe, and dispose stops every timer and drops every listener", () => {
  const w = world(ROWS, true);
  const extra: string[] = [];
  const stop = w.hiding.onHiding(() => { extra.push("x"); });
  w.hiding.expand(["b"]);
  stop();
  w.hiding.expand(["c"]);
  assert.deepEqual(extra, ["x"]);
  w.hiding.armGrace("e");
  w.seen.length = 0;
  w.hiding.dispose();
  assert.deepEqual(w.seen, ["stop 1"]);
  assert.equal(w.timers.size, 0);
  w.hiding.expand(["e"]);
  assert.deepEqual(w.seen, ["stop 1"]);
  assert.deepEqual(shape(w.hiding, ROWS), ["a@0", "[b,c]", "d@3", "e@4"]);
});

test("shot hiding: a filmed row in use stays open through repaints and its grace, and closes a grace after it is left", () => {
  const w = world(ROWS, true);
  w.hiding.use("c");
  assert.deepEqual(shape(w.hiding, ROWS), ["a@0", "[b]", "c@2", "d@3", "[e]"]);
  assert.equal(w.timers.size, 0);
  w.hiding.use(null);
  assert.deepEqual([...w.timers.values()].map((t) => t.ms), [SHOT_HIDE_GRACE_MS]);
  assert.deepEqual(shape(w.hiding, ROWS), ["a@0", "[b]", "c@2", "d@3", "[e]"]);
  w.hiding.use("c");
  w.timers.get(1)?.run();
  assert.deepEqual(w.seen, []);
  assert.deepEqual(shape(w.hiding, ROWS), ["a@0", "[b]", "c@2", "d@3", "[e]"]);
  w.hiding.use("d");
  w.timers.get(2)?.run();
  assert.deepEqual(w.seen, ["hiding"]);
  assert.deepEqual(shape(w.hiding, ROWS), ["a@0", "[b,c]", "d@3", "[e]"]);
});

test("shot hiding: a row marked shot while in use closes after it is left even when nothing repainted in between", () => {
  const w = world(ROWS, true);
  w.hiding.use("a");
  w.rows = [{ id: "a", status: "shot" }, ...ROWS.slice(1)];
  w.hiding.use(null);
  assert.equal(w.timers.size, 1);
  assert.deepEqual(shape(w.hiding, w.rows).slice(0, 1), ["a@0"]);
  w.timers.get(1)?.run();
  assert.deepEqual(shape(w.hiding, w.rows).slice(0, 1), ["[a,b,c]"]);
});

test("shot hiding: leaving a row opened by hand, or one that is not shot, starts no grace; turning hiding on keeps the row in use", () => {
  const w = world(ROWS, true);
  w.hiding.expand(["b"]);
  w.hiding.use("b");
  w.hiding.use("a");
  w.hiding.use(null);
  assert.equal(w.timers.size, 0);
  assert.deepEqual(shape(w.hiding, ROWS).slice(0, 3), ["a@0", "b@1", "[c]"]);
  w.hiding.set(false);
  w.hiding.use("b");
  w.hiding.set(true);
  assert.deepEqual(shape(w.hiding, ROWS), ["a@0", "b@1", "[c]", "d@3", "[e]"]);
  w.hiding.use(null);
  assert.equal(w.timers.size, 1);
});

test("shot hiding: when the row in use is gone the row that takes the caret is held open, and a caret put in a hidden row opens it", () => {
  const w = world(ROWS, true);
  w.hiding.use("c");
  w.hiding.useAfterRemoval(() => { throw new Error("c is still there"); });
  w.rows = ROWS.filter((row) => row.id !== "c");
  w.hiding.useAfterRemoval(() => "b");
  assert.equal(w.hiding.inUse(), "b");
  assert.deepEqual(shape(w.hiding, w.rows), ["a@0", "b@1", "d@2", "[e]"]);
  assert.deepEqual(w.seen, []);
  w.hiding.openForCaret("e");
  assert.deepEqual(w.seen, ["hiding"]);
  assert.equal(w.hiding.inUse(), "e");
  assert.deepEqual(shape(w.hiding, w.rows), ["a@0", "b@1", "d@2", "e@3"]);
  w.hiding.openForCaret("a");
  assert.equal(w.hiding.inUse(), "e", "a row that is shown needs nothing");
});

test("shot hiding: a row removed while it was held open is hidden when it comes back, and one opened by hand stays open", () => {
  const w = world(ROWS, true);
  w.hiding.use("c");
  assert.deepEqual(shape(w.hiding, ROWS), ["a@0", "[b]", "c@2", "d@3", "[e]"]);
  w.rows = ROWS.filter((row) => row.id !== "c");
  w.hiding.useAfterRemoval(() => "d");
  w.hiding.use("a");
  w.rows = ROWS;
  assert.deepEqual(shape(w.hiding, ROWS), ["a@0", "[b,c]", "d@3", "[e]"]);
  w.hiding.openForCaret("c");
  assert.deepEqual(shape(w.hiding, ROWS), ["a@0", "[b]", "c@2", "d@3", "[e]"]);
  w.hiding.expand(["e"]);
  w.hiding.use("e");
  w.rows = ROWS.filter((row) => row.id !== "e");
  w.hiding.useAfterRemoval(() => null);
  w.rows = ROWS;
  assert.deepEqual(shape(w.hiding, ROWS).slice(-1), ["e@4"]);
});
