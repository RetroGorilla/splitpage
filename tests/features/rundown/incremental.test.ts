import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../../../src/core/migrate.ts";
import type { ValidatedDocument } from "../../../src/core/document/validated.ts";
import { productionReaders } from "../../../src/bootstrap/document-ports.ts";
import { cellOf } from "../../../src/bootstrap/richtext.ts";
import { renderRundown, startRundown } from "../../../src/features/rundown/rundown.ts";
import type { RundownPorts, RundownScopePort } from "../../../src/features/rundown/ports.ts";
import type { WorkspaceScope } from "../../../src/features/common/workspace-scope.ts";
import { fakeActions, fakeDocument, fakePreferenceChanges } from "../fakes.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";

Object.assign(globalThis, { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} });

type Beat = { id: string; audioText: string; visualText: string; status: string; lengthSeconds?: number };

const beat = (id: string, over: Partial<Beat> = {}): Beat => ({ id, audioText: "Beat " + id, visualText: "", status: "todo", lengthSeconds: 20, ...over });
const beats = (n: number): Beat[] => Array.from({ length: n }, (_, i) => beat("b" + i));

function script(rows: readonly Beat[], heads: readonly string[] = []): ValidatedDocument {
  return migrateRows({
    title: "Incremental",
    rows: rows.map((row) => ({ ...row })),
    sections: heads.filter((id) => rows.some((row) => row.id === id)).map((id) => ({ id: "s-" + id, name: "Scene " + id, firstSceneId: id }))
  }, fakeMigration().ports);
}

function setup(t: TestContext, scope?: RundownScopePort) {
  document.body.innerHTML = '<div id="rows"></div><button id="elsewhere"></button><div id="rundown"><div class="rundown-sections"></div><div class="rundown-ruler"></div>' +
    '<div class="rundown-track"><div class="rundown-blocks"></div><div class="rundown-playhead"></div></div></div>';
  const size = { width: 1200 };
  Object.defineProperty(document.querySelector(".rundown-track"), "clientWidth", { configurable: true, get: () => size.width });
  const source = fakeDocument<ValidatedDocument>(script([beat("other")]));
  const changes = fakePreferenceChanges();
  let minimized = false;
  const ports: RundownPorts = {
    ...(scope && { scope }),
    document: source.document,
    text: { cellOf, productionReaders, cacheSeal: ((value: unknown) => value) as RundownPorts["text"]["cacheSeal"] },
    rowDrag: { dragging: () => null, end: () => {} },
    cells: { moveRow: () => {} },
    actions: fakeActions().actions,
    minimized: { rundownMin: () => minimized, setRundownMin: () => {} },
    changes: changes.changes
  };
  const owner = startRundown(ports);
  t.after(() => { owner.dispose(); });
  const show = (doc: ValidatedDocument): void => { source.edit(doc); renderRundown(); };
  const minimize = (on: boolean): void => {
    minimized = on;
    changes.emit({ name: "rundownMin", value: on ? "1" : "0", elsewhere: false });
  };
  const caretIn = (id: string): void => {
    const rows = document.getElementById("rows") as HTMLElement;
    rows.innerHTML = '<div class="row" data-id="' + id + '"><button></button></div>';
    rows.querySelector("button")?.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
  };
  show(script([beat("other")]));
  return { show, minimize, caretIn, size };
}

const blocks = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(".rundown-blocks > *")];
const block = (id: string): HTMLElement => document.querySelector<HTMLElement>('.rd-block[data-row="' + id + '"]') as HTMLElement;

function sameNodes(actual: readonly Element[], expected: readonly Element[], message?: string): void {
  assert.equal(actual.length, expected.length, message);
  actual.forEach((el, i) => assert.ok(el === expected[i], (message ?? "another element") + " at " + i));
}

