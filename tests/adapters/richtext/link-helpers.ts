import assert from "node:assert/strict";
import { jsdomParser } from "./jsdom.mjs";

const Parser: new () => DOMParser = jsdomParser();

export const fixedPointOf = (rt: { sanitize: (html: string) => string }) => (html: string, why?: string): string => {
  const once = rt.sanitize(html);
  assert.equal(rt.sanitize(once), once, (why ?? "") + "\ninput: " + html + "\nonce:  " + once);
  return once;
};

export function linkCount(html: string): number {
  return Array.from(html.matchAll(/<a[\s>]/g)).length;
}

export function nestedLinks(html: string): number {
  let depth = 0, nested = 0;
  for (const m of html.matchAll(/<(\/?)a[\s>]/g)) {
    depth += m[1] ? -1 : 1;
    if (depth > 1) nested++;
  }
  return nested;
}

export function expectedText(html: string): string {
  const doc = new Parser().parseFromString("<!doctype html><body>" + html, "text/html");
  doc.body.querySelectorAll("a.video-embed-card").forEach((c) => { c.remove(); });
  return doc.body.textContent ?? "";
}
