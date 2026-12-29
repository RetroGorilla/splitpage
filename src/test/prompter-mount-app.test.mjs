import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { adoptReplacement, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { sharedEntry } from "../bootstrap/wiring/shared-entry.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { openPrompter, closePrompter, setPrompterPlaying, startVoiceFollow, setPrompterBeatMode, stepBeat } from "../features/prompter/prompter.ts";

await bootApp();
const { prompterState } = await import("../bootstrap/wiring/ports/preferences.ts");
const { mountPrompterVisibilityFeature } = await import("../bootstrap/wiring/views.ts");
const { documentTransitions } = await import("../bootstrap/wiring/transition-owners.ts");
after(closeApp);

const frame = () => new Promise(resolve => requestAnimationFrame(resolve));

async function until(predicate) {
  for (let attempt = 0; attempt < 30 && !predicate(); attempt++) await frame();
  assert.ok(predicate());
}

async function openWithPeer(t, raw) {
  adoptReplacement(migrateRows(raw));
  let local;
  assert.deepEqual(await sharedEntry().enter(undefined, undefined, undefined, ports => (doc, fail) => {
    const { native, backend } = openNativeEditor(ports, doc, fail);
    local = native;
    return { ...backend, unconfirmedEdits: () => false };
  }), { ok: true });
  const peer = openNativeSession({ kind: "state", state: local.encodeState() }, { actor: "Peer", sanitize: sanitizeHtml });
  t.after(() => { closePrompter(); peer.close(); sharedEntry().leave(); });
  openPrompter();
  function receive(result) {
    assert.equal(result.kind, "written");
    assert.equal(applyNativePeerUpdate(local, peer.encodeState()), true);
  }
  return { local, peer, receive };
}

test("open Present and the rundown follow a co-writer's scene headers", async t => {
  const track = document.querySelector(".rundown-track");
  const width = Object.getOwnPropertyDescriptor(track, "clientWidth");
  let layouts = 0;
  Object.defineProperty(track, "clientWidth", { configurable: true, get: () => { layouts++; return 1200; } });
  t.after(() => {
    if (width) Object.defineProperty(track, "clientWidth", width);
    else delete track.clientWidth;
  });
  const { peer, receive } = await openWithPeer(t, { title: "Harbour",
    rows: [{ id: "r1", audioText: "Start here." }, { id: "r2", audioText: "Keep reading." }],
    sections: [{ id: "H1", name: "Pier", firstSceneId: "r1" }]
  });
  const scroll = document.getElementById("prompter-scroll");
  Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 2000 });
  t.after(() => { delete scroll.scrollHeight; });
  const word = document.querySelector("#prompter-content .w");
  const block = document.querySelector("#pp-rd-track .pp-rd-block");
  scroll.scrollTop = 24;
  const label = () => document.getElementById("pp-section").textContent;
  const rundown = () => [...document.querySelectorAll("#rundown .rd-section")].map(el => el.textContent);
  assert.equal(label(), "A Pier");
  assert.deepEqual(rundown(), ["A Pier"]);

  async function follow(result, scene, scenes, playing) {
    receive(result);
    await until(() => label() === scene && rundown().join("|") === scenes.join("|"));
    assert.deepEqual(rundown(), scenes);
    assert.equal(label(), scene);
    assert.ok(document.querySelector("#prompter-content .w") === word);
    assert.ok(document.querySelector("#pp-rd-track .pp-rd-block") === block);
    if (!playing) assert.equal(scroll.scrollTop, 24);
    assert.equal(prompterState.isPlaying(), playing);
  }

  for (const [before, after] of [["Pier", "Piers"], ["Piers", "Boathouse"]]) {
    const name = peer.commands.anchorText({ beat: "H1", cell: "name" }, 0, before.length);
    assert.equal(name.kind, "anchored");
    const previous = layouts;
    await follow(peer.commands.renameHeading(name.range, after), "A " + after, ["A " + after], false);
    await frame();
    assert.equal(layouts - previous, 1);
  }
  setPrompterPlaying(true);
  await follow(peer.commands.moveBlocks([{ kind: "heading", id: "H1" }], { kind: "beat", id: "r2" }), "A", ["A", "B Boathouse"], true);
  await follow(peer.commands.removeHeading("H1"), "A", ["A"], true);
  const start = peer.commands.anchorText({ beat: "r1", cell: "narration" }, 0, 0);
  assert.equal(start.kind, "anchored");
  await follow(peer.commands.createHeading(start.range, "H2", "Opening"), "A Opening", ["A Opening"], true);
  await follow(peer.commands.removeHeading("H2"), "A", ["A"], true);
});

test("open Present in Beats mode follows a co-writer's scene header and paragraph start", async t => {
  const { peer, receive } = await openWithPeer(t, {
    title: "Splits",
    paragraphsDecided: true,
    rows: [
      { id: "r1", audioText: "First part" },
      { id: "r2", audioText: "second part" },
      { id: "r3", audioText: "third part." }
    ]
  });
  t.after(() => setPrompterBeatMode(false));
  const lines = () => [...document.querySelectorAll("#prompter-content .prompter-line")].map(el => el.textContent);
  const header = () => document.getElementById("pp-scene-pos").textContent;
  const readout = () => document.getElementById("pp-scene-readout").textContent;

  setPrompterBeatMode(true);
  stepBeat(1);
  assert.deepEqual(lines(), ["First part second part third part."]);
  assert.equal(header(), "A.2");
  assert.equal(readout(), "Beat A.2 of 3");

  const atSecond = peer.commands.anchorText({ beat: "r2", cell: "narration" }, 0, 0);
  assert.equal(atSecond.kind, "anchored");
  receive(peer.commands.createHeading(atSecond.range, "H2", "Second Scene"));
  await until(() => lines().length === 2);
  assert.deepEqual(lines(), ["First part", "second part third part."]);
  assert.equal(header(), "B.1");
  assert.equal(readout(), "Beat B.1 of 3");
  assert.equal(document.getElementById("pp-section").textContent, "B Second Scene");

  receive(peer.commands.setField({ kind: "editor-beat", id: "r3", field: "paragraphStart" }, true));
  await until(() => lines().length === 3);
  assert.deepEqual(lines(), ["First part", "second part", "third part."]);
  assert.equal(header(), "B.1");
  assert.equal(readout(), "Beat B.1 of 3");
});

