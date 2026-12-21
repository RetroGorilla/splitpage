import assert from "node:assert/strict";
import { test } from "node:test";
import { createCollaborationState } from "../../../src/application/collaboration/state.ts";
import type { NoticeKind } from "../../../src/application/effects/ports.ts";
import { NO_CHANGES } from "../../../src/application/session/change-set.ts";
import type { SessionChange } from "../../../src/application/session/change-set.ts";
import type { DocumentNumbering } from "../../../src/core/document/numbering.ts";
import { fakeNotices } from "../fakes.ts";
import {
  BEAT_LINK_ANSWER_MS, BEAT_LINK_GONE, BEAT_LINK_NOT_YET, BEAT_LINK_WAIT_MS, beatLinkCopier, mountBeatLinkRelay, mountBeatLinkTarget
} from "../../../src/features/collaboration/beat-link.ts";
import type { IdentityChannel } from "../../../src/application/identity/ports.ts";
import { readSharedBeatLink, readSharedBeatTarget, sharedBeatHref } from "../../../shared/shared-script.ts";
import type { SharedScriptIdentity } from "../../../shared/shared-script.ts";

const target = { deployment: "Relay_1", script: "Script-2", beat: "rk3j_9-x" };
const web = "https://relay.example/?deployment=Relay_1&script=Script-2&beat=rk3j_9-x";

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

function openHarness(beats: string[]) {
  const collaboration = createCollaborationState();
  const shownTo = notices();
  const calls: string[] = [];
  const documentListeners = new Set<(kind: SessionChange["kind"]) => void>();
  const currentListeners = new Set<() => void>();
  let current: SharedScriptIdentity | null = null;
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
    reveal: beat => { calls.push("reveal:" + beat); },
    top: () => { calls.push("top"); },
    notices: shownTo,
    later: (run, ms) => {
      const timer = { run, ms, cancelled: false };
      timers.push(timer);
      return () => { timer.cancelled = true; };
    }
  });
  return {
    collaboration, calls, timers, view, shown: shownTo.shown,
    documentChanged: (kind: SessionChange["kind"] = "remote") => { for (const listener of [...documentListeners]) listener(kind); },
    listening: () => documentListeners.size + currentListeners.size,
    enter: (identity: SharedScriptIdentity) => { current = identity; collaboration.enter(); },
    activeFirst: () => { collaboration.enter(); },
    named: (identity: SharedScriptIdentity) => {
      current = identity;
      for (const listener of [...currentListeners]) listener();
    }
  };
}

test("a beat link opens when the session names its script after the session became active", () => {
  const h = openHarness(["rk3j_9-x"]);
  h.view.open(target);
  h.activeFirst();
  assert.deepEqual(h.calls, [], "active, but the script is not known yet");
  h.named(target);
  assert.deepEqual(h.calls, ["reveal:rk3j_9-x"]);
  assert.equal(h.listening(), 0);
});

test("a beat link waits for its shared script, then reveals the beat once", () => {
  const h = openHarness(["r1", "rk3j_9-x"]);
  h.view.open(target);
  assert.deepEqual(h.calls, [], "nothing happens before the script opens");
  h.enter(target);
  assert.deepEqual(h.calls, ["reveal:rk3j_9-x"]);
  assert.equal(h.listening(), 0, "the request is finished and stops listening");
  h.documentChanged();
  h.collaboration.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: true });
  assert.deepEqual(h.calls, ["reveal:rk3j_9-x"]);
  assert.deepEqual(h.shown, []);
});

test("a beat link into the script already open reveals the beat at once", () => {
  const h = openHarness(["rk3j_9-x"]);
  h.enter(target);
  h.view.open(target);
  assert.deepEqual(h.calls, ["reveal:rk3j_9-x"]);
});

test("a beat link is dropped when another shared script opens instead", () => {
  const h = openHarness(["rk3j_9-x"]);
  h.view.open(target);
  h.enter({ deployment: "Relay_1", script: "Other" });
  assert.deepEqual(h.calls, []);
  assert.equal(h.listening(), 0);
  assert.deepEqual(h.shown, []);
});

test("a beat that is not in the local copy waits for the relay's first sync before it is called gone", () => {
  const beats = ["r1"];
  const h = openHarness(beats);
  h.view.open(target);
  h.enter(target);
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
  h.enter(target);
  h.collaboration.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: true });
  assert.deepEqual(h.calls, ["top"]);
  assert.deepEqual(h.shown, [[BEAT_LINK_GONE, "warn"]]);
  assert.equal(BEAT_LINK_GONE, "That beat isn’t in the script any more.");
  assert.equal(h.timers[0]?.cancelled, true);
  assert.equal(h.listening(), 0);
});

test("offline, a missing beat is not called gone when the wait runs out, only not found yet", () => {
  const h = openHarness(["r1"]);
  h.view.open(target);
  h.enter(target);
  h.documentChanged();
  assert.equal(h.timers.length, 1, "one wait, however often the document changes");
  h.timers[0]?.run();
  assert.deepEqual(h.calls, [], "the script is not moved to the top");
  assert.deepEqual(h.shown, [[BEAT_LINK_NOT_YET, "warn"]]);
  assert.equal(BEAT_LINK_NOT_YET, "Could not find that beat yet. It may still be loading.");
  h.documentChanged();
  h.collaboration.setRelay({ connected: false, firstSyncDone: false, pendingChangeCount: 0, serverSaved: false });
  assert.equal(h.timers.length, 1, "no second wait and no second notice");
  assert.deepEqual(h.shown, [[BEAT_LINK_NOT_YET, "warn"]]);
});

