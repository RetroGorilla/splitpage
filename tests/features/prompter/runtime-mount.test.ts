import { dom } from "../../../src/test/_dom.mjs";
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startPrompter } from "../../../src/features/prompter/prompter.ts";
import { mountPrompter } from "../../../src/features/prompter/mount.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fakeEntry, fakePrompterPorts } from "../fakes.ts";
import type { PrompterFeaturePorts } from "../../../src/features/prompter/ports.ts";
import type { PreferenceNotice } from "../../../src/application/preferences/preferences.ts";
import { createDesktopRecognition, forgetDesktopVoice } from "../../../src/adapters/desktop/desktop-voice.ts";
import { restoreDesktop, useDesktopForTest } from "../../../src/adapters/desktop/desktop-port.ts";
import type { DesktopPort } from "../../../src/adapters/desktop/desktop-port.ts";
import type { Run } from "../../../src/core/text/runs.ts";
import { NO_CHANGES } from "../../../src/application/session/change-set.ts";
import type { ChangeSet } from "../../../src/application/session/change-set.ts";
import type { SessionListener } from "../../../src/application/session/document-session.ts";
import { DEFAULT_WPM } from "../../../src/core/document/timing.ts";

const realm = globalThis as unknown as Record<string, unknown>;
const win = dom.window;
realm.location = win.location;
realm.history = win.history;
realm.requestAnimationFrame = () => 1;
realm.cancelAnimationFrame = () => {};
const page = readFileSync(new URL("../../../src/page.html", import.meta.url), "utf8");

function harness() {
  dom.reconfigure({ url: "https://splitpage.test/" });
  win.document.documentElement.innerHTML = page;
  const doc = migrateRows({ title: "Reading", rows: [{ id: "r1", audioText: "First scene." }, { id: "r2", audioText: "Second scene.", status: "shot" }] }, fakeMigration().ports);
  return fakePrompterPorts(doc);
}

test("Present keeps saved and implicit paragraphs through skipped and empty first beats, and keeps its sentence rule", () => {
  harness();
  const doc = migrateRows({ paragraphsDecided: true, rows: [
    { id: "a", audioText: "First" },
    { id: "b", audioText: "Skipped", paragraphStart: true, status: "shot" },
    { id: "c", audioText: "Second" },
    { id: "d", audioText: "", visualText: "Picture", paragraphStart: true },
    { id: "e", audioText: "Third." },
    { id: "f", audioText: "Fourth" },
    { id: "g", audioText: "", visualText: "Scene picture" },
    { id: "h", audioText: "Fifth" },
    { id: "i", audioText: "continues" }
  ], sections: [{ id: "scene", name: "Scene", firstSceneId: "g" }] }, fakeMigration().ports);
  const h = fakePrompterPorts(doc);
  const runtime = startPrompter(h.ports);
  try {
    runtime.setSkipShot(true);
    runtime.buildPrompterContent();
    assert.deepEqual(Array.from(document.querySelectorAll(".prompter-line"), line => line.textContent),
      ["First", "Second", "Third.", "Fourth", "Fifth continues"]);
  } finally { runtime.dispose(); }
});

test("Present applies the device text colour immediately and keeps it when reopening the script", () => {
  const h = harness();
  const runtime = startPrompter(h.ports);
  const mounted = mountPrompter({ window: win as unknown as Window, ports: runtime });
  try {
    runtime.openPrompter();
    const select = document.querySelector<HTMLSelectElement>("#pp-color");
    assert.ok(select);
    assert.equal(select.value, "white");
    const script = h.reader.document.current();
    select.value = "mint";
    select.dispatchEvent(new win.Event("change") as Event);
    assert.equal(document.getElementById("prompter")?.dataset.textColor, "mint");
    assert.equal(h.ports.preferences.prompterColor(), "mint");
    runtime.closePrompter();
    runtime.openPrompter();
    assert.equal(select.value, "mint");
    assert.equal(h.reader.document.current(), script);
  } finally { mounted.dispose(); runtime.dispose(); }
});

test("Present reads past a name chip as if it were not there", () => {
  harness();
  const doc = migrateRows({ rows: [{ id: "a", audioText: "chip" }] }, fakeMigration().ports);
  const h = fakePrompterPorts(doc);
  const sam = { atom: "who" as const, name: "Sam", text: "@Sam", marks: {} };
  const cells: Record<string, Run[]> = { chip: [sam, { text: " Ask them, ", marks: {} }, sam, { text: " now.", marks: {} }] };
  const runtime = startPrompter({ ...h.ports, text: { ...h.ports.text, cellOf: (html: unknown) => cells[String(html)] ?? [] } });
  try {
    runtime.buildPrompterContent();
    assert.deepEqual(Array.from(document.querySelectorAll(".prompter-line"), line => line.textContent), ["Ask them, now."]);
    assert.equal(document.querySelector("#prompter-content")?.textContent?.includes("@"), false);
  } finally { runtime.dispose(); }
});

test("C8 refused external launch does not skip onboarding or fetch a script", async () => {
  const h = harness(), previous = sessionStorage.getItem("splitpage-prompter-launch"), fetchBefore = globalThis.fetch;
  dom.reconfigure({ url: "https://splitpage.test/#script=" + "1".repeat(64) });
  let skipped = 0, reads = 0;
  globalThis.fetch = async () => { reads++; throw new Error("refused fetch"); };
  const runtime = startPrompter({ ...h.ports, entry: fakeEntry(() => ({ refused: "buffer-composition" })),
    preferences: { ...h.ports.preferences, skipOnboardingForPrompter: () => { skipped++; } } });
  try {
    const hooks = win as unknown as { __prompterTest: { launchFromScript: (token: string) => Promise<boolean> } };
    assert.equal(await hooks.__prompterTest.launchFromScript("1".repeat(64)), false);
    assert.equal(skipped, 0); assert.equal(reads, 0); assert.equal(h.state.open, false);
  } finally {
    runtime.dispose(); globalThis.fetch = fetchBefore;
    if (previous === null) sessionStorage.removeItem("splitpage-prompter-launch"); else sessionStorage.setItem("splitpage-prompter-launch", previous);
    dom.reconfigure({ url: "https://splitpage.test/" });
  }
});

test("prompter runtime uses fake document, preferences, panels and tag container ports", () => {
  const h = harness();
  h.flags.prompterMirror = true;
  const runtime = startPrompter(h.ports);
  try {
    assert.equal(runtime.mirror(), true);
    runtime.openPrompter();
    assert.equal(h.state.open, true);
    assert.equal(document.getElementById("prompter")?.hidden, false);
    assert.equal(document.querySelectorAll("#prompter-content .w").length, 4);
    assert.equal(h.calls.findIndex(call => call[0] === "closeAll") < h.calls.findIndex(call => call[0] === "setOpen"), true);
    runtime.setSkipShot(true);
    runtime.buildPrompterContent();
    assert.equal(document.querySelectorAll("#prompter-content .w").length, 2);
    runtime.setPrompterFlip(true);
    assert.equal(h.flags.prompterFlip, true);
    assert.equal(document.getElementById("prompter-scroll")?.classList.contains("flip"), true);
    runtime.closePrompter();
    assert.equal(h.state.open, false);
    assert.equal(document.getElementById("prompter")?.hidden, true);
  } finally {
    runtime.dispose();
  }
});

test("Present marks resolved and missing comments, and follows a co-writer resolving or removing one", () => {
  harness();
  const comments = (resolved: string[], ids = ["c1", "c2"]) => ids.map((id) => ({ id, anchorId: id, resolved: resolved.includes(id), replies: [] }));
  const script = (list: unknown[]) => migrateRows({ rows: [{ id: "a", audioText: "marked" }], comments: list }, fakeMigration().ports);
  const h = fakePrompterPorts(script(comments(["c2"])));
  const marked = (id: string): Run[] => [{ text: id, marks: { cmt: [id] } }];
  let hear: SessionListener | null = null;
  const runtime = startPrompter({ ...h.ports, text: { ...h.ports.text, cellOf: () => [...marked("c1"), { text: " ", marks: {} }, ...marked("c2"), { text: " ", marks: {} }, ...marked("c3")] },
    document: { ...h.ports.document, onChange: (listener) => { hear = listener; return () => { hear = null; }; } } });
  const shown = (): string[] => Array.from(document.querySelectorAll("#prompter-content .cmt-anchor"),
    (mark) => mark.getAttribute("data-cmt") + (mark.classList.contains("resolved") ? " resolved" : mark.classList.contains("stray") ? " stray" : " open"));
  const change = (list: unknown[]): void => {
    h.reader.replace(script(list));
    (hear as SessionListener | null)?.({ kind: "remote", epoch: 0, generation: 0, changes: { ...NO_CHANGES, docFields: ["comments"] } });
  };
  try {
    runtime.openPrompter();
    assert.deepEqual(shown(), ["c1 open", "c2 resolved", "c3 stray"]);
    change(comments(["c1"]));
    assert.deepEqual(shown(), ["c1 resolved", "c2 open", "c3 stray"]);
    change(comments([], ["c2"]));
    assert.deepEqual(shown(), ["c1 stray", "c2 open", "c3 stray"]);
  } finally { runtime.closePrompter(); runtime.dispose(); }
});

test("Present draws underlines until they are switched off, and remembers the choice", () => {
  const h = harness();
  const runtime = startPrompter(h.ports);
  const off = (): boolean | undefined => document.getElementById("prompter")?.classList.contains("pp-no-underlines");
  const button = () => document.getElementById("pp-underlines") as HTMLElement;
  try {
    assert.equal(runtime.underlines(), true);
    runtime.openPrompter();
    assert.equal(off(), false);
    assert.equal(button().getAttribute("aria-pressed"), "true");
    runtime.setPrompterUnderlines(false);
    assert.equal(h.flags.prompterUnderlines, false);
    assert.equal(off(), true);
    assert.equal(button().getAttribute("aria-pressed"), "false");
    runtime.closePrompter();
    runtime.openPrompter();
    assert.equal(runtime.underlines(), false);
    assert.equal(off(), true);
    runtime.setPrompterUnderlines(true);
    assert.equal(off(), false);
    assert.equal(button().classList.contains("is-active"), true);
  } finally { runtime.closePrompter(); runtime.dispose(); }
});

test("Present marks the page while it is open and while it reads, so the flow nav can stay and step aside", () => {
  const h = harness();
  const runtime = startPrompter(h.ports);
  const body = document.body;
  const marks = (): string[] => ["pp-nav", "pp-reading", "pp-nav-peek"].filter((name) => body.classList.contains(name));
  try {
    runtime.openPrompter();
    assert.deepEqual(marks(), ["pp-nav"]);
    runtime.setPrompterPlaying(true);
    assert.deepEqual(marks(), ["pp-nav", "pp-reading"]);
    body.classList.add("pp-nav-peek");
    runtime.setPrompterPlaying(false);
    assert.deepEqual(marks(), ["pp-nav"], "pausing brings the nav back and ends a peek");
    runtime.setPrompterPlaying(true);
    runtime.closePrompter();
    assert.deepEqual(marks(), []);
  } finally {
    runtime.dispose();
  }
});

test("the Scroll and Beats switch shows which mode is on", () => {
  const h = harness();
  const runtime = startPrompter(h.ports);
  const pressed = (id: string): string | null | undefined => document.getElementById(id)?.getAttribute("aria-pressed");
  try {
    runtime.openPrompter();
    assert.equal(pressed("pp-scroll-mode"), "true");
    assert.equal(pressed("pp-scene-mode"), "false");
    assert.equal(document.getElementById("pp-mode")?.classList.contains("is-beats"), false);
    runtime.setPrompterBeatMode(true);
    assert.equal(pressed("pp-scroll-mode"), "false");
    assert.equal(pressed("pp-scene-mode"), "true");
    assert.equal(document.getElementById("pp-mode")?.classList.contains("is-beats"), true);
    assert.equal(document.getElementById("pp-scene-next")?.hidden, false);
    runtime.setPrompterBeatMode(false);
    assert.equal(pressed("pp-scroll-mode"), "true");
    assert.equal(document.getElementById("pp-scene-next")?.hidden, true);
  } finally {
    runtime.closePrompter();
    runtime.dispose();
  }
});

test("Beat mode counts every beat in the script while Skip filmed only changes which beats it steps through", () => {
  harness();
  const doc = migrateRows({ rows: [
    { id: "a", audioText: "One.", status: "shot" }, { id: "b", audioText: "Two." },
    { id: "c", audioText: "Three.", status: "shot" }, { id: "d", audioText: "Four." }
  ] }, fakeMigration().ports);
  const h = fakePrompterPorts(doc);
  h.flags.prompterSceneMode = true;
  const runtime = startPrompter(h.ports);
  const readout = () => document.getElementById("pp-scene-readout")?.textContent;
  try {
    runtime.setSkipShot(true);
    runtime.openPrompter();
    assert.equal(readout(), "Beat A.2 of 4");
    runtime.stepBeat(1);
    assert.equal(readout(), "Beat A.4 of 4");
    runtime.stepBeat(1);
    assert.equal(readout(), "Beat A.4 of 4");
    runtime.setSkipShot(false);
    runtime.buildPrompterContent();
    runtime.cueBeatForCurrentPosition();
    assert.equal(readout(), "Beat A.1 of 4");
    runtime.stepBeat(1);
    assert.equal(readout(), "Beat A.2 of 4");
  } finally { runtime.dispose(); }
});

for (const skipFilmed of [false, true]) {
  test("Beat mode follows beats added and removed while Present is open" + (skipFilmed ? " with Skip filmed" : ""), () => {
    harness();
    const rows = (list: { id: string; audioText: string; status?: string }[]) => migrateRows({ rows: list }, fakeMigration().ports);
    const filmed = { id: "f", audioText: "Filmed.", status: "shot" };
    const h = fakePrompterPorts(rows([{ id: "a", audioText: "One." }, filmed, { id: "b", audioText: "Two." }, { id: "c", audioText: "Three." }]));
    h.flags.prompterSceneMode = true;
    let hear: SessionListener | null = null;
    const runtime = startPrompter({ ...h.ports, document: { ...h.ports.document, onChange: (listener) => {
      hear = listener;
      return () => { hear = null; };
    } } });
    const change = (list: { id: string; audioText: string; status?: string }[], part: Partial<ChangeSet>): void => {
      h.reader.replace(rows(list));
      hear?.({ kind: "remote", epoch: 0, generation: 0, changes: { ...NO_CHANGES, ...part } });
    };
    const readout = () => document.getElementById("pp-scene-readout")?.textContent;
    const content = () => document.getElementById("prompter-content")?.textContent ?? "";
    try {
      runtime.setSkipShot(skipFilmed);
      runtime.openPrompter();
      runtime.stepBeat(1);
      if (!skipFilmed) runtime.stepBeat(1);
      assert.equal(readout(), "Beat A.3 of 4");
      change([{ id: "a", audioText: "One." }, filmed, { id: "b", audioText: "Two." }, { id: "c", audioText: "Three." }, { id: "d", audioText: "Four." }], { rowsInserted: ["d"] });
      assert.equal(readout(), "Beat A.3 of 5");
      assert.match(content(), /Four\./);
      change([{ id: "a", audioText: "One." }, filmed, { id: "c", audioText: "Three." }, { id: "d", audioText: "Four." }], { rowsRemoved: ["b"] });
      assert.equal(readout(), "Beat A.3 of 4");
      assert.doesNotMatch(content(), /Two\./);
      runtime.stepBeat(1);
      assert.equal(readout(), "Beat A.4 of 4");
      change([{ id: "a", audioText: "One." }, filmed, { id: "c", audioText: "Three." }], { rowsRemoved: ["d"] });
      assert.equal(readout(), "Beat A.3 of 3");
      runtime.stepBeat(1);
      assert.equal(readout(), "Beat A.3 of 3");
      runtime.stepBeat(-1);
      assert.equal(readout(), skipFilmed ? "Beat A.1 of 3" : "Beat A.2 of 3");
    } finally { runtime.dispose(); }
    assert.equal(hear, null);
  });
}

class FakeRecognition {
  onstart: (() => void) | null = null;
  onresult: ((event: { resultIndex: number; results: { isFinal: boolean; 0: { transcript: string } }[] }) => void) | null = null;
  stopped = 0;
  start() { this.onstart?.(); }
  stop() { this.stopped++; }
}

function liveBeatHarness(
  t: TestContext,
  initial: { id: string; audioText: string; status?: string }[],
  beatMode: boolean,
  voice?: Partial<PrompterFeaturePorts["voice"]>,
  caretRow: string | null = null
) {
  harness();
  const rows = (list: typeof initial) => migrateRows({ rows: list }, fakeMigration().ports);
  const h = fakePrompterPorts(rows(initial));
  h.flags.prompterSceneMode = beatMode;
  const words = () => Array.from(document.querySelectorAll<HTMLElement>("#prompter-content .w"));
  const scroller = document.getElementById("prompter-scroll") as HTMLElement;
  t.mock.getter(win.HTMLElement.prototype, "offsetTop", function (this: HTMLElement) {
    return 200 + words().indexOf(this) * 100;
  });
  Object.defineProperties(scroller, {
    clientHeight: { value: 400 },
    scrollHeight: { get: () => 400 + words().length * 100 }
  });
  let hear: SessionListener | null = null;
  const runtime = startPrompter({ ...h.ports, focus: { lastRow: () => caretRow }, voice: { ...h.ports.voice, ...voice }, document: { ...h.ports.document, onChange: (listener) => {
    hear = listener;
    return () => { hear = null; };
  } } });
  const change = (list: typeof initial, part: Partial<ChangeSet>): void => {
    h.reader.replace(rows(list));
    hear?.({ kind: "remote", epoch: 0, generation: 0, changes: { ...NO_CHANGES, ...part } });
  };
  return { runtime, scroller, words, change };
}

