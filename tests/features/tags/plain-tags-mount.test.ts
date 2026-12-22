import test from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { startPlainTags } from "../../../src/features/tags/plain-tags.ts";
import type { PlainTagPorts } from "../../../src/features/tags/ports.ts";
import type { CellEditResult, CellEdit } from "../../../src/application/editing/cell-editing.ts";
import { namedTagId, projection } from "../../../src/core/text/runs.ts";
import type { Run } from "../../../src/core/text/runs.ts";
import { fakeDocument, fakeNotices, fakeSharedCommands, fakeSidePanels, fakeTagSelectionLabels, fakeTextServices } from "../fakes.ts";
import { createRichText } from "../../../src/adapters/richtext/richtext.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";

const win = jsdomWindow() as unknown as Window & typeof globalThis;
const realm = globalThis as unknown as Record<string, unknown>;
realm.window = win;
realm.document = win.document;
realm.CSS = win.CSS;

const ZWSP = String.fromCharCode(0x200B);

function fixture(html: string, model: string | Run[]) {
  win.document.body.innerHTML = '<div id="rows"><div class="cell-editable" data-field="visualText" tabindex="0">' + html + "</div></div>";
  const cell = win.document.querySelector(".cell-editable") as HTMLElement;
  const text = fakeTextServices(win.document);
  const changes: CellEditResult[] = [];
  const ports: PlainTagPorts = {
    panels: fakeSidePanels().sidePanels,
    document: fakeDocument(null).document,
    undo: { breakCoalescing: () => {} },
    cells: {
      edit: (target: Element, change: CellEdit) => {
        assert.equal(target, cell);
        const runs: Run[] = typeof model === "string" ? [{ text: model, marks: {} }] : model;
        const res = change(runs, null);
        if (!res) return null;
        changes.push(res);
        return target;
      },
      open: () => ({ rowId: "r1", field: "visualText", html: "", sel: null })
    },
    text: text.text,
    production: () => ({ entries: () => [] }),
    sharedCommands: fakeSharedCommands(),
    shared: () => false,
    openShared: () => false,
    changeShared: () => "refused",
    labels: fakeTagSelectionLabels().labels,
    occurrence: {
      rename: () => false, keepShared: () => null, follow: () => null, composed: () => {}, commit: () => ({ kind: "noop" }),
      session: { epoch: () => 0, subscribe: () => () => {} },
      repaint: () => {}, notices: fakeNotices().notices
    }
  };
  return { cell, ports, changes, calls: text.calls };
}

function caretAt(node: Node, offset: number): void {
  const range = win.document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = win.getSelection() as Selection;
  sel.removeAllRanges();
  sel.addRange(range);
}

function typedColon(): Pick<InputEvent, "inputType" | "data"> {
  return { inputType: "insertText", data: ":" };
}

test("starter follows whitespace, hands over to the name and clears on cancellation", () => {
  const h = fixture("loc:", "loc:  x");
  const starter = win.document.createElement("div");
  starter.id = "tag-open-starter";
  win.document.body.append(starter);
  const rangePrototype = win.Range.prototype;
  const previous = rangePrototype.getClientRects;
  let reads = 0;
  rangePrototype.getClientRects = () => { reads++; return [{ left: reads * 10, bottom: 20 }] as unknown as DOMRectList; };
  const control = startPlainTags(h.ports);
  try {
    h.cell.focus();
    caretAt(h.cell.firstChild as Node, 4);
    control.maybeOpen(typedColon(), h.cell);
    assert.equal(starter.classList.contains("is-visible"), true);
    assert.equal(starter.dataset.cat, "location");
    const tail = h.cell.querySelector(".plain-tag-keyword")?.nextSibling as Text;
    tail.appendData("  ");
    caretAt(tail, 3);
    control.refresh();
    assert.equal(starter.style.left, "20px");
    tail.appendData("x");
    caretAt(tail, 4);
    control.refresh();
    assert.equal(starter.classList.contains("is-visible"), false);
    assert.equal(reads, 2);
    tail.deleteData(3, 1);
    caretAt(tail, 3);
    control.refresh();
    assert.equal(starter.classList.contains("is-visible"), true);
    control.cancel();
    assert.equal(starter.classList.contains("is-visible"), false);
    assert.equal(h.cell.textContent, "loc:  ");
  } finally {
    control.dispose();
    rangePrototype.getClientRects = previous;
  }
});

