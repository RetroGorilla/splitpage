import test from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { openTagField } from "../../../src/features/tags/tag-field.ts";
import type { TagFieldItem, TagFieldRequest } from "../../../src/features/tags/tag-field.ts";
import { startPlainTags } from "../../../src/features/tags/plain-tags.ts";
import type { PlainTagPorts } from "../../../src/features/tags/ports.ts";
import type { CellEdit, CellEditResult } from "../../../src/application/editing/cell-editing.ts";
import { TAG_CATEGORIES } from "../../../src/core/production/looks.ts";
import { projection } from "../../../src/core/text/runs.ts";
import { createRichText } from "../../../src/adapters/richtext/richtext.ts";
import { fakeDocument, fakeNotices, fakeSharedCommands, fakeSidePanels, fakeTagFieldPorts, fakeTagSelectionLabels, fakeTextServices } from "../fakes.ts";

const win = jsdomWindow() as unknown as Window & typeof globalThis;
const realm = globalThis as unknown as Record<string, unknown>;
realm.window = win;
realm.document = win.document;
realm.CSS = win.CSS;
win.Range.prototype.getBoundingClientRect = () => ({ left: 40, top: 100, right: 90, bottom: 120, width: 50, height: 20, x: 40, y: 100, toJSON: () => ({}) });

const options = { timeout: 10_000 };

function request(words: string, extra: Partial<TagFieldRequest> = {}): TagFieldRequest {
  return { words, others: 0, inside: null, keepWords: null, anchor: () => null, ...extra };
}

function press(target: Element, key: string, shiftKey = false): KeyboardEvent {
  const event = new win.KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.setSelectionRange(value.length, value.length);
  input.dispatchEvent(new win.Event("input", { bubbles: true }));
}

function view(items: readonly TagFieldItem[], req: TagFieldRequest) {
  win.document.body.innerHTML = "";
  const fake = fakeTagFieldPorts(items);
  const handle = openTagField(win.document, fake.ports, req);
  assert.ok(handle);
  const input = handle.element.querySelector(".tag-field-input") as HTMLInputElement;
  const rows = () => Array.from(handle.element.querySelectorAll<HTMLElement>(".tag-field-row"));
  const on = () => rows().findIndex(row => row.classList.contains("is-on"));
  const ghost = () => (handle.element.querySelector(".tag-field-ghost") as HTMLElement).textContent ?? "";
  const outcome = () => (handle.element.querySelector(".tag-field-outcome") as HTMLElement).textContent ?? "";
  return { ...fake, handle, input, rows, on, ghost, outcome };
}

const MUGS: readonly TagFieldItem[] = [
  { cat: "prop", name: "blue mug", mentions: 3 },
  { cat: "prop", name: "mug", mentions: 1 }
];

test("the field opens with the words prefilled and selected", options, () => {
  const v = view(MUGS, request("mugs"));
  assert.equal(v.input.value, "mugs");
  assert.equal(v.input.selectionStart, 0);
  assert.equal(v.input.selectionEnd, 4);
  assert.equal(win.document.activeElement, v.input);
  assert.match(v.handle.element.querySelector(".tag-field-title")?.textContent ?? "", /Tag “mugs” as/);
});

test("the field says when it opened above the words, so the toolbar can step aside", options, () => {
  const box = (top: number) => () => ({ left: 40, top, right: 90, bottom: top + 20, width: 50, height: 20, x: 40, y: top, toJSON: () => ({}) }) as DOMRect;
  Object.defineProperty(win, "innerHeight", { configurable: true, value: 600 });
  assert.equal(view(MUGS, request("mugs", { anchor: box(100) })).handle.element.hasAttribute("data-above"), false);
  assert.equal(view(MUGS, request("mugs", { anchor: box(590) })).handle.element.hasAttribute("data-above"), true);
});

test("arrows wrap around the rows", options, () => {
  const v = view(MUGS, request("mugs"));
  type(v.input, "mug");
  const count = v.rows().length;
  assert.equal(count, 3);
  assert.equal(v.on(), 0);
  press(v.input, "ArrowUp");
  assert.equal(v.on(), count - 1);
  assert.ok(v.rows()[count - 1]?.classList.contains("tag-field-new"));
  press(v.input, "ArrowDown");
  assert.equal(v.on(), 0);
  for (let i = 0; i < count; i++) press(v.input, "ArrowDown");
  assert.equal(v.on(), 0);
});

