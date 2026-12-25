import { beatPos, headingPos } from "../../../src/core/flow/flow.ts";
import type { FlowDoc, FlowPos, FlowRow } from "../../../src/core/flow/flow.ts";
import type { DocumentScene } from "../../../src/core/document/scenes.ts";
import { toHtml } from "../../../src/core/text/html.ts";
import { projection } from "../../../src/core/text/runs.ts";
import type { Run } from "../../../src/core/text/runs.ts";
import type { createFlowLoadRuntime } from "./load.ts";

type Cells = (html: string | null | undefined) => readonly Run[];

export const row = (id: string, audioText: string, visualText = "") => ({ id, audioText, visualText });
export const scene = (id: string, firstSceneId: string, name = "Title") => ({ id, firstSceneId, name });
export const marked = (word: string) => '<span class="cmt-anchor" data-cmt="quote">' + word + "</span>";

function random(seed: number): (limit: number) => number {
  let state = seed;
  return limit => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state % limit; };
}

export function seededDocument(seed: number): { doc: FlowDoc; pick: (limit: number) => number } {
  const pick = random(seed);
  const rows: FlowRow[] = [];
  const comments: { id: string; rowId: string; field: string; body: string; kind: string; anchorId: string }[] = [];
  for (let i = 0, count = 1 + pick(10); i < count; i++) {
    const id = "r" + i, cmt = "c" + i;
    const text = ["", "Alpha beta.", "Two words", "Third!", "x\ny", " leading ", "A😀B?"][pick(7)] as string;
    const runs: Run[] = text ? [{ text, marks: { ...(pick(2) ? { b: true } : {}), ...(pick(2) ? { cmt: [cmt] } : {}) } }] : [];
    const audioText = toHtml(runs);
    rows.push({ id, audioText, visualText: pick(2) ? "Street" : "", status: ["todo", "ready", "shot"][pick(3)],
      ...(pick(3) === 0 ? { paragraphStart: true } : {}) });
    comments.push({ id: cmt, rowId: id, field: "audioText", body: "Keep", kind: "anchor", anchorId: cmt });
  }
  const sections = rows.filter((_, i) => i === 0 || pick(4) === 0).map((row, i) => ({ id: "s" + i, name: "Scene " + i, firstSceneId: row.id }));
  return { doc: { rows, sections: pick(2) ? sections : undefined, comments }, pick };
}

export function beatOffsets(row: FlowRow, cells: Cells): number[] {
  const out = [0];
  for (const point of projection(cells(row.audioText))) out.push((out[out.length - 1] as number) + point.length);
  return out;
}

export function referenceCase(seed: number, cells: Cells): { doc: FlowDoc; positions: FlowPos[]; pick: (limit: number) => number } {
  let state = seed;
  const pick = (limit: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor(state / 65536) % limit; };
  const rows = Array.from({ length: 1 + pick(6) }, (_, i) => ({ ...row("r" + i, ["", "Alpha", "<strong>Body</strong>", marked("Quote")][pick(4)] as string, ["", "Visual", marked("Visual")][pick(3)] as string),
    ...(pick(3) === 0 ? { paragraphStart: true } : {}), ...(pick(5) === 0 ? { imageRef: { sha256: "a".repeat(64), width: 1, height: 1, mime: "image/png" }, imageName: "Picture" } : {}) }));
  const names = ["Opening " + seed, "Room (night)", "Two  words", "Caf\u00e9", "Scene's end"];
  const sections: DocumentScene[] = rows.filter((_, i) => i === 0 ? !!pick(2) : pick(3) === 0).map((beat, i) => scene("s" + i, beat.id, names[(seed + i) % names.length] as string));
  const comment = { id: "thread", anchorId: "quote", rowId: rows[pick(rows.length)]?.id, kind: "anchor", field: "audioText", body: "<em>Keep " + seed + "</em>",
    author: "Adam", resolved: !!(seed % 2), createdAt: "2026-11-01T00:00:00Z", replies: [{ id: "reply", body: "Reply " + seed, author: "Sam" }] };
  const doc: FlowDoc = { rows, sections, comments: [comment] };
  const positions: FlowPos[] = rows.flatMap(beat => {
    const length = cells(beat.audioText).reduce((n, run) => n + run.text.length, 0);
    return [beatPos(beat.id, 0), beatPos(beat.id, Math.floor(length / 2)), beatPos(beat.id, length)];
  });
  for (const section of sections) positions.push(headingPos(section.id, 0), headingPos(section.id, Math.floor(section.name.length / 2)), headingPos(section.id, section.name.length));
  return { doc, positions, pick };
}

export function typingCase(seed: number) {
  const text = "Narration" + seed;
  const offset = 1 + seed % (text.length - 1);
  const removedImage = { sha256: "a".repeat(64), mime: "image/png", width: 1, height: 1 };
  const keptImage = { sha256: "b".repeat(64), mime: "image/png", width: 1, height: 1 };
  const rows = [{ id: "p", audioText: "Before" }, { id: "a", audioText: "Selected", visualText: "Removed", status: "shot", paragraphStart: true,
    imageRef: removedImage, moreImages: [{ imageRef: removedImage }] },
    { id: "b", audioText: text, visualText: "Kept", status: "ready", paragraphStart: true, imageRef: keptImage }, { id: "z", audioText: "After" }];
  const from = beatPos("a", 0), to = beatPos("b", offset);
  return { text, offset, keptImage, rows, from, to };
}

export function galleryCase(seed: number, load: ReturnType<typeof createFlowLoadRuntime>["load"]) {
  const image = { sha256: "a".repeat(64), width: 1, height: 1, mime: "image/png" };
  const mode = (seed - 1) % 7, count = 1 + Math.floor((seed - 1) / 7);
  const same = mode < 4;
  const secondHref = "https://example.com/" + (same ? mode === 3 ? 1 : 0 : count);
  const firstPoster = mode !== 1 && mode !== 4 && mode !== 6;
  const secondPoster = mode !== 0 && mode !== 6;
  const links = Array.from({ length: count }, (_, i) => ({ href: "https://example.com/" + i, ...(i === 0 && firstPoster ? { poster: true } : {}) }));
  const second = { href: secondHref, ...(secondPoster ? { poster: true } : {}) };
  const doc = load({ rows: [{ id: "a", imageRef: image, imageLinks: links }, { id: "b", imageRef: image, imageLinks: [second] }] });
  return { mode, count, links, second, doc };
}