test("open tag highlight starts at the first word across formatting nodes", () => {
  const h = fixture("VFX:", "VFX:  flare");
  const css = { highlights: new Map<string, Set<Range>>() };
  const oldCss = win.CSS;
  const oldHighlight = win.Highlight;
  const oldGlobalHighlight = realm.Highlight;
  Object.assign(win, { CSS: css, Highlight: class extends Set<Range> { constructor(range: Range) { super([range]); } } });
  realm.CSS = css;
  realm.Highlight = win.Highlight;
  const control = startPlainTags(h.ports);
  try {
    h.cell.focus();
    caretAt(h.cell.firstChild as Node, 4);
    control.maybeOpen(typedColon(), h.cell);
    const tail = h.cell.querySelector(".plain-tag-keyword")?.nextSibling as Text;
    tail.appendData(" ");
    const strong = win.document.createElement("strong");
    strong.textContent = " flare";
    tail.after(strong);
    caretAt(strong.firstChild as Node, 6);
    control.refresh();
    const range = [...(css.highlights.get("splitpage-open-tag-vfx") ?? [])][0];
    assert.ok(range);
    assert.equal(range.toString(), "flare");
  } finally {
    control.dispose();
    Object.assign(win, { CSS: oldCss, Highlight: oldHighlight });
    realm.CSS = oldCss;
    realm.Highlight = oldGlobalHighlight;
  }
});

test("closed tag refresh and input do not read a selection or decode cell content", () => {
  const h = fixture("Words", "Words");
  const control = startPlainTags(h.ports);
  const getSelection = win.getSelection;
  let reads = 0;
  win.getSelection = () => { reads++; return getSelection.call(win); };
  try {
    control.refresh();
    control.noteInput(h.cell);
    assert.equal(control.beforeWrite(h.cell), null);
    assert.equal(reads, 0);
    assert.deepEqual(h.calls, []);
    h.cell.textContent = "prop:";
    h.cell.focus();
    caretAt(h.cell.firstChild as Node, 5);
    control.maybeOpen(typedColon(), h.cell);
    assert.equal(control.isOpen(), true);
    reads = 0;
    control.refresh();
    assert.ok(reads > 0);
  } finally {
    win.getSelection = getSelection;
    control.dispose();
  }
});

for (const [html, words] of [
  ["VFX: explosion in the background", "explosion in the background"],
  ["VFX: glow <strong>across</strong> the logo", "glow across the logo"],
  ["VFX: glow <em>across</em> the logo", "glow across the logo"],
  ["VFX: glow <u>across</u> the logo", "glow across the logo"],
  ["VFX: glow <s>across</s> the logo", "glow across the logo"],
  ["VFX: glow <mark>across</mark> the logo", "glow across the logo"],
  ['VFX: glow <span class="stage-dir">across</span> the logo', "glow"],
  ['VFX: glow<br><span class="audio-cue">SFX: wind</span>', "glow"],
  ["VFX: flare<br>next line", "flare"],
  ["VFX: flare<br>next paragraph<br>", "flare"],
  ['VFX: rain <span class="tag-anchor" data-tag-cat="prop" data-tag-name="umbrella">umbrella</span> roof', "rain"],
  ['VFX: glow <a href="https://example.com/">link</a> after', "glow"]
] as const) {
  test("immediate Tab tags existing words up to the line boundary: " + html, () => {
    const rich = createRichText({ DOMParser: win.DOMParser, images: { known: () => null, fromDataUrl: () => null }, ids: { id: () => "unused", docId: () => "unused" } });
    const h = fixture(html, rich.decode(html));
    const control = startPlainTags({ ...h.ports, text: { ...h.ports.text, fromHtml: rich.decode, storedHtmlFromDom: rich.storedHtmlFromDom } });
    try {
      h.cell.focus();
      caretAt(h.cell.firstChild as Node, 4);
      control.maybeOpen(typedColon(), h.cell);
      assert.equal(control.isOpen(), true);
      assert.equal(control.close(), true);
      assert.equal(h.changes.length, 1);
      const result = h.changes[0] as CellEditResult;
      assert.deepEqual(result.records, { tags: [{ cat: "vfx", name: words }] });
      assert.equal(result.cell.filter(run => run.marks.tag === namedTagId("vfx", words)).map(run => run.text).join(""), words);
    } finally {
      control.dispose();
    }
  });
}