test("Tab completes the grey completion and Enter tags with that name", options, () => {
  const v = view([{ cat: "cast", name: "Maya Lopez", mentions: 2 }], request("She"));
  type(v.input, "may");
  assert.equal(v.ghost(), "maya Lopez");
  const tab = press(v.input, "Tab");
  assert.equal(tab.defaultPrevented, true);
  assert.equal(v.input.value, "Maya Lopez");
  assert.equal(v.ghost(), "");
  press(v.input, "Enter");
  assert.deepEqual(v.applied, [{ pick: { cat: "cast", name: "Maya Lopez" }, all: false }]);
  assert.deepEqual(v.closed, [false]);
});

test("Tab on the new row steps the category and the pick uses it", options, () => {
  const v = view([], request("coffee grinder"));
  const picked = () => v.handle.element.querySelector(".tag-field-chip.is-picked")?.getAttribute("data-tag-cat");
  assert.equal(v.on(), 0);
  assert.equal(picked(), "prop");
  const at = TAG_CATEGORIES.findIndex(c => c.id === "prop");
  const next = TAG_CATEGORIES[(at + 1) % TAG_CATEGORIES.length]?.id;
  press(v.input, "Tab");
  assert.equal(picked(), next);
  press(v.input, "Tab", true);
  assert.equal(picked(), "prop");
  press(v.input, "Tab");
  press(v.input, "Enter");
  assert.deepEqual(v.applied, [{ pick: { cat: next, name: "coffee grinder" }, all: false }]);
  assert.equal(v.ports.memory.lastCat, next);
});

test("the new row starts on the category used last", options, () => {
  win.document.body.innerHTML = "";
  const fake = fakeTagFieldPorts([]);
  fake.ports.memory.lastCat = "gear";
  const handle = openTagField(win.document, fake.ports, request("light stand"));
  assert.equal(handle?.element.querySelector(".tag-field-chip.is-picked")?.getAttribute("data-tag-cat"), "gear");
});

test("Backspace removes only the grey completion", options, () => {
  const v = view([{ cat: "cast", name: "Maya Lopez", mentions: 2 }], request("She"));
  type(v.input, "may");
  assert.equal(v.ghost(), "maya Lopez");
  const back = press(v.input, "Backspace");
  assert.equal(back.defaultPrevented, true);
  assert.equal(v.input.value, "may");
  assert.equal(v.ghost(), "");
  assert.ok(v.rows()[v.on()]?.classList.contains("tag-field-new"));
  const again = press(v.input, "Backspace");
  assert.equal(again.defaultPrevented, false);
});

test("Enter without typing never picks a different name", options, () => {
  const v = view(MUGS, request("mugs"));
  assert.equal(v.ghost(), "");
  press(v.input, "Enter");
  assert.deepEqual(v.applied, [{ pick: { cat: "prop", name: "mugs" }, all: false }]);
});

test("Enter without typing joins the item that has the same name", options, () => {
  const v = view([{ cat: "gear", name: "Tripod", mentions: 2 }, { cat: "gear", name: "tripod head", mentions: 4 }], request("tripod"));
  assert.match(v.outcome(), /Only the letter case differs/);
  press(v.input, "Enter");
  assert.deepEqual(v.applied, [{ pick: { cat: "gear", name: "Tripod" }, all: false }]);
});

test("Enter on an empty field does nothing", options, () => {
  const v = view(MUGS, request("mugs"));
  type(v.input, "");
  press(v.input, "Enter");
  type(v.input, "   ");
  press(v.input, "Enter");
  assert.deepEqual(v.applied, []);
  assert.deepEqual(v.closed, []);
  assert.equal(v.handle.element.isConnected, true);
});

