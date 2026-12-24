import { test } from "node:test";
import assert from "node:assert/strict";
import { NEVER_CONFIRMED, createSaveCoordinator } from "../../src/application/save/coordinator.ts";
import type { DestinationKey, SaveCoordinator, SaveJob, SaveLanding, WriterResult } from "../../src/application/save/coordinator.ts";
import type { OperationContext } from "../../src/application/session/operation.ts";

interface Request {
  readonly kind: "save" | "auto" | "saveAs";
  readonly tag?: string;
}

interface Pending {
  readonly job: SaveJob<Request>;
  readonly answer: (result: WriterResult) => void;
  readonly fail: (error: unknown) => void;
}

interface World {
  epoch: number;
  destination: { readonly name: string };
  readonly pending: Pending[];
  readonly obsolete: { request: Request; here: boolean }[];
  readonly running: boolean[];
  calls: number;
  readonly coordinator: SaveCoordinator<Request, string>;
}

function place(name: string): { readonly name: string } {
  return Object.freeze({ name: name });
}

function world(): World {
  const w = {
    epoch: 1,
    destination: place("file-a"),
    pending: [] as Pending[],
    obsolete: [] as { request: Request; here: boolean }[],
    running: [] as boolean[],
    calls: 0
  } as World;
  function capture(): OperationContext {
    w.calls++;
    return Object.freeze({
      epoch: w.epoch, docId: "d1", destination: w.destination, destinationGeneration: 0, generation: 0, connection: null, revision: null
    });
  }
  const coordinator = createSaveCoordinator<Request, string>({
    ownership: {
      capture: capture,
      stillOwns: function (ctx) { w.calls++; return ctx.epoch === w.epoch && ctx.destination === w.destination; }
    },
    destination: {
      current: function () { w.calls++; return w.destination; },
      keyOf: function (identity): DestinationKey {
        w.calls++;
        return { owner: "places", name: (identity as { name: string }).name };
      }
    },
    writer: {
      write: function (job) {
        return new Promise<WriterResult>(function (resolve, reject) {
          w.pending.push({ job: job, answer: resolve, fail: reject });
        });
      }
    },
    report: {
      obsolete: function (request, here) { w.calls++; w.obsolete.push({ request: request, here: here }); }
    },
    join: function (pending, next) {
      if (pending.kind === "saveAs" || next.kind === "saveAs") return null;
      if (pending.kind === "auto" && next.kind === "auto") return pending;
      return { kind: "save" };
    }
  });
  coordinator.onChange(function (change) {
    if (change !== "running") return;
    w.calls++;
    w.running.push(coordinator.running());
  });
  (w as { coordinator: SaveCoordinator<Request, string> }).coordinator = coordinator;
  return w;
}

function nth(w: World, index: number): Pending {
  const found = w.pending[index];
  if (!found) throw new Error("no writer number " + index + " was started");
  return found;
}