for (const typed of [" new", " "]) {
  test("typing before existing words keeps Tab's current caret boundary: " + JSON.stringify(typed), () => {
    const h = fixture("VFX: old words", "VFX:" + typed + " old words");
    const control = startPlainTags(h.ports);
    try {
      h.cell.focus();
      caretAt(h.cell.firstChild as Node, 4);
      control.maybeOpen(typedColon(), h.cell);
      const tail = h.cell.querySelector(".plain-tag-keyword")?.nextSibling as Text;
      tail.insertData(1, typed);
      caretAt(tail, 1 + typed.length);
      assert.equal(control.close(), true);
      assert.equal(control.isOpen(), false);
      assert.equal(h.changes.length, typed.trim() ? 1 : 0);
      if (h.changes.length) {
        const result = h.changes[0] as CellEditResult;
        assert.deepEqual(result.records, { tags: [{ cat: "vfx", name: "new" }] });
        assert.equal(projection(result.cell), "new old words");
      }
    } finally {
      control.dispose();
    }
  });
}

test("plain tags mount with fake ports: the keyword opens, Tab edits through the cells port and the listeners hear it", () => {
  const h = fixture("Shot VFX:", "Shot VFX: flare");
  const control = startPlainTags(h.ports);
  try {
    h.cell.focus();
    caretAt(h.cell.firstChild as Node, 9);
    control.maybeOpen(typedColon(), h.cell);
    assert.equal(control.isOpen(h.cell), true);
    assert.equal(control.isOpen(), true);
    const span = h.cell.querySelector(".plain-tag-keyword") as HTMLElement;
    assert.equal(span.textContent, "VFX:");
    assert.equal(control.emptyAtCaret(), true);
    const tail = span.nextSibling as Text;
    assert.equal(tail.data, ZWSP);
    tail.appendData(" flare");
    caretAt(tail, tail.length);
    control.refresh();
    assert.equal(control.isOpen(h.cell), true);
    assert.equal(control.emptyAtCaret(), false);
    let heard = 0;
    const off = control.onTagged(() => { heard++; });
    assert.equal(control.close(), true);
    off();
    assert.equal(heard, 1);
    assert.equal(control.isOpen(), false);
    assert.equal(h.changes.length, 1);
    const change = h.changes[0] as CellEditResult;
    assert.equal(projection(change.cell), "Shot flare");
    assert.deepEqual(change.sel, { from: 10, to: 10 });
    assert.deepEqual(change.records, { tags: [{ cat: "vfx", name: "flare" }] });
    assert.deepEqual(h.calls.map(call => call.method), ["storedHtmlFromDom", "fromHtml"]);
  } finally {
    control.dispose();
  }
});

test("a keyword at the start of a text node reads the character before it through the text port", () => {
  const h = fixture("<b>x</b>VFX:", "xVFX:");
  const control = startPlainTags(h.ports);
  try {
    h.cell.focus();
    caretAt(h.cell.lastChild as Node, 4);
    control.maybeOpen(typedColon(), h.cell);
    assert.equal(control.isOpen(), false);
    assert.deepEqual(h.calls.map((c) => c.method), ["storedHtmlFromDom", "fromHtml"]);
  } finally {
    control.dispose();
  }
});

