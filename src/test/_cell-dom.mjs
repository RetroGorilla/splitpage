import assert from "node:assert/strict";
import { liveSession } from "../bootstrap/wiring/session-owner.ts";

export function lastText(el) {
  const walker = document.createTreeWalker(el, 4);
  let last = null;
  while (walker.nextNode()) last = walker.currentNode;
  return last;
}

export function textNodeAt(el, offset) {
  const walker = document.createTreeWalker(el, 4);
  let at = 0;
  while (walker.nextNode()) {
    const n = walker.currentNode;
    if (offset <= at + n.data.length) return [n, offset - at];
    at += n.data.length;
  }
  return null;
}

export function caretAt(node, offset) {
  const r = document.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

export function select(el, from, to) {
  el.focus();
  const text = lastText(el);
  const r = document.createRange();
  r.setStart(text, from);
  r.setEnd(text, to);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(r);
}

export function selectAll(el) {
  const r = document.createRange();
  r.selectNodeContents(el);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

export function input(el, data, extra) {
  el.dispatchEvent(new window.InputEvent("input", Object.assign({ bubbles: true, inputType: "insertText", data }, extra || {})));
}

export function typeChar(el, ch, extra) {
  (el.matches(".wr-beat") ? document.getElementById("writer-doc") : el).focus();
  const node = lastText(el);
  node.data += ch;
  caretAt(node, node.data.length);
  input(el, ch, extra);
}

export function click(el) {
  assert.ok(el, "the control is on the page");
  el.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
}

export function pressKey(el, name, mods) {
  const ev = new window.KeyboardEvent("keydown", Object.assign({ key: name, bubbles: true, cancelable: true }, mods || {}));
  el.dispatchEvent(ev);
  return ev;
}

export function keyDown(target, init) {
  const e = new window.KeyboardEvent("keydown", Object.assign({ bubbles: true, cancelable: true }, init));
  target.dispatchEvent(e);
  return e;
}

export function clipEvent(type, el, data) {
  const store = Object.assign({}, data || {});
  const ev = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, "clipboardData", {
    value: { getData: (t) => store[t] || "", setData: (t, v) => { store[t] = v; }, files: [], types: Object.keys(store) }
  });
  el.dispatchEvent(ev);
  return { store, prevented: ev.defaultPrevented };
}

export function clip(type, el, data) {
  return clipEvent(type, el, data).store;
}

export function selectText(el, from, to) {
  const r = document.createRange();
  r.setStart(...textNodeAt(el, from));
  r.setEnd(...textNodeAt(el, to));
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

export function watch() {
  const seen = [];
  const stop = liveSession().subscribe((c) => seen.push(c));
  return { seen, stop };
}
