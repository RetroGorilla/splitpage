import assert from "node:assert/strict";
import { test } from "node:test";
import { PRESENCE_AWAY_MS, PRESENCE_HOLD_MS, createPresenceState } from "../../../src/application/collaboration/presence.ts";
import type { PresencePeer, PresenceProfile } from "../../../src/application/collaboration/presence.ts";

const profile: PresenceProfile = { name: "Ada", color: "#80BDFB", view: "split", beat: "r1", side: "audioText", caret: null };
const peer = { clientId: 42, ...profile };
const blurred: PresencePeer = { ...peer, beat: null, side: null };

function fakeClock() {
  let time = 1000;
  const waiting = new Set<{ readonly at: number; readonly run: () => void }>();
  const set: number[] = [];
  return {
    set,
    waiting: () => waiting.size,
    now: () => time,
    jump(ms: number) { time += ms; },
    later(run: () => void, ms: number) {
      const entry = { at: time + ms, run };
      waiting.add(entry);
      set.push(ms);
      return () => { waiting.delete(entry); };
    },
    tick(ms: number) {
      time += ms;
      for (const entry of [...waiting]) if (entry.at <= time) { waiting.delete(entry); entry.run(); }
    }
  };
}

function shared() {
  const clock = fakeClock();
  const store = createPresenceState(clock);
  let changes = 0;
  store.onChange(() => { changes++; });
  const { receive, dispose } = store.bind(() => {});
  return { clock, store, receive, dispose, changes: () => changes };
}

test("a replacement binding receives the local profile and ignores replies and disposal from the previous binding", () => {
  const store = createPresenceState(fakeClock());
  const sent: PresenceProfile[] = [];
  const send = (next: PresenceProfile) => { sent.push(next); };
  const changes: number[] = [];
  const unsubscribe = store.onChange(() => changes.push(store.peers().length));
  store.setLocal(profile);
  const first = store.bind(send);
  first.receive([peer]);
  const second = store.bind(send);
  first.dispose();
  first.receive([peer]);
  assert.deepEqual(store.peers(), []);
  assert.deepEqual(sent, [profile, profile]);

  second.receive([peer]);
  const next = { ...profile, beat: "r2" };
  store.setLocal(next);
  assert.deepEqual(sent, [profile, profile, next]);
  assert.deepEqual(store.peers(), [peer]);
  second.dispose();
  second.receive([peer]);
  assert.deepEqual(store.peers(), []);
  assert.deepEqual(changes, [1, 0, 1, 0]);

  unsubscribe();
  const third = store.bind(send);
  assert.deepEqual(sent, [profile, profile, next]);
  third.receive([peer]);
  assert.deepEqual(changes, [1, 0, 1, 0]);
});

test("a person who leaves a cell keeps the place, is marked away after a pause and loses it after the hold", () => {
  const h = shared();
  h.receive([peer]);
  assert.equal(h.clock.waiting(), 0, "nothing waits while everyone has a place");
  h.receive([{ ...blurred, name: "Ada L" }]);
  assert.deepEqual(h.store.peers(), [{ ...peer, name: "Ada L" }], "the place stays with the newest name");
  h.clock.tick(PRESENCE_AWAY_MS - 1);
  assert.deepEqual(h.store.peers(), [{ ...peer, name: "Ada L" }]);
  const before = h.changes();
  h.clock.tick(1);
  assert.deepEqual(h.store.peers(), [{ ...peer, name: "Ada L", away: true }]);
  assert.equal(h.changes(), before + 1);
  h.clock.tick(PRESENCE_HOLD_MS - PRESENCE_AWAY_MS - 1);
  assert.equal(h.store.peers()[0]?.beat, "r1");
  h.clock.tick(1);
  assert.deepEqual(h.store.peers(), [{ ...blurred, name: "Ada L" }]);
  assert.equal(h.clock.waiting(), 0);
  h.receive([blurred]);
  assert.equal(h.store.peers()[0]?.beat, null, "a dropped place does not come back by itself");
});

test("a return, another beat, Present and leaving each end the hold at once", () => {
  const h = shared();
  h.receive([peer]);
  h.receive([blurred]);
  h.clock.tick(PRESENCE_AWAY_MS);
  const moved = { ...peer, beat: "r2" };
  h.receive([moved]);
  assert.deepEqual(h.store.peers(), [moved]);
  assert.equal(h.clock.waiting(), 0);

  h.receive([blurred]);
  const presenting: PresencePeer = { ...blurred, view: "present" };
  h.receive([presenting]);
  assert.deepEqual(h.store.peers(), [presenting]);
  assert.equal(h.clock.waiting(), 0);

  h.receive([peer]);
  h.receive([blurred]);
  h.receive([]);
  assert.deepEqual(h.store.peers(), []);
  assert.equal(h.clock.waiting(), 0);
  h.receive([blurred]);
  assert.deepEqual(h.store.peers(), [blurred], "a person who comes back without a place has none");

  h.receive([peer]);
  h.receive([blurred]);
  h.dispose();
  assert.equal(h.clock.waiting(), 0, "leaving the script cancels the wait");
  assert.deepEqual(h.store.peers(), []);
});

test("two tabs of one person age apart, and other people's updates set no new timers", () => {
  const h = shared();
  const tab = { ...peer, clientId: 43, beat: "r2" };
  h.receive([peer, tab]);
  h.receive([blurred, tab]);
  for (let i = 0; i < 20; i++) h.receive([blurred, { ...tab, beat: "r" + i }]);
  assert.deepEqual(h.clock.set, [PRESENCE_AWAY_MS]);
  h.clock.tick(PRESENCE_AWAY_MS);
  assert.deepEqual(h.store.peers().map(({ clientId, beat, away }) => [clientId, beat, away]), [[42, "r1", true], [43, "r19", undefined]]);
  h.receive([blurred, { ...blurred, clientId: 43 }]);
  h.clock.tick(PRESENCE_AWAY_MS);
  assert.deepEqual(h.store.peers().map(({ away }) => away), [true, true], "a later blur is not kept waiting by an earlier one");
  h.clock.tick(PRESENCE_HOLD_MS - 2 * PRESENCE_AWAY_MS);
  assert.deepEqual(h.store.peers().map(({ beat }) => beat), [null, "r19"]);
});

test("a clock set back drops a held place instead of keeping it", () => {
  const h = shared();
  h.receive([peer]);
  h.receive([blurred]);
  h.clock.jump(-60000);
  h.clock.tick(60000 + PRESENCE_AWAY_MS);
  assert.equal(h.store.peers()[0]?.away, true);
  h.clock.jump(-3600000);
  h.receive([blurred, { ...peer, clientId: 43 }]);
  h.receive([blurred, { ...blurred, clientId: 43 }]);
  h.clock.tick(PRESENCE_AWAY_MS);
  assert.deepEqual(h.store.peers().map(({ beat }) => beat), [null, "r1"]);
});
