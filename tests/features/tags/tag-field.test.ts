import test from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { openTagField } from "../../../src/features/tags/tag-field.ts";
import type { TagFieldItem, TagFieldRequest } from "../../../src/features/tags/tag-field.ts";
import { startPlainTags, TAG_REFUSAL_NOTICE } from "../../../src/features/tags/plain-tags.ts";
import type { PlainTagPorts, SharedTagChange, SharedTagChangeResult } from "../../../src/features/tags/ports.ts";
import type { CellEdit, CellEditResult } from "../../../src/application/editing/cell-editing.ts";
import { TAG_CATEGORIES } from "../../../src/core/production/looks.ts";
import { isRuledTagCategory } from "../../../src/core/document/tags.ts";
import { tagPickOutcome } from "../../../src/core/production/tag-field.ts";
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
  return { words, others: 0, anchor: () => null, ...extra };
}

function refusesRewrite(words: string): NonNullable<TagFieldRequest["refuses"]> {
  return pick => tagPickOutcome(words, pick.cat, pick.name) === "rewrite" ? "would change the Location around it" : null;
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

function toItem(input: HTMLInputElement, name: string): void {
  const sample = () => input.closest(".tag-field")?.querySelector(".tag-field-row.is-on .tag-sample")?.textContent;
  for (let step = 0; step < 12 && sample() !== name; step++) press(input, "ArrowUp");
  assert.equal(sample(), name, "Up reaches " + name);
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
  const outcome = () => handle.element.querySelector(".tag-field-outcome")?.textContent ?? null;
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

test("tag names keep input editing keys and pass global shortcuts to the app", options, t => {
  const v = view(MUGS, request("mugs"));
  const seen: string[] = [];
  const listener = (event: KeyboardEvent) => { seen.push(event.key); };
  win.addEventListener("keydown", listener);
  t.after(() => win.removeEventListener("keydown", listener));
  for (const key of ["s", "f", "k", "e", "o", "z", "a", "c", "v"]) {
    const event = new win.KeyboardEvent("keydown", { key, metaKey: true, bubbles: true, cancelable: true });
    v.input.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false, key);
  }
  assert.deepEqual(seen, ["s", "f", "k", "e", "o"]);
});

test("the field says when it opened above the words, so the toolbar can step aside", options, () => {
  const box = (top: number) => () => ({ left: 40, top, right: 90, bottom: top + 20, width: 50, height: 20, x: 40, y: top, toJSON: () => ({}) }) as DOMRect;
  Object.defineProperty(win, "innerHeight", { configurable: true, value: 600 });
  assert.equal(view(MUGS, request("mugs", { anchor: box(100) })).handle.element.hasAttribute("data-above"), false);
  assert.equal(view(MUGS, request("mugs", { anchor: box(590) })).handle.element.hasAttribute("data-above"), true);
});

test("the page carries the mark of a field above the words only while that field is open", options, () => {
  const box = (top: number) => () => ({ left: 40, top, right: 90, bottom: top + 20, width: 50, height: 20, x: 40, y: top, toJSON: () => ({}) }) as DOMRect;
  const marked = () => win.document.body.classList.contains("tag-field-above");
  Object.defineProperty(win, "innerHeight", { configurable: true, value: 600 });
  view(MUGS, request("mugs", { anchor: box(100) }));
  assert.equal(marked(), false);
  const above = view(MUGS, request("mugs", { anchor: box(590) }));
  assert.equal(marked(), true);
  above.handle.close(false);
  assert.equal(marked(), false);
});

test("the field opens above the words when the on-screen keyboard covers the room below them", options, t => {
  const box = () => ({ left: 40, top: 400, right: 90, bottom: 420, width: 50, height: 20, x: 40, y: 400, toJSON: () => ({}) }) as DOMRect;
  Object.defineProperty(win, "innerHeight", { configurable: true, value: 800 });
  Object.defineProperty(win, "visualViewport", { configurable: true, value: Object.assign(new win.EventTarget(), { height: 420, offsetTop: 0, scale: 1 }) });
  t.after(() => { Reflect.deleteProperty(win, "visualViewport"); });
  assert.equal(view(MUGS, request("mugs", { anchor: box })).handle.element.hasAttribute("data-above"), true);
});

test("arrows wrap around the rows", options, () => {
  const v = view(MUGS, request("mugs"));
  type(v.input, "mug");
  const count = v.rows().length;
  assert.equal(count, 2 + TAG_CATEGORIES.length);
  assert.equal(v.on(), 0);
  press(v.input, "ArrowUp");
  assert.equal(v.on(), count - 1);
  assert.equal(v.rows()[count - 1]?.getAttribute("data-tag-cat"), "gear");
  press(v.input, "ArrowDown");
  assert.equal(v.on(), 0);
  for (let i = 0; i < count; i++) press(v.input, "ArrowDown");
  assert.equal(v.on(), 0);
});

test("Tab completes the grey completion and Enter tags with that name", options, () => {
  const v = view([{ cat: "cast", name: "Maya Lopez", mentions: 2 }], request("She"));
  type(v.input, "may");
  assert.equal(v.ghost(), "", "no completion while a category row is highlighted");
  toItem(v.input, "Maya Lopez");
  assert.equal(v.ghost(), "maya Lopez");
  const tab = press(v.input, "Tab");
  assert.equal(tab.defaultPrevented, true);
  assert.equal(v.input.value, "Maya Lopez");
  assert.equal(v.ghost(), "");
  press(v.input, "Enter");
  assert.deepEqual(v.applied, [{ pick: { cat: "cast", name: "Maya Lopez" }, all: false }]);
  assert.deepEqual(v.closed, [false]);
});

test("the category rows start on the category used last", options, () => {
  win.document.body.innerHTML = "";
  const fake = fakeTagFieldPorts([]);
  fake.ports.memory.lastCat = "gear";
  const handle = openTagField(win.document, fake.ports, request("light stand"));
  assert.equal(handle?.element.querySelector(".tag-field-row.is-on")?.getAttribute("data-tag-cat"), "gear");
});

test("Backspace removes only the grey completion", options, () => {
  const v = view([{ cat: "cast", name: "Maya Lopez", mentions: 2 }], request("She"));
  type(v.input, "may");
  toItem(v.input, "Maya Lopez");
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
  assert.equal(v.rows()[v.on()]?.querySelector(".tag-sample")?.textContent, "Tripod");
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
  const v = view(MUGS, request("mugs", { refuses: refusesRewrite("mugs") }));
  type(v.input, "blue");
  const blocked = v.rows()[0] as HTMLElement;
  assert.ok(blocked.classList.contains("is-blocked"));
  assert.equal(blocked.getAttribute("aria-disabled"), "true");
  assert.match(blocked.textContent ?? "", /would change the Location around it/);
  assert.equal(blocked.title, "This would change the Location around it.");
  assert.notEqual(v.on(), 0);
  for (let i = 0; i < v.rows().length && v.on() !== 0; i++) press(v.input, "ArrowUp");
  assert.equal(v.on(), 0);
  press(v.input, "Enter");
  blocked.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  assert.deepEqual(v.applied, []);
  type(v.input, "mugs");
  press(v.input, "Enter");
  assert.deepEqual(v.applied, [{ pick: { cat: "prop", name: "mugs" }, all: false }]);
});

const PENTAX: readonly TagFieldItem[] = [
  { cat: "gear", name: "Pentax K1000", mentions: 2 },
  { cat: "prop", name: "Pentax K1000", mentions: 0 },
  { cat: "gear", name: "Pentax lens", mentions: 1 }
];

function changing(items: readonly TagFieldItem[], words: string, current: { cat: TagFieldItem["cat"]; name: string }, extra: Partial<TagFieldRequest> = {}) {
  const v = view(items, request(words, { current, ...extra }));
  const buttons = () => Array.from(v.handle.element.querySelectorAll<HTMLElement>(".tag-field-kind"));
  const highlighted = () => buttons().find(button => button.classList.contains("is-on"))?.getAttribute("data-tag-cat");
  const keys = () => Array.from(v.handle.element.querySelectorAll(".tag-field-keys > span")).map(key => key.textContent);
  const cats = () => v.handle.element.querySelector(".tag-field-cats") as HTMLElement;
  const list = () => v.handle.element.querySelector(".tag-field-list") as HTMLElement;
  return { ...v, buttons, highlighted, keys, cats, list };
}

test("changing a tag opens with no title: the name box and the six categories, the current one marked now", options, () => {
  const v = changing(PENTAX, "Pentax K1000", { cat: "gear", name: "Pentax K1000" });
  assert.equal(v.handle.element.querySelector(".tag-field-head"), null);
  assert.equal(v.input.value, "Pentax K1000");
  assert.equal(v.input.selectionStart, 0);
  assert.equal(v.input.selectionEnd, 12);
  assert.deepEqual(v.buttons().map(button => button.getAttribute("data-tag-cat")), ["prop", "location", "cast", "vfx", "sound", "gear"]);
  assert.equal(v.highlighted(), "gear");
  assert.deepEqual(v.buttons().filter(button => button.querySelector(".tag-field-now")).map(button => button.getAttribute("data-tag-cat")), ["gear"]);
  assert.equal(v.cats().hidden, false);
  assert.equal(v.list().hidden, true);
  assert.equal(v.outcome(), null);
  assert.deepEqual(v.keys(), ["↑↓ category", "Enter change", "Esc cancel"]);
  assert.equal((v.handle.element.querySelector(".tag-field-all") as HTMLElement).hidden, true);
});

test("Down and Up step the category and wrap, Tab and the side arrows leave it, and Enter changes it", options, () => {
  const v = changing(PENTAX, "Pentax K1000", { cat: "gear", name: "Pentax K1000" });
  const at = TAG_CATEGORIES.findIndex(c => c.id === "gear");
  const step = (n: number) => TAG_CATEGORIES[(at + n + TAG_CATEGORIES.length) % TAG_CATEGORIES.length]?.id;
  const down = press(v.input, "ArrowDown");
  assert.equal(down.defaultPrevented, true);
  assert.equal(v.highlighted(), step(1), "Down from the last category wraps to the first");
  press(v.input, "ArrowUp");
  press(v.input, "ArrowUp");
  assert.equal(v.highlighted(), step(-1));
  for (const [key, shift] of [["ArrowLeft", false], ["ArrowRight", false], ["Tab", false], ["Tab", true]] as const) {
    const event = press(v.input, key, shift);
    assert.equal(event.defaultPrevented, key === "Tab", key + (shift ? " with Shift" : "") + (key === "Tab" ? " stays in the field" : " is left to the box"));
    assert.equal(v.highlighted(), step(-1), key + " never changes the category");
  }
  assert.equal(v.outcome(), null, "no outcome line on another category either");
  for (let i = 0; i < TAG_CATEGORIES.length; i++) press(v.input, "ArrowDown");
  assert.equal(v.highlighted(), step(-1), "Down wraps around");
  press(v.input, "Enter");
  assert.deepEqual(v.applied, [{ pick: { cat: step(-1), name: "Pentax K1000" }, all: false }]);
  assert.deepEqual(v.closed, [false]);
});

test("Enter on the current category and Esc close without a change", options, () => {
  const enter = changing(PENTAX, "Pentax K1000", { cat: "gear", name: "Pentax K1000" });
  press(enter.input, "Enter");
  assert.deepEqual(enter.applied, []);
  assert.deepEqual(enter.closed, [true]);
  const esc = changing(PENTAX, "Pentax K1000", { cat: "gear", name: "Pentax K1000" });
  press(esc.input, "ArrowDown");
  press(esc.input, "Escape");
  assert.deepEqual(esc.applied, []);
  assert.deepEqual(esc.closed, [true]);
});

test("a click on a category changes it at once; a click on the current one changes nothing", options, () => {
  const v = changing(PENTAX, "Pentax K1000", { cat: "gear", name: "Pentax K1000" });
  (v.handle.element.querySelector('.tag-field-kind[data-tag-cat="gear"]') as HTMLElement).click();
  assert.deepEqual(v.applied, []);
  assert.deepEqual(v.closed, [true]);
  const other = changing(PENTAX, "Pentax K1000", { cat: "gear", name: "Pentax K1000" });
  (other.handle.element.querySelector('.tag-field-kind[data-tag-cat="sound"]') as HTMLElement).click();
  assert.deepEqual(other.applied, [{ pick: { cat: "sound", name: "Pentax K1000" }, all: false }]);
});

test("typing switches to the item list, where the current item reads this tag now", options, () => {
  const v = changing(PENTAX, "Pentax K1000", { cat: "gear", name: "Pentax K1000" });
  type(v.input, "Pentax");
  assert.equal(v.cats().hidden, true);
  assert.equal(v.list().hidden, false);
  const current = v.rows().find(row => /Gear/.test(row.textContent ?? "") && /Pentax K1000/.test(row.textContent ?? ""));
  assert.match(current?.textContent ?? "", /this tag now/);
  const lens = v.rows().findIndex(row => /Pentax lens/.test(row.textContent ?? ""));
  assert.notEqual(lens, -1);
  while (v.on() !== lens) press(v.input, "ArrowDown");
  press(v.input, "Enter");
  assert.deepEqual(v.applied, [{ pick: { cat: "gear", name: "Pentax lens" }, all: false }]);
});

test("Enter on the current item's row in the list changes nothing", options, () => {
  const v = changing(PENTAX, "Pentax K1000", { cat: "gear", name: "Pentax K1000" });
  type(v.input, "pentax k1000");
  assert.match(v.rows()[v.on()]?.textContent ?? "", /this tag now/);
  press(v.input, "Enter");
  assert.deepEqual(v.applied, []);
  assert.deepEqual(v.closed, [true]);
});

test("inside a ruled tag the categories that would rewrite are greyed out and skipped", options, () => {
  const v = changing([], "Rain", { cat: "sound", name: "rain on umbrella" }, { refuses: refusesRewrite("Rain") });
  const blocked = v.buttons().filter(button => button.classList.contains("is-blocked")).map(button => button.getAttribute("data-tag-cat"));
  assert.deepEqual(blocked, TAG_CATEGORIES.filter(c => isRuledTagCategory(c.id)).map(c => c.id));
  for (const button of v.buttons().filter(b => b.classList.contains("is-blocked"))) {
    assert.equal(button.getAttribute("aria-disabled"), "true");
    assert.equal(button.title, "This would change the Location around it.");
  }
  for (const key of ["ArrowDown", "ArrowUp"]) {
    for (let i = 0; i < TAG_CATEGORIES.length; i++) {
      press(v.input, key);
      assert.ok(!blocked.some(cat => cat === v.highlighted()), key + " never lands on a greyed category");
    }
  }
  (v.handle.element.querySelector('.tag-field-kind[data-tag-cat="prop"]') as HTMLElement).click();
  assert.deepEqual(v.applied, []);
  (v.handle.element.querySelector('.tag-field-kind[data-tag-cat="vfx"]') as HTMLElement).click();
  assert.deepEqual(v.applied, [{ pick: { cat: "vfx", name: "rain on umbrella" }, all: false }]);
});

const rich = createRichText({ DOMParser: win.DOMParser, images: { known: () => null, fromDataUrl: () => null }, ids: { id: () => "unused", docId: () => "unused" } });

function controller(html: string, others = 0, field = "visualText", shared = false, openShared: (cell: HTMLElement) => boolean = () => false, writer = false, box = false, items: readonly string[] = []) {
  win.document.body.innerHTML = (writer
    ? '<div id="writer-doc"><span class="wr-beat" data-field="audioText" data-id="r1" contenteditable="true">' + html + "</span></div>"
    : box ? '<div class="wr-flow-visual-box"><div class="wr-flow-visual-text" data-field="visualText" data-id="r1" contenteditable="true">' + html + "</div></div>"
    : '<div id="rows"><div class="field-wrap"><div class="cell-editable" data-field="' + field + '" data-id="r1" tabindex="0">' +
    html + '</div><div class="mini-toolbar"><button class="tb-tag"></button></div></div></div>') + '<p id="away">away</p>';
  const cell = win.document.querySelector(".cell-editable, .wr-beat, .wr-flow-visual-text") as HTMLElement;
  const changes: CellEditResult[] = [];
  const sharedChanges: { cell: HTMLElement; change: SharedTagChange }[] = [];
  let breaks = 0, refusals = 0, sharedResult: SharedTagChangeResult = "written";
  const notices = fakeNotices();
  const labels = fakeTagSelectionLabels(others);
  const text = fakeTextServices(win.document).text;
  const entries = [{ cat: { id: "prop" }, name: "blue mug", mentions: [1, 2, 3] }, ...items.map(name => ({ cat: { id: "prop" }, name, mentions: [1] }))];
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
    sharedCommands: shared ? { refuseUnsupported: () => { refusals++; return true; } } : fakeSharedCommands(),
    shared: () => shared,
    openShared,
    changeShared: (target, change) => { sharedChanges.push({ cell: target, change }); return sharedResult; },
    labels: labels.labels,
    occurrence: {
      rename: () => false, keepShared: () => null, follow: () => null, composed: () => {}, commit: () => ({ kind: "noop" }),
      session: { epoch: () => 0, subscribe: () => () => {} },
      repaint: () => {}, notices: notices.notices
    }
  };
  const control = startPlainTags(ports);
  const answerShared = (result: SharedTagChangeResult) => { sharedResult = result; };
  return { cell, control, changes, sharedChanges, answerShared, breaks: () => breaks, refusals: () => refusals, labels: labels.calls,
    labelChanges: labels.changes, answerChange: labels.answerChange, shown: notices.shown };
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
    toItem(fieldInput(), "blue mug");
    const breaks = h.breaks();
    press(fieldInput(), "Enter");
    assert.equal(h.changes.length, 1);
    assert.equal(h.breaks() - breaks, 2);
    const change = h.changes[0] as CellEditResult;
    assert.equal(projection(change.cell), "We see the blue mug on the shelf");
    assert.deepEqual(change.records?.tags, [{ cat: "prop", name: "blue mug" }]);
    assert.equal(win.document.querySelector(".tag-field"), null);
    assert.deepEqual(h.shown, [], "tagging shows no notice");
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

test("words inside an opened Location can't get a tag of their own, and the script stays", options, () => {
  const h = controller('In <span class="tag-anchor" data-tag-cat="location" data-tag-name="kitchen with mugs" data-tag-editing="true" contenteditable="true">kitchen with mugs</span> now');
  try {
    const tag = h.cell.querySelector(".tag-anchor") as HTMLElement;
    const before = h.cell.innerHTML;
    h.cell.focus();
    select(tag.firstChild as Node, 13, 17);
    assert.equal(h.control.openField(h.cell), "tag-editing");
    assert.equal(win.document.querySelector(".tag-field"), null);
    assert.equal(h.changes.length, 0);
    assert.equal(h.cell.innerHTML, before);
  } finally {
    h.control.dispose();
  }
});

test("Audio words around a whole tag can't be tagged together, and the script stays", options, () => {
  const h = controller('rain on the <span class="tag-anchor" data-tag-cat="prop" data-tag-name="umbrella" contenteditable="false">umbrella</span> roof', 0, "audioText");
  try {
    const range = win.document.createRange();
    range.selectNodeContents(h.cell);
    h.cell.focus();
    const selected = win.getSelection() as Selection;
    selected.removeAllRanges();
    selected.addRange(range);
    const before = h.cell.innerHTML;
    assert.equal(h.control.openField(h.cell), "tag-selection");
    assert.equal(win.document.querySelector(".tag-field"), null);
    assert.equal(h.changes.length, 0);
    assert.equal(h.labels.length, 0);
    assert.equal(h.cell.innerHTML, before);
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
      const refused = selection === "partial-end" || selection === "partial-start" || selection === "enclosing";
      assert.equal(h.control.openField(cell), refused ? "tag-selection" : null);
      assert.equal(!!win.document.querySelector(".tag-field"), !refused);
      assert.equal(!!win.document.querySelector(".tag-field.is-change"), selection === "inside", "only the whole tag opens the change");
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
    toItem(fieldInput(), "blue mug");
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

const MUGS_TAG = 'We see the <span class="tag-anchor" data-tag-cat="prop" data-tag-name="mugs" contenteditable="false">mugs</span> here';

function changeField(): { readonly cat: string | null; readonly name: string } {
  assert.ok(win.document.querySelector(".tag-field.is-change .tag-field-cats:not([hidden])"), "the change field is open");
  return {
    cat: win.document.querySelector(".tag-field-kind.is-on")?.getAttribute("data-tag-cat") ?? null,
    name: fieldInput().value
  };
}

test("a caret in a finished tag, or right before or after it with no word there, opens the change field, in both columns", options, () => {
  for (const field of ["visualText", "audioText"]) {
    const h = controller(MUGS_TAG, 0, field);
    try {
      const before = h.cell.innerHTML;
      const tag = h.cell.querySelector(".tag-anchor") as HTMLElement;
      const carets: Array<[Node, number]> = [[tag.firstChild as Node, 2], [h.cell.lastChild as Node, 0], [h.cell.firstChild as Node, 11]];
      for (const [node, offset] of carets) {
        for (const open of [() => h.control.openAtCaret(h.cell, {}), () => h.control.openWordAtCaret(h.cell)]) {
          h.cell.focus();
          caretAt(node, offset);
          assert.equal(open(), null);
          assert.deepEqual(changeField(), { cat: "prop", name: "mugs" });
          assert.equal(win.document.querySelector('.tag-toolbar-picker[aria-hidden="false"]'), null);
          press(fieldInput(), "Escape");
          assert.equal(win.document.querySelector(".tag-field"), null);
          assert.equal(h.cell.innerHTML, before);
          const sel = win.getSelection() as Selection;
          assert.equal(sel.isCollapsed, true);
          assert.equal(sel.anchorNode, node);
          assert.equal(sel.anchorOffset, offset);
        }
      }
      assert.equal(h.changes.length, 0);
    } finally {
      h.control.dispose();
    }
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

test("inside an opened tag the caret opens neither the field nor the category buttons", options, () => {
  const h = controller('In <span class="tag-anchor" data-tag-cat="location" data-tag-name="kitchen with mugs" data-tag-editing="true" contenteditable="true">kitchen with mugs</span> now');
  try {
    const tag = h.cell.querySelector(".tag-anchor") as HTMLElement;
    h.cell.focus();
    for (const at of [14, 8, 17]) {
      caretAt(tag.firstChild as Node, at);
      assert.equal(h.control.openAtCaret(h.cell, {}), "tag-editing");
      assert.equal(win.document.querySelector(".tag-field"), null);
      assert.equal(win.document.querySelector('.tag-toolbar-picker[aria-hidden="false"]'), null);
    }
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
      assert.equal(win.document.querySelector(".tag-field-row.is-on .tag-field-old"), null, "the row shows no rewrite");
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
    assert.equal(win.document.querySelector(".tag-field-row.is-on")?.getAttribute("data-tag-cat"), "prop");
    press(fieldInput(), "Enter");
    const change = h.changes[0] as CellEditResult;
    assert.equal(projection(change.cell), "the coffee grinder grinder");
  } finally {
    h.control.dispose();
  }
});

const tagHtml = (cat: string, name: string, inner: string) =>
  '<span class="tag-anchor" data-tag-cat="' + cat + '" data-tag-name="' + name + '" contenteditable="false">' + inner + "</span>";

const tagged = (change: CellEditResult, id: string) => change.cell.filter(run => run.marks.tag === id);

test("the whole tag selected opens the change field, by its words or around it", options, () => {
  const h = controller("rain on the " + tagHtml("prop", "umbrella", "umbrella") + " roof");
  try {
    const tag = h.cell.querySelector(".tag-anchor") as HTMLElement;
    for (const around of [false, true]) {
      const range = win.document.createRange();
      if (around) { range.setStartBefore(tag); range.setEndAfter(tag); } else range.selectNodeContents(tag);
      h.cell.focus();
      const selected = win.getSelection() as Selection;
      selected.removeAllRanges();
      selected.addRange(range);
      assert.equal(h.control.openField(h.cell), null);
      assert.deepEqual(changeField(), { cat: "prop", name: "umbrella" });
      press(fieldInput(), "Escape");
      assert.equal(win.getSelection()?.toString(), "umbrella");
    }
  } finally {
    h.control.dispose();
  }
});

test("a selection over part of a tag is still refused, and says how to change the tag", options, () => {
  assert.equal(TAG_REFUSAL_NOTICE["tag-selection"],
    "That selection touches an existing tag. Select only untagged words, or click in the tag and press Tag to change it.");
});

test("changing the category is one cell edit between two undo breaks; the words, their marks and the other mention stay", options, () => {
  const h = controller("see " + tagHtml("gear", "Pentax K1000", '<span class="cmt-anchor" data-cmt="c1"><strong>Pentax</strong> K1000</span>') +
    " and " + tagHtml("gear", "Pentax K1000", "Pentax K1000"));
  try {
    const tag = h.cell.querySelector(".tag-anchor strong") as HTMLElement;
    h.cell.focus();
    caretAt(tag.firstChild as Node, 2);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    assert.deepEqual(changeField(), { cat: "gear", name: "Pentax K1000" });
    const breaks = h.breaks();
    (win.document.querySelector('.tag-field-kind[data-tag-cat="prop"]') as HTMLElement).click();
    assert.equal(win.document.querySelector(".tag-field"), null);
    assert.equal(h.changes.length, 1);
    assert.equal(h.breaks() - breaks, 2);
    const change = h.changes[0] as CellEditResult;
    assert.equal(projection(change.cell), "see Pentax K1000 and Pentax K1000");
    assert.deepEqual(tagged(change, "t:prop:Pentax K1000").map(run => [run.text, !!run.marks.b, run.marks.cmt]),
      [["Pentax", true, ["c1"]], [" K1000", false, ["c1"]]]);
    assert.deepEqual(tagged(change, "t:gear:Pentax K1000").map(run => run.text), ["Pentax K1000"]);
    assert.deepEqual(change.records?.tags, [{ cat: "prop", name: "Pentax K1000" }]);
    assert.deepEqual(change.sel, { from: 16, to: 16 });
    assert.deepEqual(h.shown, [], "a change shows no notice");
  } finally {
    h.control.dispose();
  }
});

test("moving into Cast, Prop, Gear or Location rewrites words that read differently from the name", options, () => {
  const h = controller("now " + tagHtml("gear", "rain on umbrella", "Rain") + " falls", 0, "audioText");
  try {
    h.cell.focus();
    caretAt((h.cell.querySelector(".tag-anchor") as HTMLElement).firstChild as Node, 2);
    assert.equal(h.control.openWordAtCaret(h.cell), null);
    assert.deepEqual(changeField(), { cat: "gear", name: "rain on umbrella" });
    assert.equal(win.document.querySelector(".tag-field-outcome"), null);
    (win.document.querySelector('.tag-field-kind[data-tag-cat="prop"]') as HTMLElement).click();
    const change = h.changes[0] as CellEditResult;
    assert.equal(projection(change.cell), "now rain on umbrella falls");
    assert.deepEqual(tagged(change, "t:prop:rain on umbrella").map(run => run.text), ["rain on umbrella"]);
    assert.deepEqual(change.sel, { from: 20, to: 20 });
    assert.deepEqual(h.shown, [], "a change shows no notice");
  } finally {
    h.control.dispose();
  }
});

test("moving a Music/SFX tag into Prop names the item by the words in the script, not by the tag's stored name", options, () => {
  const h = controller("now " + tagHtml("sound", "rain on umbrella", "Rain") + " falls", 0, "audioText");
  try {
    h.cell.focus();
    caretAt((h.cell.querySelector(".tag-anchor") as HTMLElement).firstChild as Node, 2);
    assert.equal(h.control.openWordAtCaret(h.cell), null);
    assert.deepEqual(changeField(), { cat: "sound", name: "Rain" });
    (win.document.querySelector('.tag-field-kind[data-tag-cat="prop"]') as HTMLElement).click();
    const change = h.changes[0] as CellEditResult;
    assert.equal(projection(change.cell), "now Rain falls");
    assert.deepEqual(tagged(change, "t:prop:Rain").map(run => run.text), ["Rain"]);
  } finally {
    h.control.dispose();
  }
});

test("typing moves the tag to another item; only this tag changes", options, () => {
  const h = controller("We see the " + tagHtml("prop", "mugs", "mugs") + " and " + tagHtml("prop", "mugs", "mugs"));
  try {
    h.cell.focus();
    caretAt((h.cell.querySelector(".tag-anchor") as HTMLElement).firstChild as Node, 1);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    type(fieldInput(), "blue");
    toItem(fieldInput(), "blue mug");
    assert.match(win.document.querySelector(".tag-field-row.is-on")?.textContent ?? "", /mugs→blue mug/);
    press(fieldInput(), "Enter");
    const change = h.changes[0] as CellEditResult;
    assert.equal(projection(change.cell), "We see the blue mug and mugs");
    assert.deepEqual(tagged(change, "t:prop:blue mug").map(run => run.text), ["blue mug"]);
    assert.deepEqual(tagged(change, "t:prop:mugs").map(run => run.text), ["mugs"]);
    assert.deepEqual(change.records?.tags, [{ cat: "prop", name: "blue mug" }]);
    assert.deepEqual(h.shown, [], "a change shows no notice");
  } finally {
    h.control.dispose();
  }
});

test("Enter on the current category changes nothing and adds no undo step", options, () => {
  const h = controller(MUGS_TAG);
  try {
    const before = h.cell.innerHTML;
    h.cell.focus();
    caretAt((h.cell.querySelector(".tag-anchor") as HTMLElement).firstChild as Node, 1);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    const breaks = h.breaks();
    press(fieldInput(), "Enter");
    assert.equal(win.document.querySelector(".tag-field"), null);
    assert.equal(h.changes.length, 0);
    assert.equal(h.breaks(), breaks);
    assert.equal(h.cell.innerHTML, before);
  } finally {
    h.control.dispose();
  }
});

test("a tag inside a ruled tag greys out the categories that would rewrite its words", options, () => {
  const h = controller("at " + tagHtml("location", "Maya's kitchen", tagHtml("gear", "kettle whistle", "kettle") + "'s kitchen") + " now");
  try {
    h.cell.focus();
    caretAt((h.cell.querySelector(".tag-anchor .tag-anchor") as HTMLElement).firstChild as Node, 2);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    assert.deepEqual(changeField(), { cat: "gear", name: "kettle whistle" });
    const prop = win.document.querySelector('.tag-field-kind[data-tag-cat="prop"]') as HTMLElement;
    assert.ok(prop.classList.contains("is-blocked"));
    assert.equal(prop.title, "This would change the Location around it.");
    prop.click();
    assert.equal(h.changes.length, 0);
    (win.document.querySelector('.tag-field-kind[data-tag-cat="vfx"]') as HTMLElement).click();
    const change = h.changes[0] as CellEditResult;
    assert.equal(projection(change.cell), "at kettle's kitchen now");
    assert.deepEqual(change.cell.filter(run => run.marks.innerTags?.includes("t:vfx:kettle whistle")).map(run => [run.text, run.marks.tag]),
      [["kettle", "t:location:Maya's kitchen"]]);
  } finally {
    h.control.dispose();
  }
});

test("a tag that holds another tag greys out the categories that would rewrite it", options, () => {
  const h = controller("at " + tagHtml("prop", "kitchen noise", tagHtml("cast", "Maya", "Maya") + "'s kitchen") + " now");
  try {
    h.cell.focus();
    caretAt((h.cell.querySelector(".tag-anchor") as HTMLElement).lastChild as Node, 4);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    assert.deepEqual(changeField(), { cat: "prop", name: "kitchen noise" });
    assert.equal((win.document.querySelector('.tag-field-kind[data-tag-cat="gear"]') as HTMLElement).title, "This would change the Cast inside it.");
  } finally {
    h.control.dispose();
  }
});

test("in the Writer's beats Tag opens the change field and hands one change of the stored beat to the document, with no notice", options, () => {
  const html = "now " + tagHtml("gear", "rain on umbrella", "Rain") + " falls";
  for (const entry of ["caret, keys", "caret, button", "whole tag"] as const) {
    const beat = controller(html, 0, "audioText", false, () => false, true);
    try {
      const tag = beat.cell.querySelector(".tag-anchor") as HTMLElement;
      beat.cell.focus();
      if (entry === "whole tag") select(tag.firstChild as Node, 0, 4); else caretAt(tag.firstChild as Node, 2);
      const result = entry === "caret, keys" ? beat.control.openWordAtCaret(beat.cell) : entry === "caret, button" ? beat.control.openAtCaret(beat.cell, {}) : beat.control.openField(beat.cell);
      assert.equal(result, null, entry);
      assert.deepEqual(changeField(), { cat: "gear", name: "rain on umbrella" }, entry);
      const prop = win.document.querySelector('.tag-field-kind[data-tag-cat="prop"]') as HTMLElement;
      assert.equal(prop.classList.contains("is-blocked"), false, entry);
      prop.click();
      assert.equal(win.document.querySelector(".tag-field"), null, entry);
      assert.deepEqual(beat.labelChanges, [{
        rowId: "r1", field: "audioText", text: "now Rain falls", span: { from: 4, to: 8, depth: 0, id: "t:gear:rain on umbrella" },
        cat: "prop", name: "rain on umbrella", completion: "rain on umbrella"
      }], entry);
      assert.equal(beat.changes.length, 0, entry + ": no edit of the beat's markup");
      assert.deepEqual(beat.shown, [], entry + ": a change shows no notice");
    } finally {
      beat.control.dispose();
    }
  }
  const beat = controller(html, 0, "audioText", false, () => false, true);
  try {
    beat.answerChange(false);
    beat.cell.focus();
    caretAt((beat.cell.querySelector(".tag-anchor") as HTMLElement).firstChild as Node, 2);
    assert.equal(beat.control.openWordAtCaret(beat.cell), null);
    (win.document.querySelector('.tag-field-kind[data-tag-cat="vfx"]') as HTMLElement).click();
    assert.equal(beat.labelChanges.length, 1);
    assert.deepEqual(beat.shown.map(({ message, kind }) => [message, kind]), [["Could not change that tag.", "warn"]]);
  } finally {
    beat.control.dispose();
  }
});

test("in the Writer's beats the change field greys out what the table's does, and a greyed pick writes nothing", options, () => {
  const beat = controller("at " + tagHtml("location", "Maya's kitchen", tagHtml("gear", "kettle whistle", "kettle") + "'s kitchen") + " now", 0, "audioText", false, () => false, true);
  try {
    beat.cell.focus();
    caretAt((beat.cell.querySelector(".tag-anchor .tag-anchor") as HTMLElement).firstChild as Node, 2);
    assert.equal(beat.control.openWordAtCaret(beat.cell), null);
    assert.deepEqual(changeField(), { cat: "gear", name: "kettle whistle" });
    const prop = win.document.querySelector('.tag-field-kind[data-tag-cat="prop"]') as HTMLElement;
    assert.ok(prop.classList.contains("is-blocked"));
    assert.equal(prop.title, "This would change the Location around it.");
    prop.click();
    assert.equal(beat.labelChanges.length, 0);
    (win.document.querySelector('.tag-field-kind[data-tag-cat="vfx"]') as HTMLElement).click();
    assert.deepEqual(beat.labelChanges.map(({ span, cat, completion }) => [span, cat, completion]),
      [[{ from: 3, to: 9, depth: 1, id: "t:gear:kettle whistle" }, "vfx", null]]);
  } finally {
    beat.control.dispose();
  }
});

const VIDEO_CARD = '<a class="video-embed-card" href="https://www.youtube.com/watch?v=abc" target="_blank" rel="noopener">' +
  '<span class="vec-play">▶</span><span>Watch video</span><span class="vec-host">· youtube.com</span></a>';
const PICTURE_IMG = '<img class="comment-img" data-blob="' + "ab".repeat(32) + '">';
const MEDIA_BOXES = [["picture", PICTURE_IMG + " " + MUGS_TAG], ["video", MUGS_TAG + " " + VIDEO_CARD]] as const;

test("Tag refuses to change a tag while a tag is open with Edit tag", options, () => {
  const opened = controller('In <span class="tag-anchor" data-tag-cat="location" data-tag-name="kitchen with mugs" data-tag-editing="true" contenteditable="true">kitchen with ' +
    tagHtml("prop", "mugs", "mugs") + "</span> and " + tagHtml("prop", "cup", "cup"));
  try {
    const before = opened.cell.innerHTML;
    for (const tag of Array.from(opened.cell.querySelectorAll('.tag-anchor[contenteditable="false"]'))) {
      opened.cell.focus();
      caretAt(tag.firstChild as Node, 1);
      assert.equal(opened.control.openAtCaret(opened.cell, {}), "tag-editing");
      assert.equal(win.document.querySelector(".tag-field"), null);
    }
    assert.equal(opened.cell.innerHTML, before);
  } finally {
    opened.control.dispose();
  }
  assert.ok(TAG_REFUSAL_NOTICE["tag-editing"]);
});

for (const [kind, html] of MEDIA_BOXES) {
  test(`in a box with a ${kind} Tag opens the change field and hands one change of the stored box to the document, with no notice`, options, () => {
    const at = kind === "picture" ? 13 : 11;
    for (const entry of ["caret, keys", "caret, button", "whole tag"] as const) {
      const media = controller(html);
      try {
        const before = media.cell.innerHTML;
        const tag = media.cell.querySelector(".tag-anchor") as HTMLElement;
        media.cell.focus();
        if (entry === "whole tag") select(tag.firstChild as Node, 0, 4); else caretAt(tag.firstChild as Node, 1);
        const result = entry === "caret, keys" ? media.control.openWordAtCaret(media.cell) : entry === "caret, button" ? media.control.openAtCaret(media.cell, {}) : media.control.openField(media.cell);
        assert.equal(result, null, entry);
        assert.deepEqual(changeField(), { cat: "prop", name: "mugs" }, entry);
        (win.document.querySelector('.tag-field-kind[data-tag-cat="gear"]') as HTMLElement).click();
        assert.equal(win.document.querySelector(".tag-field"), null, entry);
        const text = projection(rich.decode(rich.storedHtmlFromDom(before), { media: true }));
        assert.deepEqual(media.labelChanges, [{
          rowId: "r1", field: "visualText", text, span: { from: at, to: at + 4, depth: 0, id: "t:prop:mugs" }, cat: "gear", name: "mugs", completion: null
        }], entry);
        assert.equal(media.changes.length, 0, entry + ": no edit of the box's markup");
        assert.deepEqual(media.shown, [], entry + ": a change shows no notice");
        assert.equal(media.cell.innerHTML, before, entry);
      } finally {
        media.control.dispose();
      }
    }
  });
}

test("a tag that runs on past a picture is greyed out for every other category and changes nothing", options, () => {
  const media = controller('see <span class="tag-anchor" data-tag-cat="prop" data-tag-name="cup" contenteditable="false">cu</span>' + PICTURE_IMG +
    '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="cup" contenteditable="false">p</span> now');
  try {
    media.cell.focus();
    caretAt((media.cell.querySelector(".tag-anchor") as HTMLElement).firstChild as Node, 1);
    assert.equal(media.control.openAtCaret(media.cell, {}), null);
    const others = Array.from(win.document.querySelectorAll<HTMLElement>(".tag-field-kind")).filter(button => button.getAttribute("data-tag-cat") !== "prop");
    assert.ok(others.length > 0);
    for (const button of others) {
      assert.ok(button.classList.contains("is-blocked"));
      assert.equal(button.title, "This would split the tag at the picture or video.");
    }
    (others[0] as HTMLElement).click();
    assert.equal(media.labelChanges.length + media.changes.length, 0);
  } finally {
    media.control.dispose();
  }
});

test("in a shared script every entry on a tag opens the change field, and a pick hands one change to the shared command with no notice", options, () => {
  const html = "We see the " + tagHtml("prop", "mugs", "mugs") + ", here";
  const places = [["table Visual", "visualText", false, false], ["table Audio", "audioText", false, false], ["Writer Visual box", "visualText", false, true],
    ["Writer beat", "audioText", true, false]] as const;
  for (const [place, field, writer, box] of places) {
    for (const entry of ["inside", "after", "whole"] as const) {
      const routes = entry === "whole" ? ["selection"] : ["button", "keys"];
      for (const route of routes) {
        const asked: HTMLElement[] = [];
        const h = controller(html, 0, field, true, cell => { asked.push(cell); return true; }, writer, box);
        const label = place + ", " + entry + ", " + route;
        try {
          const before = h.cell.innerHTML;
          const tag = h.cell.querySelector(".tag-anchor") as HTMLElement;
          h.cell.focus();
          if (entry === "inside") caretAt(tag.firstChild as Node, 2);
          if (entry === "after") caretAt(tag.nextSibling as Node, 0);
          if (entry === "whole") select(tag.firstChild as Node, 0, 4);
          const result = route === "button" ? h.control.openAtCaret(h.cell, {}) : route === "keys" ? h.control.openWordAtCaret(h.cell) : h.control.openField(h.cell);
          assert.equal(result, null, label);
          assert.deepEqual(asked, [], label + ": not handed to the shared label field");
          assert.deepEqual(changeField(), { cat: "prop", name: "mugs" }, label);
          (win.document.querySelector('.tag-field-kind[data-tag-cat="gear"]') as HTMLElement).click();
          assert.equal(win.document.querySelector(".tag-field"), null, label + ": the field closes");
          assert.deepEqual(h.sharedChanges.map(({ cell, change }) => [cell === h.cell, change]), [[true, {
            text: "We see the mugs, here", span: { from: 11, to: 15, depth: 0, id: "t:prop:mugs" }, cat: "gear", name: "mugs", completion: null
          }]], label);
          assert.equal(h.refusals(), 0, label);
          assert.equal(h.changes.length, 0, label + ": no cell edit of its own");
          assert.deepEqual(h.shown, [], label + ": no notice");
          assert.equal(h.cell.innerHTML, before, label);
        } finally {
          h.control.dispose();
        }
      }
    }
  }
});

test("in a shared script a change that rewrites the words sends the name, a stale tag says so, and the local refusals stay", options, () => {
  const h = controller("now " + tagHtml("gear", "rain on umbrella", "Rain") + " falls", 0, "audioText", true);
  try {
    h.cell.focus();
    caretAt((h.cell.querySelector(".tag-anchor") as HTMLElement).firstChild as Node, 2);
    assert.equal(h.control.openWordAtCaret(h.cell), null);
    (win.document.querySelector('.tag-field-kind[data-tag-cat="prop"]') as HTMLElement).click();
    assert.deepEqual(h.sharedChanges.map(({ change }) => change), [{
      text: "now Rain falls", span: { from: 4, to: 8, depth: 0, id: "t:gear:rain on umbrella" }, cat: "prop", name: "rain on umbrella", completion: "rain on umbrella"
    }]);
    assert.deepEqual(h.shown, []);
    h.answerShared("stale");
    caretAt((h.cell.querySelector(".tag-anchor") as HTMLElement).firstChild as Node, 2);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    (win.document.querySelector('.tag-field-kind[data-tag-cat="vfx"]') as HTMLElement).click();
    assert.equal(h.sharedChanges.length, 2);
    assert.deepEqual(h.shown.map(({ message, kind }) => [message, kind]), [["That tag changed. Click in it and press Tag again.", "warn"]]);
    h.answerShared("refused");
    caretAt((h.cell.querySelector(".tag-anchor") as HTMLElement).firstChild as Node, 2);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    (win.document.querySelector('.tag-field-kind[data-tag-cat="vfx"]') as HTMLElement).click();
    assert.equal(h.sharedChanges.length, 3);
    assert.equal(h.shown.length, 1, "a refused write leaves its notice to the shared command");
  } finally {
    h.control.dispose();
  }
  for (const [kind, html] of MEDIA_BOXES) {
    const media = controller(html, 0, "visualText", true, () => true);
    try {
      media.cell.focus();
      caretAt((media.cell.querySelector(".tag-anchor") as HTMLElement).firstChild as Node, 1);
      assert.equal(media.control.openAtCaret(media.cell, {}), null, kind);
      assert.deepEqual(changeField(), { cat: "prop", name: "mugs" }, kind);
      (win.document.querySelector('.tag-field-kind[data-tag-cat="gear"]') as HTMLElement).click();
      const at = kind === "picture" ? 13 : 11;
      assert.deepEqual(media.sharedChanges.map(({ change }) => [change.span, change.cat, change.completion]),
        [[{ from: at, to: at + 4, depth: 0, id: "t:prop:mugs" }, "gear", null]], kind);
      assert.equal(media.refusals() + media.changes.length + media.labelChanges.length, 0, kind);
      assert.deepEqual(media.shown, [], kind);
    } finally {
      media.control.dispose();
    }
  }
});

test("in a shared script words selected inside a longer tag still go to the shared label field", options, () => {
  const asked: HTMLElement[] = [];
  const h = controller("see " + tagHtml("vfx", "red lamp", "red lamp") + " now", 0, "visualText", true, cell => { asked.push(cell); return true; });
  try {
    h.cell.focus();
    select((h.cell.querySelector(".tag-anchor") as HTMLElement).firstChild as Node, 4, 8);
    assert.equal(h.control.openField(h.cell), null);
    assert.deepEqual(asked, [h.cell]);
    assert.equal(win.document.querySelector(".tag-field"), null);
    assert.equal(h.sharedChanges.length, 0);
  } finally {
    h.control.dispose();
  }
});

const DRIP = "in " + tagHtml("location", "Maya's drip kitchen", "Maya's " + tagHtml("sound", "kitchen noise", tagHtml("gear", "drip drop", "drip") + " kitchen")) + " now";

test("a ruled tag two levels up still greys out a rewrite, by the buttons, the item rows and the New row", options, () => {
  const h = controller(DRIP);
  try {
    h.cell.focus();
    caretAt((h.cell.querySelector(".tag-anchor .tag-anchor .tag-anchor") as HTMLElement).firstChild as Node, 2);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    assert.deepEqual(changeField(), { cat: "gear", name: "drip drop" });
    const prop = win.document.querySelector('.tag-field-kind[data-tag-cat="prop"]') as HTMLElement;
    assert.ok(prop.classList.contains("is-blocked"));
    assert.equal(prop.title, "This would change the Location around it.");
    prop.click();
    assert.equal(h.changes.length, 0);
    type(fieldInput(), "blue mug");
    const mug = Array.from(win.document.querySelectorAll<HTMLElement>(".tag-field-row")).find(row => /blue mug/.test(row.textContent ?? "") && /Prop/.test(row.textContent ?? ""));
    assert.ok(mug?.classList.contains("is-blocked"));
    mug?.click();
    assert.equal(h.changes.length, 0);
    type(fieldInput(), "drip drops");
    (win.document.querySelector('.tag-field-new[data-tag-cat="prop"]') as HTMLElement).click();
    press(fieldInput(), "Enter");
    assert.equal(h.changes.length, 0, "no route rewrites the words under the Location");
    assert.ok(win.document.querySelector(".tag-field"), "the field stays open");
    (win.document.querySelector('.tag-field-new[data-tag-cat="vfx"]') as HTMLElement).click();
    assert.equal(projection((h.changes[0] as CellEditResult).cell), "in Maya's drip kitchen now", "a pick that keeps the words still works");
  } finally {
    h.control.dispose();
  }
});

test("a tag holding tags two levels deep greys out a rewrite", options, () => {
  const h = controller("at " + tagHtml("prop", "kitchen noise", tagHtml("vfx", "steam", tagHtml("cast", "Maya", "Maya") + "'s steam") + " kitchen") + " now");
  try {
    h.cell.focus();
    caretAt((h.cell.querySelector(".tag-anchor") as HTMLElement).lastChild as Node, 4);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    assert.deepEqual(changeField(), { cat: "prop", name: "kitchen noise" });
    const gear = win.document.querySelector('.tag-field-kind[data-tag-cat="gear"]') as HTMLElement;
    assert.equal(gear.title, "This would change the VFX inside it.");
    gear.click();
    assert.equal(h.changes.length, 0);
  } finally {
    h.control.dispose();
  }
});

test("a tag inside the same item is greyed out, and a refused change leaves the field's memory alone", options, () => {
  const h = controller("hear " + tagHtml("sound", "Maya", tagHtml("cast", "Maya", "Maya") + " sighs") + " then quiet");
  try {
    h.cell.focus();
    caretAt((h.cell.querySelector(".tag-anchor .tag-anchor") as HTMLElement).firstChild as Node, 2);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    const sound = win.document.querySelector('.tag-field-kind[data-tag-cat="sound"]') as HTMLElement;
    assert.ok(sound.classList.contains("is-blocked"));
    assert.equal(sound.title, "This would put it inside the same Music/SFX item.");
    sound.click();
    assert.equal(h.changes.length, 0);
    assert.deepEqual(h.shown, []);
    press(fieldInput(), "Escape");
    select(h.cell.lastChild as Node, 6, 11);
    assert.equal(h.control.openField(h.cell), null);
    type(fieldInput(), "zzz");
    assert.equal(win.document.querySelector(".tag-field-row.is-on")?.getAttribute("data-tag-cat"), "prop", "the refused category is not remembered");
  } finally {
    h.control.dispose();
  }
});

test("a change that would join a touching tag is greyed out by the buttons, the item rows and the New row", options, () => {
  const h = controller("see " + tagHtml("prop", "hat", "hat") + tagHtml("sound", "hat", "hat") + " here", 0, "visualText", false, () => false, false, false, ["hat"]);
  try {
    h.cell.focus();
    caretAt((h.cell.querySelectorAll(".tag-anchor")[1] as HTMLElement).firstChild as Node, 1);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    assert.deepEqual(changeField(), { cat: "sound", name: "hat" });
    const prop = win.document.querySelector('.tag-field-kind[data-tag-cat="prop"]') as HTMLElement;
    assert.ok(prop.classList.contains("is-blocked"));
    assert.equal(prop.title, "This would join the Prop tag next to it.");
    prop.click();
    assert.equal(h.changes.length, 0);
    type(fieldInput(), "hat");
    const row = Array.from(win.document.querySelectorAll<HTMLElement>(".tag-field-row")).find(r => /hat/.test(r.textContent ?? "") && /Prop/.test(r.textContent ?? ""));
    assert.ok(row?.classList.contains("is-blocked"));
    row?.click();
    assert.equal(h.changes.length, 0);
    type(fieldInput(), "HAT");
    (win.document.querySelector('.tag-field-new[data-tag-cat="prop"]') as HTMLElement).click();
    press(fieldInput(), "Enter");
    assert.equal(h.changes.length, 0, "no route joins the two tags");
    assert.ok(win.document.querySelector(".tag-field"), "the field stays open");
  } finally {
    h.control.dispose();
  }
});

test("the current category is never greyed out, even when its words differ from its name", options, () => {
  const h = controller("at " + tagHtml("location", "kitchen with mugs", "kitchen with " + tagHtml("prop", "blue mug", "mugs")) + " now");
  try {
    const before = h.cell.innerHTML;
    h.cell.focus();
    caretAt((h.cell.querySelector(".tag-anchor .tag-anchor") as HTMLElement).firstChild as Node, 2);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    assert.deepEqual(changeField(), { cat: "prop", name: "blue mug" });
    assert.equal(win.document.querySelector('.tag-field-kind[data-tag-cat="prop"]')?.classList.contains("is-blocked"), false);
    const breaks = h.breaks();
    press(fieldInput(), "Enter");
    assert.equal(win.document.querySelector(".tag-field"), null);
    assert.equal(h.changes.length, 0);
    assert.equal(h.breaks(), breaks);
    assert.equal(h.cell.innerHTML, before);
  } finally {
    h.control.dispose();
  }
});

test("a tag that changed in place with the same words is stale, and nothing is written", options, () => {
  const h = controller(MUGS_TAG);
  try {
    h.cell.focus();
    caretAt((h.cell.querySelector(".tag-anchor") as HTMLElement).firstChild as Node, 1);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    (h.cell.querySelector(".tag-anchor") as HTMLElement).setAttribute("data-tag-cat", "sound");
    const breaks = h.breaks();
    (win.document.querySelector('.tag-field-kind[data-tag-cat="location"]') as HTMLElement).click();
    assert.equal(h.changes.length, 0);
    assert.equal(h.breaks(), breaks);
    assert.deepEqual(h.shown.map(n => n.message), ["That tag changed. Click in it and press Tag again."]);
  } finally {
    h.control.dispose();
  }
});

const ORDER = ["prop", "location", "cast", "vfx", "sound", "gear"];
const WRAPS = ["[ ]", "{ }", "^ ^", "~ ~", "| |", "< >"];
const LABELS = ["Prop", "Location", "Cast", "VFX", "Music/SFX", "Gear"];

function rowKey(row: Element): string {
  return row.classList.contains("tag-field-new") ? "new " + row.getAttribute("data-tag-cat") : row.querySelector(".tag-sample")?.textContent ?? "";
}

function keyLine(root: Element): string[] {
  return Array.from(root.querySelectorAll(".tag-field-keys > span")).map(key => key.textContent ?? "");
}

function markOf(el: Element | null): { icon: string | null; label: string; wrap: string; dot: boolean } {
  const icon = el?.querySelector(".tag-cat-icon")?.getAttribute("data-tag-cat") ?? null;
  const wrap = el?.querySelector(".tag-cat-wrap")?.textContent ?? "";
  const label = (el?.querySelector(".tag-cat-label")?.textContent ?? "").trim();
  return { icon, label, wrap, dot: !!el?.querySelector(".tag-cat-dot") };
}

function openWith(items: readonly TagFieldItem[], req: TagFieldRequest, lastCat: TagFieldItem["cat"]) {
  win.document.body.innerHTML = "";
  const fake = fakeTagFieldPorts(items);
  fake.ports.memory.lastCat = lastCat;
  const handle = openTagField(win.document, fake.ports, req);
  assert.ok(handle);
  const input = handle.element.querySelector(".tag-field-input") as HTMLInputElement;
  const rows = () => Array.from(handle.element.querySelectorAll<HTMLElement>(".tag-field-row"));
  const on = () => rows().find(row => row.classList.contains("is-on"));
  return { ...fake, handle, input, rows, on };
}

test("one list: matching items first, then a New heading and one row per category, Prop to Gear", options, () => {
  const v = view(MUGS, request("mugs"));
  type(v.input, "mug");
  assert.deepEqual(v.rows().map(rowKey), ["mug", "blue mug", ...ORDER.map(cat => "new " + cat)]);
  const list = v.handle.element.querySelector(".tag-field-list") as HTMLElement;
  const heading = list.querySelector(".tag-field-sub") as HTMLElement;
  assert.equal(heading.textContent, "New “mug”");
  assert.equal(heading.nextElementSibling, v.rows()[2], "the heading sits right above the category rows");
  assert.equal(heading.getAttribute("role"), "presentation");
  assert.equal(v.handle.element.querySelector(".tag-field-chip"), null, "no category buttons inside a row");
  for (const row of v.rows()) assert.equal(row.getAttribute("role"), "option");
  assert.deepEqual(v.rows().slice(2).map(row => row.getAttribute("aria-label")), LABELS.map(label => "New " + label + " “mug”"));
});

test("with no exact match the highlight starts on the category row used last", options, () => {
  const v = openWith([{ cat: "cast", name: "light stand operator", mentions: 1 }], request("light stand"), "gear");
  assert.equal(rowKey(v.on() as Element), "new gear");
  assert.equal(v.input.getAttribute("aria-activedescendant"), (v.on() as HTMLElement).id);
  press(v.input, "Enter");
  assert.deepEqual(v.applied, [{ pick: { cat: "gear", name: "light stand" }, all: false }]);
  const exact = openWith([{ cat: "gear", name: "Light stand", mentions: 1 }], request("light stand"), "prop");
  assert.equal(rowKey(exact.on() as Element), "Light stand", "an exact name wins over the last category");
});

test("Up and Down move through items and category rows and wrap; Left and Right stay in the text box", options, () => {
  const v = view(MUGS, request("mugs"));
  type(v.input, "mug");
  const count = v.rows().length;
  assert.equal(count, 8);
  assert.equal(v.on(), 0);
  assert.equal(press(v.input, "ArrowUp").defaultPrevented, true);
  assert.equal(rowKey(v.rows()[v.on()] as Element), "new gear", "Up from the first row wraps to the last category");
  press(v.input, "ArrowDown");
  assert.equal(v.on(), 0, "Down from the last row wraps to the first");
  press(v.input, "ArrowDown");
  press(v.input, "ArrowDown");
  assert.equal(rowKey(v.rows()[v.on()] as Element), "new prop");
  for (const key of ["ArrowLeft", "ArrowRight"]) {
    assert.equal(press(v.input, key).defaultPrevented, false, key + " is left to the text box");
    assert.equal(rowKey(v.rows()[v.on()] as Element), "new prop", key + " never moves the highlight");
  }
});

test("Tab fills in an item's name and does nothing on a category row; Enter and a click apply a category row", options, () => {
  const v = view(MUGS, request("mugs"));
  type(v.input, "mu");
  assert.equal(rowKey(v.rows()[v.on()] as Element), "new prop");
  toItem(v.input, "blue mug");
  assert.deepEqual(keyLine(v.handle.element), ["↑↓ choose", "Tab complete", "Enter tag", "Esc cancel"]);
  assert.equal(press(v.input, "Tab").defaultPrevented, true);
  assert.equal(v.input.value, "blue mug");
  const fresh = view([], request("coffee grinder"));
  assert.equal(rowKey(fresh.rows()[fresh.on()] as Element), "new prop");
  assert.deepEqual(keyLine(fresh.handle.element), ["↑↓ choose", "Enter tag", "Esc cancel"]);
  for (const shift of [false, true]) {
    assert.equal(press(fresh.input, "Tab", shift).defaultPrevented, true, "Tab stays in the field");
    assert.equal(fresh.input.value, "coffee grinder");
    assert.equal(rowKey(fresh.rows()[fresh.on()] as Element), "new prop", (shift ? "Shift+Tab" : "Tab") + " leaves the category alone");
  }
  press(fresh.input, "ArrowDown");
  press(fresh.input, "Enter");
  assert.deepEqual(fresh.applied, [{ pick: { cat: "location", name: "coffee grinder" }, all: false }]);
  assert.equal(fresh.ports.memory.lastCat, "location");
  const click = view([], request("coffee grinder"));
  (click.handle.element.querySelector('.tag-field-new[data-tag-cat="vfx"]') as HTMLElement).click();
  assert.deepEqual(click.applied, [{ pick: { cat: "vfx", name: "coffee grinder" }, all: false }]);
});

test("an empty box lists nothing, and nothing similar lists only the category rows, with no help or no-match line", options, () => {
  const v = view(MUGS, request("mugs"));
  type(v.input, "");
  assert.equal(v.rows().length, 0);
  assert.equal((v.handle.element.querySelector(".tag-field-list") as HTMLElement).hidden, true);
  assert.equal(v.handle.element.querySelector(".tag-field-empty"), null);
  assert.doesNotMatch(v.handle.element.textContent ?? "", /Type a name|No items yet/);
  type(v.input, "coffee grinder");
  assert.deepEqual(v.rows().map(rowKey), ORDER.map(cat => "new " + cat));
  assert.equal(v.handle.element.querySelector(".tag-field-empty"), null);
  assert.doesNotMatch(v.handle.element.textContent ?? "", /No item matches/);
  const two = view([{ cat: "prop", name: "smugness", mentions: 2 }], request("x"));
  type(two.input, "ug");
  assert.deepEqual(two.rows().map(rowKey), ORDER.map(cat => "new " + cat), "two letters never match inside a name");
});

test("no outcome line under the list, in the field or the change view; the row's arrow is the only sign of a rewrite", options, () => {
  const v = view(MUGS, request("mugs"));
  type(v.input, "blue");
  assert.match(v.rows()[0]?.textContent ?? "", /mugs→blue mug/);
  assert.equal(v.handle.element.querySelector(".tag-field-outcome"), null);
  assert.doesNotMatch(v.handle.element.textContent ?? "", /The script will read|Enter tags|Enter adds/);
  const change = view(PENTAX, request("Pentax K1000", { current: { cat: "gear", name: "Pentax K1000" } }));
  press(change.input, "ArrowDown");
  assert.equal(change.handle.element.querySelector(".tag-field-outcome"), null);
});

test("a greyed-out row gives its reason as title text, item rows and category rows alike", options, () => {
  const v = view(MUGS, request("mugs", { refuses: refusesRewrite("mugs") }));
  type(v.input, "blue");
  const blocked = v.rows().filter(row => row.classList.contains("is-blocked"));
  assert.deepEqual(blocked.map(rowKey), ["blue mug", "new prop", "new location", "new cast", "new gear"]);
  for (const row of blocked) {
    assert.equal(row.getAttribute("aria-disabled"), "true");
    assert.equal(row.title, "This would change the Location around it.");
  }
  assert.equal(rowKey(v.rows()[v.on()] as Element), "new prop", "the highlight stays on the category used last, greyed or not");
  press(v.input, "Enter");
  (v.handle.element.querySelector('.tag-field-new[data-tag-cat="prop"]') as HTMLElement).click();
  assert.deepEqual(v.applied, []);
});

test("tagging controls show a category by icon, label and wrap symbol, never a dot", options, () => {
  const v = view(MUGS, request("mugs"));
  type(v.input, "mug");
  assert.equal(v.handle.element.querySelector(".tag-cat-dot"), null);
  assert.deepEqual(markOf(v.rows()[0]?.querySelector(".tag-field-cat") ?? null), { icon: "prop", label: "Prop", wrap: "[ ]", dot: false });
  assert.deepEqual(v.rows().slice(2).map(row => markOf(row)), ORDER.map((cat, i) => ({ icon: cat, label: LABELS[i], wrap: WRAPS[i], dot: false })));
  const change = view(PENTAX, request("Pentax K1000", { current: { cat: "gear", name: "Pentax K1000" } }));
  assert.equal(change.handle.element.querySelector(".tag-cat-dot"), null);
  assert.deepEqual(Array.from(change.handle.element.querySelectorAll(".tag-field-kind")).map(button => markOf(button)),
    ORDER.map((cat, i) => ({ icon: cat, label: LABELS[i], wrap: WRAPS[i], dot: false })));
});

test("the category strip for a caret outside a word shows icon, label and wrap symbol", options, () => {
  const h = controller("Before  after");
  try {
    h.cell.focus();
    caretAt(h.cell.firstChild as Node, 7);
    assert.equal(h.control.openAtCaret(h.cell, {}), null);
    const strip = win.document.querySelector('.tag-toolbar-picker[aria-hidden="false"]') as HTMLElement;
    assert.equal(strip.querySelector(".tag-cat-dot"), null);
    assert.deepEqual(Array.from(strip.querySelectorAll(".tag-toolbar-choice")).map(choice => markOf(choice)),
      ORDER.map((cat, i) => ({ icon: cat, label: LABELS[i], wrap: WRAPS[i], dot: false })));
  } finally {
    h.control.dispose();
  }
});

test("tagging from the field shows no notice, one mention or a run around it", options, () => {
  const h = controller("We see the mugs on the shelf");
  try {
    h.cell.focus();
    select(h.cell.firstChild as Node, 11, 15);
    assert.equal(h.control.openField(h.cell), null);
    type(fieldInput(), "blue");
    press(fieldInput(), "Enter");
    assert.equal(h.changes.length, 1);
    assert.deepEqual(h.shown, []);
  } finally {
    h.control.dispose();
  }
});

test("the highlight starts on the category used last even when that row is greyed, and Enter there tags nothing", options, () => {
  const refuses = (pick: { cat: string }) => pick.cat === "prop" ? "would change the Location around it" : null;
  const v = openWith([], request("umbrella", { refuses }), "prop");
  for (const typed of ["umbrella", "camera phone"]) {
    if (typed !== "umbrella") type(v.input, typed);
    const on = v.on() as HTMLElement;
    assert.equal(rowKey(on), "new prop", typed + ": the highlight never moves to another category on its own");
    assert.ok(on.classList.contains("is-blocked"));
    assert.equal(on.title, "This would change the Location around it.");
    assert.equal(v.input.getAttribute("aria-activedescendant"), on.id);
  }
  press(v.input, "Enter");
  assert.deepEqual(v.applied, []);
  assert.deepEqual(v.closed, []);
  assert.ok(v.handle.element.isConnected, "the field stays open");
});

test("with no exact name the highlight stays on the last category on every keystroke, similar items above it; Up reaches them", options, () => {
  const v = openWith([{ cat: "prop", name: "tripod", mentions: 2 }], request("stand"), "prop");
  for (const typed of ["r", "ri", "rip", "trip"]) {
    type(v.input, typed);
    assert.equal(rowKey(v.on() as Element), "new prop", "typing “" + typed + "”");
  }
  assert.equal(rowKey(v.rows()[0] as Element), "tripod", "the similar item is listed above");
  type(v.input, "rip");
  press(v.input, "ArrowUp");
  assert.equal(rowKey(v.on() as Element), "tripod");
  press(v.input, "ArrowDown");
  press(v.input, "Enter");
  assert.deepEqual(v.applied, [{ pick: { cat: "prop", name: "rip" }, all: false }], "Enter tags with the name as typed");
  for (const typed of ["tripod", "TriPod"]) {
    const exact = openWith([{ cat: "prop", name: "tripod", mentions: 2 }], request("stand"), "gear");
    type(exact.input, typed);
    assert.equal(rowKey(exact.on() as Element), "tripod", "an exact name, case aside, is highlighted: " + typed);
  }
});

test("Shift+Tab does nothing, on an item row or a category row, and keeps focus in the field", options, () => {
  const v = openWith([{ cat: "cast", name: "Maya Lopez", mentions: 2 }], request("She"), "prop");
  win.document.body.appendChild(win.document.createElement("button"));
  type(v.input, "may");
  press(v.input, "ArrowUp");
  assert.equal(rowKey(v.on() as Element), "Maya Lopez");
  const back = press(v.input, "Tab", true);
  assert.equal(back.defaultPrevented, true, "focus stays in the field");
  assert.equal(v.input.value, "may", "Shift+Tab fills in nothing");
  assert.equal(rowKey(v.on() as Element), "Maya Lopez");
  press(v.input, "Tab");
  assert.equal(v.input.value, "Maya Lopez", "Tab still fills the name in");
});

test("the change-category view points the input at its highlighted category", options, () => {
  const v = view(PENTAX, request("Pentax K1000", { current: { cat: "gear", name: "Pentax K1000" } }));
  const active = () => v.handle.element.querySelector<HTMLElement>(".tag-field-kind.is-on");
  const target = () => v.input.getAttribute("aria-activedescendant");
  assert.equal(active()?.getAttribute("data-tag-cat"), "gear");
  assert.ok(target(), "the input names the highlighted category");
  assert.equal(win.document.getElementById(target() ?? ""), active());
  press(v.input, "ArrowDown");
  assert.equal(active()?.getAttribute("data-tag-cat"), "prop");
  assert.equal(win.document.getElementById(target() ?? ""), active(), "it follows the highlight");
  assert.equal(v.input.getAttribute("aria-controls"), (v.handle.element.querySelector(".tag-field-cats") as HTMLElement).id);
});