test("Follow My Voice stops when the last live narration disappears and can start again", async t => {
  const desktop = window.__desktopTest;
  const voice = desktop.makeFakeBackend({ voice: true });
  desktop.setBackend(voice);
  const line = "Keep reading.";
  const { local, peer, receive } = await openWithPeer(t, { title: "Voice",
    rows: [{ id: "r1", audioText: line }, { id: "r2", visualText: "Wide shot" }, { id: "r3", visualText: "Close-up" }]
  });
  t.after(() => desktop.restoreBackend());
  function editNarration(session, length, text) {
    const at = session.commands.anchorText({ beat: "r2", cell: "narration" }, 0, length);
    assert.equal(at.kind, "anchored");
    return session.commands.replaceText(at.range, text ? [{ text, marks: {} }] : []);
  }
  async function follow(count, listening = true) {
    await startVoiceFollow();
    await frame();
    assert.equal(voice._voiceCalls.start, count);
    if (listening) {
      voice._voiceEmit({ type: "start", lang: "en-US" });
      assert.equal(prompterState.voiceFollowing(), true);
    }
  }
  async function stopped(count) {
    await until(() => document.querySelector("#prompter-content .prompter-empty"));
    assert.equal(prompterState.voiceFollowing(), false);
    assert.equal(document.getElementById("pp-voice-status").textContent, "");
    assert.equal(voice._voiceCalls.stop, count);
  }

  await follow(1);
  receive(peer.commands.removeRows(["r1"]));
  await stopped(1);
  receive(editNarration(peer, 0, line));
  await until(() => document.querySelector("#prompter-content .w"));
  await follow(2);
  assert.equal(editNarration(local, line.length, "").kind, "written");
  await stopped(2);
  assert.equal(editNarration(local, 0, line).kind, "written");
  await until(() => document.querySelector("#prompter-content .w"));
  await follow(3);
  assert.equal(editNarration(local, line.length, "é").kind, "written");
  await until(() => document.querySelector("#prompter-content .w")?.textContent === "é");
  assert.equal(prompterState.voiceFollowing(), true);
  assert.equal(voice._voiceCalls.stop, 2);
  assert.equal(editNarration(local, 1, "'").kind, "written");
  await until(() => document.querySelector("#prompter-content .w")?.textContent === "'");
  assert.equal(prompterState.voiceFollowing(), false);
  assert.equal(voice._voiceCalls.stop, 3);
  assert.equal(editNarration(local, 1, line).kind, "written");
  await until(() => document.querySelector("#prompter-content .w")?.textContent === "Keep");
  await follow(4, false);
  assert.equal(local.commands.setField({ kind: "editor-beat", id: "r2", field: "beatArchived" }, true).kind, "written");
  await stopped(4);
  voice._voiceEmit({ type: "start", lang: "en-US" });
  closePrompter();
  assert.equal(voice._voiceCalls.stop, 4);
});

function open() {
  documentTransitions().open({ from: { raw: {
    schema: 2, docId: "deeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", title: "Wake lock lifetime",
    rows: [{ id: "r1", status: "todo", visualText: "Scene", audioText: "One" }]
  } }, reason: "wake-lock-lifetime" });
  prompterState.setOpen(true);
}

for (const scenario of ["dispose and reopen", "same-ID replacement", "stale completion after remount", "normal completion"]) {
  test("prompter app: held visibility wake lock, " + scenario, async () => {
    open();
    const prior = Object.getOwnPropertyDescriptor(navigator, "wakeLock");
    const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
    let finish;
    let released = 0;
    const pending = new Promise((resolve) => { finish = resolve; });
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: () => pending } });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    const owner = mountPrompterVisibilityFeature();
    let replacement;
    try {
      document.dispatchEvent(new window.Event("visibilitychange"));
      if (scenario === "dispose and reopen" || scenario === "stale completion after remount") {
        owner.dispose();
        open();
        replacement = mountPrompterVisibilityFeature();
      } else if (scenario === "same-ID replacement") {
        const held = currentDocument();
        open();
        assert.notEqual(currentDocument(), held);
        assert.equal(currentDocument().docId, held.docId);
      }
      finish({ release: async () => { released++; } });
      await pending;
      await Promise.resolve();
      assert.equal(released, scenario === "normal completion" ? 0 : 1);
    } finally {
      owner.dispose();
      replacement?.dispose();
      const { disposePrompterView } = await import("../features/prompter/prompter.ts");
      disposePrompterView();
      prompterState.setOpen(false);
      if (prior) Object.defineProperty(navigator, "wakeLock", prior);
      else delete navigator.wakeLock;
      if (visibility) Object.defineProperty(document, "visibilityState", visibility);
      else delete document.visibilityState;
    }
  });
}
