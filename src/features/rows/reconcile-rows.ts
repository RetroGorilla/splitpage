import type { DocumentView } from "../../application/session/document-session.ts";
import type { ShotRowEntry, ShotStrip } from "../../application/shot-hiding.ts";
import { showStored } from "../common/open-boxes.ts";
import { rowMotionKey } from "./row-motion.ts";
import type { SceneDivider, SceneRowEntry } from "./scene-rows.ts";

declare const SPLITPAGE_TEST_HOOKS: boolean | undefined;

type Row = DocumentView["rows"][number];

interface SceneHeaderNode extends Element {
  __splitpageSceneSig?: string;
}

interface ReconcilerParts<Patch> {
  readonly hasRowSignature: (node: Element) => boolean;
  readonly planRowPatch: (node: Element, row: Row, peer: boolean) => Patch | null;
  readonly commitRowPatch: (node: Element, patch: Patch) => boolean;
  readonly newRowEl: (row: Row) => Element;
  readonly nodeFromHtml: (html: string) => Element;
  readonly sceneHeaderHtml: (item: SceneDivider) => string;
  readonly hiddenShotStripHtml: (strip: readonly string[]) => string;
  readonly countNewRow: () => void;
  readonly ensureCaretSpots: (cell: Element) => void;
  readonly noteOrderChange?: () => void;
}

interface RowsStep<Patch> {
  readonly node: Element;
  readonly patch?: Patch;
  readonly scene?: { readonly fresh: SceneHeaderNode; readonly name: string };
  readonly added?: true;
}

type RowsPlan<Patch> = { readonly empty: true } | { readonly empty?: undefined; readonly steps: RowsStep<Patch>[]; readonly drop: Element[] };

function markLongestIncreasing(positions: readonly number[], from: number, to: number, lo: number, hi: number, keep: boolean[]): void {
  const tails: number[] = [], tailAt: number[] = [], prev: Record<number, number> = {};
  for (let i = from; i < to; i++) {
    const p = positions[i] as number;
    if (p < 0 || p <= lo || p >= hi) continue;
    let a = 0, b = tails.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if ((tails[m] as number) < p) a = m + 1; else b = m;
    }
    prev[i] = a > 0 ? tailAt[a - 1] as number : -1;
    tails[a] = p;
    tailAt[a] = i;
  }
  let k = tails.length ? tailAt[tails.length - 1] as number : -1;
  while (k !== -1) { keep[k] = true; k = prev[k] as number; }
}

function emptyRowsHtml(editable: boolean): string {
  return '<div class="empty-state">' +
    '<div>No beats yet. Each beat pairs what is on screen with what gets said.</div>' +
    (editable ? '<button class="btn btn-accent" type="button" data-action="add-row">+ Add your first beat</button>' : "") +
  '</div>';
}

function patchSceneHeader(node: SceneHeaderNode, fresh: SceneHeaderNode, name: string): void {
  const form = node.querySelector<HTMLFormElement>(".section-rename");
  const heading = form?.parentElement;
  const nextHeading = fresh.querySelector('[role="heading"]');
  if (!form || !heading || !nextHeading) return;
  for (const child of [...heading.childNodes]) if (child !== form) child.remove();
  form.before(...nextHeading.childNodes);
  for (const child of [...node.children]) if (child !== heading) child.remove();
  const after: Element[] = [];
  for (const child of [...fresh.children]) {
    if (child === nextHeading) break;
    heading.before(child);
  }
  for (let child = nextHeading.nextElementSibling; child; child = child.nextElementSibling) after.push(child);
  heading.after(...after);
  const input = form.querySelector("input");
  if (input) showStored(input, name);
  node.__splitpageSceneSig = fresh.__splitpageSceneSig as string;
}

