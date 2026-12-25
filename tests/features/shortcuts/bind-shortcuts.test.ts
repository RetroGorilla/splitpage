import { test } from "node:test";
import assert from "node:assert/strict";
import { createActionRegistry } from "../../../src/application/actions.ts";
import type { InvokeOutcome } from "../../../src/application/actions.ts";
import { bindShortcuts } from "../../../src/features/shortcuts/bind-shortcuts.ts";
import { jsdomWindow } from "../editing/jsdom.mjs";

interface KeyInit { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean; isComposing?: boolean }

function keydown(init: KeyInit): Event {
  const event = new Event("keydown", { cancelable: true });
  Object.assign(event, { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, isComposing: false, ...init });
  return event;
}

function setup(enabled = () => true) {
  const registry = createActionRegistry();
  const runs: string[] = [];
  registry.register({
    id: "hide", label: "Hide", group: "G", keys: ["mod+alt+h"],
    availability: () => (enabled() ? { enabled: true } : { enabled: false, reason: "Still loading…" }),
    run: (source) => { runs.push(source); }
  });
  return { registry, runs, target: new EventTarget() };
}

test("a bound shortcut runs its action and claims the key", () => {
  const { registry, runs, target } = setup();
  bindShortcuts(target, registry);
  const event = keydown({ key: "h", ctrlKey: true, altKey: true });
  target.dispatchEvent(event);
  assert.deepEqual(runs, ["shortcut"]);
  assert.equal(event.defaultPrevented, true);
});

test("letter shortcuts work with non-Latin key values and keep logical keys on Latin layouts", { timeout: 5000 }, t => {
  const window = jsdomWindow() as unknown as Window & typeof globalThis;
  t.after(() => window.close());
  const { registry, runs } = setup();
  registry.register({ id: "find", label: "Find", group: "G", keys: ["mod+f"], run: () => { runs.push("find"); } });
  registry.register({ id: "greek", label: "Greek", group: "G", keys: ["mod+φ"], run: () => { runs.push("greek"); } });
  t.after(bindShortcuts(window, registry));

  for (const key of ["а", "כ", "ب"]) {
    const event = new window.KeyboardEvent("keydown", { key, code: "KeyF", ctrlKey: true, cancelable: true });
    window.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true, key);
  }
  registry.register({ id: "save", label: "Save", group: "G", keys: ["mod+s"], run: () => { runs.push("save"); } });
  for (const [key, code] of [["φ", "KeyF"], ["σ", "KeyS"], ["f", "KeyU"], ["s", "KeyF"]] as const) {
    const event = new window.KeyboardEvent("keydown", { key, code, ctrlKey: true, cancelable: true });
    window.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true, key);
  }
  assert.deepEqual(runs, ["find", "find", "find", "greek", "save", "find", "save"]);

  for (const input of [
    { key: "é", code: "KeyF", ctrlKey: true },
    { key: "u", code: "KeyF", ctrlKey: true },
    { key: "Dead", code: "KeyF", ctrlKey: true },
    { key: "а", code: "KeyF", ctrlKey: true, shiftKey: true },
    { key: "а", code: "KeyF" },
    { key: "а", code: "KeyF", ctrlKey: true, isComposing: true },
    { key: "р", code: "KeyH", ctrlKey: true, altKey: true, modifierAltGraph: true },
    { key: "а", code: "Unidentified", ctrlKey: true }
  ]) {
    const event = new window.KeyboardEvent("keydown", { ...input, cancelable: true });
    window.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false, JSON.stringify(input));
  }
  assert.equal(runs.length, 7);
});

test("an unavailable action leaves the key to the browser", () => {
  const { registry, runs, target } = setup(() => false);
  const outcomes: InvokeOutcome[] = [];
  bindShortcuts(target, registry, { onOutcome: (o) => outcomes.push(o) });
  const event = keydown({ key: "h", ctrlKey: true, altKey: true });
  target.dispatchEvent(event);
  assert.deepEqual(runs, []);
  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(outcomes, [{ kind: "unavailable", id: "hide", reason: "Still loading…" }]);
});