test("Esc and a click outside close the field without a pick", options, () => {
  const esc = view(MUGS, request("mugs"));
  press(esc.input, "Escape");
  assert.deepEqual(esc.closed, [true]);
  assert.deepEqual(esc.applied, []);
  assert.equal(esc.handle.element.isConnected, false);
  const click = view(MUGS, request("mugs"));
  click.handle.element.querySelector(".tag-field-list")?.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  assert.deepEqual(click.closed, []);
  win.document.body.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  assert.deepEqual(click.closed, [true]);
  assert.deepEqual(click.applied, []);
});

test("the rewrite is shown before Enter", options, () => {
  const v = view(MUGS, request("mugs"));
  type(v.input, "blue");
  assert.match(v.rows()[0]?.textContent ?? "", /mugs→blue mug/);
  assert.match(v.outcome(), /The script will read blue mug\./);
  const sfx = view([{ cat: "sound", name: "rain on umbrella", mentions: 1 }], request("Rain"));
  type(sfx.input, "rain");
  assert.match(sfx.rows()[0]?.textContent ?? "", /words stay/);
  assert.doesNotMatch(sfx.rows()[0]?.textContent ?? "", /→/);
});

test("Shift+Enter tags every mention when the words occur again", options, () => {
  const v = view(MUGS, request("mugs", { others: 2 }));
  const all = v.handle.element.querySelector(".tag-field-all") as HTMLElement;
  assert.equal(all.hidden, false);
  assert.match(all.textContent ?? "", /Also tag the other 2 mentions of “mugs”/);
  press(v.input, "Enter", true);
  assert.deepEqual(v.applied, [{ pick: { cat: "prop", name: "mugs" }, all: true }]);
  const alone = view(MUGS, request("mugs"));
  assert.equal((alone.handle.element.querySelector(".tag-field-all") as HTMLElement).hidden, true);
  press(alone.input, "Enter", true);
  assert.deepEqual(alone.applied, [{ pick: { cat: "prop", name: "mugs" }, all: false }]);
});

test("a rewrite inside an outer ruled tag is greyed out and never applied", options, () => {
  const v = view(MUGS, request("mugs", {
    inside: { cat: "location", name: "Maya's kitchen" }, keepWords: "would change the Location around it"
  }));
  assert.equal(v.handle.element.querySelector(".tag-field-inside")?.textContent, "inside Location · Maya's kitchen");
  type(v.input, "blue");
  const blocked = v.rows()[0] as HTMLElement;
  assert.ok(blocked.classList.contains("is-blocked"));
  assert.equal(blocked.getAttribute("aria-disabled"), "true");
  assert.match(blocked.textContent ?? "", /would change the Location around it/);
  assert.notEqual(v.on(), 0);
  press(v.input, "ArrowUp");
  assert.equal(v.on(), 0);
  assert.equal(v.outcome(), "This would change the Location around it.");
  press(v.input, "Enter");
  blocked.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  assert.deepEqual(v.applied, []);
  type(v.input, "mugs");
  press(v.input, "Enter");
  assert.deepEqual(v.applied, [{ pick: { cat: "prop", name: "mugs" }, all: false }]);
});

const rich = createRichText({ DOMParser: win.DOMParser, images: { known: () => null, fromDataUrl: () => null }, ids: { id: () => "unused", docId: () => "unused" } });

function controller(html: string, others = 0, field = "visualText", shared = false, openShared: (cell: HTMLElement) => boolean = () => false) {
  win.document.body.innerHTML = '<div id="rows"><div class="field-wrap"><div class="cell-editable" data-field="' + field + '" data-id="r1" tabindex="0">' +
    html + '</div><div class="mini-toolbar"><button class="tb-tag"></button></div></div></div><p id="away">away</p>';
  const cell = win.document.querySelector(".cell-editable") as HTMLElement;
  const changes: CellEditResult[] = [];
  let breaks = 0;
  const notices = fakeNotices();
  const labels = fakeTagSelectionLabels(others);
  const text = fakeTextServices(win.document).text;
  const entries = [{ cat: { id: "prop" }, name: "blue mug", mentions: [1, 2, 3] }];
  const ports: PlainTagPorts = {
    panels: fakeSidePanels().sidePanels,
    document: fakeDocument(null).document,
    undo: { breakCoalescing: () => { breaks++; } },
    cells: {
      edit: (target: Element, change: CellEdit) => {
        assert.equal(target, cell);
        const res = change(rich.decode(rich.storedHtmlFromDom(cell.innerHTML)), null);
        if (!res) return null;
        changes.push(res);
        return target;
      },
      open: () => ({ rowId: "r1", field: "visualText", html: "", sel: null })
    },
    text: { ...text, fromHtml: rich.decode, storedHtmlFromDom: rich.storedHtmlFromDom },
    production: () => ({ entries: () => entries }) as unknown as ReturnType<PlainTagPorts["production"]>,
    sharedCommands: fakeSharedCommands(),
    shared: () => shared,
    openShared,
    labels: labels.labels,
    occurrence: {
      rename: () => false, keepShared: () => null, commit: () => ({ kind: "noop" }),
      session: { epoch: () => 0, subscribe: () => () => {} },
      repaint: () => {}, notices: notices.notices
    }
  };
  const control = startPlainTags(ports);
  return { cell, control, changes, breaks: () => breaks, labels: labels.calls, shown: notices.shown };
}

