import assert from "node:assert/strict";
import { test } from "node:test";
import { createCollaborationState } from "../../../src/application/collaboration/state.ts";
import type { NoticeKind } from "../../../src/application/effects/ports.ts";
import { NO_CHANGES } from "../../../src/application/session/change-set.ts";
import type { SessionChange } from "../../../src/application/session/change-set.ts";
import type { DocumentNumbering } from "../../../src/core/document/numbering.ts";
import { fakeNotices } from "../fakes.ts";
import {
  BEAT_LINK_ASKS, BEAT_LINK_ASK_MS, BEAT_LINK_GONE, BEAT_LINK_NOT_YET, BEAT_LINK_WAIT_MS, beatLinkCopier, mountBeatLinkRelay, mountBeatLinkTarget
} from "../../../src/features/collaboration/beat-link.ts";
import type { BeatLinkSession } from "../../../src/features/collaboration/ports.ts";
import type { IdentityChannel } from "../../../src/application/identity/ports.ts";
import { readSharedBeatLink, readSharedBeatTarget, sharedBeatHref } from "../../../shared/shared-script.ts";
import type { SharedScriptIdentity } from "../../../shared/shared-script.ts";

const target = { deployment: "Relay_1", script: "Script-2", beat: "rk3j_9-x" };
const web = "https://relay.example/?deployment=Relay_1&script=Script-2&beat=rk3j_9-x";
const synced = { connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: true };

test("the web link names the relay, the script and the beat, and nothing else", () => {
  assert.equal(sharedBeatHref("https://relay.example", target), web);
  assert.equal(sharedBeatHref("https://relay.example:8443", target), "https://relay.example:8443/?deployment=Relay_1&script=Script-2&beat=rk3j_9-x");
  assert.equal(sharedBeatHref("http://127.0.0.1:4470", target), "http://127.0.0.1:4470/?deployment=Relay_1&script=Script-2&beat=rk3j_9-x");
  for (const origin of ["https://relay.example/", "http://relay.example", "https://user@relay.example", "https://relay.example/path", "null", ""]) {
    assert.equal(sharedBeatHref(origin, target), null, origin);
  }
  assert.equal(sharedBeatHref("https://relay.example", { ...target, beat: "has space" }), null);
  assert.equal(sharedBeatHref("https://relay.example", { ...target, script: "" }), null);
  assert.equal(sharedBeatHref("https://relay.example", { ...target, token: "private" } as typeof target), web);
});

test("the web link is read back as exact IDs only", () => {
  assert.deepEqual(readSharedBeatLink(new URL(web).search), target);
  assert.deepEqual(readSharedBeatLink("?beat=rk3j_9-x&script=Script-2&deployment=Relay_1"), target);
  for (const search of [
    "", "?", "?deployment=Relay_1&script=Script-2", "?deployment=Relay_1&script=Script-2&beat=",
    "?deployment=Relay_1&script=Script-2&beat=r1&beat=r2", "?deployment=Relay_1&script=Script-2&beat=r1&join=x",
    "?deployment=Relay_1&script=Script-2&beat=r1&enrol=bad", "?enrol&deployment=Relay_1&script=Script-2&beat=r1",
    "?deployment=Relay_1&beat=r1", "?deployment=Relay_1&script=Script-2&beat=r%201", "?deployment=Relay_1&script=Script-2&beat=r1&",
    "deployment=Relay_1&script=Script-2&beat=r1", `?deployment=Relay_1&script=Script-2&beat=${"b".repeat(65)}`,
    `?deployment=Relay_1&script=Script-2&beat=r1${"x".repeat(300)}`
  ]) assert.equal(readSharedBeatLink(search), null, search);
  assert.deepEqual(readSharedBeatTarget({ ...target, token: "private" }), target);
  assert.equal(readSharedBeatTarget({ ...target, beat: "a b" }), null);
  assert.equal(readSharedBeatTarget(null), null);
});

