import type { DocumentView } from "../../application/session/document-session.ts";
import type { BeatNumber } from "../../core/document/numbering.ts";
import { cssAttr, ensureCaretSpots } from "../common/dom.ts";
import { replaceKeepingLinkBox } from "../common/link-popover.ts";
import { holdPartFocus, keepMenuOpen } from "./part-focus.ts";
import { beatGutterNumber, planBeatLabels, replaceRowMeta, rowGutterHtml, type GutterParts } from "./row-gutter.ts";

declare const SPLITPAGE_TEST_HOOKS: boolean | undefined;

type Row = DocumentView["rows"][number];
type PatchedPart = "gutter" | "visualText" | "audioText" | "media";

export interface RowParts {
  readonly row: Row;
  readonly cls: string;
  readonly gutter: GutterParts;
  readonly media: string;
  visualText: string;
  audioText: string;
}

export interface SignedRow extends Element {
  __splitpageRowSig?: RowParts;
}

interface RowPatch {
  readonly peer: boolean;
  readonly p: RowParts;
  readonly renumber: (() => void) | null;
  readonly parts: { readonly key: PatchedPart; readonly el: Element; readonly fresh: Element }[];
}

interface RowPatchParts {
  readonly rowParts: (row: Row) => RowParts;
  readonly nodeFromHtml: (html: string) => Element;
  readonly personColour: (row: Row) => string;
  readonly writerOpen: () => boolean;
  readonly rowPainted: () => void;
  readonly cellPainted: () => void;
  readonly noteInspection?: () => void;
}

export const ROW_SIG = "__splitpageRowSig";
export const PATCHED_PARTS: readonly PatchedPart[] = ["gutter", "media", "visualText", "audioText"];

export function childWithClass(el: Element | null, cls: string): Element | null {
  if (!el) return null;
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
    if (c.classList.contains(cls)) return c;
  }
  return null;
}

function rowPartEl(rowEl: Element, part: PatchedPart): Element | null {
  if (part === "gutter") return childWithClass(rowEl, "gutter");
  if (part === "media") return childWithClass(childWithClass(rowEl, "visual-cell"), "visual-media");
  if (part === "visualText") return childWithClass(childWithClass(rowEl, "visual-cell"), "field-wrap");
  return childWithClass(childWithClass(rowEl, "audio-cell"), "field-wrap");
}

function resetRowShell(rowEl: Element, cls: string): void {
  if (rowEl.classList.contains("is-setting-length") && rowEl.querySelector(".row-read-input")) cls += " is-setting-length";
  // why: a co-writer's typing repaints the table while a beat is being dragged, and only the drag may end itself
  for (const held of ["is-dragging", "drop-before", "drop-after"]) if (rowEl.classList.contains(held)) cls += " " + held;
  if (rowEl.className !== cls) rowEl.className = cls;
  for (let i = rowEl.attributes.length - 1; i >= 0; i--) {
    const name = (rowEl.attributes[i] as Attr).name;
    if (name !== "class" && name !== "data-id" && name !== "draggable") rowEl.removeAttribute(name);
  }
  const vc = childWithClass(rowEl, "visual-cell");
  if (vc && vc.className !== "cell visual-cell") vc.className = "cell visual-cell";
  const ac = childWithClass(rowEl, "audio-cell");
  if (ac && ac.className !== "cell audio-cell") ac.className = "cell audio-cell";
}

function sameRecord(drawn: Row, row: Row): boolean {
  if (drawn === row) return true;
  const was = drawn as Readonly<Record<string, unknown>>, now = row as Readonly<Record<string, unknown>>;
  const keys = Object.keys(now);
  return keys.length === Object.keys(was).length && keys.every(key => was[key] === now[key] ||
    typeof now[key] === "object" && JSON.stringify(was[key]) === JSON.stringify(now[key]));
}