function drawn(): unknown[] {
  return [...blocks(), ...document.querySelectorAll<HTMLElement>(".rd-section, .rundown-playhead")].map((el) => [
    el.tagName,
    [...el.classList].filter((name) => !name.startsWith("keep-")).sort().join(" "),
    [...el.attributes].filter(({ name }) => name !== "class" && name !== "style").map(({ name, value }) => name + "=" + value).sort(),
    el.style.left, el.style.width, el.innerHTML
  ]);
}

test("rundown update: an inserted beat adds one block and leaves every other block in place", (t) => {
  const { show } = setup(t);
  const rows = beats(12);
  show(script(rows, ["b0", "b6"]));
  const before = blocks();
  show(script([...rows.slice(0, 4), beat("new"), ...rows.slice(4)], ["b0", "b6"]));
  const after = blocks();
  assert.equal(after.length, 13);
  assert.equal(after.filter((el) => !before.includes(el)).length, 1);
  assert.equal(after[4], block("new"));
  assert.deepEqual(after.map((el) => el.dataset["i"]), after.map((_, i) => String(i)));
  assert.match(block("b4").getAttribute("aria-label") ?? "", /^Beat A\.6, 0:20, /);
  assert.equal(block("b4").querySelector(".rd-num")?.textContent, "6");
  show(script(rows, ["b0", "b6"]));
  sameNodes(blocks(), before, "undo takes the one block away again");
  assert.match(block("b4").getAttribute("aria-label") ?? "", /^Beat A\.5, /);
});

test("rundown update: a status change replaces only its own block", (t) => {
  const { show } = setup(t);
  const rows = beats(12);
  show(script(rows));
  const before = blocks();
  show(script(rows.map((row) => row.id === "b5" ? { ...row, status: "shot" } : row)));
  const after = blocks();
  sameNodes(after.filter((el) => !before.includes(el)), [block("b5")]);
  assert.ok(block("b5").classList.contains("is-shot") && block("b5").querySelector(".rd-check"));
});

test("rundown update: moving the caret to another beat rebuilds no block", (t) => {
  const { show, caretIn } = setup(t);
  show(script(beats(12)));
  caretIn("b3");
  const before = blocks();
  caretIn("b7");
  sameNodes(blocks(), before);
  sameNodes(blocks().filter((el) => el.classList.contains("is-current")), [block("b7")]);
  sameNodes(blocks().filter((el) => el.hasAttribute("aria-current")), [block("b7")]);
  sameNodes(blocks().filter((el) => el.tabIndex === 0), [block("b7")]);
  assert.match(block("b7").getAttribute("aria-label") ?? "", /current beat$/);
  assert.doesNotMatch(block("b3").getAttribute("aria-label") ?? "", /current beat/);
  const playhead = document.querySelector<HTMLElement>(".rundown-playhead");
  assert.equal(parseFloat(playhead?.style.left ?? ""), Math.round((parseFloat(block("b7").style.left) - 1) * 10) / 10);
});

test("rundown update: a focused block keeps focus when beats arrive, leave or change around it", (t) => {
  const { show, caretIn } = setup(t);
  const rows = beats(12);
  caretIn("b0");
  show(script(rows));
  block("b6").focus();
  show(script([beat("new"), ...rows]));
  assert.equal(document.activeElement, block("b6"));
  sameNodes(blocks().filter((el) => el.tabIndex === 0), [block("b0")]);
  show(script(rows.slice(2).map((row) => row.id === "b6" ? { ...row, status: "ready" } : row)));
  assert.equal(document.activeElement, block("b6"), "its own block was replaced");
  show(script([...rows].reverse()));
  assert.equal(document.activeElement, block("b6"), "the order changed");
  show(script(rows.filter((row) => row.id !== "b6")));
  assert.equal(blocks().includes(document.activeElement as HTMLElement), false);
  (document.getElementById("elsewhere") as HTMLElement).focus();
});