function notices() {
  const fake = fakeNotices();
  const shown: [string, string | undefined][] = [];
  return {
    shown,
    show: (message: string, kind?: NoticeKind) => { shown.push([message, kind]); return fake.notices.show(message, kind); }
  };
}

test("copying a beat link is offered only when the script is shared, and reports the result", async () => {
  const shownTo = notices();
  const copied: string[] = [];
  let shared = false;
  let accept = true;
  const copier = beatLinkCopier({
    link: beat => shared ? sharedBeatHref("https://relay.example", { ...target, beat }) : null,
    clipboard: { copyText: async text => { copied.push(text); return accept; } },
    notices: shownTo
  });
  assert.equal(copier.available("rk3j_9-x"), false, "a solo script has no beat link");
  copier.copy("rk3j_9-x");
  assert.deepEqual(copied, []);
  shared = true;
  assert.equal(copier.available("rk3j_9-x"), true);
  assert.equal(copier.available("not a link id"), false, "a beat ID the link cannot carry offers nothing");
  copier.copy("rk3j_9-x");
  accept = false;
  copier.copy("rk3j_9-x");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(copied, [web, web]);
  assert.deepEqual(shownTo.shown, [["Could not copy the link.", "warn"], ["Link copied.", "ok"], ["Could not copy the link.", "warn"]]);
});

function session(identity: SharedScriptIdentity, paint = { current: true }): BeatLinkSession {
  return { ...identity, paintIsCurrent: () => paint.current };
}

function openHarness(beats: string[]) {
  const collaboration = createCollaborationState();
  const shownTo = notices();
  const calls: string[] = [];
  const reveals: (() => boolean)[] = [];
  const documentListeners = new Set<(kind: SessionChange["kind"]) => void>();
  const currentListeners = new Set<() => void>();
  let current: BeatLinkSession | null = null;
  const timers: { run: () => void; ms: number; cancelled: boolean }[] = [];
  const view = mountBeatLinkTarget({
    collaboration,
    document: {
      numbering: () => ({ beats: Object.fromEntries(beats.map(id => [id, {}])) }) as unknown as DocumentNumbering,
      onChange: listener => {
        const call = (kind: SessionChange["kind"]) => { listener({ kind, epoch: 1, generation: 1, changes: NO_CHANGES }); };
        documentListeners.add(call);
        return () => { documentListeners.delete(call); };
      }
    },
    current: () => current,
    onCurrentChange: listener => {
      currentListeners.add(listener);
      return () => { currentListeners.delete(listener); };
    },
    reveal: (beat, stillCurrent) => { calls.push("reveal:" + beat); reveals.push(stillCurrent); },
    top: () => { calls.push("top"); },
    notices: shownTo,
    later: (run, ms) => {
      const timer = { run, ms, cancelled: false };
      timers.push(timer);
      return () => { timer.cancelled = true; };
    }
  });
  const named = (next: BeatLinkSession | null) => {
    current = next;
    for (const listener of [...currentListeners]) listener();
  };
  return {
    collaboration, calls, reveals, timers, view, shown: shownTo.shown, named,
    documentChanged: (kind: SessionChange["kind"] = "remote") => { for (const listener of [...documentListeners]) listener(kind); },
    listening: () => documentListeners.size + currentListeners.size,
    live: () => timers.filter(timer => !timer.cancelled),
    enter: (next: BeatLinkSession) => { current = next; collaboration.enter(); },
    activeFirst: () => { collaboration.enter(); },
    leave: () => { collaboration.leave(); named(null); }
  };
}

test("a beat link opens when the session names its script after the session became active", () => {
  const h = openHarness(["rk3j_9-x"]);
  h.view.open(target);
  h.activeFirst();
  assert.deepEqual(h.calls, [], "active, but the script is not known yet");
  h.named(session(target));
  assert.deepEqual(h.calls, ["reveal:rk3j_9-x"]);
  assert.equal(h.listening(), 0);
});