test("a disposed binding hears no more keys, and binding again runs each action once", () => {
  const { registry, runs, target } = setup();
  const first = bindShortcuts(target, registry);
  first();
  target.dispatchEvent(keydown({ key: "h", ctrlKey: true, altKey: true }));
  assert.deepEqual(runs, []);
  const second = bindShortcuts(target, registry);
  first();
  target.dispatchEvent(keydown({ key: "h", ctrlKey: true, altKey: true }));
  assert.deepEqual(runs, ["shortcut"]);
  second();
  target.dispatchEvent(keydown({ key: "h", ctrlKey: true, altKey: true }));
  assert.deepEqual(runs, ["shortcut"]);
});

test("keys no action declares are ignored", () => {
  const { registry, runs, target } = setup();
  bindShortcuts(target, registry);
  const event = keydown({ key: "h", ctrlKey: true });
  target.dispatchEvent(event);
  assert.deepEqual(runs, []);
  assert.equal(event.defaultPrevented, false);
});

test("an action registered after binding is found, and one unregistered is not", () => {
  const { registry, runs, target } = setup();
  bindShortcuts(target, registry);
  const off = registry.register({ id: "find", label: "Find", group: "G", keys: ["mod+f"], run: () => { runs.push("find"); } });
  target.dispatchEvent(keydown({ key: "f", metaKey: true }));
  off();
  target.dispatchEvent(keydown({ key: "f", metaKey: true }));
  assert.deepEqual(runs, ["find"]);
});

test("a key a focused control already handled is left alone", () => {
  const { registry, runs, target } = setup();
  target.addEventListener("keydown", (e) => { e.preventDefault(); });
  bindShortcuts(target, registry);
  target.dispatchEvent(keydown({ key: "h", ctrlKey: true, altKey: true }));
  assert.deepEqual(runs, []);
});

test("a keydown without a key, as autofill sends, passes through untouched", () => {
  const { registry, runs, target } = setup();
  bindShortcuts(target, registry);
  const event = new Event("keydown", { cancelable: true });
  Object.assign(event, { ctrlKey: true, metaKey: false, shiftKey: false, altKey: true, isComposing: false });
  target.dispatchEvent(event);
  assert.deepEqual(runs, []);
  assert.equal(event.defaultPrevented, false);
});

test("an action that throws still keeps its key from the browser", () => {
  const registry = createActionRegistry();
  registry.register({ id: "hide", label: "Hide", group: "G", keys: ["mod+alt+h"], run: () => { throw new Error("broken"); } });
  const target = new EventTarget();
  const outcomes: string[] = [];
  bindShortcuts(target, registry, { onOutcome: (o) => outcomes.push(o.kind) });
  const event = keydown({ key: "h", ctrlKey: true, altKey: true });
  target.dispatchEvent(event);
  assert.deepEqual(outcomes, ["failed"]);
  assert.equal(event.defaultPrevented, true);
});

test("plain typing never asks the registry for its shortcuts, and a held modifier asks once", () => {
  const registry = createActionRegistry();
  let asked = 0;
  const runs: string[] = [];
  registry.register({ id: "hide", label: "Hide", group: "G", keys: () => { asked++; return ["mod+alt+h"]; }, run: () => { runs.push("hide"); } });
  registry.register({ id: "help", label: "Help", group: "G", keys: ["F1"], run: () => { runs.push("help"); } });
  const target = new EventTarget();
  bindShortcuts(target, registry);
  asked = 0;
  for (const key of ["h", "H", " ", "Enter", "Backspace", "ArrowDown"]) target.dispatchEvent(keydown({ key, shiftKey: key === "H" }));
  assert.equal(asked, 0);
  assert.deepEqual(runs, []);
  target.dispatchEvent(keydown({ key: "h", ctrlKey: true, altKey: true }));
  assert.equal(asked, 1);
  target.dispatchEvent(keydown({ key: "F1" }));
  assert.equal(asked, 2);
  target.dispatchEvent(keydown({ key: "x", altKey: true }));
  assert.equal(asked, 3);
  assert.deepEqual(runs, ["hide", "help"]);
});

test("a claimed key is kept from the browser even when its action is refused", () => {
  const registry = createActionRegistry();
  registry.register({ id: "save", label: "Save", group: "G", keys: ["mod+s"], claimKeys: true, availability: () => ({ enabled: false, reason: "Still loading…" }), run: () => {} });
  const target = new EventTarget();
  bindShortcuts(target, registry);
  const event = keydown({ key: "s", ctrlKey: true });
  target.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
});
