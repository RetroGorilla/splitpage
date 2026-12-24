import { dom } from "../../../src/test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startPrompter } from "../../../src/features/prompter/prompter.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fakePrompterPorts } from "../fakes.ts";
import { createDesktopRecognition, forgetDesktopVoice } from "../../../src/adapters/desktop/desktop-voice.ts";
import { restoreDesktop, useDesktopForTest } from "../../../src/adapters/desktop/desktop-port.ts";
import type { DesktopPort } from "../../../src/adapters/desktop/desktop-port.ts";

const realm = globalThis as unknown as Record<string, unknown>;
const win = dom.window;
realm.location = win.location;
realm.history = win.history;
realm.requestAnimationFrame = () => 1;
realm.cancelAnimationFrame = () => {};
const page = readFileSync(new URL("../../../src/page.html", import.meta.url), "utf8");

const NOT_STARTED = "Windows speech recognition couldn't start. Present in Browser still works.";
const NOT_MATCHING = "Hearing you, but not finding those words near the reading line.";
const SCRIPT = "one two three four five six seven eight nine ten";

const tick = () => new Promise<void>((resolve) => { setImmediate(resolve); });
const status = () => document.getElementById("pp-voice-status")?.textContent;

function desktopRun(browser = true, lines = [SCRIPT], beatMode = false) {
  dom.reconfigure({ url: "https://splitpage.test/" });
  win.document.documentElement.innerHTML = page;
  const h = fakePrompterPorts(migrateRows({ rows: lines.map((audioText, i) => ({ id: "beat-" + i, audioText })) }, fakeMigration().ports));
  h.flags.prompterSceneMode = beatMode;
  let emit: Parameters<DesktopPort["onVoiceEvent"]>[0] = () => {};
  let starts = 0;
  let stops = 0;
  useDesktopForTest({
    onVoiceEvent: (listener) => { emit = listener; },
    voiceStart: async () => ({ ok: true, session: ++starts }),
    voiceStop: async () => { stops++; return { ok: true }; }
  });
  const runtime = startPrompter({
    ...h.ports,
    desktop: { ...h.ports.desktop, running: () => true, canOpen: () => browser },
    voice: { ...h.ports.voice, known: () => true, available: () => true, createDesktop: createDesktopRecognition }
  });
  runtime.openPrompter();
  (document.getElementById("prompter-scroll") as HTMLElement).scrollTo = () => {};
  return {
    h, runtime,
    starts: () => starts,
    stops: () => stops,
    async follow() { await runtime.startVoiceFollow(); await tick(); },
    helper(event: Record<string, unknown>) { emit({ session: starts, ...event } as Parameters<typeof emit>[0]); },
    say(text: string) { this.helper({ type: "final", text }); },
    dispose() { runtime.stopVoiceFollow(); runtime.dispose(); forgetDesktopVoice(); restoreDesktop(); }
  };
}

test("a desktop listener that exits before listening says so, and the button works again", async () => {
  const run = desktopRun();
  try {
    await run.follow();
    run.helper({ type: "end", reason: "exited" });
    assert.equal(status(), NOT_STARTED);
    await run.follow();
    assert.equal(run.starts(), 2);
  } finally { run.dispose(); }
});

test("where Present in Browser is not offered, neither desktop voice message points at it", async () => {
  for (const [code, message] of [
    ["helper-failed", "Windows speech recognition couldn't start."],
    ["no-recognizer", "Windows has no speech recogniser installed. Add one in Settings › Time & language › Speech."]
  ]) {
    const run = desktopRun(false);
    try {
      await run.follow();
      run.helper({ type: "error", code });
      assert.equal(status(), message);
    } finally { run.dispose(); }
  }
});

test("where it is offered, a missing recogniser points at Present in Browser", async () => {
  const run = desktopRun();
  try {
    await run.follow();
    run.helper({ type: "error", code: "no-recognizer" });
    assert.equal(status(), "Windows has no speech recogniser installed. Add one in Settings › Time & language › Speech, or use Present in Browser.");
  } finally { run.dispose(); }
});

test("a desktop listener's own error is not replaced when it then exits", async () => {
  const run = desktopRun();
  try {
    await run.follow();
    run.helper({ type: "error", code: "audio-capture" });
    run.helper({ type: "end", reason: "exited" });
    assert.equal(status(), "No microphone was found.");
  } finally { run.dispose(); }
});

test("a desktop listener that never starts listening is given up on and stopped", async (t) => {
  const run = desktopRun();
  try {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await run.follow();
    t.mock.timers.tick(29_000);
    assert.equal(status(), "Starting Windows speech recognition…");
    t.mock.timers.tick(1_000);
    await tick();
    assert.equal(status(), NOT_STARTED);
    assert.equal(run.stops(), 1);
    await run.follow();
    assert.equal(run.starts(), 2);
  } finally { run.dispose(); }
});

test("a listener that has started is not timed out, and one exit is still retried", async (t) => {
  const run = desktopRun();
  try {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await run.follow();
    run.helper({ type: "start" });
    t.mock.timers.tick(60_000);
    assert.equal(run.h.state.voice, true);
    run.helper({ type: "end", reason: "exited" });
    t.mock.timers.tick(150);
    await tick();
    await tick();
    assert.equal(run.starts(), 2);
    run.helper({ type: "end", reason: "exited" });
    assert.equal(run.h.state.voice, true);
  } finally { run.dispose(); }
});

