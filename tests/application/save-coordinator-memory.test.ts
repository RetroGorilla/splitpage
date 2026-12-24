import { test } from "node:test";
import assert from "node:assert/strict";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createSaveCoordinator } from "../../src/application/save/coordinator.ts";
import type { SaveJob, WriterResult } from "../../src/application/save/coordinator.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

interface Place { readonly owner: unknown }

function desktop(n: number): Place {
  return Object.freeze({ owner: "desktop:" + String(n) });
}

function world(first: Place) {
  const w = { place: first, pending: [] as { job: SaveJob<string>; answer: (result: WriterResult) => void }[] };
  const coordinator = createSaveCoordinator<string, object>({
    ownership: {
      capture: () => Object.freeze({ epoch: 1, docId: "d1", destination: w.place, destinationGeneration: 0, generation: 0, connection: null, revision: null }),
      stillOwns: ctx => ctx.destination === w.place
    },
    destination: { current: () => w.place, keyOf: identity => ({ owner: (identity as Place).owner, name: "handle" }) },
    writer: { write: job => new Promise<WriterResult>(answer => { w.pending.push({ job, answer }); }) },
    report: { obsolete: () => {} },
    join: () => null
  });
  const open = (place: Place, baseline: object): void => {
    w.place = place;
    coordinator.confirmBaseline(baseline);
    coordinator.confirmClean();
  };
  const nth = (index: number) => {
    const found = w.pending[index];
    if (!found) throw new Error("no writer number " + index + " was started");
    return found;
  };
  return { w, coordinator, open, nth };
}

async function turns(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

async function collect(): Promise<void> {
  for (let round = 0; round < 5; round++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    gc();
  }
}

test("opening one file after another keeps the script copy of the open one only, and every change count", () => {
  const places = Array.from({ length: 6 }, (_, n) => desktop(n));
  const { coordinator, open } = world(places[0] as Place);
  places.forEach((place, n) => {
    coordinator.noteChange();
    open(place, { script: n });
  });
  assert.deepEqual(places.map(place => coordinator.confirmed(place).baseline), [null, null, null, null, null, { script: 5 }]);
  assert.deepEqual(places.map(place => coordinator.confirmed(place).generation), [1, 2, 3, 4, 5, 6]);
});

test("a record owned by an object goes with the object, and the open one stays", async () => {
  const opened: WeakRef<object>[] = [];
  const { coordinator, open } = world(desktop(0));
  for (let n = 0; n < 5; n++) {
    const baseline = { script: n };
    opened.push(new WeakRef(baseline));
    open({ owner: { handle: n } }, baseline);
  }
  await collect();
  assert.deepEqual(opened.map(ref => ref.deref() !== undefined), [false, false, false, false, true]);
  assert.deepEqual(coordinator.confirmed().baseline, { script: 4 });
});

test("a running save and a queued one for the file that was left keep its record and finish", async () => {
  const a = desktop(1), b = desktop(2), c = desktop(3);
  const { coordinator, open, nth, w } = world(a);
  open(a, { script: "a" });
  coordinator.noteChange();
  const running = coordinator.request("save");
  const queued = coordinator.request("save");
  open(b, { script: "b" });
  assert.deepEqual(coordinator.confirmed(a).baseline, { script: "a" });
  nth(0).answer({ kind: "saved" });
  assert.equal((await running).kind, "obsolete");
  await turns();
  open(c, { script: "c" });
  assert.deepEqual(coordinator.confirmed(a).baseline, { script: "a" }, "the queued save is running now");
  nth(1).answer({ kind: "saved" });
  assert.equal((await queued).kind, "obsolete");
  assert.equal(w.pending.length, 2);
  await turns();
  open(c, { script: "c" });
  assert.equal(coordinator.confirmed(a).baseline, null, "nothing is left to write it");
});

test("a save from one file into another keeps both records while it runs", async () => {
  const source = desktop(1), picked = desktop(2), b = desktop(3);
  const { coordinator, open, nth } = world(source);
  open(source, { script: "source" });
  coordinator.noteChange();
  const saving = coordinator.request("saveAs");
  nth(0).job.writesTo(picked);
  open(picked, { script: "picked" });
  open(b, { script: "b" });
  assert.deepEqual(coordinator.confirmed(source).baseline, { script: "source" });
  assert.deepEqual(coordinator.confirmed(picked).baseline, { script: "picked" });
  nth(0).answer({ kind: "cancelled" });
  assert.deepEqual(await saving, { kind: "cancelled" });
});

test("a conflict found for the file that was left is still answered, and its record stays unconfirmed", async () => {
  const a = desktop(1), b = desktop(2);
  const { coordinator, open, nth } = world(a);
  open(a, { script: "a" });
  coordinator.noteChange();
  const saving = coordinator.request("save");
  open(b, { script: "b" });
  const conflict = { fileName: "a.md", current: null, kind: "project" as const };
  nth(0).answer({ kind: "refused", reason: "changed on disk", conflict });
  assert.deepEqual(await saving, { kind: "refused", reason: "changed on disk", conflict });
  assert.deepEqual(coordinator.confirmed(a), { generation: 0, baseline: { script: "a" } });
  assert.equal(coordinator.dirty(a), true);
});