test("a beat link waits for its shared script, then reveals the beat once", () => {
  const h = openHarness(["r1", "rk3j_9-x"]);
  h.view.open(target);
  assert.deepEqual(h.calls, [], "nothing happens before the script opens");
  h.enter(session(target));
  assert.deepEqual(h.calls, ["reveal:rk3j_9-x"]);
  assert.equal(h.listening(), 0, "the request is finished and stops listening");
  h.documentChanged();
  h.collaboration.setRelay(synced);
  assert.deepEqual(h.calls, ["reveal:rk3j_9-x"]);
  assert.deepEqual(h.shown, []);
});

test("a beat link into the script already open reveals the beat at once", () => {
  const h = openHarness(["rk3j_9-x"]);
  h.enter(session(target));
  h.view.open(target);
  assert.deepEqual(h.calls, ["reveal:rk3j_9-x"]);
});

test("a beat link is dropped when another shared script opens instead", () => {
  const h = openHarness(["rk3j_9-x"]);
  h.view.open(target);
  h.enter(session({ deployment: "Relay_1", script: "Other" }));
  h.documentChanged();
  assert.deepEqual(h.calls, []);
  assert.equal(h.listening(), 0);
  assert.deepEqual(h.shown, []);
});

test("a beat that is not in the local copy waits for the relay's first sync before it is called gone", () => {
  const beats = ["r1"];
  const h = openHarness(beats);
  h.view.open(target);
  h.enter(session(target));
  assert.deepEqual(h.calls, [], "the local copy may simply be behind");
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0]?.ms, BEAT_LINK_WAIT_MS);
  beats.push("rk3j_9-x");
  h.documentChanged();
  assert.deepEqual(h.calls, ["reveal:rk3j_9-x"], "the sync brought the beat in");
  assert.equal(h.timers[0]?.cancelled, true);
});

test("a beat gone from the synced script opens the script at the top with a short notice", () => {
  const h = openHarness(["r1"]);
  h.view.open(target);
  h.enter(session(target));
  h.collaboration.setRelay(synced);
  assert.deepEqual(h.calls, ["top"]);
  assert.deepEqual(h.shown, [[BEAT_LINK_GONE, "warn"]]);
  assert.equal(BEAT_LINK_GONE, "That beat isn’t in the script any more.");
  assert.equal(h.timers[0]?.cancelled, true);
  assert.equal(h.listening(), 0);
});

test("a first sync held back by buffered typing is not read as gone; the beat opens once the editor publishes it", () => {
  const beats = ["r1"];
  const paint = { current: true };
  const h = openHarness(beats);
  h.view.open(target);
  h.enter(session(target, paint));
  paint.current = false;
  h.collaboration.setRelay(synced);
  h.documentChanged("edit");
  assert.deepEqual(h.calls, [], "the editor has not shown the synced document yet");
  assert.deepEqual(h.shown, []);
  assert.equal(h.timers[0]?.cancelled, false, "the not-found-yet wait runs until the link is settled");
  beats.push("rk3j_9-x");
  paint.current = true;
  h.documentChanged("remote");
  assert.deepEqual(h.calls, ["reveal:rk3j_9-x"]);
  assert.deepEqual(h.shown, []);
  assert.equal(h.listening(), 0);
});

test("a beat is called gone only once the editor has caught up with the first sync", () => {
  const paint = { current: false };
  const h = openHarness(["r1"]);
  h.view.open(target);
  h.enter(session(target, paint));
  h.collaboration.setRelay(synced);
  h.collaboration.setRelay({ ...synced, connected: false, firstSyncDone: false });
  assert.deepEqual(h.shown, []);
  assert.equal(h.timers.length, 1, "losing the connection after the first sync starts no second wait");
  paint.current = true;
  h.documentChanged("remote");
  assert.deepEqual(h.calls, ["top"]);
  assert.deepEqual(h.shown, [[BEAT_LINK_GONE, "warn"]]);
  assert.equal(h.listening(), 0);
  assert.equal(h.live().length, 0);
});