test("Present shows a peer's rewrite of a beat and keeps the word on the reading line", (t) => {
  const first = { id: "a", audioText: "One two." }, last = { id: "c", audioText: "Three four five." };
  const initial = [first, { id: "b", audioText: "Old line." }, last];
  const { runtime, scroller, words, change } = liveBeatHarness(t, initial, false);
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  const content = () => document.getElementById("prompter-content")?.textContent ?? "";
  try {
    runtime.openPrompter();
    scroller.scrollTop = 500;
    assert.equal(words()[5]?.textContent, "four");
    change([first, { id: "b", audioText: "A much longer new line." }, last], { cells: [{ rowId: "b", field: "audioText" }] });
    const rebuild = frame.mock.calls.at(-1)?.arguments[0];
    assert.ok(rebuild);
    rebuild(0);
    assert.match(content(), /A much longer new line\./);
    assert.doesNotMatch(content(), /Old line/);
    assert.equal(words()[8]?.textContent, "four");
    assert.equal(scroller.scrollTop, 800);
  } finally { runtime.dispose(); }
});

const regroup = {
  before: [
    { id: "a", audioText: "One two." }, { id: "b", audioText: "three four five six seven." },
    { id: "c", audioText: "eight nine ten." }, { id: "d", audioText: "Last one here." }
  ],
  split: {
    list: [
      { id: "a", audioText: "One two." }, { id: "b", audioText: "three four " }, { id: "new", audioText: "five six seven." },
      { id: "c", audioText: "eight nine ten." }, { id: "d", audioText: "Last one here." }
    ],
    part: { rowsInserted: ["new"], cells: [{ rowId: "b", field: "audioText" as const }] },
    cue: 2, at: 500, word: "six", readout: "Beat A.3 of 5"
  },
  join: {
    list: [
      { id: "a", audioText: "One two." }, { id: "b", audioText: "three four five six seven. eight nine ten." },
      { id: "d", audioText: "Last one here." }
    ],
    part: { rowsRemoved: ["c"], cells: [{ rowId: "b", field: "audioText" as const }] },
    cue: 3, at: 800, word: "nine", readout: "Beat A.2 of 3"
  }
};

for (const kind of ["split", "join"] as const) for (const beatMode of [false, true]) {
  test("A peer's " + kind + " of the beat being read keeps the place with its words, " + (beatMode ? "Beats" : "Scroll"), (t) => {
    const { list, part, cue, at, word, readout } = regroup[kind];
    const { runtime, scroller, words, change } = liveBeatHarness(t, regroup.before, beatMode);
    const reading = () => words()[scroller.scrollTop / 100]?.textContent;
    try {
      runtime.openPrompter();
      if (beatMode) for (let step = beatMode ? 1 : 0; step < cue; step++) runtime.stepBeat(1);
      scroller.scrollTop = at;
      assert.equal(reading(), word);
      change(list, part);
      assert.equal(reading(), word);
      assert.equal(scroller.scrollTop, at);
      if (beatMode) assert.equal(document.getElementById("pp-scene-readout")?.textContent, readout);
    } finally { runtime.dispose(); }
  });
}

const first = { id: "a", audioText: "Repeat this." }, twin = { id: "b", audioText: "Repeat this." };
const twins = [first, twin, { id: "c", audioText: "Then stop." }];
const second = { step: true, at: 300 };
const moves = {
  "moves it above its twin": {
    ...second, list: [twin, first, ...twins.slice(2)], part: { rowsMoved: true }, to: 100, readout: "Beat A.1 of 3"
  },
  "moves it above its twin and splits another": {
    ...second, list: [twin, first, { id: "c", audioText: "Then " }, { id: "new", audioText: "stop." }],
    part: { rowsMoved: true, rowsInserted: ["new"] }, to: 100, readout: "Beat A.1 of 4"
  },
  "moves its twin above it and joins the next beat into it": {
    step: false, at: 100, list: [twin, { id: "a", audioText: "Repeat this. Then stop." }],
    part: { rowsMoved: true, rowsRemoved: ["c"] }, to: 300, readout: "Beat A.2 of 2"
  },
  "moves a beat with other words above it and splits another": {
    ...second, list: [...twins.slice(2), { id: "a", audioText: "Repeat " }, { id: "new", audioText: "this." }, twin],
    part: { rowsMoved: true, rowsInserted: ["new"] }, to: 500, readout: "Beat A.4 of 4"
  }
};

for (const [name, move] of Object.entries(moves)) for (const beatMode of [false, true]) for (const playing of [false, true]) {
  const how = (beatMode ? "Beats" : "Scroll") + (playing ? ", playing" : ", paused");
  test("The place follows the beat being read when a peer " + name + ", " + how, (t) => {
    const { runtime, scroller, change } = liveBeatHarness(t, twins, beatMode);
    t.mock.method(globalThis, "requestAnimationFrame", () => 1);
    try {
      runtime.openPrompter();
      if (beatMode && move.step) runtime.stepBeat(1);
      scroller.scrollTop = move.at;
      runtime.setPrompterPlaying(playing);
      change(move.list, move.part);
      assert.equal(scroller.scrollTop, move.to);
      assert.equal(runtime.playing(), playing);
      if (beatMode) assert.equal(document.getElementById("pp-scene-readout")?.textContent, move.readout);
    } finally { runtime.dispose(); }
  });
}

const long = Array.from({ length: 20 }, (_, beat) => ({ id: "r" + beat, audioText: "one two three four five." }));
const reads = {
  "an edit": { list: long.map((row) => row.id === "r1" ? { ...row, audioText: "one two new four five." } : row),
    part: { cells: [{ rowId: "r1", field: "audioText" as const }] }, most: 130 },
  "a split": { list: long.flatMap((row) => row.id === "r0" ? [{ id: "r0", audioText: "one two " },
    { id: "new", audioText: "three four five." }] : [row]), part: { rowsInserted: ["new"] }, most: 330 }
};

for (const [name, { list, part, most }] of Object.entries(reads)) {
  test("A rebuild for a peer's " + name + " reads the script's words no more than it needs", (t) => {
    const { runtime, scroller, change } = liveBeatHarness(t, long, true);
    const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
    const text = Object.getOwnPropertyDescriptor(win.Node.prototype, "textContent")?.get as (this: Node) => string;
    try {
      runtime.openPrompter();
      scroller.scrollTop = 300;
      let count = 0;
      t.mock.getter(win.Node.prototype, "textContent", function (this: HTMLElement) {
        if (this.classList?.contains("w")) count++;
        return text.call(this);
      });
      change(list, part);
      if (name === "an edit") (frame.mock.calls.at(-1)?.arguments[0] as FrameRequestCallback)(0);
      assert.ok(count >= 100 && count <= most, count + " words read");
    } finally { runtime.dispose(); }
  });
}

test("Skip filmed drops a beat a peer marks Filmed while Present is open, and the counter still counts every beat", (t) => {
  const first = { id: "a", audioText: "One." }, last = { id: "c", audioText: "Three." };
  const initial = [first, { id: "b", audioText: "Two." }, last];
  const { runtime, change } = liveBeatHarness(t, initial, true);
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  const readout = () => document.getElementById("pp-scene-readout")?.textContent;
  const content = () => document.getElementById("prompter-content")?.textContent ?? "";
  try {
    runtime.setSkipShot(true);
    runtime.openPrompter();
    runtime.stepBeat(1);
    runtime.stepBeat(1);
    assert.equal(readout(), "Beat A.3 of 3");
    change([first, { id: "b", audioText: "Two.", status: "shot" }, last], { cells: [{ rowId: "b", field: "status" }] });
    const rebuild = frame.mock.calls.at(-1)?.arguments[0];
    assert.ok(rebuild);
    rebuild(0);
    assert.doesNotMatch(content(), /Two\./);
    assert.equal(readout(), "Beat A.3 of 3");
    runtime.stepBeat(-1);
    assert.equal(readout(), "Beat A.1 of 3");
  } finally { runtime.dispose(); }
});

for (const filter of ["no filter", "Skip filmed", "Hide filmed"] as const) {
  test("A beat marked Filmed rebuilds Present only while a filter reads the mark (" + filter + ")", { timeout: 5000 }, (t) => {
    harness();
    const rows = (list: { id: string; audioText: string; status?: string }[]) => migrateRows({ rows: list }, fakeMigration().ports);
    const h = fakePrompterPorts(rows([{ id: "a", audioText: "One." }, { id: "b", audioText: "Two." }]));
    let hear: SessionListener | null = null;
    const runtime = startPrompter({ ...h.ports, viewFlags: { hideShot: () => filter === "Hide filmed" },
      document: { ...h.ports.document, onChange: (listener) => { hear = listener; return () => { hear = null; }; } } });
    const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
    const content = () => document.getElementById("prompter-content")?.textContent ?? "";
    try {
      runtime.setSkipShot(filter === "Skip filmed");
      runtime.openPrompter();
      const rebuilt = t.mock.fn();
      runtime.onViewChange(rebuilt);
      const before = frame.mock.callCount();
      h.reader.replace(rows([{ id: "a", audioText: "One." }, { id: "b", audioText: "Two.", status: "shot" }]));
      const listener = hear as SessionListener | null;
      assert.ok(listener);
      listener({ kind: "remote", epoch: 0, generation: 0, changes: { ...NO_CHANGES, cells: [{ rowId: "b", field: "status" }] } });
      for (const call of frame.mock.calls.slice(before)) {
        const rebuild = call.arguments[0];
        assert.ok(rebuild);
        rebuild(0);
      }
      assert.equal(rebuilt.mock.callCount(), filter === "no filter" ? 0 : 1);
      assert.equal(/Two\./.test(content()), filter === "no filter");
    } finally { runtime.dispose(); }
  });
}

function reflowHarness(t: TestContext) {
  const h = harness();
  const words = Array.from({ length: 60 }, (_, i) => "w" + i);
  h.reader.replace(migrateRows({ rows: [{ id: "a", audioText: words.join(" ") }] }, fakeMigration().ports));
  const runtime = startPrompter(h.ports);
  const mounted = mountPrompter({ window: win as unknown as Window, ports: runtime });
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  const scroller = document.getElementById("prompter-scroll") as HTMLElement;
  const prompter = document.getElementById("prompter") as HTMLElement;
  const rendered = () => Array.from(document.querySelectorAll<HTMLElement>("#prompter-content .w"));
  const layout = { width: 1200, height: 400 };
  const size = () => parseFloat(prompter.style.getPropertyValue("--pp-size")) || 60;
  const line = () => size() * 1.42;
  const perLine = () => Math.max(1, Math.floor(layout.width / (size() * 5)));
  const lineOf = (index: number) => Math.floor(index / perLine());
  const lineTop = (row: number) => layout.height / 2 + Math.round(row * line());
  const topOf = (index: number) => lineTop(lineOf(index));
  t.mock.getter(win.HTMLElement.prototype, "offsetTop", function (this: HTMLElement) {
    return topOf(rendered().indexOf(this));
  });
  const scrollHeight = () => layout.height + Math.round((lineOf(words.length - 1) + 1) * line()) - 1;
  let scrollTop = 0;
  Object.defineProperties(scroller, {
    clientHeight: { get: () => layout.height },
    scrollHeight: { get: scrollHeight },
    scrollTop: {
      get: () => scrollTop,
      set: (value: number) => { scrollTop = Math.max(0, Math.min(scrollHeight() - layout.height, value)); }
    }
  });
  const readingLine = () => {
    const guide = scrollTop + layout.height / 2;
    return rendered().filter((_, i) => topOf(i) <= guide && guide < lineTop(lineOf(i) + 1)).map((word) => word.textContent);
  };
  const scrollTo = (top: number) => {
    scroller.scrollTop = top;
    scroller.dispatchEvent(new win.Event("scroll") as Event);
  };
  const click = (id: string) => (document.getElementById(id) as HTMLElement).click();
  const dispose = () => { mounted.dispose(); runtime.dispose(); };
  return { runtime, frame, scroller, layout, topOf, readingLine, scrollTo, click, dispose, end: () => scrollHeight() - layout.height };
}

for (const mode of ["paused", "playing", "mirrored"] as const) {
  test("Present keeps the line being read at the reading line when the text size or window changes (" + mode + ")", { timeout: 5000 }, (t) => {
    const r = reflowHarness(t);
    try {
      r.runtime.openPrompter();
      if (mode === "mirrored") { r.runtime.setPrompterMirror(true); r.runtime.setPrompterFlip(true); }
      r.scrollTo(r.topOf(28) + 43 - 200);
      assert.deepEqual(r.readingLine(), ["w28", "w29", "w30", "w31"]);
      if (mode === "playing") {
        r.runtime.setPrompterPlaying(true);
        const tick = r.frame.mock.calls.at(-1)?.arguments[0];
        assert.ok(tick);
        tick(0);
      }

      r.click("pp-size-up");
      r.click("pp-size-up");
      assert.deepEqual(r.readingLine(), ["w30", "w31", "w32"]);

      r.layout.width = 700;
      win.dispatchEvent(new win.Event("resize"));
      assert.deepEqual(r.readingLine(), ["w30", "w31"]);

      for (let i = 0; i < 4; i++) r.click("pp-size-down");
      assert.ok(r.readingLine().includes("w30"), "reading line after A-: " + r.readingLine().join(" "));
      assert.equal(r.runtime.playing(), mode === "playing");
    } finally {
      r.runtime.setPrompterMirror(false);
      r.runtime.setPrompterFlip(false);
      r.dispose();
    }
  });
}

test("Present stays at the very start and the very end of the script when the text size or window changes", { timeout: 5000 }, (t) => {
  const r = reflowHarness(t);
  try {
    r.runtime.openPrompter();
    assert.equal(r.scroller.scrollTop, 0);
    r.click("pp-size-up");
    r.layout.width = 700;
    win.dispatchEvent(new win.Event("resize"));
    assert.equal(r.scroller.scrollTop, 0);
    assert.deepEqual(r.readingLine(), ["w0", "w1"]);

    r.scrollTo(r.end());
    r.click("pp-size-up");
    assert.equal(r.scroller.scrollTop, r.end());
    r.layout.width = 1200;
    win.dispatchEvent(new win.Event("resize"));
    assert.equal(r.scroller.scrollTop, r.end());
    r.click("pp-size-down");
    assert.equal(r.scroller.scrollTop, r.end());
  } finally { r.dispose(); }
});

test("A peer edit in the cued beat keeps the word on the reading line", { timeout: 5000 }, (t) => {
  const first = { id: "a", audioText: "First." };
  const beat = { id: "b", audioText: "Once we reach this point we stop." };
  const { runtime, scroller, words, change } = liveBeatHarness(t, [first, beat], true);
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  const replace = (audioText: string) => {
    change([first, { ...beat, audioText }], { cells: [{ rowId: "b", field: "audioText" }] });
    const rebuild = frame.mock.calls.at(-1)?.arguments[0];
    assert.ok(rebuild);
    rebuild(0);
  };
  try {
    runtime.openPrompter();
    runtime.stepBeat(1);
    scroller.scrollTop = 500;
    assert.equal(words()[5]?.textContent, "point");

    replace("New words Once we reach this point we stop.");
    assert.equal(words()[7]?.textContent, "point");
    assert.equal(scroller.scrollTop, 700);

    replace("New words Once we reach this point we wait here.");
    assert.equal(scroller.scrollTop, 700);

    replace("Different start with a point ahead then reach this point we end.");
    assert.equal(words()[10]?.textContent, "point");
    assert.equal(scroller.scrollTop, 1000);

    replace("An entirely new script has plenty of words for us to read.");
    assert.equal(scroller.scrollTop, 1000);
    assert.equal(document.getElementById("pp-scene-readout")?.textContent, "Beat A.2 of 2");
  } finally { runtime.dispose(); }
});

test("Follow My Voice keeps the highlighted word when a peer adds words before it", { timeout: 5000 }, async (t) => {
  const beat = { id: "a", audioText: "Once we reach this point we stop." };
  const recognition = new FakeRecognition();
  const { runtime, scroller, change } = liveBeatHarness(t, [beat], true, {
    available: () => true, hasRelay: () => true, createRelay: () => recognition
  });
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  scroller.scrollTo = () => {};
  const highlightedWord = () => document.querySelector("#prompter-content .current-word")?.textContent;
  try {
    runtime.openPrompter();
    await runtime.startVoiceFollow();
    recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: "reach this point" } }] });
    assert.equal(highlightedWord(), "point");
    change([{ ...beat, audioText: "New words " + beat.audioText }], { cells: [{ rowId: "a", field: "audioText" }] });
    const rebuild = frame.mock.calls.at(-1)?.arguments[0];
    assert.ok(rebuild);
    rebuild(0);
    assert.equal(highlightedWord(), "point");
    assert.equal(runtime.voiceActive(), true);
  } finally { runtime.dispose(); }
});

test("Present rebuilds once with the latest text after 20 peer notices in one frame", { timeout: 5000 }, (t) => {
  const beat = { id: "a", audioText: "Original text." };
  const { runtime, words, change } = liveBeatHarness(t, [beat], false);
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  try {
    runtime.openPrompter();
    const rebuilt = t.mock.fn();
    runtime.onViewChange(rebuilt);
    for (let i = 1; i <= 20; i++) {
      change([{ ...beat, audioText: "Revision " + i + "." }], { cells: [{ rowId: "a", field: "audioText" }] });
    }
    assert.equal(rebuilt.mock.callCount(), 0);
    assert.equal(frame.mock.callCount(), 1);
    const rebuild = frame.mock.calls[0]?.arguments[0];
    assert.ok(rebuild);
    rebuild(0);
    assert.equal(rebuilt.mock.callCount(), 1);
    assert.deepEqual(words().map(word => word.textContent), ["Revision", "20."]);
  } finally { runtime.dispose(); }
});

test("Beat mode pauses where the beat's last word is after the text reflows, not where it was when cued", (t) => {
  const initial = [{ id: "a", audioText: "One two." }, { id: "b", audioText: "Three four." }, { id: "c", audioText: "Five." }];
  const { runtime, scroller, words } = liveBeatHarness(t, initial, true);
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  const readout = () => document.getElementById("pp-scene-readout")?.textContent;
  const moveWord = (word: HTMLElement | undefined, top: number): void => {
    assert.ok(word);
    Object.defineProperty(word, "offsetTop", { value: top, configurable: true });
  };
  const tick = (): void => {
    const next = frame.mock.calls.at(-1)?.arguments[0];
    assert.ok(next);
    next(0);
  };
  try {
    runtime.openPrompter();
    assert.equal(readout(), "Beat A.1 of 3");
    moveWord(words()[1], 500);
    scroller.scrollTop = 101;
    runtime.setPrompterPlaying(true);
    tick();
    assert.equal(runtime.playing(), true);
    assert.equal(readout(), "Beat A.1 of 3");
    scroller.scrollTop = 301;
    tick();
    assert.equal(runtime.playing(), false);
    assert.equal(readout(), "Beat A.2 of 3");

    moveWord(words()[3], 250);
    scroller.scrollTop = 60;
    runtime.setPrompterPlaying(true);
    tick();
    assert.equal(runtime.playing(), false);
    assert.equal(readout(), "Beat A.3 of 3");
  } finally { runtime.dispose(); }
});