function select(node: Node, from: number, to: number): void {
  const range = win.document.createRange();
  range.setStart(node, from);
  range.setEnd(node, to);
  const sel = win.getSelection() as Selection;
  sel.removeAllRanges();
  sel.addRange(range);
}

function fieldInput(): HTMLInputElement {
  const input = win.document.querySelector(".tag-field-input");
  assert.ok(input, "the tag field is open");
  return input as HTMLInputElement;
}

test("Esc and an outside click leave the cell unchanged and give the selection back", options, () => {
  for (const close of ["escape", "outside"] as const) {
    const h = controller("We see the mugs on the shelf");
    try {
      const before = h.cell.innerHTML;
      h.cell.focus();
      select(h.cell.firstChild as Node, 11, 15);
      assert.equal(h.control.openField(h.cell), null);
      assert.equal(h.cell.closest(".field-wrap")?.classList.contains("is-tagging"), true);
      type(fieldInput(), "blue");
      if (close === "escape") press(fieldInput(), "Escape");
      else (win.document.getElementById("away") as HTMLElement).dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      assert.equal(win.document.querySelector(".tag-field"), null);
      assert.equal(h.cell.innerHTML, before);
      assert.equal(h.changes.length, 0);
      assert.equal(win.getSelection()?.toString(), "mugs");
      assert.equal(h.cell.closest(".field-wrap")?.classList.contains("is-tagging"), false);
    } finally {
      h.control.dispose();
    }
  }
});

test("one pick is one cell edit between two undo breaks", options, () => {
  const h = controller("We see the mugs on the shelf");
  try {
    h.cell.focus();
    select(h.cell.firstChild as Node, 11, 15);
    assert.equal(h.control.openField(h.cell), null);
    type(fieldInput(), "blue");
    const breaks = h.breaks();
    press(fieldInput(), "Enter");
    assert.equal(h.changes.length, 1);
    assert.equal(h.breaks() - breaks, 2);
    const change = h.changes[0] as CellEditResult;
    assert.equal(projection(change.cell), "We see the blue mug on the shelf");
    assert.deepEqual(change.records?.tags, [{ cat: "prop", name: "blue mug" }]);
    assert.equal(win.document.querySelector(".tag-field"), null);
    assert.ok(h.shown.some(notice => notice.message === "Labelled as blue mug"));
  } finally {
    h.control.dispose();
  }
});

test("Shift+Enter hands every mention to the document labels", options, () => {
  const h = controller("We see the mugs on the shelf", 3);
  try {
    h.cell.focus();
    select(h.cell.firstChild as Node, 11, 15);
    assert.equal(h.control.openField(h.cell), null);
    press(fieldInput(), "Enter", true);
    assert.equal(h.changes.length, 0);
    assert.deepEqual(h.labels.map(call => [call.kind, call.words, call.cat, call.name]), [["everywhere", "mugs", "prop", "mugs"]]);
  } finally {
    h.control.dispose();
  }
});

