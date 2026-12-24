import { isBlankTagName } from "../../core/production/tags.ts";
import { cappedName } from "../../core/document/text-policy.ts";
import type { TagCategoryId } from "../../core/document/tags.ts";
import { deleteRange, marksAt, replaceText, setMark } from "../../core/text/edits.ts";
import { FORMAT_MARKS, namedTagId, projection, tagNameOf } from "../../core/text/runs.ts";
import type { Marks, Run } from "../../core/text/runs.ts";
import { domToPos } from "../common/cell-dom.ts";
import { isInsideTagOrLink } from "../common/dom.ts";
import { tagCategory } from "../../core/production/looks.ts";
import type { TagChangeBlock } from "../../core/production/tag-word.ts";
import type { PlainTagPorts } from "./ports.ts";

type KeywordText = () => Pick<PlainTagPorts["text"], "fromHtml" | "storedHtmlFromDom">;

export const PLAIN_TAG_KEYWORDS: Record<string, TagCategoryId> = {
  prop: "prop",
  location: "location",
  loc: "location",
  cast: "cast",
  vfx: "vfx",
  gear: "gear",
  sfx: "sound",
  music: "sound"
};

const KEYWORD_AT_END_RE = /(prop|location|loc|cast|vfx|gear|sfx|music):$/i;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
export const ZWSP = String.fromCharCode(0x200B);
export const ZWSP_RE = new RegExp(ZWSP, "g");
const NBSP = String.fromCharCode(0xA0);
const NAME_MAX = 80;

export function matchPlainTagKeyword(before: unknown) {
  const s = String(before == null ? "" : before);
  const m = KEYWORD_AT_END_RE.exec(s);
  if (!m) return null;
  const start = s.length - m[0].length;
  if (start > 0 && WORD_CHAR_RE.test(s.charAt(start - 1))) return null;
  const cat = PLAIN_TAG_KEYWORDS[(m[1] as string).toLowerCase()];
  if (!cat) return null;
  return { cat: cat, keyword: m[0], length: m[0].length };
}

export function plainTagPhrase(typed: unknown) {
  const s = String(typed == null ? "" : typed).replace(ZWSP_RE, "");
  const text = s.trim();
  if (isBlankTagName(text)) return null;
  const lead = s.length - s.replace(/^\s+/, "").length;
  const trail = s.length - s.replace(/\s+$/, "").length;
  const name = cappedName(text.replace(/\s+/g, " "), NAME_MAX);
  return { lead: lead, text: text, trail: trail, name: name };
}

export function applyPlainTag(cell: readonly Run[], from: number, to: number, cat: string, name?: string) {
  const words = projection(cell).slice(from, to);
  const colon = words.indexOf(":");
  if (colon === -1) return null;
  const kw = matchPlainTagKeyword(words.slice(0, colon + 1));
  if (!kw || kw.length !== colon + 1 || kw.cat !== cat) return null;
  const p = plainTagPhrase(words.slice(colon + 1));
  if (!p) return null;
  const tagName = name || p.name;
  const start = from + colon + 1 + p.lead;
  const end = to - p.trail;
  let out = setMark(cell, start, end, "tag", namedTagId(cat, tagName));
  out = deleteRange(out, from, start);
  const at = from + p.text.length;
  const after = projection(out).slice(at);
  if (p.trail && after.length === p.trail && after.indexOf(" ") !== -1) {
    out = replaceText(out, at, at + p.trail, after.replace(/ /g, NBSP));
  }
  return { cell: out, caret: at + p.trail, name: tagName, cat: cat };
}

export function plainTagKeywordAtCaret(cellEl: Element, text: KeywordText) {
  const sel = window.getSelection() as Selection;
  if (!sel.rangeCount || !sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const node = range.startContainer as Text;
  const offset = range.startOffset;
  if (node.nodeType !== 3 || !cellEl.contains(node)) return null;
  if (isInsideTagOrLink(node.parentElement)) return null;

  const raw = node.data.slice(0, offset);
  const tail = KEYWORD_AT_END_RE.exec(raw);
  if (!tail) return null;
  const kwStart = offset - tail[0].length;
  let before = raw.slice(0, kwStart).replace(ZWSP_RE, "");
  if (!before) before = charBeforeNode(cellEl, node, text);
  const kw = matchPlainTagKeyword(before + tail[0]);
  return kw ? { node, offset, kwStart, kw } : null;
}

function charBeforeNode(cellEl: Element, node: Node, text: KeywordText) {
  const pos = domToPos(cellEl, node, 0);
  if (!pos) return "";
  const services = text();
  const html = services.storedHtmlFromDom(cellEl.innerHTML.replace(ZWSP_RE, ""));
  return projection(services.fromHtml(html)).charAt(pos - 1);
}

function plainTagBoundaryMarks(marks: Marks, nested = false) {
  const visual: readonly string[] = FORMAT_MARKS;
  return JSON.stringify(Object.keys(marks).filter(name => !visual.includes(name) && (!nested || (name !== "tag" && name !== "innerTags"))).sort()
    .map(name => [name, marks[name as keyof Marks]]));
}

export function existingPlainTagEnd(cell: readonly Run[], from: number, nested = false) {
  const boundary = plainTagBoundaryMarks(marksAt(cell, from), nested);
  let pos = 0;
  for (const run of cell) {
    const end = pos + (run.atom ? 1 : run.text.length);
    if (end <= from) { pos = end; continue; }
    if (run.atom || (!nested && run.marks.tag) || run.marks.href) return Math.max(from, pos);
    if (plainTagBoundaryMarks(run.marks, nested) !== boundary) return Math.max(from, pos);
    const lineEnd = run.text.indexOf("\n", Math.max(0, from - pos));
    if (lineEnd !== -1) return pos + lineEnd;
    pos = end;
  }
  return pos;
}

export function blockText(block: TagChangeBlock): string {
  if (!("id" in block)) {
    if (block.reason === "media") return "would split the tag at the picture or video";
    return block.reason === "stale" ? "no longer matches the script" : "would make the words differ from the item's name";
  }
  const label = tagCategory(tagNameOf(block.id)?.cat)?.label ?? "";
  if (block.reason === "same-item") return "would put it inside the same " + label + " item";
  if (block.reason === "joins") return "would join the " + label + " tag next to it";
  return "would change the " + label + (block.reason === "around" ? " around it" : " inside it");
}