test("rundown update: marks other owners put on a block follow the beat, not the position", (t) => {
  const { show } = setup(t);
  const rows = beats(12);
  show(script(rows));
  block("b6").dataset["presenceDots"] = "";
  block("b6").style.setProperty("--presence-mark-color", "red");
  show(script([beat("new"), ...rows.slice(1)]));
  sameNodes(blocks().filter((el) => "presenceDots" in el.dataset), [block("b6")]);
  assert.equal(block("b6").style.getPropertyValue("--presence-mark-color"), "red");
});

test("rundown update: the workspace filter marks a block that arrives while it is open", (t) => {
  const picked = { kind: "scene", id: "b0", label: "Scene A", rowIds: new Set(["b1", "new"]) } as WorkspaceScope;
  const { show } = setup(t, { open: () => true, selectBeat: () => true, selectScene: () => true, selected: () => picked, onChange: () => () => {} });
  const rows = beats(6);
  show(script(rows));
  show(script([...rows.slice(0, 2), beat("new"), ...rows.slice(2)]));
  sameNodes(blocks().filter((el) => el.classList.contains("is-filter")), [block("b1"), block("new")]);
  assert.deepEqual(blocks().map((el) => el.getAttribute("aria-pressed")), ["false", "true", "true", "false", "false", "false", "false"]);
});

test("rundown update: minimising and showing again draws the beats the script has now", (t) => {
  const { show, minimize } = setup(t);
  const rows = beats(6);
  show(script(rows));
  minimize(true);
  assert.equal(document.querySelectorAll(".rd-seg").length, 6);
  show(script(rows.slice(1)));
  assert.equal(document.querySelectorAll(".rd-seg").length, 5);
  minimize(false);
  assert.deepEqual(blocks().map((el) => el.dataset["row"]), ["b1", "b2", "b3", "b4", "b5"]);
  minimize(true);
  assert.equal(document.querySelectorAll(".rd-seg").length, 5);
  minimize(false);
});

test("rundown update: after any run of edits the strip is what a fresh build draws", (t) => {
  const { show, caretIn, size } = setup(t);
  let seed = 12345;
  const roll = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  let rows = beats(30), heads = ["b0", "b10", "b20"], made = 0;
  const steps: { doc: ValidatedDocument; current: string; width: number; seen: unknown[] }[] = [];
  let current = "b0", width = 1200;
  caretIn(current);
  show(script(rows, heads));
  for (let n = 0; n < 260; n++) {
    const at = roll(rows.length), row = rows[at] as Beat;
    const change = (over: Partial<Beat>): void => { rows = rows.map((r, i) => i === at ? { ...r, ...over } : r); };
    const kind = roll(12);
    if (kind < 3) rows = [...rows.slice(0, at), beat("n" + ++made, { lengthSeconds: 1 + roll(90) }), ...rows.slice(at)];
    else if (kind < 5 && rows.length > 4) rows = rows.filter((_, i) => i !== at);
    else if (kind === 5) { const rest = rows.filter((_, i) => i !== at); rest.splice(roll(rest.length), 0, row); rows = rest; }
    else if (kind === 6) change({ status: ["todo", "ready", "shot"][roll(3)] as string });
    else if (kind === 7) change({ audioText: "Words & <b>more</b> " + roll(1000) });
    else if (kind === 8) change({ visualText: Array.from({ length: roll(4) }, (_, i) => "B-roll: shot " + i).join("<br>") });
    else if (kind === 9) change({ lengthSeconds: roll(3) ? roll(200) : 0 });
    else if (kind === 10) heads = roll(2) ? [...new Set([...heads, row.id])] : heads.slice(0, -1);
    else if (roll(2)) { current = row.id; caretIn(current); }
    else { width = 400 + roll(1200); size.width = width; }
    const doc = script(rows, heads);
    show(doc);
    steps.push({ doc, current, width, seen: drawn() });
  }
  const blank = script([beat("other")]);
  for (const [n, step] of steps.entries()) {
    show(blank);
    size.width = step.width;
    caretIn(step.current);
    show(step.doc);
    assert.deepEqual(step.seen, drawn(), "step " + n);
  }
});
