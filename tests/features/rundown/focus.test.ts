import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../../../src/core/migrate.ts";
import type { ValidatedDocument } from "../../../src/core/document/validated.ts";
import { renderRundown, setRundownExtraSeconds, startRundown } from "../../../src/features/rundown/rundown.ts";
import { fakeDocument, fakePreferenceChanges } from "../fakes.ts";
import { fakeRundownPorts } from "./support.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";

Object.assign(globalThis, { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} });

type Beat = { id: string; audioText: string; visualText: string; status: string; lengthSeconds?: number };

const beats = (n: number): Beat[] => Array.from({ length: n }, (_, i) => ({
  id: "b" + i,
  audioText: "Beat " + i,
  visualText: "",
  status: i % 3 === 0 ? "shot" : "todo",
  lengthSeconds: 10
}));

function script(rows: readonly Beat[]): ValidatedDocument {
  const first = rows[0];
  return migrateRows({
    title: "Focus",
    rows: rows.map((row) => ({ ...row })),
    sections: first ? [{ id: "s0", name: "Opening", firstSceneId: first.id }] : []
  }, fakeMigration().ports);
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function setup(t: TestContext, count: number, initialMinimized: boolean) {
  const rowsHtml = Array.from({ length: count }, (_, i) =>
    '<div class="row" data-id="b' + i + '"><div class="audio-cell"><div class="cell-editable" tabindex="0"></div></div></div>'
  ).join("");
  document.body.innerHTML =
    '<div id="rows">' + rowsHtml + '</div>' +
    '<div id="rundown"><div class="rundown-sections"></div><div class="rundown-ruler"></div>' +
    '<div class="rundown-track"><div class="rundown-blocks"></div><div class="rundown-playhead"></div></div></div>';
  const track = document.querySelector<HTMLElement>(".rundown-track") as HTMLElement;
  let widthReads = 0;
  Object.defineProperty(track, "clientWidth", {
    configurable: true,
    get: () => { widthReads++; return 1200; }
  });
  const doc = script(beats(count));
  const source = fakeDocument<ValidatedDocument>(doc);
  const changes = fakePreferenceChanges();
  let minimized = initialMinimized;
  const owner = startRundown(fakeRundownPorts(source.document, {
    minimized: { rundownMin: () => minimized, setRundownMin: (on) => { minimized = on; } },
    changes: changes.changes
  }));
  t.after(() => { owner.dispose(); });
  renderRundown();
  const blocksEl = document.querySelector<HTMLElement>(".rundown-blocks") as HTMLElement;
  const playhead = document.querySelector<HTMLElement>(".rundown-playhead") as HTMLElement;
  const focusCell = (index: number): void => {
    const cell = document.querySelector<HTMLElement>('#rows .row[data-id="b' + index + '"] .cell-editable') as HTMLElement;
    cell.focus();
    cell.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
  };
  const resetWidthReads = (): void => { widthReads = 0; };
  const getWidthReads = (): number => widthReads;
  return { blocksEl, playhead, focusCell, resetWidthReads, getWidthReads, source };
}

function observeChildren(el: HTMLElement) {
  let added = 0;
  let removed = 0;
  const observer = new window.MutationObserver((records) => {
    for (const record of records) {
      added += record.addedNodes.length;
      removed += record.removedNodes.length;
    }
  });
  observer.observe(el, { childList: true });
  return {
    flush: () => {
      for (const record of observer.takeRecords()) {
        added += record.addedNodes.length;
        removed += record.removedNodes.length;
      }
      return { added, removed };
    },
    disconnect: () => { observer.disconnect(); }
  };
}

test("rundown focus: minimized 1,000-beat strip updates highlight and playhead in place with zero segment churn", (t) => {
  const { blocksEl, playhead, focusCell, resetWidthReads, getWidthReads } = setup(t, 1000, true);
  const before = Array.from(blocksEl.children) as HTMLElement[];
  assert.equal(before.length, 1000);
  const mutations = observeChildren(blocksEl);
  t.after(() => { mutations.disconnect(); });
  resetWidthReads();

  const targets = [5, 120, 240, 360, 480, 600, 720, 840, 960, 42];
  const times: number[] = [];
  for (const idx of targets) {
    const started = performance.now();
    focusCell(idx);
    times.push(performance.now() - started);
  }
  const churn = mutations.flush();
  const widthReads = getWidthReads();
  t.diagnostic("minimized-1000-focus: removed=" + churn.removed + " added=" + churn.added + " widthReads=" + widthReads + " medianMs=" + median(times).toFixed(3));

  assert.equal(churn.removed, 0);
  assert.equal(churn.added, 0);
  assert.equal(widthReads, 0);
  const after = Array.from(blocksEl.children) as HTMLElement[];
  assert.equal(after.length, before.length);
  for (let i = 0; i < before.length; i++) assert.strictEqual(after[i], before[i]);
  const currents = after.filter((el) => el.classList.contains("is-current"));
  assert.deepEqual(currents, [before[42]]);
  assert.equal(playhead.hidden, false);
  const target42 = before[42] as HTMLElement;
  assert.equal(parseFloat(playhead.style.left), Math.round((parseFloat(target42.style.left) - 1) * 10) / 10);

  renderRundown();
  const afterRender = mutations.flush();
  assert.equal(afterRender.removed, 0);
  assert.equal(afterRender.added, 0);
  assert.deepEqual(Array.from(blocksEl.children).filter((el) => el.classList.contains("is-current")), [before[42]]);
});

test("rundown focus: expanded 1,000-beat strip updates highlight, playhead and tab stop in place", (t) => {
  const { blocksEl, playhead, focusCell, resetWidthReads, getWidthReads } = setup(t, 1000, false);
  const before = Array.from(blocksEl.children) as HTMLElement[];
  assert.equal(before.length, 1000);
  const mutations = observeChildren(blocksEl);
  t.after(() => { mutations.disconnect(); });
  resetWidthReads();

  const targets = [10, 200, 400, 600, 800, 999, 500, 250, 75, 19];
  const times: number[] = [];
  for (const idx of targets) {
    const started = performance.now();
    focusCell(idx);
    times.push(performance.now() - started);
  }
  const churn = mutations.flush();
  const widthReads = getWidthReads();
  t.diagnostic("expanded-1000-focus: removed=" + churn.removed + " added=" + churn.added + " widthReads=" + widthReads + " medianMs=" + median(times).toFixed(3));

  assert.equal(churn.removed, 0);
  assert.equal(churn.added, 0);
  assert.equal(widthReads, 0);
  const after = Array.from(blocksEl.children) as HTMLElement[];
  for (let i = 0; i < before.length; i++) assert.strictEqual(after[i], before[i]);
  assert.deepEqual(after.filter((el) => el.classList.contains("is-current")), [before[19]]);
  assert.deepEqual(after.filter((el) => el.getAttribute("aria-current") === "true"), [before[19]]);
  assert.deepEqual(after.filter((el) => el.getAttribute("tabindex") === "0"), [before[19]]);
  const target19 = before[19] as HTMLElement;
  const target20 = before[20] as HTMLElement;
  const target75 = before[75] as HTMLElement;
  assert.match(target19.getAttribute("aria-label") ?? "", /current beat$/);
  assert.doesNotMatch(target75.getAttribute("aria-label") ?? "", /current beat/);
  assert.equal(playhead.hidden, false);
  assert.equal(parseFloat(playhead.style.left), Math.round((parseFloat(target19.style.left) - 1) * 10) / 10);

  target19.focus();
  target19.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  assert.equal(target20.getAttribute("tabindex"), "0");
  assert.equal(target19.getAttribute("tabindex"), "-1");
  focusCell(35);
  assert.deepEqual(after.filter((el) => el.getAttribute("tabindex") === "0"), [before[35]]);
  assert.equal(target20.getAttribute("tabindex"), "-1");
});

test("rundown target: setRundownExtraSeconds does not duplicate renderRundown", (t) => {
  const { resetWidthReads, getWidthReads } = setup(t, 50, false);
  resetWidthReads();
  setRundownExtraSeconds(600);
  renderRundown();
  const widthReads = getWidthReads();
  t.diagnostic("target-extra-seconds: widthReads=" + widthReads);
  assert.equal(widthReads, 1);
  setRundownExtraSeconds(0);
});