test("Present stays at the end when a peer restores a long beat above it", (t) => {
  const initial = [{ id: "a", audioText: "First." }, { id: "b", audioText: "Last." }];
  const restored = { id: "restored", audioText: "A long restored beat with enough words to move the ending down." };
  const { runtime, scroller, change } = liveBeatHarness(t, initial, false);
  try {
    runtime.openPrompter();
    scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight;
    change([restored, ...initial], { rowsInserted: [restored.id] });
    assert.equal(scroller.scrollTop, 1400);
  } finally { runtime.dispose(); }
});

test("Beat mode keeps the extra reading line from Find when a peer inserts another beat", (t) => {
  const initial = [{ id: "a", audioText: "First." }, { id: "b", audioText: "Find last." }, { id: "c", audioText: "Next." }];
  const added = { id: "added", audioText: "Added." };
  const { runtime, words, change } = liveBeatHarness(t, initial, true);
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  const readout = () => document.getElementById("pp-scene-readout")?.textContent;
  try {
    runtime.openPrompter();
    runtime.setSearching(true);
    const match = words().find(word => word.textContent === "last.");
    assert.ok(match);
    const range = document.createRange();
    range.selectNodeContents(match);
    range.getClientRects = () => [] as unknown as DOMRectList;
    runtime.jumpToFind(range);
    runtime.setSearching(false);
    change([added, ...initial], { rowsInserted: [added.id] });
    assert.equal(readout(), "Beat A.3 of 4");

    runtime.setPrompterPlaying(true);
    const resume = frame.mock.calls.at(-1)?.arguments[0];
    assert.ok(resume);
    resume(0);
    assert.equal(runtime.playing(), true);
    assert.equal(readout(), "Beat A.3 of 4");

    for (let time = 500; time <= 2500; time += 500) {
      const advance = frame.mock.calls.at(-1)?.arguments[0];
      assert.ok(advance);
      if (runtime.playing()) advance(time);
    }
    assert.equal(runtime.playing(), false);
    assert.equal(readout(), "Beat A.4 of 4");
  } finally { runtime.dispose(); }
});

for (const playing of [false, true]) test("The Present timeline jumps to the selected beat and keeps play " + (playing ? "on" : "off"), t => {
  const beats = [
    { id: "first", audioText: "One two." },
    { id: "untimed", audioText: "Three four.", lengthSeconds: 0 },
    { id: "silent", audioText: "", lengthSeconds: 12 },
    { id: "last", audioText: "Five six seven." }
  ];
  const { runtime, scroller } = liveBeatHarness(t, beats, true);
  const mounted = mountPrompter({ window: win as unknown as Window, ports: runtime });
  try {
    runtime.openPrompter();
    const blocks = document.querySelectorAll<HTMLElement>("#pp-rd-track .pp-rd-block");
    assert.equal(blocks.length, 3);
    runtime.setPrompterPlaying(playing);
    blocks[2]?.click();
    assert.equal(scroller.scrollTop, 400);
    assert.equal(document.getElementById("pp-scene-readout")?.textContent, "Beat A.4 of 4");
    assert.equal(runtime.playing(), playing);
    blocks[0]?.click();
    assert.equal(scroller.scrollTop, 0);
    blocks[1]?.click();
    assert.equal(scroller.scrollTop, 400);
    assert.equal(runtime.playing(), playing);
  } finally { mounted.dispose(); runtime.dispose(); }
});

for (const beatMode of [false, true]) test("The timeline remembers a beat on a shared line until scrolling away, beat mode " + beatMode, () => {
  const h = harness();
  h.flags.prompterSceneMode = beatMode;
  h.reader.replace(migrateRows({ rows: [
    { id: "a", audioText: "We went", lengthSeconds: 12 },
    { id: "b", audioText: "to the park.", lengthSeconds: 8 },
    { id: "c", audioText: "Final scene.", lengthSeconds: 8 }
  ] }, fakeMigration().ports));
  const runtime = startPrompter(h.ports);
  const mounted = mountPrompter({ window: win as unknown as Window, ports: runtime });
  const scroller = document.getElementById("prompter-scroll") as HTMLElement;
  try {
    runtime.openPrompter();
    Object.defineProperty(scroller, "clientHeight", { value: 400 });
    document.querySelectorAll("#prompter-content .w").forEach((word, i) => Object.defineProperty(word, "offsetTop", { value: i < 5 ? 200 : 300 }));
    const blocks = document.querySelectorAll<HTMLElement>(".pp-rd-block");
    blocks[2]?.click();
    blocks[1]?.click();
    runtime.updatePrompterStatus();
    assert.equal(document.getElementById("pp-elapsed")?.textContent, "00:12");
    assert.equal(document.getElementById("pp-rundown")?.getAttribute("aria-valuenow"), "12");
    assert.ok(blocks[1]?.classList.contains("is-current"));
    scroller.scrollTop = 100;
    runtime.updatePrompterStatus();
    assert.ok(blocks[2]?.classList.contains("is-current"));
    scroller.scrollTop = 0;
    runtime.updatePrompterStatus();
    assert.ok(blocks[0]?.classList.contains("is-current"));
  } finally { mounted.dispose(); runtime.dispose(); }
});

test("Follow My Voice starts matching where the reader scrolled before clicking Listen on desktop", async () => {
  const { h, ports } = desktopMicrophoneHarness("");
  const prefix = Array.from({ length: 100 }, (_, i) => "word" + i).join(" ");
  h.reader.replace(migrateRows({ rows: [{ id: "a", audioText: prefix + " the first line the reader says out loud." }] }, fakeMigration().ports));
  const runtime = startPrompter(ports);
  try {
    runtime.openPrompter();
    const scroller = document.getElementById("prompter-scroll") as HTMLElement;
    Object.defineProperty(scroller, "clientHeight", { value: 400 });
    scroller.scrollTo = () => {};
    document.querySelectorAll("#prompter-content .w").forEach((word, i) => Object.defineProperty(word, "offsetTop", { value: 200 + Math.floor(i / 5) * 100 }));
    scroller.scrollTop = 2000;
    await runtime.startVoiceFollow();
    const listener = lastDesktopListener();
    listener.onstart?.();
    assert.match(document.getElementById("pp-voice-status")?.textContent ?? "", /Listening/);
    listener.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "the first line the reader says" } }] });
    assert.equal(document.querySelector("#prompter-content .current-word")?.textContent, "says");
  } finally { runtime.dispose(); }
});

test("The timeline keys seek while following voice and the next phrase matches at the new beat", async t => {
  const recognition = new FakeRecognition();
  const { runtime, scroller } = liveBeatHarness(t, [
    { id: "first", audioText: Array.from({ length: 100 }, (_, i) => "word" + i).join(" ") + "." },
    { id: "last", audioText: "Start reading here again." }
  ], false, { available: () => true, hasRelay: () => true, createRelay: () => recognition });
  const mounted = mountPrompter({ window: win as unknown as Window, ports: runtime });
  scroller.scrollTo = () => {};
  const timeline = document.getElementById("pp-rundown") as HTMLElement;
  const key = (key: string) => timeline.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }) as KeyboardEvent);
  const highlighted = () => document.querySelector("#prompter-content .current-word")?.textContent;
  try {
    runtime.openPrompter();
    await runtime.startVoiceFollow();
    runtime.setPrompterControlsHidden(false);
    assert.equal(key("End"), false);
    assert.equal(highlighted(), "Start");
    assert.equal(scroller.scrollTop, 10000);
    recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "Start reading here" } }] });
    assert.equal(highlighted(), "here");
    key("ArrowLeft");
    assert.equal(highlighted(), "word0");
    key("ArrowRight");
    assert.equal(highlighted(), "Start");
    key("Home");
    assert.equal(scroller.scrollTop, 0);
    assert.equal(runtime.voiceActive(), true);
  } finally { mounted.dispose(); runtime.dispose(); }
});

test("Find pauses voice and playback, cues the matched scene, and resumes voice near a distant match", async () => {
  harness();
  const words = Array.from({ length: 220 }, (_, i) => "word" + i);
  const doc = migrateRows({ rows: [{ id: "r1", audioText: words.slice(0, 110).join(" ") + "." }, { id: "r2", audioText: words.slice(110).join(" ") + "." }] }, fakeMigration().ports);
  const h = fakePrompterPorts(doc);
  h.flags.prompterSceneMode = true;
  const recognitions: FakeRecognition[] = [];
  const runtime = startPrompter({ ...h.ports, voice: { ...h.ports.voice, available: () => true, hasRelay: () => true, createRelay: () => {
    const recognition = new FakeRecognition(); recognitions.push(recognition); return recognition;
  } } });
  const scroller = document.getElementById("prompter-scroll") as HTMLElement;
  scroller.scrollTo = () => {};
  try {
    runtime.openPrompter();
    const rendered = Array.from(document.querySelectorAll<HTMLElement>("#prompter-content .w"));
    for (let i = 0; i < rendered.length; i++) Object.defineProperty(rendered[i], "offsetTop", { value: i * 20 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 400 });
    await runtime.startVoiceFollow();
    assert.equal(h.state.voice, true);
    runtime.setSearching(true);
    assert.equal(h.state.voice, false);
    assert.equal(recognitions[0]?.stopped, 1);
    await runtime.startVoiceFollow();
    runtime.setPrompterPlaying(true);
    assert.equal(recognitions.length, 1);
    assert.equal(h.state.playing, false);
    const range = document.createRange();
    range.selectNodeContents(rendered[175] as HTMLElement);
    range.getClientRects = () => [] as unknown as DOMRectList;
    runtime.jumpToFind(range);
    assert.equal(scroller.scrollTop, 3300);
    assert.equal(document.getElementById("pp-scene-readout")?.textContent, "Beat A.2 of 2");
    runtime.setSearching(false);
    assert.equal(h.state.playing, false);
    await runtime.startVoiceFollow();
    recognitions[1]?.onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: "word175 word176" } }] });
    assert.equal(rendered[176]?.classList.contains("current-word"), true);
    runtime.stopVoiceFollow();
    runtime.setSearching(true);
    range.selectNodeContents(rendered[219] as HTMLElement);
    runtime.jumpToFind(range);
    const hooks = win as unknown as { __prompterTest: { checkSceneBoundaryNow: () => boolean } };
    assert.equal(hooks.__prompterTest.checkSceneBoundaryNow(), false);
    runtime.setSearching(false);
    runtime.setPrompterPlaying(true);
    assert.equal(h.state.playing, true);
  } finally { runtime.dispose(); }
});

test("After Find, beat mode allows one current reading line past the final word after shrinking and resizing", { timeout: 5000 }, () => {
  const h = harness();
  h.flags.prompterSceneMode = true;
  const runtime = startPrompter(h.ports);
  const mounted = mountPrompter({ window: win as unknown as Window, ports: runtime });
  const scroller = document.getElementById("prompter-scroll") as HTMLElement;
  const size = document.querySelector<HTMLInputElement>("#pp-size");
  assert.ok(size);
  let height = 400;
  Object.defineProperty(scroller, "clientHeight", { get: () => height });
  const hooks = win as unknown as { __prompterTest: { checkSceneBoundaryNow: () => boolean } };
  const readout = () => document.getElementById("pp-scene-readout")?.textContent;
  try {
    runtime.openPrompter();
    assert.equal(size.value, "60");
    const lastWord = document.querySelectorAll<HTMLElement>("#prompter-content .w")[1];
    assert.ok(lastWord);
    assert.equal(lastWord.textContent, "scene.");
    Object.defineProperty(lastWord, "offsetTop", { get: () => size.value === "60" ? 600 : 500 });
    runtime.setSearching(true);
    const range = document.createRange();
    range.selectNodeContents(lastWord);
    range.getClientRects = () => [] as unknown as DOMRectList;
    runtime.jumpToFind(range);
    runtime.setSearching(false);
    assert.equal(scroller.scrollTop, 400);
    assert.equal(readout(), "Beat A.1 of 2");

    const smaller = document.getElementById("pp-size-down");
    assert.ok(smaller);
    for (let i = 0; i < 8; i++) smaller.click();
    assert.equal(size.value, "28");
    height = 300;
    win.dispatchEvent(new win.Event("resize"));

    scroller.scrollTop = 388;
    assert.equal(hooks.__prompterTest.checkSceneBoundaryNow(), false);
    scroller.scrollTop = 392;
    assert.equal(hooks.__prompterTest.checkSceneBoundaryNow(), true);
    assert.equal(readout(), "Beat A.2 of 2");
  } finally {
    mounted.dispose();
    runtime.dispose();
  }
});

test("Continuing beat-mode frames stay within five layout reads each", { timeout: 5000 }, (t) => {
  const h = harness();
  h.flags.prompterSceneMode = true;
  const runtime = startPrompter(h.ports);
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  const scroller = document.getElementById("prompter-scroll") as HTMLElement;
  let layoutReads = 0;
  let scrollTop = 0;
  Object.defineProperties(scroller, {
    clientHeight: { get: () => { layoutReads++; return 400; } },
    scrollHeight: { get: () => { layoutReads++; return 2000; } },
    scrollTop: {
      get: () => { layoutReads++; return scrollTop; },
      set: (position: number) => { scrollTop = position; }
    }
  });
  t.mock.getter(win.HTMLElement.prototype, "offsetTop", () => { layoutReads++; return 600; });
  try {
    runtime.openPrompter();
    scroller.scrollTop = 0;
    runtime.setPrompterPlaying(true);
    const readsPerFrame = [0, 16].map((time) => {
      const next = frame.mock.calls.at(-1)?.arguments[0];
      assert.ok(next);
      layoutReads = 0;
      next(time);
      assert.equal(runtime.playing(), true);
      return layoutReads;
    });
    assert.ok(readsPerFrame.every((count) => count <= 5), "Layout reads per frame: " + readsPerFrame.join(", "));
  } finally { runtime.dispose(); }
});

function playingPrompter(t: TestContext) {
  harness();
  const words = Array.from({ length: 120 }, (_, i) => "word" + i).join(" ");
  const h = fakePrompterPorts(migrateRows({ rows: [{ id: "r1", audioText: words }] }, fakeMigration().ports));
  const runtime = startPrompter(h.ports);
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  runtime.openPrompter();
  const rendered = Array.from(document.querySelectorAll<HTMLElement>("#prompter-content .w"));
  for (let i = 0; i < rendered.length; i++) Object.defineProperty(rendered[i], "offsetTop", { value: 200 + Math.floor(i / 6) * 80 });
  const scroller = document.getElementById("prompter-scroll") as HTMLElement;
  let scrollTop = 0;
  Object.defineProperties(scroller, {
    clientHeight: { value: 400 },
    scrollHeight: { value: 400 + 200 + 20 * 80 + 200 },
    scrollTop: { get: () => scrollTop, set: (position: number) => { scrollTop = Math.round(position); } }
  });
  const frames = (seconds: number) => {
    let time = 0;
    for (let i = 0; i <= Math.round(seconds * 60); i++) {
      if (!runtime.playing()) break;
      const next = frame.mock.calls.at(-1)?.arguments[0];
      assert.ok(next);
      next(time);
      time += 1000 / 60;
    }
  };
  return { runtime, scroller, frames, top: () => scrollTop, rendered, frame };
}

test("Play at 1.0× reads the script in its read time, so the clock's elapsed time keeps pace with play", (t) => {
  const p = playingPrompter(t);
  try {
    const total = Number((document.getElementById("pp-remaining")?.textContent ?? "").replace("−", "").split(":").reduce((m, s) => String(Number(m) * 60 + Number(s))));
    assert.ok(total > 20, "read time " + total);
    p.runtime.setPrompterSpeed(10);
    p.runtime.setPrompterPlaying(true);
    p.frames(total / 2);
    p.runtime.updatePrompterStatus();
    const elapsed = Number((document.getElementById("pp-elapsed")?.textContent ?? "").split(":").reduce((m, s) => String(Number(m) * 60 + Number(s))));
    assert.ok(Math.abs(elapsed - total / 2) <= 1, "elapsed " + elapsed + " of " + total);
  } finally { p.runtime.dispose(); }
});

test("Play at 0.3× still moves when the browser rounds scrollTop to whole pixels", (t) => {
  const p = playingPrompter(t);
  try {
    p.runtime.setPrompterSpeed(3);
    p.runtime.setPrompterPlaying(true);
    p.frames(5);
    assert.equal(p.runtime.playing(), true);
    assert.ok(p.top() > 20, "scrollTop " + p.top());
  } finally { p.runtime.dispose(); }
});

for (const speed of [2, 5]) test("Play draws every fractional frame at " + speed / 10 + "× and releases it on pause", t => {
  const p = playingPrompter(t);
  try {
    const content = document.getElementById("prompter-content") as HTMLElement;
    p.runtime.setPrompterSpeed(speed);
    p.runtime.setPrompterPlaying(true);
    const tick = (time: number) => {
      const next = p.frame.mock.calls.at(-1)?.arguments[0];
      assert.ok(next);
      next(time);
      return p.top() - (parseFloat(content.style.translate.split(" ")[1] ?? "0") || 0);
    };
    const start = tick(0);
    const step = (19 * 80 + 60 * 1.42) / (120 / DEFAULT_WPM * 60) * (speed / 10) / 60;
    for (let i = 1; i <= 60; i++) assert.ok(Math.abs(tick(i * 1000 / 60) - start - i * step) < 0.001, "frame " + i);
    p.scroller.scrollTop = 301;
    assert.ok(Math.abs(tick(1016.66667) - 301 - step) < 0.001);
    p.runtime.setPrompterPlaying(false);
    assert.equal(content.style.translate, "");
  } finally { p.runtime.dispose(); }
});