test("an editor that stays behind after the first sync ends the link at the deadline; a later publish moves nothing", () => {
  const beats = ["r1"];
  const paint = { current: false };
  const h = openHarness(beats);
  h.view.open(target);
  h.enter(session(target, paint));
  h.collaboration.setRelay(synced);
  assert.deepEqual(h.shown, []);
  const waits = h.live();
  assert.equal(waits.length, 1, "the deadline still runs after the first sync");
  waits[0]?.run();
  assert.deepEqual(h.shown, [[BEAT_LINK_NOT_YET, "warn"]]);
  assert.equal(h.listening(), 0);
  beats.push("rk3j_9-x");
  paint.current = true;
  h.documentChanged("remote");
  assert.deepEqual(h.calls, [], "the beat published after the deadline does not move the caret");
});

test("a link released before its script opened is dropped, and a later join of the same script does not reveal it", () => {
  const h = openHarness(["rk3j_9-x"]);
  const release = h.view.open(target);
  release();
  assert.equal(h.live().length, 1, "the release settles on the next turn");
  h.live()[0]?.run();
  assert.equal(h.listening(), 0);
  h.enter(session(target));
  h.documentChanged("adopt");
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.shown, []);
});

test("a release after the join opened its script keeps the link", () => {
  const h = openHarness(["r1", "rk3j_9-x"]);
  const release = h.view.open(target);
  h.named(session(target));
  const late = h.live().length;
  release();
  assert.equal(h.live().length, late, "a link that found its session is not released");
  h.activeFirst();
  assert.deepEqual(h.calls, ["reveal:rk3j_9-x"]);
});

test("a release whose session arrives in the same turn keeps the link", () => {
  const beats = ["r1"];
  const h = openHarness(beats);
  const release = h.view.open(target);
  release();
  const settle = h.live();
  assert.equal(settle.length, 1);
  h.enter(session(target));
  h.documentChanged("remote");
  assert.deepEqual(h.calls, [], "the beat has not arrived yet");
  settle[0]?.run();
  assert.notEqual(h.listening(), 0, "the release keeps a link that found its session");
  beats.push("rk3j_9-x");
  h.documentChanged("remote");
  assert.deepEqual(h.calls, ["reveal:rk3j_9-x"]);
});

test("a release taken for an older link does not drop a newer link to the same script", () => {
  const beats = ["r1"];
  const h = openHarness(beats);
  const older = h.view.open(target);
  h.view.open({ ...target, beat: "newer_1" });
  older();
  assert.equal(h.live().length, 0, "the older link's release does nothing once it is replaced");
  beats.push("newer_1");
  h.enter(session(target));
  assert.deepEqual(h.calls, ["reveal:newer_1"]);
});

test("with no first sync in time, the link says not found yet and stops: nothing later moves the caret", () => {
  const beats = ["r1"];
  const h = openHarness(beats);
  h.view.open(target);
  h.enter(session(target));
  h.documentChanged();
  assert.equal(h.timers.length, 1, "one wait, however often the document changes");
  h.timers[0]?.run();
  assert.deepEqual(h.calls, [], "the script is not moved to the top");
  assert.deepEqual(h.shown, [[BEAT_LINK_NOT_YET, "warn"]]);
  assert.equal(BEAT_LINK_NOT_YET, "Could not find that beat yet. It may still be loading.");
  assert.equal(h.listening(), 0, "nothing is left waiting");
  h.documentChanged("remote");
  beats.push("rk3j_9-x");
  h.collaboration.setRelay(synced);
  h.documentChanged("remote");
  assert.deepEqual(h.calls, [], "a beat that arrives later does not move the member's caret");
  assert.deepEqual(h.shown, [[BEAT_LINK_NOT_YET, "warn"]]);
  assert.equal(h.timers.length, 1);
});