async function turns(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

const SAVED: WriterResult = { kind: "saved" };

function settled<T>(promise: Promise<T>): Promise<T | "still pending"> {
  return Promise.race([promise, new Promise<"still pending">((resolve) => { setTimeout(() => { resolve("still pending"); }, 200); })]);
}

test("a lone save hands its writer the captured context, is saved, and confirms the generation it captured", async () => {
  const w = world();
  w.coordinator.noteChange();
  w.coordinator.noteChange();
  const done = w.coordinator.request({ kind: "save" });
  assert.equal(w.pending.length, 1, "the writer starts at once when nothing else runs");
  const first = nth(w, 0);
  assert.equal(first.job.generation, 2);
  assert.equal(first.job.operation().destination, w.destination);
  assert.equal(w.coordinator.running(), true);
  first.answer(SAVED);
  assert.deepEqual(await done, { kind: "saved", acknowledged: true });
  assert.equal(w.coordinator.confirmed().generation, 2);
  assert.equal(w.coordinator.dirty(), false);
  assert.deepEqual(w.running, [true, false]);
});

test("a save waits here only while it is queued for the open script at its current place", async () => {
  const w = world();
  assert.equal(w.coordinator.waitingHere(), false);
  void w.coordinator.request({ kind: "save" });
  assert.equal(w.coordinator.waitingHere(), false, "a running save is not waiting");
  void w.coordinator.request({ kind: "auto" });
  assert.equal(w.coordinator.waitingHere(), true);
  const here = w.destination;
  w.destination = place("file-b");
  assert.equal(w.coordinator.waitingHere(), false, "it waits for another place");
  w.destination = here;
  w.epoch++;
  assert.equal(w.coordinator.waitingHere(), false, "it was asked for by the script before");
  w.epoch--;
  nth(w, 0).answer(SAVED);
  await turns();
  assert.deepEqual([w.pending.length, w.coordinator.waitingHere()], [2, false], "its turn came");
});

test("F5/S7: a save asked for while another runs on the same destination waits its turn, and completions apply in order", async () => {
  const w = world();
  w.coordinator.noteChange();
  const order: string[] = [];
  const first = w.coordinator.request({ kind: "save", tag: "button" }).then(function (o) { order.push("first:" + o.kind); });
  w.coordinator.noteChange();
  const second = w.coordinator.request({ kind: "saveAs", tag: "retry" }).then(function (o) { order.push("second:" + o.kind); });
  await turns();
  assert.equal(w.pending.length, 1, "no second writer opens while the first is writing");
  assert.equal(w.coordinator.waiting(), 1);
  nth(w, 0).answer(SAVED);
  await turns();
  assert.equal(w.pending.length, 2, "the second starts once the first is done");
  assert.equal(nth(w, 1).job.generation, 2, "and captures the generation of its own turn");
  nth(w, 1).answer(SAVED);
  await Promise.all([first, second]);
  assert.deepEqual(order, ["first:saved", "second:saved"]);
  assert.deepEqual(w.running, [true, false], "the controls read busy from the first start to the last finish");
});

test("F5-stale: a confirmed generation never moves back, and an edit during a save keeps the destination dirty", async () => {
  const w = world();
  w.coordinator.noteChange();
  const done = w.coordinator.request({ kind: "save" });
  w.coordinator.noteChange();
  nth(w, 0).answer(SAVED);
  await done;
  assert.equal(w.coordinator.confirmed().generation, 1);
  assert.equal(w.coordinator.dirty(), true, "the edit made during the write is still unsaved");
  w.coordinator.confirmClean();
  assert.equal(w.coordinator.confirmed().generation, 2);
  const late = w.coordinator.request({ kind: "save" });
  w.coordinator.noteChange();
  w.coordinator.confirmClean();
  nth(w, 1).answer(SAVED);
  await late;
  assert.equal(w.coordinator.confirmed().generation, 3, "a completion for generation 2 does not lower the confirmed 3");
});

test("requests that wait join: automatic saves fold into one, a manual save absorbs them, a Save As never joins", async () => {
  const w = world();
  void w.coordinator.request({ kind: "save" });
  const autoA = w.coordinator.request({ kind: "auto" });
  const autoB = w.coordinator.request({ kind: "auto" });
  assert.equal(autoA, autoB, "two waiting autosaves are one save");
  const manual = w.coordinator.request({ kind: "save" });
  assert.equal(manual, autoA, "a manual save joins the waiting autosave");
  const copy = w.coordinator.request({ kind: "saveAs" });
  assert.notEqual(copy, manual, "a Save As waits on its own");
  assert.equal(w.coordinator.waiting(), 2);
  nth(w, 0).answer(SAVED);
  await turns();
  assert.equal(nth(w, 1).job.request.kind, "save", "the joined request is the manual save");
});

test("obsolete: a write that lands after the document was reopened is reported, not acknowledged", async () => {
  const w = world();
  w.coordinator.noteChange();
  const done = w.coordinator.request({ kind: "save" });
  w.epoch++;
  nth(w, 0).answer(SAVED);
  assert.deepEqual(await done, { kind: "obsolete", here: true });
  assert.deepEqual(w.obsolete.map(function (o) { return o.here; }), [true], "it landed where the open document saves");
  assert.equal(w.coordinator.confirmed().generation, NEVER_CONFIRMED, "nothing was acknowledged");
});

test("obsolete elsewhere: a write for a document that was replaced by one saving to another place is not reported as here", async () => {
  const w = world();
  const done = w.coordinator.request({ kind: "save" });
  w.epoch++;
  w.destination = place("file-b");
  nth(w, 0).answer(SAVED);
  assert.deepEqual(await done, { kind: "obsolete", here: false });
  assert.equal(w.coordinator.confirmed(place("file-a")).generation, NEVER_CONFIRMED);
});

function steps(log: string[]): SaveLanding {
  return { current: function () { log.push("current"); }, obsolete: function () { log.push("obsolete"); } };
}

test("one decision: a landing reported while the save owns its place is acknowledged there and runs the current steps once; a later move is still reported", async () => {
  const w = world();
  w.coordinator.noteChange();
  const done = w.coordinator.request({ kind: "save" });
  const job = nth(w, 0).job;
  const log: string[] = [];
  job.landed({
    current: function () { log.push("current:" + w.coordinator.confirmed().generation); },
    obsolete: function () { log.push("obsolete"); }
  });
  assert.deepEqual(log, ["current:1"], "the generation is acknowledged before the steps run");
  job.landed(steps(log));
  assert.deepEqual(log, ["current:1"], "a second report runs nothing");
  w.epoch++;
  nth(w, 0).answer(SAVED);
  assert.deepEqual(await done, { kind: "obsolete", here: true }, "a reopen before the writer answers is still a late save");
  assert.deepEqual(w.obsolete.map(function (o) { return o.here; }), [true]);
  assert.equal(w.coordinator.confirmed().generation, 1, "the acknowledgement decided at the landing stands");
  assert.deepEqual(log, ["current:1"], "and no other step runs");
});

test("one decision: a landing reported after the save lost its place runs only the obsolete steps and is reported once", async () => {
  const w = world();
  w.coordinator.noteChange();
  const done = w.coordinator.request({ kind: "save" });
  const log: string[] = [];
  w.epoch++;
  nth(w, 0).job.landed(steps(log));
  assert.deepEqual(log, ["obsolete"]);
  assert.equal(w.coordinator.confirmed().generation, NEVER_CONFIRMED);
  nth(w, 0).answer(SAVED);
  assert.deepEqual(await done, { kind: "obsolete", here: true });
  assert.deepEqual(w.obsolete.map(function (o) { return o.here; }), [true]);
  assert.deepEqual(log, ["obsolete"]);
});

test("one decision: a stopped coordinator decides a landing obsolete, and a failure after a landing is still a failure", async () => {
  const w = world();
  w.coordinator.noteChange();
  const stopped = w.coordinator.request({ kind: "save" });
  const log: string[] = [];
  w.coordinator.stop();
  nth(w, 0).job.landed(steps(log));
  assert.deepEqual(log, ["obsolete"]);
  nth(w, 0).answer(SAVED);
  assert.deepEqual(await stopped, { kind: "obsolete", here: false });
  const v = world();
  v.coordinator.noteChange();
  const failed = v.coordinator.request({ kind: "save" });
  const later: string[] = [];
  nth(v, 0).job.landed(steps(later));
  const boom = new Error("after the write");
  nth(v, 0).answer({ kind: "failed", error: boom });
  assert.deepEqual(await failed, { kind: "failed", error: boom });
  assert.deepEqual(later, ["current"]);
});

test("cancelled and failed: neither acknowledges; a cancellation is its own outcome, and a writer that throws fails", async () => {
  const w = world();
  w.coordinator.noteChange();
  const cancelled = w.coordinator.request({ kind: "saveAs" });
  nth(w, 0).answer({ kind: "cancelled" });
  assert.deepEqual(await cancelled, { kind: "cancelled" });
  const failed = w.coordinator.request({ kind: "save" });
  const boom = new Error("disk full");
  nth(w, 1).fail(boom);
  assert.deepEqual(await failed, { kind: "failed", error: boom });
  const refused = w.coordinator.request({ kind: "save" });
  nth(w, 2).answer({ kind: "refused", reason: "changed on disk" });
  assert.deepEqual(await refused, { kind: "refused", reason: "changed on disk" });
  assert.equal(w.coordinator.dirty(), true);
  assert.deepEqual(w.obsolete, []);
});

test("a refusal keeps the file conflict its writer named, so a view can show it", async () => {
  const w = world();
  w.coordinator.noteChange();
  const conflict = { fileName: "a.md", current: { lastModified: 9 }, kind: "import" as const };
  const refused = w.coordinator.request({ kind: "save" });
  nth(w, 0).answer({ kind: "refused", reason: "changed on disk", conflict });
  assert.deepEqual(await refused, { kind: "refused", reason: "changed on disk", conflict });
  assert.equal(w.coordinator.dirty(), true);
});

test("a save that moves the document to the place it picked owns that place, and acknowledges it there", async () => {
  const w = world();
  w.coordinator.noteChange();
  const done = w.coordinator.request({ kind: "saveAs" });
  w.destination = place("picked");
  nth(w, 0).job.moved();
  assert.equal(nth(w, 0).job.operation().destination, w.destination);
  nth(w, 0).answer(SAVED);
  assert.deepEqual(await done, { kind: "saved", acknowledged: true });
  assert.equal(w.coordinator.confirmed(place("picked")).generation, 1);
  assert.equal(w.coordinator.confirmed(place("file-a")).generation, NEVER_CONFIRMED, "the place it left is not acknowledged");
});

test("a save job can distinguish a new destination from a new document", async () => {
  const w = world();
  w.coordinator.noteChange();
  const saving = w.coordinator.request({ kind: "saveAs" });
  const { job, answer } = nth(w, 0);
  w.destination = place("picked");
  assert.equal(job.owns(), false);
  assert.equal(job.sameDocument(), true);
  job.moved();
  assert.equal(job.owns(), true);
  w.epoch = 2;
  assert.equal(job.sameDocument(), false, "even a replacement at the same destination ends the save's document lifetime");
  answer({ kind: "cancelled" });
  assert.deepEqual(await saving, { kind: "cancelled" });
});

test("writesTo: a save of the file a running save picked waits behind it, and the file is that save's only for its run", async () => {
  const w = world();
  w.coordinator.noteChange();
  const picked = place("picked");
  const first = w.coordinator.request({ kind: "saveAs" });
  nth(w, 0).job.writesTo(picked);
  w.destination = picked;
  const second = w.coordinator.request({ kind: "save" });
  await turns();
  assert.equal(w.pending.length, 1, "no second writer opens on the picked file while the first may still write it");
  nth(w, 0).answer({ kind: "cancelled" });
  assert.deepEqual(await first, { kind: "cancelled" });
  await turns();
  assert.equal(w.pending.length, 2, "the waiting save runs once the first is done");
  w.destination = place("file-a");
  void w.coordinator.request({ kind: "save" });
  assert.equal(w.pending.length, 3, "the place the cancelled save left is not held by the picked file's queue");
  w.destination = picked;
  nth(w, 1).answer(SAVED);
  assert.equal((await second).kind, "saved");
  nth(w, 2).answer(SAVED);
  await turns();
});

test("writesTo: a landing decided current acknowledges the file the save wrote, not the place it started from", async () => {
  const w = world();
  w.coordinator.noteChange();
  const done = w.coordinator.request({ kind: "saveAs" });
  const { job, answer } = nth(w, 0);
  job.writesTo(place("picked"));
  const log: string[] = [];
  job.landed({ current: function () { log.push("current"); }, obsolete: function () { log.push("obsolete"); } });
  assert.deepEqual(log, ["current"]);
  answer(SAVED);
  assert.deepEqual(await done, { kind: "saved", acknowledged: true });
  assert.equal(w.coordinator.confirmed(place("picked")).generation, 1);
  assert.equal(w.coordinator.confirmed(place("file-a")).generation, NEVER_CONFIRMED, "the place it started from is not acknowledged");
});

test("one queue per destination: saves for different places do not wait on each other", async () => {
  const w = world();
  void w.coordinator.request({ kind: "save" });
  w.destination = place("file-b");
  void w.coordinator.request({ kind: "save" });
  assert.equal(w.pending.length, 2);
  nth(w, 0).answer(SAVED);
  await turns();
  assert.equal(w.coordinator.running(), true, "the other place is still writing");
  nth(w, 1).answer(SAVED);
  await turns();
  assert.equal(w.coordinator.running(), false);
  assert.deepEqual(w.running, [true, true, true, false], "every change in how many are writing is told, not only the first and last");
});

test("each destination keeps its own confirmed generation and baseline", () => {
  const w = world();
  w.coordinator.noteChange();
  w.coordinator.confirmBaseline("base-a");
  w.coordinator.confirmClean();
  w.destination = place("file-b");
  assert.equal(w.coordinator.dirty(), true, "a place that never confirmed anything is behind");
  assert.equal(w.coordinator.confirmed().baseline, null);
  w.coordinator.confirmBaseline("base-b");
  assert.equal(w.coordinator.confirmed(place("file-a")).baseline, "base-a");
  assert.equal(w.coordinator.confirmed().baseline, "base-b");
  assert.equal(w.coordinator.dirty(place("file-a")), false);
});

test("a writer that answers nothing it can be judged by is a failure", async () => {
  const w = world();
  const done = w.coordinator.request({ kind: "save" });
  nth(w, 0).answer(undefined as unknown as WriterResult);
  const outcome = await done;
  assert.equal(outcome.kind, "failed");
});

test("a job whose document moved on owns nothing but stays alive while its coordinator runs", async () => {
  const w = world();
  const done = w.coordinator.request({ kind: "save" });
  const job = nth(w, 0).job;
  w.epoch = 2;
  assert.equal(job.owns(), false, "a new epoch ends the job's ownership");
  assert.equal(job.alive(), true, "the coordinator that started the job is still running");
  nth(w, 0).answer(SAVED);
  assert.deepEqual(await done, { kind: "obsolete", here: true });
  w.coordinator.stop();
  assert.equal(job.alive(), false, "a stop ends the job's lifetime");
});

test("stop: queued saves settle cancelled, a running write settles from its own answer, and nothing after the stop reaches a port", async () => {
  const w = world();
  const active = w.coordinator.request({ kind: "save" });
  const queued = w.coordinator.request({ kind: "saveAs" });
  const other = w.destination;
  w.destination = place("file-b");
  const elsewhere = w.coordinator.request({ kind: "save" });
  assert.equal(w.pending.length, 2, "one writer per destination is running");
  assert.equal(w.coordinator.waiting(), 1);
  w.destination = other;
  const job = nth(w, 0).job;
  assert.equal(job.alive(), true, "a running coordinator's job is alive");
  w.coordinator.stop();
  w.calls = 0;
  assert.deepEqual(await settled(queued), { kind: "cancelled" });
  assert.equal(w.coordinator.waiting(), 0);
  assert.equal(job.owns(), false, "a stopped coordinator owns nothing");
  assert.equal(job.alive(), false, "a stopped coordinator's job is not alive");
  job.moved();
  assert.deepEqual(await settled(w.coordinator.request({ kind: "save" })), { kind: "refused", reason: "The save coordinator is stopped" });
  nth(w, 0).answer(SAVED);
  nth(w, 1).answer({ kind: "failed", error: "disk" });
  assert.deepEqual(await settled(active), { kind: "obsolete", here: false }, "a write that lands after the stop is no longer this coordinator's to confirm");
  assert.deepEqual(await settled(elsewhere), { kind: "failed", error: "disk" });
  await turns();
  assert.equal(w.calls, 0, "no port was called after the stop");
  assert.equal(w.pending.length, 2, "the queued save never wrote");
  assert.deepEqual(w.obsolete, []);
  assert.deepEqual(w.running, [true, true], "a stop does not report the controls idle through a released port");
  w.coordinator.stop();
});

test("stop: a writer that rejects after the stop settles failed, and a stop with nothing running changes nothing a later stop would", async () => {
  const w = world();
  const active = w.coordinator.request({ kind: "save" });
  w.coordinator.stop();
  w.calls = 0;
  const error = new Error("gone");
  nth(w, 0).fail(error);
  assert.deepEqual(await settled(active), { kind: "failed", error: error });
  assert.equal(w.calls, 0);
  const idle = world();
  idle.coordinator.stop();
  idle.coordinator.stop();
  assert.equal(idle.calls, 0, "stopping an idle coordinator calls no port");
});

test("unsaved: a change noted since the last confirmClean is unsaved, wherever the document saves to", () => {
  const w = world();
  const c = w.coordinator;
  assert.equal(c.unsaved(), false, "nothing has changed yet");
  c.noteChange();
  assert.equal(c.unsaved(), true, "an edit is unsaved");
  c.confirmClean();
  assert.equal(c.unsaved(), false, "confirming clean saves it");
  c.noteChange();
  w.destination = place("file-b");
  assert.equal(c.unsaved(), true, "moving the document does not confirm the edit");
  c.confirmClean();
  assert.equal(c.unsaved(), false);
  w.destination = place("file-a");
  assert.equal(c.dirty(), true, "the first place never confirmed either edit");
  assert.equal(c.unsaved(), false, "but the document has no change since it was last confirmed clean");
});

test("unsaved: markUnsaved makes a clean document unsaved again without counting a change, until the next confirmClean", () => {
  const c = world().coordinator;
  const heard: string[] = [];
  c.onChange((change) => { heard.push(change); });
  c.markUnsaved();
  assert.deepEqual([c.unsaved(), c.changes(), heard], [true, 0, ["change"]]);
  c.confirmClean();
  assert.equal(c.unsaved(), false);
  c.noteChange();
  c.noteChange();
  c.markUnsaved();
  assert.deepEqual([c.unsaved(), c.changes()], [true, 2]);
  c.confirmClean();
  assert.deepEqual([c.unsaved(), c.changes()], [false, 2]);
});

test("unsaved: an acknowledged save does not confirm the document clean; only confirmClean does", async () => {
  const w = world();
  const c = w.coordinator;
  c.noteChange();
  const saving = c.request({ kind: "save" });
  nth(w, 0).answer({ kind: "saved" });
  assert.deepEqual(await saving, { kind: "saved", acknowledged: true });
  assert.equal(c.dirty(), false, "the destination is acknowledged");
  assert.equal(c.unsaved(), true, "the writer has not confirmed the document clean");
  c.confirmClean();
  assert.equal(c.unsaved(), false);
});

test("F2: a writer that writes in place is listed until its save settles, and a writer that does not is never listed", async () => {
  const w = world();
  const target = Object.freeze({ handle: "file-a" });
  assert.deepEqual(w.coordinator.writingInPlace(), []);
  w.coordinator.noteChange();
  const done = w.coordinator.request({ kind: "save" });
  assert.deepEqual(w.coordinator.writingInPlace(), [], "a writer that has not said it writes in place is not listed");
  nth(w, 0).job.writesInPlace(target);
  const listed = w.coordinator.writingInPlace();
  assert.equal(listed.length, 1);
  const write = listed[0];
  if (!write) throw new Error("the in-place save is not listed");
  assert.equal(write.identity, target);
  let waited: unknown = null;
  const waiting = write.settled.then(function (outcome) { waited = outcome; });
  await turns();
  assert.equal(waited, null, "the listed save is still writing");
  nth(w, 0).answer(SAVED);
  await done;
  await waiting;
  assert.deepEqual(waited, { kind: "saved", acknowledged: true }, "a reopen waiting on it sees the save's own outcome");
  assert.deepEqual(w.coordinator.writingInPlace(), [], "a settled save is no longer listed");
});

test("#2447: every active write is listed by its destination, a picked one as well as one in place, until it settles", async () => {
  const w = world();
  const picked = Object.freeze({ handle: "file-b" });
  w.coordinator.noteChange();
  const done = w.coordinator.request({ kind: "saveAs" });
  assert.deepEqual(w.coordinator.writing(), [], "nothing is picked yet");
  nth(w, 0).job.writesTo(picked);
  assert.deepEqual(w.coordinator.writing().map(function (write) { return write.identity; }), [picked]);
  assert.deepEqual(w.coordinator.writingInPlace(), [], "a picked write is not one in place");
  nth(w, 0).answer({ kind: "cancelled" });
  await done;
  await turns();
  assert.deepEqual(w.coordinator.writing(), [], "a cancelled write is no longer listed");

  const home = Object.freeze({ handle: "file-a" });
  const saving = w.coordinator.request({ kind: "save" });
  nth(w, 1).job.writesInPlace(home);
  assert.deepEqual(w.coordinator.writing().map(function (write) { return write.identity; }), [home]);
  nth(w, 1).answer(SAVED);
  await saving;
  await turns();
  assert.deepEqual(w.coordinator.writing(), []);
});

test("#2447: the last words are taken when the script is left and dropped when it stayed, only while its save runs", async () => {
  const w = world();
  const log: string[] = [];
  w.coordinator.noteChange();
  const done = w.coordinator.request({ kind: "save" });
  nth(w, 0).job.writesInPlace(Object.freeze({ handle: "file-a" }), {
    take: function (_waiting, automatic) { log.push("take:" + String(automatic)); return "answered"; },
    drop: function () { log.push("drop"); }
  });
  const write = w.coordinator.writingInPlace()[0];
  if (!write) throw new Error("the in-place save is not listed");
  write.leaving(true);
  write.stayed();
  assert.deepEqual(log, ["take:true", "drop"]);
  nth(w, 0).answer(SAVED);
  await done;
  write.leaving(true);
  write.stayed();
  assert.deepEqual(log, ["take:true", "drop"], "a settled save takes and drops nothing");
});

test("F2: a writer that says it writes in place after its save already failed is not listed", async () => {
  const w = world();
  w.coordinator.noteChange();
  const done = w.coordinator.request({ kind: "save" });
  const job = nth(w, 0).job;
  nth(w, 0).fail(new Error("disk full"));
  await done.catch(function () { return null; });
  await turns();
  job.writesInPlace(Object.freeze({ handle: "file-a" }));
  assert.deepEqual(w.coordinator.writingInPlace(), []);
});

test("a picked save takes the last words, or gives way and frees the file its script has", async () => {
  for (const answer of ["answered", "gives way"] as const) {
    const w = world();
    const log: string[] = [];
    w.coordinator.noteChange();
    const copying = w.coordinator.request({ kind: "saveAs" });
    nth(w, 0).job.writesTo(place("file-b"), {
      take: function (waiting, automatic) { log.push(waiting.length + ":" + String(automatic)); return answer; },
      drop: function () { log.push("drop"); }
    });
    assert.equal(w.coordinator.leave(true), answer === "answered");
    w.coordinator.stayed();
    assert.deepEqual(log, ["0:true", "drop"]);
    const own = w.coordinator.request({ kind: "save" });
    assert.equal(w.pending.length, answer === "answered" ? 1 : 2, "the script's own file is free only once the copy gives way");
    nth(w, 0).answer(answer === "answered" ? SAVED : { kind: "cancelled" });
    await copying;
    await turns();
    nth(w, 1).answer(SAVED);
    await own;
    assert.equal(w.coordinator.leave(true), false, "a settled save takes nothing");
  }
});