test("Play goes on from the same place after time away, and still catches up after a short stutter", t => {
  const p = playingPrompter(t);
  try {
    p.runtime.setPrompterSpeed(10);
    p.runtime.setPrompterPlaying(true);
    const tick = (ms: number) => {
      const next = p.frame.mock.calls.at(-1)?.arguments[0];
      assert.ok(next);
      next(ms);
      return p.top();
    };
    const perSecond = (19 * 80 + 60 * 1.42) / (120 / DEFAULT_WPM * 60);
    tick(0);
    const before = tick(500);
    assert.ok(Math.abs(tick(45500) - before) < 1, "moved " + (p.top() - before) + " over 45s away");
    assert.equal(p.runtime.playing(), true);
    assert.ok(Math.abs(tick(46000) - before - perSecond * 0.5) <= 1, "goes on at the same speed");
    const stuttered = tick(46900);
    assert.ok(Math.abs(stuttered - before - perSecond * 1.4) <= 1, "a stutter catches up, at " + stuttered);
  } finally { p.runtime.dispose(); }
});

test("Rapid speed changes take effect on the next frame in exact tenths", t => {
  const p = playingPrompter(t);
  try {
    p.runtime.setPrompterSpeed(10);
    p.runtime.setPrompterPlaying(true);
    const tick = (ms: number) => {
      const next = p.frame.mock.calls.at(-1)?.arguments[0];
      assert.ok(next);
      next(ms);
    };
    tick(0);
    for (const n of [11, 12, 13, 14, 13, 12]) {
      p.runtime.stepPrompterSpeed(n > Number((document.getElementById("pp-speed") as HTMLInputElement).value) ? 1 : -1);
      assert.equal(document.getElementById("pp-speed-value")?.textContent, (n / 10).toFixed(1) + "×");
    }
    tick(1000);
    assert.equal(p.top(), Math.round((19 * 80 + 60 * 1.42) / (120 / DEFAULT_WPM * 60) * 1.2));
    p.runtime.stepPrompterSpeed(-1);
    tick(2000);
    assert.equal(p.top(), Math.round((19 * 80 + 60 * 1.42) / (120 / DEFAULT_WPM * 60) * 2.3));
  } finally { p.runtime.dispose(); }
});

type TimedBeat = { id: string; audioText: string; lengthSeconds?: number };

function timedPlayback(t: TestContext, beats: TimedBeat[], perLine: number, runs?: Run[]) {
  harness();
  const doc = migrateRows({ rows: beats }, fakeMigration().ports);
  const h = fakePrompterPorts(doc);
  const runtime = startPrompter(runs ? { ...h.ports, text: { ...h.ports.text, cellOf: () => runs } } : h.ports);
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  runtime.openPrompter();
  const rendered = Array.from(document.querySelectorAll<HTMLElement>("#prompter-content .w"));
  const topOf = (word: number) => 200 + Math.floor(word / perLine) * 100;
  rendered.forEach((word, i) => Object.defineProperty(word, "offsetTop", { value: topOf(i) }));
  const scroller = document.getElementById("prompter-scroll") as HTMLElement;
  let scrollTop = 0;
  Object.defineProperties(scroller, {
    clientHeight: { value: 400 },
    scrollHeight: { value: 400 + topOf(rendered.length) + 400 },
    scrollTop: { get: () => scrollTop, set: (position: number) => { scrollTop = position; } }
  });
  let time = 0;
  const step = () => {
    const next = frame.mock.calls.at(-1)?.arguments[0];
    assert.ok(next);
    next(time);
    time += 1000 / 60;
  };
  const expected = (topOf(rendered.length - 1) + 60 * 1.42 - topOf(0)) / (rendered.length / DEFAULT_WPM * 60);
  runtime.setPrompterSpeed(10);
  runtime.setPrompterPlaying(true);
  step();
  const speedOnWord = (word: number) => {
    while (runtime.playing() && scrollTop + 200 < topOf(word)) step();
    assert.equal(runtime.playing(), true);
    const from = scrollTop;
    for (let i = 0; i < 6; i++) step();
    return (scrollTop - from) * 10;
  };
  return { runtime, expected, speedOnWord };
}

test("Emphasis inside a word does not slow playback or apply the beat's time override", t => {
  const p = timedPlayback(t, [{ id: "a", audioText: "Good morning.", lengthSeconds: 30 }], 4, [
    { text: "Good ", marks: {} }, { text: "morn", marks: { b: true } }, { text: "ing.", marks: {} }
  ]);
  try {
    assert.equal(document.querySelectorAll("#prompter-content .w").length, 3);
    assert.equal(document.getElementById("pp-remaining")?.textContent, "−00:30");
    assert.ok(Math.abs(p.speedOnWord(0) - 60 * 1.42 / (2 * 60 / DEFAULT_WPM)) < 0.001);
  } finally { p.runtime.dispose(); }
});

test("Play keeps one speed before, during and after a beat set to 0s", (t) => {
  const p = timedPlayback(t, [
    { id: "a", audioText: "One two three four." },
    { id: "b", audioText: "Five six.", lengthSeconds: 0 },
    { id: "c", audioText: "Seven eight nine ten eleven twelve." }
  ], 1);
  try {
    for (const word of [0, 4, 8]) assert.ok(Math.abs(p.speedOnWord(word) - p.expected) < 0.001, "word " + word);
  } finally { p.runtime.dispose(); }
});

test("Play keeps one speed through beats that end partway along a line", (t) => {
  const p = timedPlayback(t, [
    { id: "a", audioText: "one two three four five six" },
    { id: "b", audioText: "seven eight nine ten eleven twelve." },
    { id: "c", audioText: "Thirteen fourteen fifteen sixteen seventeen eighteen." }
  ], 4);
  try {
    for (const word of [0, 8, 16]) assert.ok(Math.abs(p.speedOnWord(word) - p.expected) < 0.001, "word " + word);
  } finally { p.runtime.dispose(); }
});

test("A peer's two edits in one frame, one just before the reading word and one after it, keep that word on the reading line", (t) => {
  const beat = { id: "a", audioText: "we went to the shop and bought milk" };
  const { runtime, scroller, words, change } = liveBeatHarness(t, [beat], false);
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  const readingWord = () => words().find((word) => word.offsetTop === scroller.scrollTop + 200)?.textContent;
  try {
    runtime.openPrompter();
    scroller.scrollTop = 400;
    assert.equal(readingWord(), "shop");
    change([{ ...beat, audioText: "we went to the corner shop and bought bread" }], { cells: [{ rowId: "a", field: "audioText" }] });
    const rebuild = frame.mock.calls.at(-1)?.arguments[0];
    assert.ok(rebuild);
    rebuild(0);
    assert.equal(readingWord(), "shop");
    assert.equal(scroller.scrollTop, 500);
  } finally { runtime.dispose(); }
});

function layoutHarness(t: TestContext) {
  harness();
  const words = Array.from({ length: 30 }, (_, i) => "w" + i);
  const h = fakePrompterPorts(migrateRows({ rows: [{ id: "a", audioText: words.join(" ") }] }, fakeMigration().ports));
  const observers: (() => void)[] = [];
  class Observer {
    constructor(callback: () => void) { observers.push(callback); }
    observe() {}
    disconnect() {}
  }
  const fonts = new win.EventTarget();
  const realmWindow = win as unknown as Record<string, unknown>;
  const priorObserver = realmWindow.ResizeObserver;
  realmWindow.ResizeObserver = Observer;
  const page = win.document as Document;
  Object.defineProperty(page, "fonts", { configurable: true, value: fonts });
  const runtime = startPrompter(h.ports);
  const mounted = mountPrompter({ window: win as unknown as Window, ports: runtime });
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  const scroller = document.getElementById("prompter-scroll") as HTMLElement;
  const rendered = () => Array.from(document.querySelectorAll<HTMLElement>("#prompter-content .w"));
  const layout = { height: 400, wordGap: 100 };
  t.mock.getter(win.HTMLElement.prototype, "offsetTop", function (this: HTMLElement) {
    return 200 + rendered().indexOf(this) * layout.wordGap;
  });
  let scrollTop = 0;
  Object.defineProperties(scroller, {
    clientHeight: { get: () => layout.height },
    scrollHeight: { get: () => layout.height + 200 + words.length * layout.wordGap },
    scrollTop: { get: () => scrollTop, set: (position: number) => { scrollTop = position; } }
  });
  const readingWord = () => {
    const guide = scrollTop + layout.height / 2;
    return rendered().find((word) => word.offsetTop <= guide && guide < word.offsetTop + layout.wordGap)?.textContent;
  };
  const scrolled = () => scroller.dispatchEvent(new win.Event("scroll") as Event);
  const tick = () => {
    const next = frame.mock.calls.at(-1)?.arguments[0];
    assert.ok(next);
    next(0);
  };
  const dispose = () => {
    mounted.dispose();
    runtime.dispose();
    realmWindow.ResizeObserver = priorObserver;
    Reflect.deleteProperty(page, "fonts");
  };
  return { runtime, layout, observers, fonts, readingWord, scrolled, tick, dispose, top: () => scrollTop, scrollTo: (top: number) => { scroller.scrollTop = top; scrolled(); } };
}

for (const mode of ["paused", "playing"] as const) {
  for (const notice of ["resize observer", "scroll event"] as const) {
    test("Present keeps the reading word on the reading line when the bottom bar changes height (" + mode + ", " + notice + ")", { timeout: 5000 }, (t) => {
      const r = layoutHarness(t);
      try {
        r.runtime.openPrompter();
        assert.equal(r.observers.length, 1);
        r.scrollTo(800);
        assert.equal(r.readingWord(), "w8");
        if (mode === "playing") { r.runtime.setPrompterPlaying(true); r.tick(); }
        r.layout.height = 300;
        if (notice === "resize observer") r.observers.forEach((observer) => observer());
        else r.scrolled();
        assert.equal(r.readingWord(), "w8");
        assert.equal(r.top(), 850);
        if (mode === "playing") {
          r.tick();
          assert.equal(r.runtime.playing(), true);
          assert.ok(r.top() >= 850, "scrollTop " + r.top());
        }
      } finally { r.dispose(); }
    });
  }
}

test("Present keeps the reading word on the reading line when a late font load rewraps the text", { timeout: 5000 }, (t) => {
  const r = layoutHarness(t);
  try {
    r.runtime.openPrompter();
    r.scrollTo(800);
    assert.equal(r.readingWord(), "w8");
    r.layout.wordGap = 80;
    r.fonts.dispatchEvent(new win.Event("loadingdone"));
    assert.equal(r.readingWord(), "w8");
    assert.equal(r.top(), 640);
  } finally { r.dispose(); }
});

test("A scroll with nothing moved leaves the reader where the scroll put them", { timeout: 5000 }, (t) => {
  const r = layoutHarness(t);
  try {
    r.runtime.openPrompter();
    r.scrollTo(800);
    r.scrollTo(1200);
    assert.equal(r.top(), 1200);
    assert.equal(r.readingWord(), "w12");
  } finally { r.dispose(); }
});

test("voice restart after a trailing stage direction stays at the final spoken position", async () => {
  harness();
  const words = Array.from({ length: 220 }, (_, i) => "word" + i);
  const h = fakePrompterPorts(migrateRows({ rows: [{ id: "r1", audioText: "script" }] }, fakeMigration().ports));
  const recognition = new FakeRecognition();
  const runtime = startPrompter({ ...h.ports,
    text: { ...h.ports.text, cellOf: () => [{ text: words.join(" ") + "\n", marks: {} }, { text: "hold still", marks: { dir: true } }] },
    voice: { ...h.ports.voice, available: () => true, hasRelay: () => true, createRelay: () => recognition }
  });
  try {
    runtime.openPrompter();
    const rendered = Array.from(document.querySelectorAll<HTMLElement>("#prompter-content .w"));
    for (let i = 0; i < rendered.length; i++) Object.defineProperty(rendered[i], "offsetTop", { value: i * 20 });
    const scroller = document.getElementById("prompter-scroll") as HTMLElement;
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 400 });
    scroller.scrollTo = (options?: ScrollToOptions | number) => { if (typeof options === "object") scroller.scrollTop = options.top ?? 0; };
    const range = document.createRange();
    range.selectNodeContents(document.querySelector("#prompter-content .stage-dir") as HTMLElement);
    range.getClientRects = () => [{ top: 4800, bottom: 4820 }] as unknown as DOMRectList;
    runtime.setSearching(true);
    runtime.jumpToFind(range);
    assert.equal(scroller.scrollTop, 4600);
    runtime.setSearching(false);
    await runtime.startVoiceFollow();
    recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: "word0 word1" } }] });
    assert.equal(scroller.scrollTop, 4600);
    recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: "word216 word217 word218" } }] });
    assert.equal(rendered[218]?.classList.contains("current-word"), true);
  } finally { runtime.dispose(); }
});

test("closing Present restores its editor origin without scrolling, including after a repeated open", () => {
  const h = harness();
  const origin = document.createElement("div");
  origin.setAttribute("contenteditable", "true");
  origin.tabIndex = 0;
  document.getElementById("rows")?.append(origin);
  origin.focus();
  const runtime = startPrompter(h.ports);
  let options: FocusOptions | undefined;
  const focus = origin.focus.bind(origin);
  origin.focus = (given?: FocusOptions) => { options = given; focus(given); };
  try {
    runtime.openPrompter();
    runtime.openPrompter();
    assert.equal(document.activeElement, document.getElementById("pp-play"));
    runtime.closePrompter();
    assert.equal(document.activeElement, origin);
    assert.deepEqual(options, { preventScroll: true });
  } finally { runtime.dispose(); }
});

test("closing Present skips an unavailable origin and preserves foreground toast focus", () => {
  for (const unavailable of ["removed", "hidden", "foreground"]) {
    const h = harness();
    const origin = document.getElementById("doc-title") as HTMLInputElement;
    origin.focus();
    const runtime = startPrompter(h.ports);
    try {
      runtime.openPrompter();
      const focus = origin.focus.bind(origin);
      let attempts = 0;
      origin.focus = (options?: FocusOptions) => { attempts++; focus(options); };
      let expected: Element = document.body;
      if (unavailable === "removed") origin.remove();
      else if (unavailable === "hidden") origin.hidden = true;
      else {
        const toast = document.createElement("div");
        toast.className = "toast";
        const button = document.createElement("button");
        toast.append(button);
        document.getElementById("toast-host")?.append(toast);
        button.focus();
        expected = button;
      }
      runtime.closePrompter();
      assert.equal(document.activeElement, expected, unavailable);
      assert.equal(attempts, 0, unavailable);
    } finally { runtime.dispose(); }
  }
});

test("prompter runtime disposal stops playback and releases a wake lock that arrives late", async () => {
  const h = harness();
  const runtime = startPrompter(h.ports);
  let finish: (value: { release: () => Promise<void> }) => void = () => {};
  let released = 0;
  const pending = new Promise<{ release: () => Promise<void> }>(resolve => { finish = resolve; });
  const prior = Object.getOwnPropertyDescriptor(navigator, "wakeLock");
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: () => pending } });
  try {
    h.state.open = true;
    runtime.setPrompterPlaying(true);
    runtime.acquireWakeLock();
    runtime.dispose();
    assert.equal(h.state.playing, false);
    assert.equal(h.state.voice, false);
    finish({ release: async () => { released++; } });
    await pending;
    await Promise.resolve();
    assert.equal(released, 1);
    runtime.dispose();
  } finally {
    if (prior) Object.defineProperty(navigator, "wakeLock", prior);
    else Reflect.deleteProperty(navigator, "wakeLock");
  }
});

test("prompter launch keeps parse, transition arguments and opening order without awaiting the transition", async () => {
  const h = harness();
  const priorFetch = globalThis.fetch;
  realm.fetch = async () => ({ ok: true, json: async () => ({ name: "Reading.splitpage", text: "script" }) });
  let transitionStarted = false;
  const runtime = startPrompter({ ...h.ports, opening: { open: (source: unknown) => { transitionStarted = true; h.calls.push(["open", source]); return new Promise(() => {}); } } });
  try {
    const hooks = win as unknown as { __prompterTest: { launchFromScript: (token: string) => Promise<boolean> } };
    assert.equal(await hooks.__prompterTest.launchFromScript("token"), true);
    assert.equal(transitionStarted, true);
    const parsed = h.calls.find(call => call[0] === "parse");
    const opened = h.calls.find(call => call[0] === "open");
    assert.ok(parsed);
    assert.ok(opened);
    assert.deepEqual(opened[1], { kind: "file", file: parsed[1], handle: null, parsed: { state: h.reader.document.current(), kind: "splitpage", docIdEmbedded: true }, options: { skipSnapshot: true, silent: true } });
    assert.equal(h.calls.indexOf(parsed) < h.calls.indexOf(opened), true);
    assert.equal(h.calls.indexOf(opened) < h.calls.findIndex(call => call[0] === "close"), true);
    assert.equal(h.state.open, true);
    runtime.closePrompter();
  } finally {
    runtime.dispose();
    globalThis.fetch = priorFetch;
  }
});

test("prompter startup waits for readiness before fetching the desktop script", async () => {
  const h = harness();
  const token = "a".repeat(64);
  dom.reconfigure({ url: "https://splitpage.test/?teleprompter=1#script=" + token });
  let ready: () => void = () => {};
  const pending = new Promise<void>(resolve => { ready = resolve; });
  const priorFetch = globalThis.fetch;
  let requested = "";
  realm.fetch = async (url: string) => {
    requested = url;
    return { ok: true, json: async () => ({ name: "Reading.splitpage", text: "script" }) };
  };
  const runtime = startPrompter({ ...h.ports, startup: { ready: () => pending } });
  try {
    await Promise.resolve();
    assert.equal(requested, "");
    assert.equal(h.state.open, false);
    assert.equal(h.calls.some(call => call[0] === "skipOnboarding"), true);
    ready();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requested, "prompter-script/" + token);
    assert.equal(h.state.open, true);
    runtime.closePrompter();
  } finally {
    ready();
    runtime.dispose();
    globalThis.fetch = priorFetch;
    win.sessionStorage.clear();
    dom.reconfigure({ url: "https://splitpage.test/" });
  }
});

