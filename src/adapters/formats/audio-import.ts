import { exportServices } from "../../application/export/services.ts";
import { plainText } from "../../core/document/text-policy.ts";
import { flattenCues, importCues } from "../../core/text/cues.ts";
import { importDirections } from "../../core/text/directions.ts";
import { setMark } from "../../core/text/edits.ts";
import { toHtml } from "../../core/text/html.ts";
import { cellLength } from "../../core/text/runs.ts";

export const LITERAL_PAREN_HTML = "&#40;";

export function audioDirectionsHtml(html: string, typed?: Parameters<typeof importDirections>[1], word?: { markedOnly: boolean }): string {
  if (!html) return html;
  const literals = !!word && html.includes(LITERAL_PAREN_HTML);
  const dirs = html.includes("((") || html.includes("stage-dir") || literals;
  const cues = /(sfx|music)[ \t\u00a0]*:/i.test(plainText(html)) || (!!word && html.indexOf("audio-cue") !== -1);
  if (!dirs && !cues) return html;
  // why: the direction reader needs a non-parenthesis for each protected opening delimiter until it has finished.
  let marker = 0xf0000;
  if (literals) while (html.includes(String.fromCodePoint(marker))) marker++;
  const guard = String.fromCodePoint(marker);
  let c = exportServices().fromHtml(literals ? html.replaceAll(LITERAL_PAREN_HTML, guard) : html);
  if (dirs) c = importDirections(c, typed);
  if (cues) c = word ? importCues(c, true, wordCueLines(html, word.markedOnly)) : importCues(c);
  return literals ? toHtml(c).replaceAll(guard, "(") : toHtml(c);
}

function wordCueLines(html: string, markedOnly: boolean): (boolean | undefined)[] {
  const unmarked = markedOnly ? false : undefined;
  const lines: (boolean | undefined)[] = [unmarked];
  const root = exportServices().inertBody(html);
  if (!(root instanceof Element)) throw new Error("Export inertBody must return an element");
  (function walk(node: Node, cue: boolean): void {
    node.childNodes.forEach(function (child) {
      if (child.nodeType === 3) { if (cue && child.nodeValue) lines[lines.length - 1] = true; return; }
      if (child.nodeType !== 1) return;
      const el = child as Element;
      if (el.tagName === "BR") { lines.push(unmarked); return; }
      walk(el, cue || el.classList.contains("audio-cue"));
    });
  })(root, false);
  return lines;
}

export function noDirectionsHtml(html: string): string {
  if (!html || (html.indexOf("stage-dir") === -1 && html.indexOf("audio-cue") === -1)) return html;
  const c = exportServices().fromHtml(html);
  return toHtml(flattenCues(setMark(c, 0, cellLength(c), "dir", false)));
}
