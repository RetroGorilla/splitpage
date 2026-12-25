import assert from "node:assert/strict";
import { inspect } from "node:util";
import { parentPort } from "node:worker_threads";
import { startDrafts as mount } from "../../../src/application/recovery/drafts.ts";
import { deferred, fireDue, harness, restoreVersion, settle } from "./drafts-harness.ts";
import type { HeldWrite, TakenWire } from "./drafts-harness.ts";

const SEQUENCE_OPS = ["edit", "noteChange", "flush", "flushKeep", "fireTimers", "writeOk", "writeFails", "storeLost", "storeBack",
  "takeStart", "takeStartApplying", "takeAnswers", "applyTake", "applyNull", "detach", "resume", "settle"] as const;
type SequenceOp = typeof SEQUENCE_OPS[number];
const SEQUENCE_STARTS = ["no draft", "a draft to restore", "a take obtained and another restore done", "copy A stored"] as const;
type SequenceStart = typeof SEQUENCE_STARTS[number];
const SEQUENCE_LENGTH = 4;
const SEQUENCE_TAKEN = { header: { origin: { kind: "untitled" }, docIdWrittenOut: false }, stateJson: JSON.stringify(restoreVersion("Recovered")) } as unknown as TakenWire;

async function runSequence(ops: readonly SequenceOp[], start: SequenceStart): Promise<string | null> {
  const h = harness({ hasDraft: start === "a draft to restore" || start === "a take obtained and another restore done" });
  const gate = deferred<TakenWire>();
  h.desktop.taker = () => () => gate.promise;
  const writes: HeldWrite[] = [];
  let stored: string | null = null;
  h.desktop.write = (payload) => new Promise((resolve, reject) => {
    writes.push({ payload: payload as Record<string, unknown>, answer: resolve as (reply: unknown) => void, fail: reject });
  });
  const flushes: { answer: Promise<unknown>; matched: boolean | null }[] = [];
  const matches = () => stored === JSON.stringify(h.state.current);
  const freeze = () => {
    for (const f of flushes) if (f.matched === null && !inspect(f.answer).includes("<pending>")) f.matched = matches();
  };
  const drafts = mount({ ...h.ports, transitions: { ...h.ports.transitions, recover: (recovery) => { freeze(); return h.ports.transitions.recover(recovery); } } });
  const take = drafts.taker();
  let taking: Promise<unknown> | null = null, answeredTake = false;
  let delivered = null as { value: unknown } | null;
  let detachedAt: string | null = null, version = 0, failure: string | null = null;
  const owned = () => h.recovered.length + ":" + h.restoreDone.length;
  const watchFlush = (answer: Promise<{ ok?: boolean }>) => {
    const watched = { answer: answer as Promise<unknown>, matched: null as boolean | null };
    flushes.push(watched);
    void answer.then((value) => {
      if (value.ok === true && !(watched.matched ?? matches())) failure ??= "I1: a flush answered ok while the store holds another copy";
    });
  };
  const checkSettled = () => {
    if (drafts.detachRefusal() === "pending" && !h.timers.some((t) => t.live) && writes.length === 0) failure ??= "I3: pending with no wake-up";
  };
  try {
    if (start === "a take obtained and another restore done") await drafts.applyTaken(null);
    if (start === "copy A stored" || start === "a take obtained and another restore done") {
      void drafts.flush();
      await settle();
      const first = writes.shift();
      assert.ok(first);
      stored = String(first.payload["stateJson"]);
      first.answer({ ok: true, seq: first.payload["seq"], bytes: 1 });
    }
    await settle();
    for (const op of ops) {
      freeze();
      if (op === "edit") { h.state.current = { ...h.state.current, title: "v" + ++version } as typeof h.state.current; h.state.editSeq++; }
      else if (op === "noteChange") drafts.noteChange();
      else if (op === "flush" || op === "flushKeep") watchFlush(drafts.flush(op === "flushKeep" ? { keep: true } : null));
      else if (op === "fireTimers") { if (!h.timers.some((t) => t.live)) return null; fireDue(h.timers); }
      else if (op === "writeOk" || op === "writeFails") {
        const write = writes.shift();
        if (!write) return null;
        if (op === "writeFails") write.fail(new Error("test: write failed"));
        else { stored = String(write.payload["stateJson"]); write.answer({ ok: true, seq: write.payload["seq"], bytes: 1 }); }
      } else if (op === "storeLost" || op === "storeBack") {
        const writable = op === "storeBack";
        if (h.desktop.writable() === writable) return null;
        h.desktop.writable = () => writable;
      } else if (op === "takeStart" || op === "takeStartApplying") {
        if (!take || taking) return null;
        taking = take();
        if (op === "takeStart") void taking.then((value) => { delivered = { value }; });
        else void taking.then((value) => drafts.applyTaken(value));
      } else if (op === "takeAnswers") { if (!taking || answeredTake) return null; answeredTake = true; gate.resolve(SEQUENCE_TAKEN); }
      else if (op === "applyTake") { if (!delivered) return null; const value = delivered.value; delivered = null; void drafts.applyTaken(value); }
      else if (op === "applyNull") void drafts.applyTaken(null);
      else if (op === "detach") { if (drafts.detachSource().ok) detachedAt = owned(); }
      else if (op === "resume") { if (drafts.resumeWriting()) detachedAt = null; }
      if (op === "settle") await settle();
      else await Promise.resolve();
      if (detachedAt !== null && owned() !== detachedAt) failure ??= "I2: a restore changed the document or reported while detached";
      if (op === "settle") checkSettled();
      if (failure) return failure;
    }
    await settle();
    if (detachedAt !== null && owned() !== detachedAt) failure ??= "I2: a restore changed the document or reported while detached";
    checkSettled();
    return failure;
  } finally {
    await settle();
    drafts.dispose();
  }
}

const sequences: SequenceOp[][] = [[]];
for (let length = 0; length < SEQUENCE_LENGTH; length++) {
  for (const prefix of sequences.filter((s) => s.length === length)) for (const op of SEQUENCE_OPS) sequences.push([...prefix, op]);
}
const failures: string[] = [];
let ran = 0;
for (const start of SEQUENCE_STARTS) for (const ops of sequences) {
  const failure = await runSequence(ops, start);
  ran++;
  if (failure) failures.push(`${start}: ${ops.join(", ")}: ${failure}`);
}
parentPort?.postMessage({ ran, failures: failures.slice(0, 5) });