test("disposing the runtime invalidates pending startup and desktop voice discovery", async () => {
  const h = harness();
  dom.reconfigure({ url: "https://splitpage.test/?teleprompter=1" });
  let finishStartup: () => void = () => {};
  const startup = new Promise<void>(resolve => { finishStartup = resolve; });
  let finishVoice: () => void = () => {};
  const voice = new Promise<void>(resolve => { finishVoice = resolve; });
  let recognitions = 0;
  let desktop = false;
  const runtime = startPrompter({
    ...h.ports, startup: { ready: () => startup },
    desktop: { ...h.ports.desktop, running: () => desktop },
    voice: { ...h.ports.voice, known: () => false, load: () => voice, createDesktop: () => { recognitions++; return { start() {}, stop() {} }; } }
  });
  try {
    desktop = true;
    runtime.updateVoiceAvailability();
    const starting = runtime.startVoiceFollow();
    runtime.dispose();
    finishStartup();
    finishVoice();
    await starting;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(recognitions, 0);
    assert.equal(h.state.open, false);
  } finally {
    finishStartup();
    finishVoice();
    runtime.dispose();
    dom.reconfigure({ url: "https://splitpage.test/" });
  }
});

test("a project parse completing after runtime disposal does not open a document", async () => {
  const h = harness();
  const priorFetch = globalThis.fetch;
  realm.fetch = async () => ({ ok: true, json: async () => ({ name: "Reading.splitpage", text: "script" }) });
  let finish: (parsed: unknown) => void = () => {};
  const pending = new Promise(resolve => { finish = resolve; });
  let parsed = false;
  const runtime = startPrompter({ ...h.ports, files: { parse: () => { parsed = true; return pending; } } });
  try {
    const hooks = win as unknown as { __prompterTest: { launchFromScript: (token: string) => Promise<boolean> } };
    const launching = hooks.__prompterTest.launchFromScript("token");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(parsed, true);
    runtime.dispose();
    finish({ state: h.reader.document.current(), kind: "splitpage", docIdEmbedded: true });
    assert.equal(await launching, false);
    assert.equal(h.calls.some(call => call[0] === "open"), false);
    assert.equal(h.state.open, false);
  } finally {
    finish(null);
    runtime.dispose();
    globalThis.fetch = priorFetch;
  }
});

for (const source of ["browser", "desktop", "relay"] as const) {
  for (const remount of [false, true]) {
    test(source + " speech callbacks cannot outlive disposal" + (remount ? " and remount" : ""), async () => {
      const h = harness();
      const instances: FakeRecognition[] = [];
      class FakeRecognition {
        continuous = false;
        interimResults = false;
        lang = "";
        onstart: (() => void) | null = null;
        onresult: ((event: { resultIndex: number; results: unknown[] }) => void) | null = null;
        onerror: ((event: { error: string }) => void) | null = null;
        onend: (() => void) | null = null;
        onwarning: ((event: { warning: string }) => void) | null = null;
        ondevice: ((event: { name: string }) => void) | null = null;
        stopped = 0;
        constructor() { instances.push(this); }
        start() {}
        stop() { this.stopped++; }
      }
      const mediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
      const runtime = startPrompter({
        ...h.ports,
        desktop: { ...h.ports.desktop, running: () => source === "desktop" },
        voice: {
          ...h.ports.voice, available: () => true, hasRelay: () => source === "relay",
          createDesktop: () => new FakeRecognition(), createRelay: () => new FakeRecognition(),
          browserRecognition: () => FakeRecognition
        }
      });
      let replacement: ReturnType<typeof startPrompter> | null = null;
      try {
        runtime.buildPrompterContent();
        await runtime.startVoiceFollow();
        assert.equal(instances.length, 1);
        const recognition = instances[0];
        assert.ok(recognition);
        recognition.onstart?.();
        assert.equal(h.state.voice, true);
        const { onstart, onresult, onerror, onend, onwarning, ondevice } = recognition;
        const callbacks = [
          () => onstart?.(),
          () => onresult?.({ resultIndex: 0, results: [] }),
          () => onerror?.({ error: "not-allowed" }),
          () => onend?.(),
          () => onwarning?.({ warning: "clear" }),
          () => ondevice?.({ name: "Old microphone" })
        ];
        runtime.dispose();
        assert.equal(recognition.stopped, 1);
        for (const handler of ["onstart", "onresult", "onerror", "onend", "onwarning", "ondevice"] as const) {
          assert.equal(recognition[handler], null, handler + " is detached");
        }
        const next = remount ? harness() : h;
        if (remount) replacement = startPrompter(next.ports);
        const calls = [...next.calls];
        const status = document.getElementById("pp-voice-status")?.textContent;
        for (const callback of callbacks) assert.doesNotThrow(callback);
        assert.equal(h.state.voice, false);
        assert.equal(next.state.voice, false);
        assert.deepEqual(next.calls, calls);
        assert.equal(document.getElementById("pp-voice-status")?.textContent, status);
      } finally {
        runtime.dispose();
        replacement?.dispose();
        if (mediaDevices) Object.defineProperty(navigator, "mediaDevices", mediaDevices);
        else Reflect.deleteProperty(navigator, "mediaDevices");
      }
    });
  }
}

for (const outcome of ["reject", "resolve"] as const) {
  for (const scenario of ["dispose", "remount listening", "remount pending", "restart pending"] as const) {
    test("late microphone " + outcome + " cannot change " + scenario, async () => {
      const h = harness();
      let finishOld: (stream: unknown) => void = () => {};
      let rejectOld: (error: Error) => void = () => {};
      const oldPermission = new Promise((resolve, reject) => { finishOld = resolve; rejectOld = reject; });
      let finishNew: (stream: unknown) => void = () => {};
      const newPermission = new Promise(resolve => { finishNew = resolve; });
      let oldStopped = 0;
      let newStopped = 0;
      const oldStream = { getTracks: () => [{ stop: () => { oldStopped++; } }], getAudioTracks: () => [{ label: "Old microphone" }] };
      const newStream = { getTracks: () => [{ stop: () => { newStopped++; } }], getAudioTracks: () => [{ label: "New microphone" }] };
      let requests = 0;
      let recognitions = 0;
      class Recognition {
        onstart: (() => void) | null = null;
        constructor() { recognitions++; }
        start() { this.onstart?.(); }
        stop() {}
      }
      const restoreMicrophones = installMicrophones((options) => {
        assert.deepEqual(options, { audio: true });
        requests++;
        return requests === 1 ? oldPermission : requests === 2 ? newPermission : Promise.resolve(newStream);
      });
      const runtime = startPrompter({ ...h.ports, voice: { ...h.ports.voice, browserRecognition: () => Recognition } });
      let current = runtime;
      let next = h;
      let replacementStarting: Promise<void> | null = null;
      runtime.buildPrompterContent();
      const starting = runtime.startVoiceFollow();
      try {
        assert.equal(requests, 1);
        if (scenario === "restart pending") runtime.stopVoiceFollow();
        else runtime.dispose();
        if (scenario.startsWith("remount")) {
          next = harness();
          current = startPrompter({ ...next.ports, voice: { ...next.ports.voice, browserRecognition: () => Recognition } });
          current.buildPrompterContent();
        }
        if (scenario !== "dispose") {
          replacementStarting = current.startVoiceFollow();
          assert.equal(requests, 2);
          if (scenario === "remount listening") {
            finishNew(newStream);
            await replacementStarting;
            assert.equal(next.state.voice, true);
            assert.match(document.getElementById("pp-voice-status")?.textContent ?? "", /Listening/);
          }
        }
        const status = document.getElementById("pp-voice-status")?.textContent;
        const calls = [...next.calls];
        if (outcome === "reject") rejectOld(Object.assign(new Error("permission refused"), { name: "NotAllowedError" }));
        else finishOld(oldStream);
        await assert.doesNotReject(starting);
        assert.equal(document.getElementById("pp-voice-status")?.textContent, status);
        assert.deepEqual(next.calls, calls);
        assert.equal(oldStopped, outcome === "resolve" ? 1 : 0);
        assert.equal(newStopped, 0);
        if (scenario.endsWith("pending")) {
          await current.startVoiceFollow();
          assert.equal(requests, 2, "the replacement permission request remains the only pending voice start");
        }
        if (replacementStarting) {
          finishNew(newStream);
          await replacementStarting;
          assert.equal(recognitions, 1);
          assert.equal(next.state.voice, true);
          current.stopVoiceFollow();
          assert.equal(newStopped, 1, "the replacement keeps ownership of its microphone stream");
        } else assert.equal(recognitions, 0);
      } finally {
        finishOld(oldStream);
        finishNew(newStream);
        await starting.catch(() => {});
        await replacementStarting?.catch(() => {});
        current.dispose();
        restoreMicrophones();
      }
    });
  }
}

for (const name of ["NotAllowedError", "NotFoundError"] as const) {
  test("an active microphone rejection keeps the existing " + name + " message", async () => {
    const h = harness();
    const restoreMicrophones = installMicrophones(async () => { throw Object.assign(new Error("permission refused"), { name }); });
    class Recognition { start() {} stop() {} }
    const runtime = startPrompter({ ...h.ports, voice: { ...h.ports.voice, browserRecognition: () => Recognition } });
    try {
      runtime.buildPrompterContent();
      await runtime.startVoiceFollow();
      assert.match(document.getElementById("pp-voice-status")?.textContent ?? "", name === "NotFoundError" ? /No microphone was found/ : /Microphone blocked/);
      assert.equal(h.state.voice, false);
    } finally {
      runtime.dispose();
      restoreMicrophones();
    }
  });
}

for (const scenario of ["active rejection", "dispose rejection", "remount rejection", "restart resolution"] as const) {
  test("desktop voice discovery preserves ownership during " + scenario, async () => {
    const h = harness();
    let finish: () => void = () => {};
    let reject: (error: Error) => void = () => {};
    const discovery = new Promise<void>((resolve, refuse) => { finish = resolve; reject = refuse; });
    const failure = new Error("desktop voice discovery failed");
    let known = false;
    let recognitions = 0;
    class Recognition {
      onstart: (() => void) | null = null;
      constructor() { recognitions++; }
      start() { this.onstart?.(); }
      stop() {}
    }
    const runtime = startPrompter({
      ...h.ports, desktop: { ...h.ports.desktop, running: () => true },
      voice: { ...h.ports.voice, known: () => known, available: () => true, load: () => discovery, createDesktop: () => new Recognition() }
    });
    runtime.buildPrompterContent();
    const starting = runtime.startVoiceFollow();
    let replacement: ReturnType<typeof startPrompter> | null = null;
    try {
      if (scenario === "restart resolution") {
        runtime.stopVoiceFollow();
        known = true;
        await runtime.startVoiceFollow();
        assert.equal(h.state.voice, true);
      } else if (scenario !== "active rejection") runtime.dispose();
      if (scenario === "remount rejection") {
        const next = harness();
        replacement = startPrompter(next.ports);
      }
      const status = document.getElementById("pp-voice-status")?.textContent;
      if (scenario === "restart resolution") finish();
      else reject(failure);
      if (scenario === "active rejection") await assert.rejects(starting, error => error === failure);
      else await assert.doesNotReject(starting);
      assert.equal(recognitions, scenario === "restart resolution" ? 1 : 0);
      assert.equal(document.getElementById("pp-voice-status")?.textContent, status);
    } finally {
      finish();
      await starting.catch(() => {});
      runtime.dispose();
      replacement?.dispose();
    }
  });
}

for (const scenario of ["active", "dispose", "remount"] as const) {
  test("project parse rejection preserves startup ownership when " + scenario, async () => {
    const h = harness();
    const priorFetch = globalThis.fetch;
    realm.fetch = async () => ({ ok: true, json: async () => ({ name: "Reading.splitpage", text: "script" }) });
    let reject: (error: Error) => void = () => {};
    const failure = new Error("project parser failed");
    const parsed = new Promise((_resolve, refuse) => { reject = refuse; });
    const runtime = startPrompter({ ...h.ports, files: { parse: () => parsed } });
    let replacement: ReturnType<typeof startPrompter> | null = null;
    const hooks = win as unknown as { __prompterTest: { launchFromScript: (token: string) => Promise<boolean> } };
    const launching = hooks.__prompterTest.launchFromScript("token");
    try {
      await new Promise(resolve => setImmediate(resolve));
      if (scenario !== "active") runtime.dispose();
      if (scenario === "remount") replacement = startPrompter(harness().ports);
      reject(failure);
      if (scenario === "active") await assert.rejects(launching, error => error === failure);
      else assert.equal(await launching, false);
      assert.equal(h.calls.some(call => call[0] === "open"), false);
    } finally {
      reject(failure);
      await launching.catch(() => {});
      runtime.dispose();
      replacement?.dispose();
      globalThis.fetch = priorFetch;
    }
  });
}

test("a browser hand-off reply cannot update the voice status after its session stops", async () => {
  const h = harness();
  let finish: (result: { ok: boolean; message: string }) => void = () => {};
  const opening = new Promise<{ ok: boolean; message: string }>(resolve => { finish = resolve; });
  const runtime = startPrompter({
    ...h.ports, desktop: { running: () => true, canOpen: () => true, open: () => opening }
  });
  try {
    await runtime.startVoiceFollow();
    runtime.stopVoiceFollow();
    const status = document.getElementById("pp-voice-status")?.textContent;
    finish({ ok: false, message: "Old hand-off failed" });
    await opening;
    await Promise.resolve();
    assert.equal(document.getElementById("pp-voice-status")?.textContent, status);
  } finally {
    finish({ ok: true, message: "done" });
    runtime.dispose();
  }
});

type MicRequest = { audio: true | { deviceId: { exact: string } } };

function installMicrophones(getUserMedia: (request: MicRequest) => Promise<unknown>) {
  const prior = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  return () => {
    if (prior) Object.defineProperty(navigator, "mediaDevices", prior);
    else Reflect.deleteProperty(navigator, "mediaDevices");
  };
}

function microphoneStream(label: string, stopped: { count: number } = { count: 0 }) {
  const track = { kind: "audio", label, onended: null as (() => void) | null, stop: () => { stopped.count++; } };
  return { track, stream: { getAudioTracks: () => [track], getTracks: () => [track] } };
}

class StartRecorder {
  static starts: unknown[][] = [];
  onstart: (() => void) | null = null;
  start(...args: unknown[]) { StartRecorder.starts.push(args); this.onstart?.(); }
  stop() {}
}

function microphoneHarness(saved: string, support: "yes" | "desktop" | "browser" = "yes") {
  const h = harness();
  StartRecorder.starts = [];
  const choice = { saved };
  const heard = new Set<(change: PreferenceNotice) => void>();
  const ports: PrompterFeaturePorts = {
    ...h.ports,
    voice: { ...h.ports.voice, browserRecognition: () => StartRecorder },
    microphones: {
      support: () => support,
      list: async () => ({ options: [{ id: "dev-1", label: "Mic One" }, { id: "dev-2", label: "Mic Two" }], named: true }),
      onChange: () => () => {}
    },
    changes: { onChange: (listener) => { heard.add(listener); return () => { heard.delete(listener); }; } },
    preferences: {
      ...h.ports.preferences,
      microphone: () => choice.saved,
      setMicrophone: (id: string) => {
        choice.saved = id;
        h.calls.push(["microphone", id]);
        for (const listener of heard) listener({ name: "microphone", value: id || null, elsewhere: false });
      }
    }
  };
  return { h, ports, choice, heard };
}

test("Follow My Voice listens on the saved microphone: the stream asks for that device and recognition takes its track", async () => {
  const { ports } = microphoneHarness("dev-2");
  const requests: MicRequest[] = [];
  const mic = microphoneStream("Mic Two");
  const restore = installMicrophones(async (request) => { requests.push(request); return mic.stream; });
  const runtime = startPrompter(ports);
  try {
    runtime.buildPrompterContent();
    await runtime.startVoiceFollow();
    assert.deepEqual(requests, [{ audio: { deviceId: { exact: "dev-2" } } }]);
    assert.deepEqual(StartRecorder.starts, [[mic.track]]);
    assert.equal(document.getElementById("pp-voice-status")?.textContent, "Listening — Mic Two");
  } finally { runtime.stopVoiceFollow(); runtime.dispose(); restore(); }
});

test("the system default asks for no device and starts recognition as before", async () => {
  const { ports } = microphoneHarness("");
  const requests: MicRequest[] = [];
  const restore = installMicrophones(async (request) => { requests.push(request); return microphoneStream("Default Mic").stream; });
  const runtime = startPrompter(ports);
  try {
    runtime.buildPrompterContent();
    await runtime.startVoiceFollow();
    assert.deepEqual(requests, [{ audio: true }]);
    assert.deepEqual(StartRecorder.starts, [[]]);
  } finally { runtime.stopVoiceFollow(); runtime.dispose(); restore(); }
});

test("a saved microphone that is not connected falls back to the default, says so, and is kept for next time", async () => {
  const { ports, choice } = microphoneHarness("unplugged");
  const requests: MicRequest[] = [];
  const restore = installMicrophones(async (request) => {
    requests.push(request);
    if (request.audio !== true) throw Object.assign(new Error("no such device"), { name: "OverconstrainedError" });
    return microphoneStream("Built-in Mic").stream;
  });
  const runtime = startPrompter(ports);
  try {
    runtime.buildPrompterContent();
    await runtime.startVoiceFollow();
    assert.deepEqual(requests, [{ audio: { deviceId: { exact: "unplugged" } } }, { audio: true }]);
    assert.deepEqual(StartRecorder.starts, [[]], "recognition uses the default microphone, not a dead track");
    assert.equal(document.getElementById("pp-voice-status")?.textContent, "Listening — Built-in Mic (your chosen microphone isn't connected)");
    assert.equal(choice.saved, "unplugged");
  } finally { runtime.stopVoiceFollow(); runtime.dispose(); restore(); }
});

test("a blocked microphone is not mistaken for a missing one: no fallback, the blocked message stays", async () => {
  const { ports } = microphoneHarness("dev-1");
  const requests: MicRequest[] = [];
  const restore = installMicrophones(async (request) => { requests.push(request); throw Object.assign(new Error("refused"), { name: "NotAllowedError" }); });
  const runtime = startPrompter(ports);
  try {
    runtime.buildPrompterContent();
    await runtime.startVoiceFollow();
    assert.equal(requests.length, 1);
    assert.match(document.getElementById("pp-voice-status")?.textContent ?? "", /Microphone blocked/);
  } finally { runtime.dispose(); restore(); }
});