test("inside an opened Location the rewrite is greyed out and the script stays", options, () => {
  const h = controller('In <span class="tag-anchor" data-tag-cat="location" data-tag-name="kitchen with mugs" data-tag-editing="true" contenteditable="true">kitchen with mugs</span> now');
  try {
    const tag = h.cell.querySelector(".tag-anchor") as HTMLElement;
    const before = h.cell.innerHTML;
    h.cell.focus();
    select(tag.firstChild as Node, 13, 17);
    assert.equal(h.control.openField(h.cell), null);
    assert.equal(win.document.querySelector(".tag-field-inside")?.textContent, "inside Location · kitchen with mugs");
    type(fieldInput(), "blue");
    const row = win.document.querySelector(".tag-field-row") as HTMLElement;
    assert.ok(row.classList.contains("is-blocked"));
    press(fieldInput(), "ArrowUp");
    assert.equal(win.document.querySelector(".tag-field-row.is-on")?.getAttribute("data-index"), "0");
    press(fieldInput(), "Enter");
    assert.equal(h.changes.length, 0);
    assert.equal(h.cell.innerHTML, before);
    assert.ok(win.document.querySelector(".tag-field"));
  } finally {
    h.control.dispose();
  }
});

test("Audio words around a whole tag are wrapped in the cell, keeping the tag inside", options, () => {
  const h = controller('rain on the <span class="tag-anchor" data-tag-cat="prop" data-tag-name="umbrella" contenteditable="false">umbrella</span> roof', 0, "audioText");
  try {
    const range = win.document.createRange();
    range.selectNodeContents(h.cell);
    h.cell.focus();
    const selected = win.getSelection() as Selection;
    selected.removeAllRanges();
    selected.addRange(range);
    assert.equal(h.control.openField(h.cell), null);
    assert.equal(fieldInput().value, "rain on the umbrella roof");
    press(fieldInput(), "ArrowUp");
    (win.document.querySelector('.tag-field-chip[data-tag-cat="sound"]') as HTMLElement).click();
    assert.equal(h.changes.length, 1);
    assert.equal(h.labels.length, 0);
    const change = h.changes[0] as CellEditResult;
    assert.equal(projection(change.cell), "rain on the umbrella roof");
    assert.deepEqual(change.records?.tags, [{ cat: "sound", name: "rain on the umbrella roof" }]);
  } finally {
    h.control.dispose();
  }
});

for (const selection of ["partial-end", "partial-start", "enclosing", "inside", "before", "after"] as const) {
  test("the field checks the selected range for an existing tag: " + selection, options, () => {
    const h = controller('rain on the <span class="tag-anchor" data-tag-cat="prop" data-tag-name="umbrella" contenteditable="false">umbrella</span> roof');
    try {
      const cell = h.cell;
      const tag = cell.querySelector(".tag-anchor") as HTMLElement;
      const range = win.document.createRange();
      if (selection === "partial-end") { range.setStart(cell.firstChild as Node, 0); range.setEnd(tag.firstChild as Node, 4); }
      if (selection === "partial-start") { range.setStart(tag.firstChild as Node, 3); range.setEnd(cell.lastChild as Node, 5); }
      if (selection === "enclosing") range.selectNodeContents(cell);
      if (selection === "inside") range.selectNodeContents(tag);
      if (selection === "before") { range.setStart(cell.firstChild as Node, 0); range.setEnd(cell.firstChild as Node, 11); }
      if (selection === "after") { range.setStart(cell.lastChild as Node, 0); range.setEnd(cell.lastChild as Node, 5); }
      cell.focus();
      const selected = win.getSelection() as Selection;
      selected.removeAllRanges();
      selected.addRange(range);
      const before = cell.innerHTML;
      const refused = selection !== "before" && selection !== "after" && selection !== "enclosing";
      assert.equal(h.control.openField(cell), refused ? "tag-selection" : null);
      assert.equal(!!win.document.querySelector(".tag-field"), !refused);
      if (selection === "enclosing") {
        type(fieldInput(), "rainy roof");
        assert.match(win.document.querySelector(".tag-field-outcome")?.textContent ?? "", /would change the Prop inside it/);
      }
      assert.equal(cell.innerHTML, before);
      assert.equal(h.changes.length, 0);
    } finally {
      h.control.dispose();
    }
  });
}

function caretAt(node: Node, offset: number): void {
  select(node, offset, offset);
}