function suggesting(model: string, names: readonly string[]) {
  const h = fixture("prop:", model);
  win.document.body.insertAdjacentHTML("beforeend",
    '<button id="tag-open-hint"></button><div class="tag-ghost-hint" id="tag-open-ghost"></div>');
  const records = (list: readonly string[]) =>
    migrateRows({ schema: 2, rows: [], productionTags: list.map((name, i) => ({ id: "t_" + i, cat: "prop", name })) }, fakeMigration().ports);
  const held = fakeDocument(records(names));
  const control = startPlainTags({ ...h.ports, document: held.document });
  const setRecords = (list: readonly string[]) => { held.replace(records(list)); };
  h.cell.focus();
  caretAt(h.cell.firstChild as Node, 5);
  control.maybeOpen(typedColon(), h.cell);
  const tail = h.cell.querySelector(".plain-tag-keyword")?.nextSibling as Text;
  const type = (words: string) => {
    tail.appendData(words);
    caretAt(tail, tail.length);
    control.refresh();
  };
  const ghost = win.document.getElementById("tag-open-ghost") as HTMLElement;
  const hint = win.document.getElementById("tag-open-hint") as HTMLElement;
  const shown = () => ghost.classList.contains("is-visible") ? ghost.textContent : null;
  return { ...h, control, type, shown, hint, setRecords };
}

function withCaretRects(run: () => void): void {
  const proto = win.Range.prototype as unknown as Record<string, unknown>;
  Object.defineProperty(proto, "getClientRects", { configurable: true, value: () => [{ left: 30, right: 40, top: 10, bottom: 24, width: 10, height: 14 }] });
  realm.getComputedStyle = win.getComputedStyle.bind(win);
  try { run(); } finally {
    delete proto.getClientRects;
    delete realm.getComputedStyle;
  }
}

test("an open keyword tag suggests an existing name in its category and Tab completes the tag with it", () => {
  withCaretRects(() => {
    const h = suggesting("prop: ca", ["cable tray", "spoon"]);
    try {
      h.type(" ca");
      assert.equal(h.shown(), "ble tray");
      assert.match(h.hint.textContent, /Prop:cable tray/);
      assert.equal(h.control.close(), true);
      assert.equal(h.shown(), null);
      assert.equal(h.changes.length, 1);
      const result = h.changes[0] as CellEditResult;
      assert.deepEqual(result.records, { tags: [{ cat: "prop", name: "cable tray" }] });
      assert.equal(projection(result.cell), "cable tray");
      assert.equal(result.cell.filter(run => run.marks.tag === namedTagId("prop", "cable tray")).map(run => run.text).join(""), "cable tray");
      assert.deepEqual(result.sel, { from: 10, to: 10 });
    } finally {
      h.control.dispose();
    }
  });
});

test("an exact existing name offers no longer one, so Tab reuses the exact record", () => {
  withCaretRects(() => {
    const h = suggesting("prop: cable", ["cable tray", "cable"]);
    try {
      h.type(" cab");
      assert.equal(h.shown(), "le");
      h.type("le");
      assert.equal(h.shown(), null);
      assert.match(h.hint.textContent, /Proptag/);
      assert.equal(h.control.close(), true);
      assert.deepEqual((h.changes[0] as CellEditResult).records, { tags: [{ cat: "prop", name: "cable" }] });
      assert.equal(projection((h.changes[0] as CellEditResult).cell), "cable");
    } finally {
      h.control.dispose();
    }
  });
});

test("Tab takes the record that is shown even after a shorter match is added", () => {
  withCaretRects(() => {
    const h = suggesting("prop: ca", ["cable tray"]);
    try {
      h.type(" ca");
      assert.equal(h.shown(), "ble tray");
      h.setRecords(["cable tray", "cab"]);
      assert.equal(h.control.close(), true);
      assert.equal(h.changes.length, 1);
      assert.deepEqual((h.changes[0] as CellEditResult).records, { tags: [{ cat: "prop", name: "cable tray" }] });
      assert.equal(projection((h.changes[0] as CellEditResult).cell), "cable tray");
    } finally {
      h.control.dispose();
    }
  });
});

test("Tab on a suggestion whose record is gone shows the current state instead of creating a record", () => {
  withCaretRects(() => {
    const h = suggesting("prop: ca", ["cable tray"]);
    try {
      h.type(" ca");
      assert.equal(h.shown(), "ble tray");
      h.setRecords(["cab"]);
      assert.equal(h.control.close(), true);
      assert.equal(h.changes.length, 0);
      assert.equal(h.control.isOpen(), true);
      assert.equal(h.shown(), "b");
      assert.match(h.hint.textContent, /Prop:cab/);
      h.setRecords([]);
      assert.equal(h.control.close(), true);
      assert.equal(h.changes.length, 0);
      assert.equal(h.shown(), null);
      assert.match(h.hint.textContent, /Proptag/);
      assert.equal(h.control.close(), true);
      assert.deepEqual((h.changes[0] as CellEditResult).records, { tags: [{ cat: "prop", name: "ca" }] });
    } finally {
      h.control.dispose();
    }
  });
});