export function createRowPatcher(input: RowPatchParts) {
  function planRowPatch(rowEl: SignedRow, row: Row, peer: boolean): RowPatch | null {
    const sig = rowEl[ROW_SIG];
    if (!sig) return null;
    const p = input.rowParts(row);
    if (typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) input.noteInspection?.();
    let renumber: RowPatch["renumber"] = null;
    const parts: RowPatch["parts"][number][] = [];
    for (let i = 0; i < PATCHED_PARTS.length; i++) {
      const k = PATCHED_PARTS[i] as PatchedPart;
      if (k === "gutter" && sig.gutter.st === p.gutter.st && sig.gutter.meta === p.gutter.meta) {
        if (sig.gutter.num === p.gutter.num) continue;
        renumber = planBeatLabels(childWithClass(rowEl, "gutter"), p.gutter, peer);
        if (renumber) continue;
      }
      if (sig[k] === p[k]) continue;
      const old = rowPartEl(rowEl, k);
      if (!old) return null;
      const fresh = input.nodeFromHtml(k === "gutter" ? rowGutterHtml(row, p.gutter) : p[k]);
      if (k === "visualText" || k === "audioText") ensureCaretSpots(fresh.querySelector(".cell-editable"));
      parts.push({ key: k, el: old, fresh: fresh });
    }
    return { p, parts, renumber, peer };
  }

  function commitRowPatch(rowEl: SignedRow, patch: RowPatch): boolean {
    resetRowShell(rowEl, patch.p.cls);
    patch.renumber?.();
    patch.parts.forEach(function (part) {
      const returnFocus = holdPartFocus(part.el);
      if (patch.peer) keepMenuOpen(part.el, part.fresh);
      if (part.key === "gutter") {
        const start = childWithClass(childWithClass(part.el, "row-head"), "row-start")?.textContent;
        const freshStart = childWithClass(childWithClass(part.fresh, "row-head"), "row-start");
        if (start && freshStart) freshStart.textContent = start;
      }
      replaceKeepingLinkBox(part.el, part.fresh);
      if (part.key === "visualText" || part.key === "audioText") {
        input.cellPainted();
      } else if (!input.writerOpen()) {
        returnFocus?.(part.fresh);
      }
    });
    if (rowEl.querySelector(".row-menu:not([hidden])")) rowEl.classList.add("has-menu-open");
    rowEl[ROW_SIG] = patch.p;
    const touched = !!patch.renumber || patch.parts.length > 0;
    if (touched) input.rowPainted();
    return touched;
  }

  function commitShell(rowEl: Element, cls: string): void {
    resetRowShell(rowEl, cls);
    if (rowEl.querySelector(".row-menu:not([hidden])")) rowEl.classList.add("has-menu-open");
  }

  function planUnchangedBeat(rowEl: SignedRow, row: Row, beat: BeatNumber | undefined, peer: boolean, now: number): (() => void) | null {
    const sig = rowEl[ROW_SIG];
    // why: typing and stamps can change a beat without a table paint, so its drawn record must still match
    if (!sig || !beat || !sameRecord(sig.row, row) || sig.gutter.stampExpires <= now || sig.gutter.colour !== input.personColour(row)) return null;
    const number = beatGutterNumber(beat);
    if (sig.gutter.num === number.num) return () => { commitShell(rowEl, sig.cls); };
    const gutter = { ...sig.gutter, ...number };
    const relabel = planBeatLabels(childWithClass(rowEl, "gutter"), gutter, peer);
    return relabel && (() => {
      commitShell(rowEl, sig.cls);
      relabel();
      rowEl[ROW_SIG] = { ...sig, gutter };
      input.rowPainted();
    });
  }

  return { planRowPatch, commitRowPatch, planUnchangedBeat };
}

export function patchRowStamps(
  rowsEl: Element | null,
  doc: DocumentView | null,
  ids: readonly (string | null)[],
  gutterOf: (row: Row) => GutterParts
): void {
  if (!doc || !rowsEl) return;
  ids.forEach(function (id) {
    const row = doc.rows.find(held => held.id === id);
    const rowEl: SignedRow | null = rowsEl.querySelector(':scope > .row[data-id="' + cssAttr(id) + '"]');
    const sig = rowEl?.[ROW_SIG];
    if (!row || !rowEl || !sig) return;
    const { meta, colour, stampExpires } = gutterOf(row);
    if (sig.gutter.meta === meta) return;
    replaceRowMeta(childWithClass(rowEl, "gutter"), meta);
    rowEl[ROW_SIG] = { ...sig, gutter: { ...sig.gutter, meta, colour, stampExpires } };
  });
}