function taggedWords(change: CellEditResult): string {
  return change.cell.filter(run => run.marks.tag).map(run => run.text).join("");
}

test("Tag with a caret in a word selects the word and opens the field, in both columns", options, () => {
  for (const field of ["visualText", "audioText"]) {
    const h = controller("We see the mugs on the shelf", 0, field);
    try {
      h.cell.focus();
      caretAt(h.cell.firstChild as Node, 13);
      assert.equal(h.control.openAtCaret(h.cell, {}), null);
      assert.equal(fieldInput().value, "mugs");
      assert.equal(win.document.querySelector(".tag-field-title")?.textContent, "Tag “mugs” as");
      assert.equal(win.document.querySelector('.tag-toolbar-picker[aria-hidden="false"]'), null);
    } finally {
      h.control.dispose();
    }
  }
});

test("Ctrl+Shift+L's caret path picks the word the same way", options, () => {
  const h = controller("Maya's kitchen is warm");
  try {
    h.cell.focus();
    caretAt(h.cell.firstChild as Node, 4);
    assert.equal(h.control.openWordAtCaret(h.cell), null);
    assert.equal(fieldInput().value, "Maya");
  } finally {
    h.control.dispose();
  }
});

test("Esc and an outside click after picking the word put the caret back and change nothing", options, () => {
  for (const close of ["escape", "outside"] as const) {
    const h = controller("We see the <b>mugs</b> on the shelf");
    try {
      const before = h.cell.innerHTML;
      const bold = (h.cell.querySelector("b") as HTMLElement).firstChild as Node;
      h.cell.focus();
      caretAt(bold, 2);
      assert.equal(h.control.openAtCaret(h.cell, {}), null);
      assert.equal(fieldInput().value, "mugs");
      type(fieldInput(), "blue");
      if (close === "escape") press(fieldInput(), "Escape");
      else (win.document.getElementById("away") as HTMLElement).dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      assert.equal(win.document.querySelector(".tag-field"), null);
      assert.equal(h.cell.innerHTML, before);
      assert.equal(h.changes.length, 0);
      if (close === "escape") {
        const sel = win.getSelection() as Selection;
        assert.equal(sel.isCollapsed, true);
        assert.equal(sel.anchorNode, bold);
        assert.equal(sel.anchorOffset, 2);
      }
    } finally {
      h.control.dispose();
    }
  }
});

test("the picked word is tagged in one cell edit between two undo breaks", options, () => {
  const h = controller("We see the mugs on the shelf");
  try {
    h.cell.focus();
    caretAt(h.cell.firstChild as Node, 15);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    type(fieldInput(), "blue");
    const breaks = h.breaks();
    press(fieldInput(), "Enter");
    assert.equal(h.changes.length, 1);
    assert.equal(h.breaks() - breaks, 2);
    const change = h.changes[0] as CellEditResult;
    assert.equal(projection(change.cell), "We see the blue mug on the shelf");
    assert.equal(taggedWords(change), "blue mug");
  } finally {
    h.control.dispose();
  }
});

test("a caret not in a word keeps the category strip in Visual and asks for a word in Audio", options, () => {
  const visual = controller("Before  after");
  try {
    visual.cell.focus();
    caretAt(visual.cell.firstChild as Node, 7);
    assert.equal(visual.control.openAtCaret(visual.cell, {}), null);
    assert.equal(win.document.querySelector(".tag-field"), null);
    assert.ok(win.document.querySelector('.tag-toolbar-picker[aria-hidden="false"]'));
  } finally {
    visual.control.dispose();
  }
  const audio = controller("Before  after", 0, "audioText");
  try {
    const before = audio.cell.innerHTML;
    audio.cell.focus();
    caretAt(audio.cell.firstChild as Node, 7);
    assert.equal(audio.control.openAtCaret(audio.cell, {}), "word");
    assert.equal(win.document.querySelector(".tag-field"), null);
    assert.equal(win.document.querySelector('.tag-toolbar-picker[aria-hidden="false"]'), null);
    assert.equal(audio.cell.innerHTML, before);
  } finally {
    audio.control.dispose();
  }
});