test("one repaint reads all layout before it writes any style", () => {
  withCaretRects(() => {
    const h = suggesting("prop: ca", ["cable tray"]);
    const log: string[] = [];
    const proto = win.HTMLElement.prototype as unknown as Record<string, unknown>;
    const ghost = win.document.getElementById("tag-open-ghost") as HTMLElement;
    const offsetWidth = Object.getOwnPropertyDescriptor(proto, "offsetWidth");
    Object.defineProperty(proto, "offsetWidth", { configurable: true, get: () => { log.push("read"); return 0; } });
    const realStyle = win.getComputedStyle.bind(win);
    realm.getComputedStyle = (el: Element) => { log.push("read"); return realStyle(el); };
    const textContent = Object.getOwnPropertyDescriptor(win.Node.prototype, "textContent");
    Object.defineProperty(ghost, "textContent", { configurable: true, set: (v: string) => { log.push("write"); textContent?.set?.call(ghost, v); }, get: (): string | null => textContent?.get?.call(ghost) as string | null });
    try {
      h.type(" ca");
      assert.equal(h.shown(), "ble tray");
      const firstWrite = log.indexOf("write");
      assert.ok(firstWrite > 0);
      assert.equal(log.lastIndexOf("read") < firstWrite, true, log.join(","));
    } finally {
      if (offsetWidth) Object.defineProperty(proto, "offsetWidth", offsetWidth);
      else delete proto.offsetWidth;
      h.control.dispose();
    }
  });
});

test("Escape hides the suggestion, keeps the tag open, and Tab then makes the typed name", () => {
  withCaretRects(() => {
    const h = suggesting("prop: ca", ["cable tray"]);
    try {
      h.type(" ca");
      assert.equal(h.control.dismissSuggestion(), true);
      assert.equal(h.shown(), null);
      assert.equal(h.control.isOpen(), true);
      assert.match(h.hint.textContent, /Proptag/);
      h.control.refresh();
      assert.equal(h.shown(), null, "a repaint at the same text keeps it hidden");
      assert.equal(h.control.dismissSuggestion(), false, "a second Escape is left to cancel the tag");
      assert.equal(h.control.close(), true);
      assert.deepEqual((h.changes[0] as CellEditResult).records, { tags: [{ cat: "prop", name: "ca" }] });
      assert.equal(projection((h.changes[0] as CellEditResult).cell), "ca");
    } finally {
      h.control.dispose();
    }
  });
});

test("a dismissed suggestion comes back once more is typed, and goes when the words stop matching", () => {
  withCaretRects(() => {
    const h = suggesting("prop: cax", ["cable tray"]);
    try {
      h.type(" ca");
      h.control.dismissSuggestion();
      h.type("b");
      assert.equal(h.shown(), "le tray");
      h.type("x");
      assert.equal(h.shown(), null);
      assert.equal(h.control.dismissSuggestion(), false);
    } finally {
      h.control.dispose();
    }
  });
});

test("dispose puts an open keyword back and a second mount starts closed", () => {
  const h = fixture("Shot VFX:", "Shot VFX:");
  const first = startPlainTags(h.ports);
  h.cell.focus();
  caretAt(h.cell.firstChild as Node, 9);
  first.maybeOpen(typedColon(), h.cell);
  assert.equal(first.isOpen(h.cell), true);
  first.dispose();
  first.dispose();
  assert.equal(h.cell.querySelector(".plain-tag-keyword"), null);
  assert.equal(h.cell.textContent, "Shot VFX:");
  const second = startPlainTags(h.ports);
  try {
    assert.equal(second.isOpen(), false);
    assert.equal(second.close(), false);
    assert.equal(h.changes.length, 0);
  } finally {
    second.dispose();
  }
});
