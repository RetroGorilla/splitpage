import "../../../src/test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { ensureCaretSpots, isCaretSpot, passCaretSpot } from "../../../src/features/common/dom.ts";

test("trailing caret: appends exactly one zero-width text node after noneditable markup", () => {
  const container = document.createElement("div");
  container.innerHTML = '<span contenteditable="false">card</span>';
  const card = container.firstChild;
  ensureCaretSpots(container);
  assert.equal(container.childNodes.length, 2);
  assert.equal(container.firstChild, card);
  assert.equal(container.lastChild?.nodeType, 3);
  assert.equal(container.lastChild?.textContent, "\u200b");
  ensureCaretSpots(container);
  assert.equal(container.childNodes.length, 2);
});

test("trailing caret: leaves absent, empty, editable and text endings alone", () => {
  ensureCaretSpots(null);
  ensureCaretSpots(undefined);
  for (const html of ["", "text", "<b>text</b>", '<span contenteditable="true">text</span>']) {
    const container = document.createElement("div");
    container.innerHTML = html;
    ensureCaretSpots(container);
    assert.equal(container.innerHTML, html);
  }
});

const TAG = '<span class="tag-anchor" contenteditable="false">mug</span>';
const spots = (html: string, atStart = false): string => {
  const container = document.createElement("div");
  container.innerHTML = html;
  ensureCaretSpots(container, atStart);
  const once = container.innerHTML;
  ensureCaretSpots(container, atStart);
  assert.equal(container.innerHTML, once);
  return once.replaceAll(TAG, "[mug]").replaceAll("\u200b", "~");
};

test("caret spots: a locked tag gets one after a line break and at the end, and at the start only when asked", () => {
  assert.equal(spots("one<br>" + TAG + " two"), "one<br>~[mug] two");
  assert.equal(spots(TAG + "<br>" + TAG), "[mug]<br>~[mug]~");
  assert.equal(spots(TAG + " two"), "[mug] two");
  assert.equal(spots(TAG + " two", true), "~[mug] two");
  assert.equal(spots("a " + TAG + TAG + " b", true), "a [mug][mug] b");
});

test("caret spots: a tag inside a comment or bold text gets its spots outside that markup", () => {
  assert.equal(spots("one<br><b>" + TAG + "</b>"), "one<br>~<b>[mug]</b>~");
  assert.equal(spots("<b>one<br></b>" + TAG + " two"), "<b>one<br></b>~[mug] two");
  assert.equal(spots('<span class="cmt-anchor"><b>' + TAG + "</b></span>", true), '~<span class="cmt-anchor"><b>[mug]</b></span>~');
});

test("caret spots: a nested tag counts as part of the tag around it", () => {
  const nested = '<span contenteditable="false">red ' + TAG + "</span>";
  assert.equal(spots("one<br>" + nested), 'one<br>~<span contenteditable="false">red [mug]</span>~');
});

test("caret spots: only a lone zero-width character where a spot belongs counts as one", () => {
  const container = document.createElement("div");
  container.innerHTML = "\u200b" + TAG + "<br>\u200b" + TAG + "\u200b";
  const texts = [...container.childNodes].filter((node): node is Text => node.nodeType === 3);
  assert.deepEqual(texts.map(text => isCaretSpot(container, text)), [true, true, true]);
  container.innerHTML = "x<b>\u200b</b>" + TAG + "\u200b y";
  const stray = [container.querySelector("b")?.firstChild, container.lastChild] as Text[];
  assert.deepEqual(stray.map(text => isCaretSpot(container, text)), [false, false]);
});

test("caret spots: an arrow press starts from the far side of the spot, and leaves ordinary text alone", () => {
  const container = document.createElement("div");
  document.body.append(container);
  container.innerHTML = "one<br>" + TAG;
  ensureCaretSpots(container);
  const [first, , before, , after] = [...container.childNodes] as Text[];
  const selection = document.getSelection() as Selection;
  const at = () => [selection.focusNode, selection.focusOffset];
  selection.collapse(container, 4);
  passCaretSpot(selection, true, false);
  assert.deepEqual(at(), [after, 1]);
  passCaretSpot(selection, false, false);
  assert.deepEqual(at(), [after, 0]);
  selection.collapse(first as Text, 1);
  passCaretSpot(selection, true, false);
  assert.deepEqual(at(), [first, 1]);
  selection.setBaseAndExtent(before as Text, 1, before as Text, 1);
  passCaretSpot(selection, false, true);
  assert.deepEqual([selection.anchorOffset, ...at()], [1, before, 0]);
  passCaretSpot(selection, true, false);
  assert.deepEqual(at(), [before, 1]);
  assert.equal(selection.isCollapsed, true);
  selection.setBaseAndExtent(first as Text, 0, before as Text, 0);
  passCaretSpot(selection, true, false);
  assert.deepEqual(at(), [before, 0]);
  assert.equal(selection.anchorNode, first);
  container.remove();
});