test("the keyboard's caret path never opens the category strip", options, () => {
  const h = controller("Before  after");
  try {
    h.cell.focus();
    caretAt(h.cell.firstChild as Node, 7);
    assert.equal(h.control.openWordAtCaret(h.cell), "word");
    assert.equal(win.document.querySelector('.tag-toolbar-picker[aria-hidden="false"]'), null);
  } finally {
    h.control.dispose();
  }
});

test("a caret in a finished tag says the word is already tagged", options, () => {
  const h = controller('We see the <span class="tag-anchor" data-tag-cat="prop" data-tag-name="mugs" contenteditable="false">mugs</span> here');
  try {
    const before = h.cell.innerHTML;
    const tag = h.cell.querySelector(".tag-anchor") as HTMLElement;
    h.cell.focus();
    caretAt(tag.firstChild as Node, 2);
    assert.equal(h.control.openAtCaret(h.cell, {}), "tagged-word");
    caretAt(h.cell.lastChild as Node, 0);
    assert.equal(h.control.openAtCaret(h.cell, {}), "tagged-word");
    assert.equal(win.document.querySelector(".tag-field"), null);
    assert.equal(h.cell.innerHTML, before);
  } finally {
    h.control.dispose();
  }
});

test("a caret where an untagged word runs into a tag or a link picks the untagged word", options, () => {
  const h = controller('We see blue<span class="tag-anchor" data-tag-cat="prop" data-tag-name="mugs" contenteditable="false">mugs</span> and big<a href="https://e.x/">site</a> here');
  try {
    const before = h.cell.innerHTML;
    const tag = h.cell.querySelector(".tag-anchor") as HTMLElement;
    const link = h.cell.querySelector("a") as HTMLElement;
    const cases: Array<[Node, number, string]> = [
      [h.cell.firstChild as Node, 11, "blue"],
      [tag.firstChild as Node, 0, "blue"],
      [link.previousSibling as Node, 8, "big"],
      [link.firstChild as Node, 0, "big"],
    ];
    for (const [node, offset, words] of cases) {
      h.cell.focus();
      caretAt(node, offset);
      assert.equal(h.control.openAtCaret(h.cell, {}), null);
      assert.equal(fieldInput().value, words);
      press(fieldInput(), "Escape");
      assert.equal(h.cell.innerHTML, before);
    }
    h.cell.focus();
    caretAt(link.firstChild as Node, 2);
    assert.equal(h.control.openAtCaret(h.cell, {}), "link");
    assert.equal(win.document.querySelector(".tag-field"), null);
  } finally {
    h.control.dispose();
  }
});

test("inside an opened tag the caret's word opens the field there", options, () => {
  const h = controller('In <span class="tag-anchor" data-tag-cat="location" data-tag-name="kitchen with mugs" data-tag-editing="true" contenteditable="true">kitchen with mugs</span> now');
  try {
    const tag = h.cell.querySelector(".tag-anchor") as HTMLElement;
    h.cell.focus();
    caretAt(tag.firstChild as Node, 14);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    assert.equal(fieldInput().value, "mugs");
    assert.equal(win.document.querySelector(".tag-field-inside")?.textContent, "inside Location · kitchen with mugs");
  } finally {
    h.control.dispose();
  }
});

test("a shared script keeps today's caret behaviour", options, () => {
  const h = controller("We see the mugs on the shelf", 0, "visualText", true);
  try {
    h.cell.focus();
    caretAt(h.cell.firstChild as Node, 13);
    assert.equal(h.control.openWordAtCaret(h.cell), "elsewhere");
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    assert.equal(win.document.querySelector(".tag-field"), null);
    assert.ok(win.document.querySelector('.tag-toolbar-picker[aria-hidden="false"]'));
  } finally {
    h.control.dispose();
  }
});

