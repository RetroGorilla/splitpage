import test from "node:test";
import assert from "node:assert/strict";
import { dismissesTagGhost, plainTagKeydown, typedTagListKeydown } from "../../../src/features/common/tag-completion-keys.ts";

function setup(key: string, empty = true, cancelled = true, suggested = false) {
  const calls: string[] = [];
  const event = { key, preventDefault: () => { calls.push("prevent"); }, stopPropagation: () => { calls.push("stop"); } } as KeyboardEvent;
  const tag = {
    close: () => calls.push("close"), cancel: () => calls.push("cancel"),
    emptyAtCaret: () => { calls.push("empty"); return empty; },
    cancelOnBackspace: () => { calls.push("backspace"); return cancelled; },
    dismissSuggestion: () => { if (suggested) calls.push("dismiss"); return suggested; }
  };
  return { calls, event, tag };
}

test("Escape on an open tag with a suggestion hides only the suggestion; the next Escape cancels", () => {
  const first = setup("Escape", true, true, true);
  assert.equal(plainTagKeydown(first.event, first.tag, () => first.calls.push("hide")), true);
  assert.deepEqual(first.calls, ["prevent", "stop", "dismiss"]);
  const second = setup("Escape", true, true, false);
  assert.equal(plainTagKeydown(second.event, second.tag, () => second.calls.push("hide")), true);
  assert.deepEqual(second.calls, ["prevent", "stop", "hide", "cancel"]);
});

test("open tags consume Tab before completion and preserve Escape effect ordering", () => {
  for (const visual of [false, true]) {
    const { calls, event, tag } = setup("Escape");
    assert.equal(plainTagKeydown(event, tag, () => { if (!visual) calls.push("hide"); }), true);
    assert.deepEqual(calls, visual ? ["prevent", "stop", "cancel"] : ["prevent", "stop", "hide", "cancel"]);
  }
  const { calls, event, tag } = setup("Tab");
  assert.equal(plainTagKeydown(event, tag, () => calls.push("hide")), true);
  assert.deepEqual(calls, ["prevent", "close"]);
});

test("Backspace checks empty caret before cancellation and consumes only a successful cancellation", () => {
  for (const [empty, cancelled, expected] of [[false, true, false], [true, false, false], [true, true, true]]) {
    const { calls, event, tag } = setup("Backspace", empty, cancelled);
    assert.equal(plainTagKeydown(event, tag, () => calls.push("hide")), expected);
    assert.deepEqual(calls, !empty ? ["empty"] : cancelled ? ["empty", "backspace", "prevent"] : ["empty", "backspace"]);
  }
  const { calls, event, tag } = setup("Enter");
  assert.equal(plainTagKeydown(event, tag, () => calls.push("hide")), false);
  assert.deepEqual(calls, []);
});

function listKeys(calls: string[], accepted: boolean, onItem = true) {
  return {
    move: (step: number) => { calls.push("move " + step); },
    accept: () => { calls.push("accept"); return accepted; },
    dismiss: () => { calls.push("dismiss"); },
    highlightsItem: () => onItem,
    close: () => { calls.push("close"); }
  };
}

test("the typed list's Tab and Enter accept only for the owning cell and prevent default only after acceptance", () => {
  for (const key of ["Tab", "Enter"]) for (const owns of [false, true]) for (const accepted of [false, true]) {
    const { calls, event } = setup(key);
    assert.equal(typedTagListKeydown(event, owns, listKeys(calls, accepted)), owns && accepted);
    assert.deepEqual(calls, !owns ? [] : accepted ? ["accept", "prevent"] : ["accept"]);
  }
});

test("Tab on the New row closes the list and leaves Tab to the editor, while Enter there still accepts", () => {
  const tab = setup("Tab");
  assert.equal(typedTagListKeydown(tab.event, true, listKeys(tab.calls, true, false)), false);
  assert.deepEqual(tab.calls, ["close"]);
  const enter = setup("Enter");
  assert.equal(typedTagListKeydown(enter.event, true, listKeys(enter.calls, true, false)), true);
  assert.deepEqual(enter.calls, ["accept", "prevent"]);
});

test("the typed list's arrows move the highlight, Escape dismisses, and other keys pass through", () => {
  const cases: [string, string[], boolean][] = [
    ["ArrowDown", ["prevent", "move 1"], true], ["ArrowUp", ["prevent", "move -1"], true],
    ["Escape", ["prevent", "stop", "dismiss"], true], ["ArrowLeft", [], false], ["a", [], false], ["Backspace", [], false]
  ];
  for (const [key, expected, handled] of cases) {
    const { calls, event } = setup(key);
    assert.equal(typedTagListKeydown(event, true, listKeys(calls, true)), handled, key);
    assert.deepEqual(calls, expected, key);
  }
});

test("the typed list leaves modified keys and composition to the editor", () => {
  for (const mods of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }]) {
    for (const key of ["Tab", "Enter", "ArrowDown"]) {
      const { calls, event } = setup(key);
      Object.assign(event, mods);
      assert.equal(typedTagListKeydown(event, true, listKeys(calls, true)), false, key + " " + JSON.stringify(mods));
      assert.deepEqual(calls, []);
    }
  }
});

test("ghost dismissal keys leave typing, Tab and Backspace alone", () => {
  for (const key of ["Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]) assert.equal(dismissesTagGhost(key), true);
  for (const key of ["Tab", "Backspace", "Enter", "a", "Delete"]) assert.equal(dismissesTagGhost(key), false);
});