test("leaving the script while its beat is missing drops the link with its wait and listeners", () => {
  const beats = ["r1"];
  const h = openHarness(beats);
  h.view.open(target);
  h.enter(session(target));
  assert.equal(h.live().length, 1);
  h.leave();
  assert.equal(h.live().length, 0);
  assert.equal(h.listening(), 0);
  h.enter(session({ deployment: "Relay_1", script: "Other" }));
  h.collaboration.setRelay({ ...synced, connected: false });
  assert.deepEqual(h.shown, [], "the next document shows no notice");
  beats.push("rk3j_9-x");
  h.enter(session(target));
  h.named(session(target));
  h.collaboration.setRelay(synced);
  assert.deepEqual(h.calls, [], "reopening the same script does not fire the old jump");
  assert.deepEqual(h.shown, []);
});

test("a different session of the same script does not inherit the link", () => {
  const h = openHarness(["r1"]);
  h.view.open(target);
  h.enter(session(target));
  h.named(session(target));
  assert.equal(h.listening(), 0);
  assert.equal(h.live().length, 0);
});

test("a reveal is scheduled for its own session only", () => {
  const h = openHarness(["rk3j_9-x"]);
  h.enter(session(target));
  h.view.open(target);
  assert.equal(h.reveals[0]?.(), true);
  h.leave();
  assert.equal(h.reveals[0]?.(), false, "a reveal still queued after leaving does nothing");
});

test("a link waiting for its script is dropped when a different document opens", () => {
  const beats = ["rk3j_9-x"];
  const h = openHarness(beats);
  h.view.open(target);
  h.documentChanged("adopt");
  assert.equal(h.listening() > 0, true, "the opening document is checked once the opening has finished");
  h.timers.at(-1)?.run();
  assert.equal(h.listening(), 0);
  h.enter(session(target));
  h.named(session(target));
  assert.deepEqual(h.calls, []);
});

test("a link waiting for its script keeps waiting through the script's own opening", () => {
  const h = openHarness(["rk3j_9-x"]);
  h.view.open(target);
  h.activeFirst();
  h.documentChanged("adopt");
  h.enter(session(target));
  h.timers.at(-1)?.run();
  assert.deepEqual(h.calls, ["reveal:rk3j_9-x"]);
  assert.equal(h.listening(), 0);
});

test("opening a second link replaces the first", () => {
  const h = openHarness(["r1", "rk3j_9-x"]);
  h.view.open({ ...target, beat: "gone" });
  h.view.open(target);
  h.enter(session(target));
  assert.deepEqual(h.calls, ["reveal:rk3j_9-x"]);
  assert.equal(h.listening(), 0);
  assert.equal(h.live().length, 0);
});

test("disposing drops a waiting beat link", () => {
  const h = openHarness(["rk3j_9-x"]);
  h.view.open(target);
  h.view.dispose();
  h.enter(session(target));
  assert.deepEqual(h.calls, []);
  assert.equal(h.listening(), 0);
});

type TestChannel = IdentityChannel & { closed: boolean; sent: unknown[] };

function channelBus(count: number): TestChannel[] {
  const ends: TestChannel[] = [];
  for (let i = 0; i < count; i++) {
    const end: TestChannel = {
      onmessage: null, closed: false, sent: [],
      postMessage(message: unknown) {
        end.sent.push(message);
        for (const other of ends) if (other !== end && !other.closed) other.onmessage?.({ data: structuredClone(message) });
      },
      close() { end.closed = true; }
    };
    ends.push(end);
  }
  return ends;
}

function relayHarness(channel: IdentityChannel | null, holding: SharedScriptIdentity | null) {
  const opened: unknown[] = [];
  const timers: { run: () => void; ms: number; cancelled: boolean }[] = [];
  let next = 0;
  const state = { current: holding };
  const relay = mountBeatLinkRelay({
    channel,
    current: () => state.current,
    open: beat => { opened.push(beat); },
    id: () => "ask-" + ++next,
    later: (run, ms) => {
      const timer = { run, ms, cancelled: false };
      timers.push(timer);
      return () => { timer.cancelled = true; };
    }
  });
  const tick = () => {
    const timer = timers.filter(candidate => !candidate.cancelled).at(-1);
    if (!timer) return;
    timer.cancelled = true;
    timer.run();
  };
  return { relay, opened, timers, state, tick };
}

const script = { deployment: "Relay_1", script: "Script-2" };