export function createRowsReconciler<Patch>(parts: ReconcilerParts<Patch>) {
  function planRows(rowsEl: Element, hasRows: boolean, peer: boolean, readEntries: () => readonly SceneRowEntry<Row>[]): RowsPlan<Patch> {
    if (!hasRows) return { empty: true };
    const existing = new Map<string, SceneHeaderNode>();
    const naming = new Map<string, Element>();
    const drop: Element[] = [];
    Array.prototype.slice.call(rowsEl.children).forEach(function (el: SceneHeaderNode) {
      const key: string | null = rowMotionKey(el);
      const reusable = key && !existing.has(key) && (parts.hasRowSignature(el) || key.indexOf("strip:") === 0 || key.indexOf("section:") === 0);
      const beat = el.classList.contains("section-rename") ? el.nextElementSibling : null;
      if (reusable) existing.set(key as string, el);
      else if (beat && beat.classList.contains("row")) naming.set(beat.getAttribute("data-id") as string, el);
      else drop.push(el);
    });

    function planBeat(item: ShotRowEntry<Row> | ShotStrip): RowsStep<Patch> {
      const strip = (item as Partial<ShotStrip>).strip;
      const entry = item as ShotRowEntry<Row>;
      const key = strip ? "strip:" + strip.join(",") : "row:" + entry.row.id;
      const el = existing.get(key);
      if (el) {
        existing.delete(key);
        if (strip) return { node: el };
        const patch = parts.planRowPatch(el, entry.row, peer);
        if (patch) return { node: el, patch: patch };
        drop.push(el);
      }
      if (strip) return { node: parts.nodeFromHtml(parts.hiddenShotStripHtml(strip)) };
      return { node: parts.newRowEl(entry.row), added: true };
    }
    const steps: RowsStep<Patch>[] = [];
    readEntries().forEach(function (item) {
      if (!("scene" in item)) {
        const named = "row" in item ? naming.get(item.row.id) : undefined;
        if (named) {
          naming.delete((item as ShotRowEntry<Row>).row.id);
          steps.push({ node: named });
        }
        steps.push(planBeat(item));
        return;
      }
      const key = "section:" + item.scene.id;
      const html = parts.sceneHeaderHtml(item);
      const old = existing.get(key);
      existing.delete(key);
      if (old?.__splitpageSceneSig === html) { steps.push({ node: old }); return; }
      const node = parts.nodeFromHtml(html) as SceneHeaderNode;
      node.__splitpageSceneSig = html;
      if (old?.querySelector(".section-rename:not([inert])")) {
        steps.push({ node: old, scene: { fresh: node, name: item.scene.name } });
        return;
      }
      if (old) drop.push(old);
      steps.push({ node });
    });
    existing.forEach(function (el) { drop.push(el); });
    naming.forEach(function (el) { drop.push(el); });
    return { steps: steps, drop: drop };
  }

  function commitRows(rowsEl: Element, plan: RowsPlan<Patch>, pinned: Element | null | undefined, editable: boolean): void {
    if (plan.empty) {
      rowsEl.innerHTML = emptyRowsHtml(editable);
      if (typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) parts.noteOrderChange?.();
      return;
    }
    plan.drop.forEach(function (el) {
      if (el.parentNode !== rowsEl) return;
      rowsEl.removeChild(el);
      if (typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) parts.noteOrderChange?.();
    });
    const nodes = plan.steps.map(function (step) {
      if (step.patch) parts.commitRowPatch(step.node, step.patch);
      if (step.scene) patchSceneHeader(step.node, step.scene.fresh, step.scene.name);
      if (step.added) parts.countNewRow();
      return step.node;
    });

    const at = new Map<Element, number>();
    for (let c = 0; c < rowsEl.children.length; c++) at.set(rowsEl.children[c] as Element, c);
    const positions = nodes.map(function (n) { return at.has(n) ? at.get(n) as number : -1; });
    const keep: boolean[] = [];
    const pin = pinned ? nodes.indexOf(pinned) : -1;
    const pinAt = pin !== -1 ? positions[pin] as number : -1;
    if (pin !== -1 && pinAt >= 0) {
      markLongestIncreasing(positions, 0, pin, -1, pinAt, keep);
      keep[pin] = true;
      markLongestIncreasing(positions, pin + 1, nodes.length, pinAt, Infinity, keep);
    } else {
      markLongestIncreasing(positions, 0, nodes.length, -1, Infinity, keep);
    }
    let next: Element | null = null;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i] as Element;
      if (!keep[i]) {
        rowsEl.insertBefore(node, next);
        if (typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) parts.noteOrderChange?.();
      }
      next = node;
    }

    let inOrder = rowsEl.children.length === nodes.length;
    for (let j = 0; inOrder && j < nodes.length; j++) inOrder = rowsEl.children[j] === nodes[j];
    if (!inOrder) nodes.forEach(function (n) {
      rowsEl.appendChild(n);
      if (typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) parts.noteOrderChange?.();
    });

    rowsEl.querySelectorAll(".cell-editable").forEach(cell => { parts.ensureCaretSpots(cell); });
  }

  return { planRows, commitRows };
}
