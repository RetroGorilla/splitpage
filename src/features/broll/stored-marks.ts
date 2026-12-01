import { safeHref } from "../../core/document/text-policy.ts";
import { cleanText } from "../../core/text/runs.ts";

const FORMAT_KEYS: Record<string, string> = { STRONG: "b", B: "b", EM: "i", I: "i", U: "u", S: "s", STRIKE: "s", DEL: "s", MARK: "hl" };

function markCounts(body: Element): Map<string, number> {
  const counts = new Map<string, number>();
  function add(keys: readonly string[], n: number, atom: boolean): void {
    if (!n) return;
    for (const key of keys) if (!atom || !key.startsWith("tag\u0000")) counts.set(key, (counts.get(key) ?? 0) + n);
  }
  (function walk(node: Node, keys: readonly string[]) {
    node.childNodes.forEach(function (child) {
      if (child.nodeType === 3) {
        add(keys, cleanText(String(child.nodeValue || "").replace(/[\r\n]+/g, " ")).length, false);
        return;
      }
      if (child.nodeType !== 1) return;
      const el = child as Element, tag = el.tagName, cls = el.classList;
      if (tag === "BR") return;
      if (tag === "IMG" || (tag === "A" && cls.contains("video-embed-card")) ||
        (tag === "SPAN" && (cls.contains("broll-key") || cls.contains("who-anchor")))) {
        add(keys, 1, true);
        return;
      }
      let key = FORMAT_KEYS[tag] ?? "";
      if (tag === "A") key = "href\u0000" + (safeHref(el.getAttribute("href")) ?? "!" + el.getAttribute("href"));
      else if (tag === "SPAN" && cls.contains("tag-anchor")) key = "tag\u0000" + el.getAttribute("data-tag-cat") + "\u0000" + el.getAttribute("data-tag-name");
      else if (tag === "SPAN" && cls.contains("cmt-anchor")) key = "cmt\u0000" + el.getAttribute("data-cmt");
      walk(el, key ? [...keys, key] : keys);
    });
  })(body, []);
  return counts;
}

export function storedMarksKept(stored: Element, canonical: Element): boolean {
  const was = markCounts(stored), now = markCounts(canonical);
  for (const key of new Set([...was.keys(), ...now.keys()])) {
    const before = was.get(key) ?? 0, after = now.get(key) ?? 0;
    if (key.includes("\u0000") ? before !== after : after < before) return false;
  }
  return true;
}