test("where the browser cannot aim recognition at a microphone, the saved choice is ignored", async () => {
  const { ports } = microphoneHarness("dev-2", "browser");
  const requests: MicRequest[] = [];
  const restore = installMicrophones(async (request) => { requests.push(request); return microphoneStream("Default Mic").stream; });
  const runtime = startPrompter(ports);
  try {
    runtime.buildPrompterContent();
    await runtime.startVoiceFollow();
    assert.deepEqual(requests, [{ audio: true }]);
    assert.deepEqual(StartRecorder.starts, [[]]);
  } finally { runtime.stopVoiceFollow(); runtime.dispose(); restore(); }
});

test("the teleprompter's microphone list shows only where it works, marks the saved one, and saves a pick", async () => {
  const { h, ports, choice } = microphoneHarness("dev-2");
  const runtime = startPrompter(ports);
  const mounted = mountPrompter({ window: win as unknown as Window, ports: runtime });
  const select = () => document.getElementById("pp-mic") as HTMLSelectElement;
  try {
    runtime.updateVoiceAvailability();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(select().hidden, false);
    assert.deepEqual(Array.from(select().options, o => [o.value, o.textContent]), [["", "System default"], ["dev-1", "Mic One"], ["dev-2", "Mic Two"]]);
    assert.equal(select().value, "dev-2");
    select().value = "dev-1";
    select().dispatchEvent(new ((select().ownerDocument.defaultView) as Window & typeof globalThis).Event("change", { bubbles: true }));
    assert.equal(choice.saved, "dev-1");
    assert.deepEqual(h.calls.at(-1), ["microphone", "dev-1"]);
  } finally { mounted.dispose(); runtime.dispose(); }
  for (const support of ["desktop", "browser"] as const) {
    const other = microphoneHarness("dev-2", support);
    const again = startPrompter(other.ports);
    try {
      again.updateVoiceAvailability();
      assert.equal(select().hidden, true, support);
    } finally { again.dispose(); }
  }
});

test("choosing another microphone while following restarts on it, and the prompter stops listening for changes once closed", async () => {
  const { ports, heard } = microphoneHarness("dev-1");
  const requests: MicRequest[] = [];
  const stopped = { count: 0 };
  const restore = installMicrophones(async (request) => {
    requests.push(request);
    return microphoneStream(request.audio !== true && request.audio.deviceId.exact === "dev-2" ? "Mic Two" : "Mic One", stopped).stream;
  });
  const runtime = startPrompter(ports);
  try {
    runtime.openPrompter();
    assert.equal(heard.size, 1);
    await runtime.startVoiceFollow();
    assert.equal(document.getElementById("pp-voice-status")?.textContent, "Listening — Mic One");
    runtime.chooseMicrophone("dev-2");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests, [{ audio: { deviceId: { exact: "dev-1" } } }, { audio: { deviceId: { exact: "dev-2" } } }]);
    assert.equal(stopped.count, 1, "the first microphone is released");
    assert.equal(document.getElementById("pp-voice-status")?.textContent, "Listening — Mic Two");
    runtime.closePrompter();
    assert.equal(heard.size, 0);
  } finally { runtime.stopVoiceFollow(); runtime.dispose(); restore(); }
});

test("a chosen microphone that stops mid-session ends Follow My Voice with a message instead of failing silently", async () => {
  const { ports, h } = microphoneHarness("dev-1");
  class Dropping extends StartRecorder {
    onend: (() => void) | null = null;
    override start(...args: unknown[]) {
      StartRecorder.starts.push(args);
      if (StartRecorder.starts.length === 1) { this.onstart?.(); setTimeout(() => this.onend?.(), 0); return; }
      throw Object.assign(new Error("track ended"), { name: "InvalidStateError" });
    }
  }
  const restore = installMicrophones(async () => microphoneStream("Mic One").stream);
  const runtime = startPrompter({ ...ports, voice: { ...ports.voice, browserRecognition: () => Dropping } });
  try {
    runtime.buildPrompterContent();
    await runtime.startVoiceFollow();
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(h.state.voice, false);
    assert.equal(document.getElementById("pp-voice-status")?.textContent, "Your chosen microphone stopped working — pick it again or choose another.");
  } finally { runtime.stopVoiceFollow(); runtime.dispose(); restore(); }
});
test("closing Present before a missing saved microphone is refused does not open the default microphone", async () => {
  const { ports } = microphoneHarness("unplugged");
  const requests: MicRequest[] = [];
  let refuse: (error: Error) => void = () => {};
  const refused = new Promise<never>((_, reject) => { refuse = reject; });
  const stopped = { count: 0 };
  const restore = installMicrophones((request) => {
    requests.push(request);
    return request.audio === true ? Promise.resolve(microphoneStream("Built-in Mic", stopped).stream) : refused;
  });
  const runtime = startPrompter(ports);
  try {
    runtime.buildPrompterContent();
    const starting = runtime.startVoiceFollow();
    assert.equal(requests.length, 1);
    runtime.stopVoiceFollow();
    refuse(Object.assign(new Error("no such device"), { name: "OverconstrainedError" }));
    await starting;
    assert.deepEqual(requests, [{ audio: { deviceId: { exact: "unplugged" } } }], "no second request once the session is over");
    assert.deepEqual(StartRecorder.starts, []);
  } finally { runtime.dispose(); restore(); }
});

test("a microphone that arrives after its session ended is stopped, whichever request it answers", async () => {
  const { ports } = microphoneHarness("unplugged");
  let refuse: (error: Error) => void = () => {};
  const first = new Promise<never>((_, reject) => { refuse = reject; });
  let deliver: (stream: unknown) => void = () => {};
  const second = new Promise((resolve) => { deliver = resolve; });
  const stopped = { count: 0 };
  const restore = installMicrophones((request) => request.audio === true ? second : first);
  const runtime = startPrompter(ports);
  try {
    runtime.buildPrompterContent();
    const starting = runtime.startVoiceFollow();
    refuse(Object.assign(new Error("no such device"), { name: "OverconstrainedError" }));
    await Promise.resolve();
    await Promise.resolve();
    runtime.stopVoiceFollow();
    deliver(microphoneStream("Built-in Mic", stopped).stream);
    await starting;
    assert.equal(stopped.count, 1);
    assert.deepEqual(StartRecorder.starts, []);
  } finally { runtime.dispose(); restore(); }
});

test("a chosen microphone whose track ends on its own stops Follow My Voice with a message", async () => {
  const { ports, h } = microphoneHarness("dev-1");
  const stopped = { count: 0 };
  const mic = microphoneStream("Mic One", stopped);
  const restore = installMicrophones(async () => mic.stream);
  const runtime = startPrompter(ports);
  try {
    runtime.buildPrompterContent();
    await runtime.startVoiceFollow();
    assert.equal(h.state.voice, true);
    assert.equal(typeof mic.track.onended, "function");
    mic.track.onended?.();
    assert.equal(h.state.voice, false);
    assert.equal(document.getElementById("pp-voice-status")?.textContent, "Your chosen microphone stopped working — pick it again or choose another.");
    assert.equal(stopped.count, 1, "the stream is released");
    mic.track.onended?.();
    assert.equal(h.state.voice, false);
  } finally { runtime.stopVoiceFollow(); runtime.dispose(); restore(); }
});

test("a track that ends after its session was stopped changes nothing", async () => {
  const { ports, h } = microphoneHarness("dev-1");
  const mic = microphoneStream("Mic One");
  const restore = installMicrophones(async () => mic.stream);
  const runtime = startPrompter(ports);
  try {
    runtime.buildPrompterContent();
    await runtime.startVoiceFollow();
    runtime.stopVoiceFollow();
    const status = document.getElementById("pp-voice-status")?.textContent;
    mic.track.onended?.();
    assert.equal(document.getElementById("pp-voice-status")?.textContent, status);
    assert.equal(h.state.voice, false);
  } finally { runtime.dispose(); restore(); }
});

const DESKTOP_MIC_ONE = "{0.0.1.00000000}.{11111111-1111-4111-8111-111111111111}";
const DESKTOP_MIC_TWO = "{0.0.1.00000000}.{22222222-2222-4222-8222-222222222222}";

class DesktopListener {
  static made: { microphone: string; listener: DesktopListener }[] = [];
  onresult: ((event: { resultIndex: number; results: { isFinal: boolean; 0: { transcript: string } }[] }) => void) | null = null;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  ondevice: ((event: { name?: string; fellBack?: boolean }) => void) | null = null;
  starts = 0;
  stops = 0;
  start() { this.starts++; }
  stop() { this.stops++; }
}

function desktopMicrophoneHarness(saved: string) {
  const made = microphoneHarness(saved);
  DesktopListener.made = [];
  const ports: PrompterFeaturePorts = {
    ...made.ports,
    desktop: { ...made.ports.desktop, running: () => true, canOpen: () => true },
    voice: {
      ...made.ports.voice, known: () => true, available: () => true,
      createDesktop: (microphone: string) => {
        const listener = new DesktopListener();
        DesktopListener.made.push({ microphone, listener });
        return listener;
      }
    },
    microphones: { ...made.ports.microphones, list: async () => ({ options: [{ id: DESKTOP_MIC_ONE, label: "Mic One" }, { id: DESKTOP_MIC_TWO, label: "Mic Two" }], named: true }) }
  };
  return { ...made, ports };
}

function lastDesktopListener(): DesktopListener {
  const last = DesktopListener.made.at(-1);
  assert.ok(last, "a desktop listener was made");
  return last.listener;
}

function delayedDesktopMicrophoneHarness() {
  const made = desktopMicrophoneHarness(DESKTOP_MIC_ONE);
  let emit: Parameters<DesktopPort["onVoiceEvent"]>[0] = () => {};
  let nextSession = 0;
  let current: number | null = null;
  const live = new Map<number, string>();
  const pending: ((answer?: Awaited<ReturnType<DesktopPort["voiceStart"]>>) => void)[] = [];
  const stopped: number[] = [];
  const stopRequests: (number | undefined)[] = [];
  useDesktopForTest({
    onVoiceEvent: (listener) => { emit = listener; },
    voiceStart: (microphone) => {
      const session = ++nextSession;
      if (current !== null) {
        live.delete(current);
        emit({ type: "end", session: current, reason: "taken" });
      }
      current = session;
      live.set(session, microphone ?? "");
      emit({ type: "device", session, name: microphone === DESKTOP_MIC_TWO ? "Mic Two" : "Mic One" });
      emit({ type: "start", session });
      return new Promise((resolve) => { pending.push((answer) => { resolve(answer ?? { ok: true, session }); }); });
    },
    voiceStop: async (session?: number) => {
      stopRequests.push(session);
      if (current !== null && (session === undefined || session === current)) {
        stopped.push(current);
        live.delete(current);
        emit({ type: "end", session: current, reason: "stopped" });
        current = null;
      }
      return { ok: true };
    }
  });
  const runtime = startPrompter({ ...made.ports, voice: { ...made.ports.voice, createDesktop: createDesktopRecognition } });
  const mounted = mountPrompter({ window: win as unknown as Window, ports: runtime });
  const tick = () => new Promise<void>((resolve) => { setImmediate(resolve); });
  const pick = async (id: string) => {
    const select = document.getElementById("pp-mic") as HTMLSelectElement;
    select.value = id;
    select.dispatchEvent(new (win as unknown as Window & typeof globalThis).Event("change", { bubbles: true }));
    await tick();
  };
  const replies = async () => {
    for (let turn = 0; turn < 20; turn++) {
      await tick();
      if (!pending.length) return;
      pending.splice(0).reverse().forEach((reply) => { reply(); });
    }
    assert.fail("desktop starts did not settle");
  };
  return { ...made, runtime, live, pending, stopped, stopRequests, pick, replies, tick,
    dispose: async () => {
      runtime.stopVoiceFollow();
      mounted.dispose();
      runtime.dispose();
      await replies();
      assert.equal(live.size, 0, "disposing leaves no helper running");
      forgetDesktopVoice();
      restoreDesktop();
    }
  };
}

test("a delayed desktop start reply after a microphone pick keeps the newly chosen listener running", async () => {
  const h = delayedDesktopMicrophoneHarness();
  try {
    h.runtime.openPrompter();
    await h.tick();
    await h.runtime.startVoiceFollow();
    await h.tick();
    assert.equal(h.pending.length, 1);
    await h.pick(DESKTOP_MIC_TWO);
    await h.replies();
    assert.equal(h.h.state.voice, true, "the stale reply must not stop the new session");
    assert.deepEqual([...h.live.values()], [DESKTOP_MIC_TWO]);
    assert.equal(document.getElementById("pp-voice-status")?.textContent, "Listening — Mic Two");
    assert.ok(h.stopped.includes(1), "the obsolete helper was shut down");
  } finally { await h.dispose(); }
});

test("rapid repeated microphone picks with delayed desktop replies leave only the final choice listening", async () => {
  const h = delayedDesktopMicrophoneHarness();
  try {
    h.runtime.openPrompter();
    await h.tick();
    await h.runtime.startVoiceFollow();
    await h.tick();
    for (const id of [DESKTOP_MIC_TWO, DESKTOP_MIC_ONE, DESKTOP_MIC_TWO, DESKTOP_MIC_ONE, DESKTOP_MIC_TWO]) {
      await h.pick(id);
    }
    await h.replies();
    assert.equal(h.h.state.voice, true, "late replies cannot turn the final choice off");
    assert.equal(h.choice.saved, DESKTOP_MIC_TWO);
    assert.deepEqual([...h.live.values()], [DESKTOP_MIC_TWO]);
    assert.equal(document.getElementById("pp-voice-status")?.textContent, "Listening — Mic Two");
  } finally { await h.dispose(); }
});

test("closing Present before a desktop start reply shuts down the obsolete helper", async () => {
  const h = delayedDesktopMicrophoneHarness();
  try {
    h.runtime.openPrompter();
    await h.tick();
    await h.runtime.startVoiceFollow();
    await h.tick();
    assert.equal(h.live.size, 1);
    h.runtime.closePrompter();
    await h.replies();
    assert.equal(h.h.state.voice, false);
    assert.equal(h.live.size, 0);
    assert.deepEqual(h.stopped, [1]);
  } finally { await h.dispose(); }
});

test("a desktop start that never replies fails after 15 seconds and releases its helper", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = delayedDesktopMicrophoneHarness();
  try {
    h.runtime.openPrompter();
    await h.tick();
    await h.runtime.startVoiceFollow();
    await h.tick();
    t.mock.timers.tick(14999);
    await h.tick();
    assert.match(document.getElementById("pp-voice-status")?.textContent ?? "", /Starting Windows speech recognition/);
    assert.equal(h.live.size, 1);
    t.mock.timers.tick(1);
    await h.tick();
    assert.equal(document.getElementById("pp-voice-status")?.textContent,
      "Windows speech recognition couldn't start. Present in Browser still works.");
    assert.equal(h.h.state.voice, false);
    assert.equal(h.live.size, 0);
    assert.deepEqual(h.stopped, [1]);
  } finally { await h.dispose(); }
});

for (const scenario of ["close", "new pick", "reopen Present"] as const) {
  test("a desktop start that never replies recovers after " + scenario, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = delayedDesktopMicrophoneHarness();
    try {
      h.runtime.openPrompter();
      await h.tick();
      await h.runtime.startVoiceFollow();
      await h.tick();
      assert.equal(h.pending.length, 1);
      h.pending.shift();
      if (scenario === "new pick") await h.pick(DESKTOP_MIC_TWO);
      else h.runtime.closePrompter();
      if (scenario === "reopen Present") {
        h.runtime.openPrompter();
        await h.runtime.startVoiceFollow();
      }
      t.mock.timers.tick(15000);
      await h.tick();
      assert.ok(h.stopped.includes(1), "the helper is stopped without its start reply");
      assert.equal(h.live.has(1), false);
      if (scenario === "close") {
        assert.equal(h.live.size, 0);
        assert.equal(h.h.state.voice, false);
      } else {
        await h.replies();
        assert.deepEqual([...h.live.values()], [scenario === "new pick" ? DESKTOP_MIC_TWO : DESKTOP_MIC_ONE]);
        assert.equal(h.h.state.voice, true, "the queue accepts starts without the first reply");
        assert.equal(document.getElementById("pp-voice-status")?.textContent,
          scenario === "new pick" ? "Listening — Mic Two" : "Listening — Mic One");
      }
    } finally { await h.dispose(); }
  });
}

for (const successful of [true, false]) {
  test("a late " + (successful ? "successful" : "failed") + " desktop reply after timeout leaves the newer listener running", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = delayedDesktopMicrophoneHarness();
    try {
      h.runtime.openPrompter();
      await h.tick();
      await h.runtime.startVoiceFollow();
      await h.tick();
      const reply = h.pending.shift();
      assert.ok(reply);
      t.mock.timers.tick(15000);
      await h.tick();
      await h.pick(DESKTOP_MIC_TWO);
      await h.runtime.startVoiceFollow();
      await h.replies();
      assert.deepEqual([...h.live.values()], [DESKTOP_MIC_TWO]);
      reply(successful ? { ok: true, session: 1 } : { ok: false, code: "SPAWN_FAILED" });
      await h.tick();
      assert.deepEqual(h.stopRequests, successful ? [undefined, 1] : [undefined],
        "late cleanup targets only the expired session, never the whole tab");
      assert.deepEqual([...h.live.values()], [DESKTOP_MIC_TWO]);
      assert.equal(h.h.state.voice, true);
      assert.equal(document.getElementById("pp-voice-status")?.textContent, "Listening — Mic Two");
      t.mock.timers.tick(15000);
      await h.tick();
      assert.deepEqual([...h.live.values()], [DESKTOP_MIC_TWO], "settled starts cancel their deadlines");
    } finally { await h.dispose(); }
  });
}