test("in a shared script the Tag shortcut hands the cell to the shared field and writes nothing itself", options, () => {
  const asked: HTMLElement[] = [];
  const h = controller("We see the mugs on the shelf", 0, "visualText", true, cell => { asked.push(cell); return true; });
  try {
    const before = h.cell.innerHTML;
    h.cell.focus();
    caretAt(h.cell.firstChild as Node, 13);
    assert.equal(h.control.openWordAtCaret(h.cell), null);
    select(h.cell.firstChild as Node, 11, 15);
    assert.equal(h.control.openField(h.cell), null);
    assert.deepEqual(asked, [h.cell, h.cell]);
    assert.equal(win.document.querySelector(".tag-field"), null);
    assert.equal(win.document.querySelector('.tag-toolbar-picker[aria-hidden="false"]'), null);
    assert.equal(h.cell.innerHTML, before);
    assert.equal(h.changes.length, 0);
    assert.deepEqual(h.shown, []);
  } finally {
    h.control.dispose();
  }
});

test("refresh lists an item added while the field is open and keeps the highlighted row", options, () => {
  win.document.body.innerHTML = "";
  const items: TagFieldItem[] = [{ cat: "prop", name: "mug", mentions: 1 }, { cat: "prop", name: "mug rack", mentions: 0 }];
  const fake = fakeTagFieldPorts(items);
  const handle = openTagField(win.document, { ...fake.ports, items: () => items }, request("mug"));
  assert.ok(handle);
  const input = handle.element.querySelector(".tag-field-input") as HTMLInputElement;
  const names = () => Array.from(handle.element.querySelectorAll(".tag-field-row .tag-sample")).map(row => row.textContent);
  const on = () => handle.element.querySelector(".tag-field-row.is-on .tag-sample")?.textContent;
  press(input, "ArrowDown");
  assert.equal(on(), "mug rack");
  items.unshift({ cat: "prop", name: "mug tree", mentions: 2 });
  handle.refresh();
  assert.ok(names().includes("mug tree"));
  assert.equal(on(), "mug rack");
  press(input, "Enter");
  assert.deepEqual(fake.applied, [{ pick: { cat: "prop", name: "mug rack" }, all: false }]);
});

for (const [label, from, to] of [["a picked word", 11, 11], ["a selection", 11, 17]] as const) {
  test("a name that already reads after " + label + " covers that run and writes nothing twice", options, () => {
    const h = controller("We see the coffee grinder hum");
    try {
      h.cell.focus();
      select(h.cell.firstChild as Node, from, to);
      assert.equal(from === to ? h.control.openAtCaret(h.cell, {}) : h.control.openField(h.cell), null);
      assert.equal(fieldInput().value, "coffee");
      type(fieldInput(), "coffee grinder");
      assert.match(win.document.querySelector(".tag-field-outcome")?.textContent ?? "", /and tags the words\.$/);
      press(fieldInput(), "Enter");
      assert.equal(h.changes.length, 1);
      const change = h.changes[0] as CellEditResult;
      assert.equal(projection(change.cell), "We see the coffee grinder hum");
      assert.equal(taggedWords(change), "coffee grinder");
      assert.deepEqual(change.records?.tags, [{ cat: "prop", name: "coffee grinder" }]);
    } finally {
      h.control.dispose();
    }
  });
}

test("a run reaches backwards and keeps the script's letter case", options, () => {
  const h = controller("We see the Coffee grinder hum");
  try {
    h.cell.focus();
    caretAt(h.cell.firstChild as Node, 20);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    assert.equal(fieldInput().value, "grinder");
    type(fieldInput(), "coffee grinder");
    press(fieldInput(), "Enter");
    const change = h.changes[0] as CellEditResult;
    assert.equal(projection(change.cell), "We see the Coffee grinder hum");
    assert.equal(taggedWords(change), "Coffee grinder");
  } finally {
    h.control.dispose();
  }
});

test("a run stops at a tag edge, so the picked name is written as usual", options, () => {
  const h = controller('the coffee <span class="tag-anchor" data-tag-cat="prop" data-tag-name="grinder" contenteditable="false">grinder</span>');
  try {
    h.cell.focus();
    caretAt(h.cell.firstChild as Node, 6);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    type(fieldInput(), "coffee grinder");
    assert.match(win.document.querySelector(".tag-field-outcome")?.textContent ?? "", /the script will read coffee grinder\.$/);
    press(fieldInput(), "Enter");
    const change = h.changes[0] as CellEditResult;
    assert.equal(projection(change.cell), "the coffee grinder grinder");
  } finally {
    h.control.dispose();
  }
});