test("guesses that never settle and match nothing are reported until one matches", async () => {
  const run = desktopRun();
  try {
    await run.follow();
    run.helper({ type: "device", name: "Desk Mic" });
    run.helper({ type: "start" });
    for (let i = 0; i < 15; i++) run.helper({ type: "interim", text: "griffin will show how" });
    assert.equal(status(), "Listening — Desk Mic");
    run.helper({ type: "interim", text: "griffin will show how the hell" });
    assert.equal(status(), NOT_MATCHING);
    run.say("one two three");
    assert.equal(status(), "Listening — Desk Mic");
    run.say("purple elephants");
    assert.equal(status(), "Listening — Desk Mic", "the count starts again after a match");
  } finally { run.dispose(); }
});

test("a guess ending in a misheard word still moves to the words before it, a settled phrase does not", async () => {
  const run = desktopRun();
  const place = () => document.querySelector("#prompter .w.current-word")?.textContent;
  try {
    await run.follow();
    run.helper({ type: "start" });
    run.helper({ type: "interim", text: "one two" });
    assert.equal(place(), "two");
    run.helper({ type: "interim", text: "one two three four fife" });
    assert.equal(place(), "four");
    run.say("one two three four five six sever");
    assert.equal(place(), "four");
    run.helper({ type: "interim", text: "eight" });
    assert.equal(place(), "four");
  } finally { run.dispose(); }
});

const wordAt = () => Array.from(document.querySelectorAll("#prompter .w")).findIndex((el) => el.classList.contains("current-word"));

test("a misheard newest word after a repeated phrase leaves the reader on the copy being read", async () => {
  const run = desktopRun(true, ["We need to talk about money. We need to talk about time. We need to talk about people."]);
  try {
    await run.follow();
    run.helper({ type: "start" });
    run.helper({ type: "interim", text: "we need to talk about" });
    assert.equal(wordAt(), 4);
    run.helper({ type: "interim", text: "we need to talk about mud" });
    assert.equal(wordAt(), 4);
    run.helper({ type: "interim", text: "we need to talk about muddy" });
    assert.equal(wordAt(), 4);
    run.say("we need to talk about money");
    assert.equal(wordAt(), 5);
  } finally { run.dispose(); }
});

test("a filler word after a settled phrase does not move the reader to its next copy", async () => {
  const run = desktopRun(true, ["So this is the part we cut. And this is the part we keep."]);
  try {
    await run.follow();
    run.helper({ type: "start" });
    run.say("so this is the part");
    assert.equal(wordAt(), 4);
    run.helper({ type: "interim", text: "um" });
    assert.equal(wordAt(), 4);
    run.say("um");
    assert.equal(wordAt(), 4);
  } finally { run.dispose(); }
});

test("a number heard as a word does not move the reader to the next similar sentence", async () => {
  const run = desktopRun(true, ["You will need about 20 screws. You will need about 30 nails."]);
  try {
    await run.follow();
    run.helper({ type: "start" });
    run.helper({ type: "interim", text: "you will need about" });
    run.helper({ type: "interim", text: "you will need about twenty" });
    assert.equal(wordAt(), 3);
    run.say("you will need about twenty");
    assert.equal(wordAt(), 3);
  } finally { run.dispose(); }
});

test("a misheard newest word does not end a beat whose phrase starts the next beat too", async () => {
  const run = desktopRun(true, ["We need to talk about money today.", "We need to talk about time today."], true);
  try {
    await run.follow();
    run.helper({ type: "start" });
    run.helper({ type: "interim", text: "we need to talk about" });
    run.helper({ type: "interim", text: "we need to talk about mud" });
    assert.equal(run.h.state.voice, true);
    assert.equal(wordAt(), 4);
    run.say("we need to talk about money");
    assert.equal(run.h.state.voice, true);
    assert.equal(wordAt(), 5);
  } finally { run.dispose(); }
});

test("repeating words already followed is not a miss, and clears the not-matching message", async () => {
  const run = desktopRun();
  try {
    await run.follow();
    run.helper({ type: "start" });
    for (let i = 0; i < 20; i++) run.helper({ type: "interim", text: "one two three" });
    assert.equal(status(), "Listening");
    for (let i = 0; i < 16; i++) run.helper({ type: "interim", text: "griffin will show how" });
    assert.equal(status(), NOT_MATCHING);
    run.helper({ type: "interim", text: "one two three" });
    assert.equal(status(), "Listening");
  } finally { run.dispose(); }
});

test("a stray guess leaves the no-words warning up until words match", async () => {
  const run = desktopRun();
  const warning = "Nothing heard from Headset Mic yet — check that it's the microphone you're speaking into.";
  try {
    await run.follow();
    run.helper({ type: "device", name: "Headset Mic" });
    run.helper({ type: "start" });
    run.helper({ type: "warning", code: "no-words" });
    run.helper({ type: "interim", text: "if" });
    run.say("If");
    assert.equal(status(), warning);
    run.say("one two");
    assert.equal(status(), "Listening — Headset Mic");
    run.helper({ type: "warning", code: "no-words" });
    assert.equal(status(), "Listening — Headset Mic", "short phrases that were followed prove the microphone");
  } finally { run.dispose(); }
});

test("the helper's no-words warning names the microphone and clears", async () => {
  const run = desktopRun();
  try {
    await run.follow();
    run.helper({ type: "device", name: "Headset Mic" });
    run.helper({ type: "start" });
    run.helper({ type: "warning", code: "no-words" });
    assert.equal(status(), "Nothing heard from Headset Mic yet — check that it's the microphone you're speaking into.");
    run.helper({ type: "warning", code: "clear" });
    assert.equal(status(), "Listening — Headset Mic");
  } finally { run.dispose(); }
});