test("in the desktop app the saved microphone goes to Windows' listener, and the status names it", async () => {
  const { ports } = desktopMicrophoneHarness(DESKTOP_MIC_TWO);
  const runtime = startPrompter(ports);
  try {
    runtime.buildPrompterContent();
    await runtime.startVoiceFollow();
    assert.deepEqual(DesktopListener.made.map((m) => m.microphone), [DESKTOP_MIC_TWO]);
    const listener = lastDesktopListener();
    assert.equal(listener.starts, 1);
    listener.ondevice?.({ name: "Mic Two" });
    listener.onstart?.();
    assert.equal(document.getElementById("pp-voice-status")?.textContent, "Listening — Mic Two");
  } finally { runtime.stopVoiceFollow(); runtime.dispose(); }
});

test("in the desktop app the system default sends no microphone, as before", async () => {
  const { ports } = desktopMicrophoneHarness("");
  const runtime = startPrompter(ports);
  try {
    runtime.buildPrompterContent();
    await runtime.startVoiceFollow();
    assert.deepEqual(DesktopListener.made.map((m) => m.microphone), [""]);
  } finally { runtime.stopVoiceFollow(); runtime.dispose(); }
});

test("in the desktop app a chosen microphone that is not connected says the default is used, with or without its name", async () => {
  for (const name of ["Built-in Mic", ""]) {
    const { ports, choice } = desktopMicrophoneHarness(DESKTOP_MIC_ONE);
    const runtime = startPrompter(ports);
    try {
      runtime.buildPrompterContent();
      await runtime.startVoiceFollow();
      const listener = lastDesktopListener();
      listener.ondevice?.({ fellBack: true });
      if (name) listener.ondevice?.({ name });
      listener.onstart?.();
      assert.equal(document.getElementById("pp-voice-status")?.textContent,
        (name ? "Listening — " + name : "Listening…") + " (your chosen microphone isn't connected)");
      assert.equal(choice.saved, DESKTOP_MIC_ONE, "the choice is kept for when it comes back");
    } finally { runtime.stopVoiceFollow(); runtime.dispose(); }
  }
});

test("in the desktop app a chosen microphone that goes away ends Follow My Voice with a message and no restart", async () => {
  const { ports, h } = desktopMicrophoneHarness(DESKTOP_MIC_ONE);
  const runtime = startPrompter(ports);
  try {
    runtime.buildPrompterContent();
    await runtime.startVoiceFollow();
    const listener = lastDesktopListener();
    listener.onstart?.();
    assert.equal(h.state.voice, true);
    listener.onerror?.({ error: "device-lost" });
    listener.onend?.();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(h.state.voice, false);
    assert.equal(listener.starts, 1, "no restart onto another microphone");
    assert.equal(DesktopListener.made.length, 1);
    assert.equal(document.getElementById("pp-voice-status")?.textContent, "Your chosen microphone stopped working — pick it again or choose another.");
  } finally { runtime.stopVoiceFollow(); runtime.dispose(); }
});

test("in the desktop app the list shows Windows' microphones, and a pick while following restarts the listener on it", async () => {
  const { ports, choice } = desktopMicrophoneHarness(DESKTOP_MIC_ONE);
  const runtime = startPrompter(ports);
  const mounted = mountPrompter({ window: win as unknown as Window, ports: runtime });
  const select = () => document.getElementById("pp-mic") as HTMLSelectElement;
  try {
    runtime.openPrompter();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(select().hidden, false);
    assert.deepEqual(Array.from(select().options, o => [o.value, o.textContent]), [["", "System default"], [DESKTOP_MIC_ONE, "Mic One"], [DESKTOP_MIC_TWO, "Mic Two"]]);
    assert.equal(select().value, DESKTOP_MIC_ONE);
    await runtime.startVoiceFollow();
    const first = lastDesktopListener();
    first.onstart?.();
    select().value = DESKTOP_MIC_TWO;
    select().dispatchEvent(new ((select().ownerDocument.defaultView) as Window & typeof globalThis).Event("change", { bubbles: true }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(choice.saved, DESKTOP_MIC_TWO);
    assert.equal(first.stops, 1, "the old listener is stopped");
    assert.deepEqual(DesktopListener.made.map((m) => m.microphone), [DESKTOP_MIC_ONE, DESKTOP_MIC_TWO]);
  } finally { runtime.stopVoiceFollow(); mounted.dispose(); runtime.dispose(); }
});

test("a microphone chosen in another tab restarts a running Follow My Voice, and the same choice again does not", async () => {
  const { ports, heard, choice } = microphoneHarness("dev-1");
  const requests: MicRequest[] = [];
  const restore = installMicrophones(async (request) => {
    requests.push(request);
    return microphoneStream(request.audio !== true && request.audio.deviceId.exact === "dev-2" ? "Mic Two" : "Mic One").stream;
  });
  const runtime = startPrompter(ports);
  const fromAnotherTab = (value: string | null): void => {
    choice.saved = value ?? "";
    for (const listener of heard) listener({ name: "microphone", value, elsewhere: true });
  };
  try {
    runtime.openPrompter();
    await runtime.startVoiceFollow();
    fromAnotherTab("dev-1");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 1, "the microphone already in use is not reopened");
    fromAnotherTab("dev-2");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests.at(-1), { audio: { deviceId: { exact: "dev-2" } } });
    assert.equal(document.getElementById("pp-voice-status")?.textContent, "Listening — Mic Two");
    assert.equal(requests.length, 2);
    assert.equal(choice.saved, "dev-2", "the restart writes nothing back, so two tabs cannot echo each other");
  } finally { runtime.stopVoiceFollow(); runtime.dispose(); restore(); }
});

function relayMicrophoneHarness(saved: string) {
  const made = microphoneHarness(saved);
  DesktopListener.made = [];
  const ports: PrompterFeaturePorts = {
    ...made.ports,
    voice: {
      ...made.ports.voice, available: () => true, hasRelay: () => true,
      createRelay: (microphone: string) => {
        const listener = new DesktopListener();
        DesktopListener.made.push({ microphone, listener });
        return listener;
      }
    },
    microphones: { ...made.ports.microphones, list: async () => ({ options: [{ id: DESKTOP_MIC_ONE, label: "Mic One" }, { id: DESKTOP_MIC_TWO, label: "Mic Two" }], named: true }) }
  };
  return { ...made, ports };
}

test("in the Present in Browser window the saved desktop microphone goes to the relay, and the status names it", async () => {
  const { ports } = relayMicrophoneHarness(DESKTOP_MIC_TWO);
  const requests: MicRequest[] = [];
  const restore = installMicrophones(async (request) => { requests.push(request); return microphoneStream("Browser Mic").stream; });
  const runtime = startPrompter(ports);
  try {
    runtime.buildPrompterContent();
    await runtime.startVoiceFollow();
    assert.deepEqual(DesktopListener.made.map((m) => m.microphone), [DESKTOP_MIC_TWO]);
    assert.deepEqual(requests, [], "the browser's own microphone is never opened");
    const listener = lastDesktopListener();
    listener.ondevice?.({ name: "Mic Two" });
    listener.onstart?.();
    assert.equal(document.getElementById("pp-voice-status")?.textContent, "Listening — Mic Two");
  } finally { runtime.stopVoiceFollow(); runtime.dispose(); restore(); }
});

test("in the Present in Browser window the system default asks the relay for no microphone, as before", async () => {
  const { ports } = relayMicrophoneHarness("");
  const runtime = startPrompter(ports);
  try {
    runtime.buildPrompterContent();
    await runtime.startVoiceFollow();
    assert.deepEqual(DesktopListener.made.map((m) => m.microphone), [""]);
  } finally { runtime.stopVoiceFollow(); runtime.dispose(); }
});

test("in the Present in Browser window a chosen microphone that is not connected says the default is used, and is kept", async () => {
  const { ports, choice } = relayMicrophoneHarness(DESKTOP_MIC_ONE);
  const runtime = startPrompter(ports);
  try {
    runtime.buildPrompterContent();
    await runtime.startVoiceFollow();
    const listener = lastDesktopListener();
    listener.ondevice?.({ fellBack: true });
    listener.ondevice?.({ name: "Built-in Mic" });
    listener.onstart?.();
    assert.equal(document.getElementById("pp-voice-status")?.textContent, "Listening — Built-in Mic (your chosen microphone isn't connected)");
    assert.equal(choice.saved, DESKTOP_MIC_ONE);
  } finally { runtime.stopVoiceFollow(); runtime.dispose(); }
});

test("in the Present in Browser window the list shows the desktop app's microphones, and a pick while following restarts the relay on it", async () => {
  const { ports, choice } = relayMicrophoneHarness(DESKTOP_MIC_ONE);
  const runtime = startPrompter(ports);
  const mounted = mountPrompter({ window: win as unknown as Window, ports: runtime });
  const select = () => document.getElementById("pp-mic") as HTMLSelectElement;
  try {
    runtime.openPrompter();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(select().hidden, false);
    assert.deepEqual(Array.from(select().options, o => [o.value, o.textContent]), [["", "System default"], [DESKTOP_MIC_ONE, "Mic One"], [DESKTOP_MIC_TWO, "Mic Two"]]);
    assert.equal(select().value, DESKTOP_MIC_ONE);
    await runtime.startVoiceFollow();
    const first = lastDesktopListener();
    first.onstart?.();
    select().value = DESKTOP_MIC_TWO;
    select().dispatchEvent(new ((select().ownerDocument.defaultView) as Window & typeof globalThis).Event("change", { bubbles: true }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(choice.saved, DESKTOP_MIC_TWO);
    assert.equal(first.stops, 1, "the old relay stream is closed");
    assert.deepEqual(DesktopListener.made.map((m) => m.microphone), [DESKTOP_MIC_ONE, DESKTOP_MIC_TWO]);
  } finally { runtime.stopVoiceFollow(); mounted.dispose(); runtime.dispose(); }
});

for (const stage of ["asking for the microphone", "starting recognition"] as const) {
  test("Play pressed while Follow My Voice is " + stage + " cancels the start and keeps playing", async () => {
    const { h, ports } = microphoneHarness("");
    let started = 0, stopped = 0;
    let deliver: (stream: unknown) => void = () => {};
    const permission = new Promise(resolve => { deliver = resolve; });
    const mic = microphoneStream("Mic One");
    let tracksStopped = 0;
    mic.track.stop = () => { tracksStopped++; };
    class Silent {
      onstart: (() => void) | null = null;
      start() { started++; }
      stop() { stopped++; }
    }
    const recognitions: Silent[] = [];
    const restore = installMicrophones(() => stage === "asking for the microphone" ? permission : Promise.resolve(mic.stream));
    const runtime = startPrompter({ ...ports, voice: { ...ports.voice, browserRecognition: () => class extends Silent {
      constructor() { super(); recognitions.push(this); }
    } } });
    try {
      runtime.openPrompter();
      const starting = runtime.startVoiceFollow();
      if (stage === "starting recognition") await starting;
      const lateStart = recognitions[0]?.onstart;
      assert.notEqual(document.getElementById("pp-voice-status")?.textContent, "");
      runtime.setPrompterPlaying(true);
      assert.equal(h.state.playing, true);
      assert.equal(document.getElementById("pp-voice-status")?.textContent, "");
      deliver(mic.stream);
      await starting;
      lateStart?.();
      assert.equal(h.state.voice, false);
      assert.equal(h.state.playing, true);
      assert.equal(started, stage === "asking for the microphone" ? 0 : 1);
      assert.equal(stopped, started);
      assert.equal(tracksStopped, 1, "the microphone is released");
      assert.equal(document.getElementById("pp-voice-status")?.textContent, "");
    } finally { runtime.closePrompter(); runtime.dispose(); restore(); }
  });
}

function hideFilmedHarness(t: TestContext, beatMode: boolean) {
  harness();
  const doc = migrateRows({ rows: [
    { id: "a", audioText: "One two." }, { id: "b", audioText: "Three four.", status: "shot" }, { id: "c", audioText: "Five six." }
  ] }, fakeMigration().ports);
  const h = fakePrompterPorts(doc);
  h.flags.prompterSceneMode = beatMode;
  const heard = new Set<(change: PreferenceNotice) => void>();
  const hidden = { on: false };
  const words = () => Array.from(document.querySelectorAll<HTMLElement>("#prompter-content .w"));
  t.mock.getter(win.HTMLElement.prototype, "offsetTop", function (this: HTMLElement) {
    return 200 + words().indexOf(this) * 100;
  });
  const scroller = document.getElementById("prompter-scroll") as HTMLElement;
  Object.defineProperties(scroller, {
    clientHeight: { value: 400 },
    scrollHeight: { get: () => 400 + words().length * 100 }
  });
  const runtime = startPrompter({ ...h.ports, viewFlags: { hideShot: () => hidden.on },
    changes: { onChange: (listener) => { heard.add(listener); return () => { heard.delete(listener); }; } } });
  const hide = (on: boolean): void => {
    hidden.on = on;
    for (const listener of heard) listener({ name: "hideShot", value: on ? "1" : "0", elsewhere: false });
  };
  const text = () => words().map(word => word.textContent).join(" ");
  const reading = () => words().find(word => word.offsetTop === scroller.scrollTop + 200)?.textContent;
  return { runtime, scroller, hide, text, reading };
}

for (const playing of [false, true]) {
  test("Hide filmed beats rebuilds an open Present and keeps the reader's place, " + (playing ? "playing" : "paused"), (t) => {
    const r = hideFilmedHarness(t, false);
    try {
      r.runtime.openPrompter();
      r.scroller.scrollTop = 400;
      assert.equal(r.reading(), "Five");
      if (playing) r.runtime.setPrompterPlaying(true);
      const before = document.getElementById("pp-remaining")?.textContent;
      r.hide(true);
      assert.equal(r.text(), "One two. Five six.");
      assert.equal(r.reading(), "Five");
      assert.notEqual(document.getElementById("pp-remaining")?.textContent, before);
      assert.equal(r.runtime.playing(), playing);
      r.hide(false);
      assert.equal(r.text(), "One two. Three four. Five six.");
      assert.equal(r.reading(), "Five");
      assert.equal(r.runtime.playing(), playing);
      r.scroller.scrollTop = 300;
      assert.equal(r.reading(), "four.");
      r.hide(true);
      assert.equal(r.reading(), "Five", "the hidden beat under the eye line gives way to the next shown one");
    } finally { r.runtime.closePrompter(); r.runtime.dispose(); }
  });
}

test("Hide filmed beats moves Beat mode from a hidden beat to the next shown one", (t) => {
  const r = hideFilmedHarness(t, true);
  const readout = () => document.getElementById("pp-scene-readout")?.textContent;
  try {
    r.runtime.openPrompter();
    r.runtime.stepBeat(1);
    assert.equal(readout(), "Beat A.2 of 3");
    r.hide(true);
    assert.equal(readout(), "Beat A.3 of 3");
  } finally { r.runtime.closePrompter(); r.runtime.dispose(); }
});

for (const timing of ["reading speed", "beat length"] as const) {
  test("Present follows a co-writer's new " + timing + " while open", (t) => {
    const first = { id: "a", audioText: "One two three four." }, second = { id: "b", audioText: "Five six seven eight." };
    harness();
    const make = (wordsPerMinute: number, lengthSeconds?: number) => migrateRows({ wordsPerMinute,
      rows: [first, { ...second, ...(lengthSeconds === undefined ? {} : { lengthSeconds }) }] }, fakeMigration().ports);
    const h = fakePrompterPorts(make(120));
    let hear: SessionListener | null = null;
    const runtime = startPrompter({ ...h.ports, document: { ...h.ports.document, onChange: (listener) => { hear = listener; return () => { hear = null; }; } } });
    const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
    const left = () => document.getElementById("pp-remaining")?.textContent;
    try {
      runtime.openPrompter();
      assert.equal(left(), "−00:04");
      h.reader.replace(timing === "reading speed" ? make(60) : make(120, 90));
      const listener = hear as SessionListener | null;
      assert.ok(listener);
      listener({ kind: "remote", epoch: 0, generation: 0, changes: { ...NO_CHANGES,
        ...(timing === "reading speed" ? { docFields: ["wordsPerMinute"] } : { cells: [{ rowId: "b", field: "lengthSeconds" }] }) } });
      const rebuild = frame.mock.calls.at(-1)?.arguments[0];
      assert.ok(rebuild);
      rebuild(0);
      assert.equal(left(), timing === "reading speed" ? "−00:08" : "−01:32");
    } finally { runtime.closePrompter(); runtime.dispose(); }
  });
}

for (const change of ["Hide filmed beats", "a new reading speed"] as const) {
  test("Follow My Voice keeps the reading place when " + change + " rebuilds Present during the start", async (t) => {
    const { h, ports } = desktopMicrophoneHarness("");
    const prefix = Array.from({ length: 100 }, (_, i) => "word" + i).join(" ");
    const make = (wordsPerMinute: number) => migrateRows({ wordsPerMinute, rows: [
      { id: "x", audioText: "Filmed already.", status: "shot" },
      { id: "a", audioText: prefix + " the first line the reader says out loud." }
    ] }, fakeMigration().ports);
    h.reader.replace(make(120));
    const words = () => Array.from(document.querySelectorAll<HTMLElement>("#prompter-content .w"));
    t.mock.getter(win.HTMLElement.prototype, "offsetTop", function (this: HTMLElement) {
      return 200 + Math.floor(words().indexOf(this) / 5) * 100;
    });
    const heard = new Set<(change: PreferenceNotice) => void>();
    const hidden = { on: false };
    let hear: SessionListener | null = null;
    const runtime = startPrompter({ ...ports, viewFlags: { hideShot: () => hidden.on },
      changes: { onChange: (listener) => { heard.add(listener); return () => { heard.delete(listener); }; } },
      document: { ...ports.document, onChange: (listener) => { hear = listener; return () => { hear = null; }; } } });
    const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
    try {
      runtime.openPrompter();
      const scroller = document.getElementById("prompter-scroll") as HTMLElement;
      Object.defineProperty(scroller, "clientHeight", { value: 400 });
      scroller.scrollTo = () => {};
      scroller.scrollTop = 2000;
      await runtime.startVoiceFollow();
      if (change === "Hide filmed beats") {
        hidden.on = true;
        for (const listener of heard) listener({ name: "hideShot", value: "1", elsewhere: false });
      } else {
        h.reader.replace(make(60));
        const listener = hear as SessionListener | null;
        assert.ok(listener);
        listener({ kind: "remote", epoch: 0, generation: 0, changes: { ...NO_CHANGES, docFields: ["wordsPerMinute"] } });
        const rebuild = frame.mock.calls.at(-1)?.arguments[0];
        assert.ok(rebuild);
        rebuild(0);
      }
      const listener = lastDesktopListener();
      listener.onstart?.();
      listener.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "the first line the reader says" } }] });
      assert.equal(document.querySelector("#prompter-content .current-word")?.textContent, "says");
    } finally { runtime.closePrompter(); runtime.dispose(); }
  });
}

