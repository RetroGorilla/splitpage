import { bootApp, closeApp } from "./_app-boot.mjs";
import { after } from "node:test";
import { soloUndo } from "./_solo-undo.mjs";

await bootApp();
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { currentDocument } = await import("../bootstrap/wiring/session-owner.ts");
export const writer = await import("../features/writer/writer.ts");
const { viewFlags } = await import("../bootstrap/wiring/preferences-owner.ts");
const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { cancelPlainTag } = await import("../features/tags/plain-tags.ts");
const { isBlankTagName } = await import("../core/production/tags.ts");
const { storedHtmlFromDom } = await import("../bootstrap/richtext.ts");
const { loadTestDocument } = await import("./_document.mjs");
after(closeApp);
export const tag = (cat, name, text) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${text ?? name}</span>`;
let opened = 0;
export async function open(rows, records_) {
  if (viewFlags().writerOpen()) writer.closeWriter();
  cancelPlainTag();
  const doc = Object.assign({ schema: 2, paragraphsDecided: true, title: "Tag wraps", rows }, records_);
  const file = new File([buildSplitpageFile(exportDocumentOf(migrateRows(doc)))], "wraps-" + (++opened) + ".splitpage", { lastModified: opened });
  await openDocument({ kind: "file", file: file, handle: null, options: { skipSnapshot: true } });
  soloUndo.flush();
}
export const cellOf = (id, field) => document.querySelector('#rows .cell-editable[data-id="' + id + '"][data-field="' + field + '"]');
export const field = (id, name) => currentDocument().rows.find((r) => r.id === id)[name];
export const records = () => currentDocument().productionTags.map((t) => [t.cat, t.name]);
export function lastText(el) {
  const walker = document.createTreeWalker(el, 4);
  let last = null;
  while (walker.nextNode()) last = walker.currentNode;
  if (!last) { last = document.createTextNode(""); el.appendChild(last); }
  return last;
}
export function caretAt(node, offset) {
  const r = document.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(r);
}
export function typeChar(el, ch) {
  el.focus();
  const node = lastText(el);
  node.data += ch;
  caretAt(node, node.data.length);
  el.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }));
}
export function type(el, text) { for (const ch of text) typeChar(el, ch); }
export function key(el, name, mods) {
  const event = new window.KeyboardEvent("keydown", Object.assign({ key: name, bubbles: true, cancelable: true }, mods || {}));
  el.dispatchEvent(event);
  return event;
}
export const wrapTags = (el) => [...el.querySelectorAll(".tag-anchor")].filter((a) => a.getAttribute("data-tag-name") !== "lamp")
  .map((a) => [a.getAttribute("data-tag-cat"), a.textContent]);
export function appendStored(html, rowId = "r1") {
  const doc = structuredClone(currentDocument());
  const row = doc.rows.find(row => row.id === rowId);
  row.visualText = storedHtmlFromDom(row.visualText + html);
  loadTestDocument(doc);
  soloUndo.flush();
}
export function typeAt(el, where, text) {
  for (const ch of text) {
    el.focus();
    const edge = where === "before" ? el.firstChild : el.lastChild;
    const node = edge && edge.nodeType === 3 ? edge
      : where === "before" ? el.insertBefore(document.createTextNode(""), el.firstChild) : el.appendChild(document.createTextNode(""));
    node.data += ch;
    caretAt(node, node.data.length);
    el.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }));
  }
}
const MAIN_WRAPS = { "]": ["[", "prop", false], "}": ["{", "location", false], "^": ["^", "cast", true], "~": ["~", "vfx", false],
  "|": ["|", "sound", true], ">": ["<", "gear", false] };
const MAIN_SHORTCUT_CHARS = "[]{}~<>";
function mainInsideOpenWrap(data, before, offset) {
  for (let i = before; i >= Math.max(0, offset - 61); i--) {
    const c = data.charAt(i);
    if (MAIN_SHORTCUT_CHARS.indexOf(c) === -1) continue;
    const rule = Object.values(MAIN_WRAPS).find(([o]) => o === c);
    return !!rule && !(c === "~" && data.charAt(i - 1) === c);
  }
  return false;
}
export function mainWrapAt(data) {
  const close = data.charAt(data.length - 1), rule = MAIN_WRAPS[close];
  if (!rule || data.length < 2) return null;
  const [opener, cat, inner] = rule, offset = data.length;
  const openAt = data.lastIndexOf(opener, offset - 2);
  if (openAt === -1 || (opener === close && data.charAt(openAt - 1) === opener)) return null;
  if (inner && mainInsideOpenWrap(data, openAt - 1, offset)) return null;
  const phrase = data.slice(openAt + 1, offset - 1);
  if (isBlankTagName(phrase.trim()) || phrase.length > 60 || [...phrase].some((c) => MAIN_SHORTCUT_CHARS.includes(c))) return null;
  return { cat: cat, name: phrase.trim(), openAt: openAt, inner: inner };
}
export const cp = String.fromCodePoint;
const MARK = /\p{M}/u;
const JOINERS_AND_SELECTORS = [[0x200C, 0x200D], [0xFE00, 0xFE0F], [0xE0100, 0xE01EF], [0x1F3FB, 0x1F3FF], [0xE0020, 0xE007F]];
const EMOJI_STYLE = [cp(0xFE0F), cp(0x20E3)];
const decorates = (c) => MARK.test(c) || JOINERS_AND_SELECTORS.some(([from, to]) => c.codePointAt(0) >= from && c.codePointAt(0) <= to);
function baseOf(chars) {
  let emoji = false;
  for (const c of chars) {
    if (!decorates(c)) return { base: c, emoji: emoji };
    if (EMOJI_STYLE.includes(c)) emoji = true;
  }
  return { base: "", emoji: emoji };
}
export function approvedPlain(data, wrap, before) {
  if (!wrap.inner) return false;
  const phrase = [...data.slice(wrap.openAt + 1, data.length - 1)];
  if (/\s/.test(baseOf(phrase).base) || /\s/.test(baseOf(phrase.reverse()).base)) return true;
  const glued = baseOf([...before + data.slice(0, wrap.openAt)].reverse());
  return !glued.emoji && /[\p{L}\p{N}]/u.test(glued.base);
}
