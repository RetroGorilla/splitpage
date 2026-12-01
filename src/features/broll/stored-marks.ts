import { safeHref } from "../../core/document/text-policy.ts";
import { cleanText } from "../../core/text/runs.ts";

const FORMAT_KEYS: Record<string, string> = { STRONG: "b", B: "b", EM: "i", I: "i", U: "u", S: "s", STRIKE: "s", DEL: "s", MARK: "hl" };

interface StoredMarks {
  readonly spans: string;
  readonly formats: Map<string, number>;
}

function atomKey(el: Element): string {
  if (el.tagName === "IMG") return "atom\u0000img";
  if (el.tagName === "A") return "atom\u0000video";
  if (el.classList.contains("broll-key")) return "atom\u0000broll\u0000" + el.getAttribute("data-broll-id");
  return "atom\u0000who\u0000" + el.getAttribute("data-who");
}

function storedMarks(body: Element): StoredMarks {
  const at: (readonly string[])[] = [], formats = new Map<string, number>();
  function add(keys: readonly string[], n: number, atom: string): void {
    for (let k = 0; k < n; k++) at.push(atom ? [...keys.filter(key => !key.startsWith("tag\u0000")), atom] : keys);
  }
  (function walk(node: Node, keys: readonly string[], formatted: readonly string[]) {
    node.childNodes.forEach(function (child) {
      if (child.nodeType === 3) {
        const n = cleanText(String(child.nodeValue || "").replace(/[\r\n]+/g, " ")).length;
        for (const key of formatted) formats.set(key, (formats.get(key) ?? 0) + n);
        add(keys, n, "");
        return;
      }
      if (child.nodeType !== 1) return;
      const el = child as Element, tag = el.tagName, cls = el.classList;
      if (tag === "BR") return;
      if (tag === "IMG" || (tag === "A" && cls.contains("video-embed-card")) ||
        (tag === "SPAN" && (cls.contains("broll-key") || cls.contains("who-anchor")))) {
        for (const key of formatted) formats.set(key, (formats.get(key) ?? 0) + 1);
        add(keys, 1, atomKey(el));
        return;
      }
      let key = "";
      if (tag === "A") key = "href\u0000" + (safeHref(el.getAttribute("href")) ?? "!" + el.getAttribute("href"));
      else if (tag === "SPAN" && cls.contains("tag-anchor")) key = "tag\u0000" + el.getAttribute("data-tag-cat") + "\u0000" + el.getAttribute("data-tag-name");
      else if (tag === "SPAN" && cls.contains("cmt-anchor")) key = "cmt\u0000" + el.getAttribute("data-cmt");
      const format = FORMAT_KEYS[tag];
      walk(el, key ? [...keys, key] : keys, format ? [...formatted, format] : formatted);
    });
  })(body, [], []);
  const spans: string[] = [], open = new Map<string, number>();
  for (let i = 0; i <= at.length; i++) {
    const here = new Set(at[i] ?? []);
    for (const [key, start] of open) if (!here.has(key)) { spans.push(start + "\u0001" + i + "\u0001" + key); open.delete(key); }
    for (const key of here) if (!open.has(key)) open.set(key, i);
  }
  spans.sort();
  return { spans: spans.join("\u0002"), formats };
}

export function storedMarksKept(stored: Element, canonical: Element): boolean {
  const was = storedMarks(stored), now = storedMarks(canonical);
  if (was.spans !== now.spans) return false;
  for (const [key, before] of was.formats) if ((now.formats.get(key) ?? 0) < before) return false;
  return true;
}