test("connected but slow, a beat that arrives after the wait still opens", () => {
  const beats = ["r1"];
  const h = openHarness(beats);
  h.view.open(target);
  h.enter(target);
  h.collaboration.setRelay({ connected: true, firstSyncDone: false, pendingChangeCount: 0, serverSaved: false });
  h.timers[0]?.run();
  assert.deepEqual(h.shown, [[BEAT_LINK_NOT_YET, "warn"]], "a connected relay that has not synced does not call the beat gone");
  beats.push("rk3j_9-x");
  h.documentChanged();
  assert.deepEqual(h.calls, ["reveal:rk3j_9-x"]);
  assert.equal(h.listening(), 0);
});

test("a first sync after the wait that lacks the beat calls it gone without moving the script", () => {
  const h = openHarness(["r1"]);
  h.view.open(target);
  h.enter(target);
  h.timers[0]?.run();
  h.collaboration.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: true });
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.shown, [[BEAT_LINK_NOT_YET, "warn"], [BEAT_LINK_GONE, "warn"]]);
  assert.equal(h.listening(), 0);
});

test("after the wait, the member's own edit drops the beat link so a late sync cannot move the caret", () => {
  const beats = ["r1"];
  const h = openHarness(beats);
  h.view.open(target);
  h.enter(target);
  h.documentChanged("edit");
  assert.equal(h.listening() > 0, true, "an edit inside the wait keeps waiting");
  h.timers[0]?.run();
  h.documentChanged("edit");
  assert.equal(h.listening(), 0);
  beats.push("rk3j_9-x");
  h.collaboration.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: true });
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.shown, [[BEAT_LINK_NOT_YET, "warn"]]);
});

test("disposing drops a waiting beat link", () => {
  const h = openHarness(["rk3j_9-x"]);
  h.view.open(target);
  h.view.dispose();
  h.enter(target);
  assert.deepEqual(h.calls, []);
  assert.equal(h.listening(), 0);
});

function channelPair() {
  const ends: (IdentityChannel & { closed: boolean; sent: unknown[] })[] = [];
  for (let i = 0; i < 2; i++) {
    const end = {
      onmessage: null as IdentityChannel["onmessage"], closed: false, sent: [] as unknown[],
      postMessage(message: unknown) {
        end.sent.push(message);
        const other = ends[1 - i];
        if (!other?.closed) other?.onmessage?.({ data: structuredClone(message) });
      },
      close() { end.closed = true; }
    };
    ends.push(end);
  }
  return ends as [typeof ends[0], typeof ends[0]];
}

function relayHarness(channel: IdentityChannel | null, current: SharedScriptIdentity | null) {
  const opened: unknown[] = [];
  const timers: { run: () => void; ms: number; cancelled: boolean }[] = [];
  let next = 0;
  const relay = mountBeatLinkRelay({
    channel,
    current: () => current,
    open: beat => { opened.push(beat); },
    id: () => "ask-" + ++next,
    later: (run, ms) => {
      const timer = { run, ms, cancelled: false };
      timers.push(timer);
      return () => { timer.cancelled = true; };
    }
  });
  return { relay, opened, timers };
}

test("a beat link for a script open in another tab is handed to that tab, which reveals the beat", async () => {
  const [mine, theirs] = channelPair();
  const asking = relayHarness(mine, null);
  const holding = relayHarness(theirs, { deployment: "Relay_1", script: "Script-2" });
  assert.equal(await asking.relay.forward(target), true);
  assert.deepEqual(holding.opened, [target]);
  assert.deepEqual(asking.opened, []);
  assert.equal(asking.timers[0]?.ms, BEAT_LINK_ANSWER_MS);
  assert.equal(asking.timers[0]?.cancelled, true);
  assert.deepEqual(mine.sent, [{ type: "splitpage-beat-link", id: "ask-1", ...target }], "the request carries the three IDs and nothing else");
});

test("a tab holding another script does not answer, and the request runs out", async () => {
  const [mine, theirs] = channelPair();
  const asking = relayHarness(mine, null);
  const holding = relayHarness(theirs, { deployment: "Relay_1", script: "Other" });
  const answer = asking.relay.forward(target);
  asking.timers[0]?.run();
  assert.equal(await answer, false);
  assert.deepEqual(holding.opened, []);
  assert.deepEqual(theirs.sent, []);
});

test("a malformed request is ignored, and a page without a channel forwards nothing", async () => {
  const [mine, theirs] = channelPair();
  const holding = relayHarness(theirs, { deployment: "Relay_1", script: "Script-2" });
  for (const data of [null, "beat", { type: "splitpage-beat-link", ...target }, { type: "splitpage-beat-link", id: "x", ...target, beat: "a b" },
    { type: "other", id: "x", ...target }]) mine.postMessage(data);
  assert.deepEqual(holding.opened, []);
  assert.equal(await relayHarness(null, null).relay.forward(target), false);
});

test("disposing the relay settles a waiting request and closes the channel", async () => {
  const [mine] = channelPair();
  const asking = relayHarness(mine, null);
  const answer = asking.relay.forward(target);
  asking.relay.dispose();
  assert.equal(await answer, false);
  assert.equal(mine.closed, true);
  assert.equal(mine.onmessage, null);
});