test("a beat link for a script open in another tab is handed to that tab, which reveals the beat", async () => {
  const [mine, theirs] = channelBus(2) as [TestChannel, TestChannel];
  const asking = relayHarness(mine, null);
  const holding = relayHarness(theirs, script);
  assert.equal(await asking.relay.forward(target), true);
  assert.deepEqual(holding.opened, [target]);
  assert.deepEqual(asking.opened, []);
  assert.equal(asking.timers[0]?.ms, BEAT_LINK_ASK_MS);
  assert.equal(asking.timers[0]?.cancelled, true);
  assert.deepEqual(mine.sent, [{ type: "splitpage-beat-link", id: "ask-1", ...target }], "the request carries the three IDs and nothing else");
});

test("a tab still opening the script answers a repeated request once it is ready", async () => {
  const [mine, theirs] = channelBus(2) as [TestChannel, TestChannel];
  const asking = relayHarness(mine, null);
  const holding = relayHarness(theirs, null);
  const answer = asking.relay.forward(target);
  assert.deepEqual(holding.opened, [], "a tab that is still opening ignores the request");
  holding.state.current = script;
  asking.tick();
  assert.equal(await answer, true);
  assert.deepEqual(holding.opened, [target]);
  assert.equal(mine.sent.length, 2);
  assert.equal(asking.timers.every(timer => timer.cancelled), true);
});

test("a request is acted on once per tab and the asking tab accepts one answer", async () => {
  const [mine, first, second] = channelBus(3) as [TestChannel, TestChannel, TestChannel];
  const asking = relayHarness(mine, null);
  const before = relayHarness(first, script);
  const after = relayHarness(second, null);
  const answer = asking.relay.forward(target);
  assert.deepEqual(before.opened, [target]);
  mine.postMessage(mine.sent[0]);
  assert.deepEqual(before.opened, [target], "the same request is not acted on twice");
  before.state.current = null;
  after.state.current = script;
  second.postMessage({ type: "splitpage-beat-link-shown", id: "ask-1" });
  assert.equal(await answer, true);
  assert.deepEqual(after.opened, [], "a tab that was not holding the script when the request came does not act");
  assert.equal(asking.timers.length, 1, "an answered request is not asked again");
});

test("a tab holding another script does not answer, and the request runs out after a few tries", async () => {
  const [mine, theirs] = channelBus(2) as [TestChannel, TestChannel];
  const asking = relayHarness(mine, null);
  const holding = relayHarness(theirs, { deployment: "Relay_1", script: "Other" });
  const answer = asking.relay.forward(target);
  for (let i = 0; i < BEAT_LINK_ASKS; i++) asking.tick();
  assert.equal(await answer, false);
  assert.equal(mine.sent.length, BEAT_LINK_ASKS);
  assert.equal(BEAT_LINK_ASKS * BEAT_LINK_ASK_MS, 2_000);
  assert.deepEqual(holding.opened, []);
  assert.deepEqual(theirs.sent, []);
});

test("a malformed request is ignored, and a page without a channel forwards nothing", async () => {
  const [mine, theirs] = channelBus(2) as [TestChannel, TestChannel];
  const holding = relayHarness(theirs, script);
  for (const data of [null, "beat", { type: "splitpage-beat-link", ...target }, { type: "splitpage-beat-link", id: "x", ...target, beat: "a b" },
    { type: "other", id: "x", ...target }]) mine.postMessage(data);
  assert.deepEqual(holding.opened, []);
  assert.equal(await relayHarness(null, null).relay.forward(target), false);
});

test("disposing the relay settles a waiting request and closes the channel", async () => {
  const [mine] = channelBus(1) as [TestChannel];
  const asking = relayHarness(mine, null);
  const answer = asking.relay.forward(target);
  asking.relay.dispose();
  assert.equal(await answer, false);
  assert.equal(mine.closed, true);
  assert.equal(mine.onmessage, null);
  assert.equal(asking.timers.every(timer => timer.cancelled), true);
});