test("Beats mode Next, Previous and arrow keys reset voice tracking onto the cued beat", async (t) => {
  const longBeat = Array.from({ length: 80 }, (_, i) => "alpha" + i).join(" ") + ".";
  const recognition = new FakeRecognition();
  const { runtime, scroller } = liveBeatHarness(t, [
    { id: "b1", audioText: longBeat },
    { id: "b2", audioText: "Second beat starts right here." },
    { id: "b3", audioText: "Third beat finishes up." }
  ], true, { available: () => true, hasRelay: () => true, createRelay: () => recognition });
  const mounted = mountPrompter({ window: win as unknown as Window, ports: runtime });
  scroller.scrollTo = () => {};
  const highlighted = () => document.querySelector("#prompter-content .current-word")?.textContent;
  const readout = () => document.getElementById("pp-scene-readout")?.textContent;
  const say = (transcript: string) => {
    recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript } }] });
  };
  const press = (key: string) => { win.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); };
  try {
    runtime.openPrompter();
    await runtime.startVoiceFollow();
    runtime.setPrompterControlsHidden(false);
    say("alpha0 alpha1 alpha2");
    assert.equal(highlighted(), "alpha2");

    (document.getElementById("pp-scene-next") as HTMLElement).click();
    assert.equal(readout(), "Beat A.2 of 3");
    assert.equal(highlighted(), "Second");
    say("Second beat starts right");
    assert.equal(highlighted(), "right");

    press("ArrowRight");
    assert.equal(readout(), "Beat A.3 of 3");
    assert.equal(highlighted(), "Third");
    say("Second beat starts right");
    assert.equal(highlighted(), "Third");
    assert.equal(readout(), "Beat A.3 of 3");
    say("Third beat finishes");
    assert.equal(highlighted(), "finishes");

    (document.getElementById("pp-scene-prev") as HTMLElement).click();
    assert.equal(readout(), "Beat A.2 of 3");
    assert.equal(highlighted(), "Second");
    say("Third beat finishes up");
    assert.equal(highlighted(), "Second");
    assert.equal(readout(), "Beat A.2 of 3");
    say("Second beat starts");
    assert.equal(highlighted(), "starts");

    press("ArrowLeft");
    assert.equal(readout(), "Beat A.1 of 3");
    assert.equal(highlighted(), "alpha0");
    say("alpha0 alpha1 alpha2");
    assert.equal(highlighted(), "alpha2");

    runtime.stopVoiceFollow();
    (document.getElementById("pp-scene-next") as HTMLElement).click();
    assert.equal(document.querySelectorAll("#prompter-content .spoken, #prompter-content .current-word").length, 0);
  } finally { mounted.dispose(); runtime.dispose(); }
});

test("a voice result spanning a one-word cue and the next beat still finishes the cue", async t => {
  const recognition = new FakeRecognition();
  const { runtime, scroller } = liveBeatHarness(t, [
    { id: "a", audioText: "First comes this." }, { id: "b", audioText: "Yes." }, { id: "c", audioText: "Then we go now." }
  ], true, { available: () => true, hasRelay: () => true, createRelay: () => recognition });
  const mounted = mountPrompter({ window: win as unknown as Window, ports: runtime });
  scroller.scrollTo = () => {};
  try {
    runtime.openPrompter();
    await runtime.startVoiceFollow();
    runtime.setPrompterControlsHidden(false);
    (document.getElementById("pp-scene-next") as HTMLElement).click();
    assert.equal(document.getElementById("pp-scene-readout")?.textContent, "Beat A.2 of 3");
    recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "yes then we" } }] });
    assert.equal(document.getElementById("pp-scene-readout")?.textContent, "Beat A.3 of 3");
  } finally { mounted.dispose(); runtime.dispose(); }
});

function sendRemoteChange(listener: SessionListener | null, change: Parameters<SessionListener>[0]) {
  assert.ok(listener);
  listener(change);
}

test("Remote scene header keeps header and Beats controls in step and splits joined beats while preserving reading and voice", async (t) => {
  harness();
  const make = (sections?: { id: string; name: string; firstSceneId: string }[], rows = [
    { id: "b1", audioText: "First part" },
    { id: "b2", audioText: "second third part." },
    { id: "b3", audioText: "Fourth beat." }
  ]) => migrateRows({ rows, ...(sections ? { sections } : {}) }, fakeMigration().ports);
  const h = fakePrompterPorts(make());
  h.flags.prompterSceneMode = true;
  const recognition = new FakeRecognition();
  const words = () => Array.from(document.querySelectorAll<HTMLElement>("#prompter-content .w"));
  const lines = () => Array.from(document.querySelectorAll<HTMLElement>("#prompter-content .prompter-line"), el => el.textContent);
  const scroller = document.getElementById("prompter-scroll") as HTMLElement;
  scroller.scrollTo = () => {};
  t.mock.getter(win.HTMLElement.prototype, "offsetTop", function (this: HTMLElement) {
    const lineIndex = Array.from(document.querySelectorAll("#prompter-content .prompter-line")).indexOf(this.closest(".prompter-line") as Element);
    return 200 + Math.max(0, lineIndex) * 120;
  });
  Object.defineProperties(scroller, {
    clientHeight: { value: 400 },
    scrollHeight: { get: () => 1200 }
  });
  let hear: SessionListener | null = null;
  const runtime = startPrompter({
    ...h.ports,
    voice: { ...h.ports.voice, available: () => true, hasRelay: () => true, createRelay: () => recognition },
    document: { ...h.ports.document, onChange: (listener) => { hear = listener; return () => { hear = null; }; } }
  });
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  const headerBeat = () => document.getElementById("pp-scene-pos")?.textContent;
  const readout = () => document.getElementById("pp-scene-readout")?.textContent;
  const highlighted = () => document.querySelector("#prompter-content .current-word")?.textContent;
  try {
    runtime.openPrompter();
    assert.deepEqual(lines(), ["First part second third part.", "Fourth beat."]);
    runtime.stepBeat(1);
    assert.equal(headerBeat(), "A.2");
    assert.equal(readout(), "Beat A.2 of 3");
    await runtime.startVoiceFollow();
    recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "second third" } }] });
    assert.equal(highlighted(), "third");

    const beforeFrame = frame.mock.callCount();
    h.reader.replace(make([{ id: "s2", name: "Act Two", firstSceneId: "b2" }]));
    sendRemoteChange(hear, { kind: "remote", epoch: 0, generation: 1, changes: { ...NO_CHANGES, docFields: ["sections"] } });
    assert.equal(frame.mock.callCount(), beforeFrame + 1);
    const rebuild = frame.mock.calls.at(-1)?.arguments[0];
    assert.ok(rebuild);
    rebuild(0);

    assert.deepEqual(lines(), ["First part", "second third part.", "Fourth beat."]);
    assert.equal(headerBeat(), "B.1");
    assert.equal(readout(), "Beat B.1 of 3");
    assert.equal(document.getElementById("pp-section")?.textContent, "B Act Two");
    assert.equal(scroller.scrollTop, 120);
    assert.equal(highlighted(), "third");
    assert.equal(runtime.voiceActive(), true);
    recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "second third part" } }] });
    assert.equal(highlighted(), "part.");

    h.reader.replace(make([{ id: "s2", name: "Act Two", firstSceneId: "b2" }, { id: "s3", name: "Finale", firstSceneId: "b3" }]));
    sendRemoteChange(hear, { kind: "remote", epoch: 0, generation: 2, changes: { ...NO_CHANGES, docFields: ["sections"] } });
    runtime.stepBeat(1);
    assert.equal(headerBeat(), "C.1");
    assert.equal(readout(), "Beat C.1 of 3");
    assert.equal(words().length, 7);
  } finally { runtime.dispose(); }
});

test("Remote scene header on an already-separated beat updates both header and Beats readout together", () => {
  harness();
  const make = (sections?: { id: string; name: string; firstSceneId: string }[]) => migrateRows({
    rows: [{ id: "b1", audioText: "First." }, { id: "b2", audioText: "Second." }],
    ...(sections ? { sections } : {})
  }, fakeMigration().ports);
  const h = fakePrompterPorts(make());
  h.flags.prompterSceneMode = true;
  let hear: SessionListener | null = null;
  const runtime = startPrompter({
    ...h.ports,
    document: { ...h.ports.document, onChange: (listener) => { hear = listener; return () => { hear = null; }; } }
  });
  try {
    runtime.openPrompter();
    runtime.stepBeat(1);
    assert.equal(document.getElementById("pp-scene-pos")?.textContent, "A.2");
    assert.equal(document.getElementById("pp-scene-readout")?.textContent, "Beat A.2 of 2");
    h.reader.replace(make([{ id: "s2", name: "Next", firstSceneId: "b2" }]));
    sendRemoteChange(hear, { kind: "remote", epoch: 0, generation: 1, changes: { ...NO_CHANGES, docFields: ["sections"] } });
    assert.equal(document.getElementById("pp-scene-pos")?.textContent, "B.1");
    assert.equal(document.getElementById("pp-scene-readout")?.textContent, "Beat B.1 of 2");
    assert.equal(document.getElementById("pp-section")?.textContent, "B Next");
  } finally { runtime.dispose(); }
});

test("Remote paragraphStart splits and rejoins lines while preserving reading position, voice tracking and beat controls", async (t) => {
  harness();
  const make = (paragraphStart?: boolean) => migrateRows({
    paragraphsDecided: true,
    rows: [
      { id: "b1", audioText: "First part" },
      { id: "b2", audioText: "second third part.", ...(paragraphStart ? { paragraphStart: true } : {}) },
      { id: "b3", audioText: "Fourth." }
    ]
  }, fakeMigration().ports);
  const h = fakePrompterPorts(make(false));
  h.flags.prompterSceneMode = true;
  const recognition = new FakeRecognition();
  const lines = () => Array.from(document.querySelectorAll<HTMLElement>("#prompter-content .prompter-line"), el => el.textContent);
  const scroller = document.getElementById("prompter-scroll") as HTMLElement;
  scroller.scrollTo = () => {};
  t.mock.getter(win.HTMLElement.prototype, "offsetTop", function (this: HTMLElement) {
    const lineIndex = Array.from(document.querySelectorAll("#prompter-content .prompter-line")).indexOf(this.closest(".prompter-line") as Element);
    return 200 + Math.max(0, lineIndex) * 120;
  });
  Object.defineProperties(scroller, {
    clientHeight: { value: 400 },
    scrollHeight: { get: () => 1200 }
  });
  let hear: SessionListener | null = null;
  const runtime = startPrompter({
    ...h.ports,
    voice: { ...h.ports.voice, available: () => true, hasRelay: () => true, createRelay: () => recognition },
    document: { ...h.ports.document, onChange: (listener) => { hear = listener; return () => { hear = null; }; } }
  });
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  const highlighted = () => document.querySelector("#prompter-content .current-word")?.textContent;
  try {
    runtime.openPrompter();
    assert.deepEqual(lines(), ["First part second third part.", "Fourth."]);
    runtime.stepBeat(1);
    await runtime.startVoiceFollow();
    recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "second third" } }] });
    assert.equal(highlighted(), "third");

    h.reader.replace(make(true));
    sendRemoteChange(hear, { kind: "remote", epoch: 0, generation: 1, changes: { ...NO_CHANGES, cells: [{ rowId: "b2", field: "paragraphStart" }] } });
    const splitFrame = frame.mock.calls.at(-1)?.arguments[0];
    assert.ok(splitFrame);
    splitFrame(0);
    assert.deepEqual(lines(), ["First part", "second third part.", "Fourth."]);
    assert.equal(scroller.scrollTop, 120);
    assert.equal(highlighted(), "third");
    assert.equal(document.getElementById("pp-scene-readout")?.textContent, "Beat A.2 of 3");

    h.reader.replace(make(false));
    sendRemoteChange(hear, { kind: "remote", epoch: 0, generation: 2, changes: { ...NO_CHANGES, cells: [{ rowId: "b2", field: "paragraphStart" }] } });
    const joinFrame = frame.mock.calls.at(-1)?.arguments[0];
    assert.ok(joinFrame);
    joinFrame(0);
    assert.deepEqual(lines(), ["First part second third part.", "Fourth."]);
    assert.equal(scroller.scrollTop, 0);
    assert.equal(highlighted(), "third");
    recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "second third part" } }] });
    assert.equal(highlighted(), "part.");
    runtime.stepBeat(1);
    assert.equal(document.getElementById("pp-scene-readout")?.textContent, "Beat A.3 of 3");
  } finally { runtime.dispose(); }
});

test("Live Beats rebuild avoids linear ID scans across 800 beats and keeps cue continuity on large deletions", (t) => {
  const initial = Array.from({ length: 800 }, (_, i) => ({ id: "b" + i, audioText: "Beat " + i + "." }));
  const { runtime, change } = liveBeatHarness(t, initial, true);
  const frame = t.mock.method(globalThis, "requestAnimationFrame", () => 1);
  const readout = () => document.getElementById("pp-scene-readout")?.textContent;
  const origIndexOf = Array.prototype.indexOf;
  try {
    runtime.openPrompter();
    assert.equal(readout(), "Beat A.1 of 800");
    let linearIdSearches = 0;
    Array.prototype.indexOf = function (this: unknown[], search: unknown, fromIndex?: number) {
      if (this.length >= 400 && typeof search === "string" && search.startsWith("b")) linearIdSearches++;
      return origIndexOf.call(this, search, fromIndex);
    };

    const edited = initial.slice();
    edited[0] = { id: "b0", audioText: "Beat zero updated." };
    change(edited, { cells: [{ rowId: "b0", field: "audioText" }] });
    const rebuild = frame.mock.calls.at(-1)?.arguments[0];
    assert.ok(rebuild);
    rebuild(0);
    assert.equal(linearIdSearches, 0);
    assert.equal(readout(), "Beat A.1 of 800");
    assert.match(document.getElementById("prompter-content")?.textContent ?? "", /Beat zero updated\./);

    const removed = edited.slice(0, 400).map(row => row.id);
    change(edited.slice(400), { rowsRemoved: removed });
    assert.equal(linearIdSearches, 0);
    assert.equal(readout(), "Beat A.1 of 400");
    assert.equal(document.querySelector("#prompter-content .prompter-line")?.textContent, "Beat 400.");
  } finally { Array.prototype.indexOf = origIndexOf; runtime.dispose(); }
});

test("Beats mode keeps cue continuity when removing the cued beat before an empty beat or at the end", (t) => {
  const initial = [
    { id: "b1", audioText: "First." },
    { id: "b2", audioText: "Second." },
    { id: "b3", audioText: "" },
    { id: "b4", audioText: "Fourth." }
  ];
  const { runtime, change } = liveBeatHarness(t, initial, true);
  const readout = () => document.getElementById("pp-scene-readout")?.textContent;
  try {
    runtime.openPrompter();
    runtime.stepBeat(1);
    assert.equal(readout(), "Beat A.2 of 4");
    change(initial.filter(row => row.id !== "b2"), { rowsRemoved: ["b2"] });
    assert.equal(readout(), "Beat A.3 of 3");
    change(initial.filter(row => row.id === "b1" || row.id === "b3"), { rowsRemoved: ["b4"] });
    assert.equal(readout(), "Beat A.1 of 2");
  } finally { runtime.dispose(); }
});

const threeWordBeats = (filmed?: string) => ["a", "b", "c", "d", "e"].map(id =>
  ({ id, audioText: "One two three.", status: id === filmed ? "shot" : "todo" }));

test("Beats turned on part way through a read stays at the beat being read, not the caret's", (t) => {
  const { runtime, scroller } = liveBeatHarness(t, threeWordBeats(), false, undefined, "b");
  const readout = () => document.getElementById("pp-scene-readout")?.textContent;
  const beatsOn = () => { runtime.setPrompterBeatMode(false); runtime.setPrompterBeatMode(true); };
  try {
    runtime.openPrompter();
    beatsOn();
    assert.equal(readout(), "Beat A.2 of 5", "Present just opened takes the caret's beat");

    runtime.setPrompterBeatMode(false);
    scroller.scrollTop = 1000;
    runtime.setPrompterBeatMode(true);
    assert.equal(readout(), "Beat A.4 of 5");
    assert.equal(scroller.scrollTop, 1000);

    runtime.setPrompterBeatMode(false);
    runtime.seekBeat("first");
    runtime.setPrompterBeatMode(true);
    assert.equal(readout(), "Beat A.1 of 5", "a reader who went back to the start stays there");
  } finally { runtime.setPrompterBeatMode(false); runtime.dispose(); }
});

test("Skip filmed clicked in Beats stays at the beat being read, or takes the next one shown", (t) => {
  const { runtime } = liveBeatHarness(t, threeWordBeats("c"), true, undefined, "b");
  const mounted = mountPrompter({ window: win as unknown as Window, ports: runtime });
  const readout = () => document.getElementById("pp-scene-readout")?.textContent;
  const skip = () => (document.getElementById("pp-skip-shot") as HTMLElement).click();
  const reading = () => {
    const top = (document.getElementById("prompter-scroll") as HTMLElement).scrollTop + 200;
    return Array.from(document.querySelectorAll<HTMLElement>("#prompter-content .w")).findIndex(word => word.offsetTop === top);
  };
  try {
    runtime.openPrompter();
    runtime.seekBeat(4);
    skip();
    assert.equal(readout(), "Beat A.5 of 5");
    assert.equal(reading(), 9, "the first word of the last beat, one beat fewer above it");

    skip();
    runtime.seekBeat(2);
    assert.equal(readout(), "Beat A.3 of 5");
    skip();
    assert.equal(readout(), "Beat A.4 of 5");
    assert.equal(reading(), 6);
  } finally { runtime.setSkipShot(false); mounted.dispose(); runtime.dispose(); }
});
