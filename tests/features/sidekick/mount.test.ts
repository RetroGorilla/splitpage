import { test } from "node:test";
import assert from "node:assert/strict";
import { createActionRegistry, registerAll } from "../../../src/application/actions.ts";
import type { WorkspaceId } from "../../../src/application/workspace.ts";
import { sidekickActions } from "../../../src/features/sidekick/actions.ts";
import { startSidekick } from "../../../src/features/sidekick/mount.ts";
import type { SidekickMountPorts } from "../../../src/features/sidekick/mount.ts";
import { fakeDocument, fakeScreen, fakeSidekickPanels } from "../fakes.ts";
import { viewHarness } from "../view-harness.ts";
import { SIDEKICK_ENTRIES, SIDEKICK_SHOTS, sidekickDocument } from "./fixtures.ts";

function setup(source = sidekickDocument()) {
  const h = viewHarness();
  const doc = fakeDocument(source);
  const sidePanels = fakeSidekickPanels(h.document);
  let lastRow: string | null = "a";
  const calls: string[] = [];
  const ports: SidekickMountPorts = {
    document: doc.document,
    focus: { lastRow: () => lastRow },
    production: { entries: () => [...SIDEKICK_ENTRIES] },
    footage: { entries: () => SIDEKICK_SHOTS },
    panels: sidePanels.panels,
    openWorkspace: (workspace: WorkspaceId) => { calls.push("workspace:" + workspace); },
    openComments: () => { calls.push("comments"); },
    showComment: (id) => { calls.push("comment:" + id); },
    openBroll: () => { calls.push("broll"); },
    openShot: (id) => { calls.push("shot:" + id); },
    revealTag: (rowId, key) => { calls.push("tag:" + String(rowId) + ":" + key); },
    revealRow: (rowId) => { calls.push("row:" + rowId); },
    runFromButton: (id) => { calls.push("run:" + id); }
  };
  const before = h.entries.length;
  const mounted = startSidekick(h.window, ports);
  const body = (): HTMLElement => h.el("beat-panel-body");
  return { h, doc, mounted, calls, sidePanels, body, before, focus: (row: string | null): void => { lastRow = row; } };
}

test("the Beat panel separates lines in its script and comment summaries", t => {
  const source = sidekickDocument();
  const rows = source.rows.map(row => row.id === "a" ? { ...row, audioText: "<div>First line<br>Second line</div><div>Third line</div>" } : row);
  const comments = source.comments.map(comment => comment.id === "c1" ? { ...comment, body: "<p>Line one</p><p>Line two</p>" } : comment);
  const s = setup({ ...source, rows, comments });
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  s.mounted.openBeat();
  assert.match(s.body().textContent ?? "", /First line Second line Third line/);
  s.h.fire(s.body().querySelector('.sk-row[data-item="c1"]') as Element, "click");
  assert.match(s.body().textContent ?? "", /Line one Line two/);
});

test("opening the sidekick shows the focused beat with its sections and labels both tab headers", (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  s.mounted.openBeat();
  assert.deepEqual(s.sidePanels.opened, ["beat-panel"]);
  assert.equal(s.mounted.shown(), true);
  assert.equal(s.h.el("btn-sidekick").getAttribute("aria-pressed"), "true");
  assert.deepEqual([...s.h.document.querySelectorAll(".sidekick-beat-id")].map((el) => el.textContent), [" A.1", " A.1"]);
  assert.deepEqual([...s.h.document.querySelectorAll(".sidekick-beat-word")].map((el) => [el.textContent, el.classList.contains("sr-only")]), [["Beat", true], ["Beat", true]],
    "the tab reads A.1 and a screen reader still hears the word Beat");
  assert.deepEqual([...s.h.document.querySelectorAll<HTMLElement>(".sidekick-comment-count")].map((el) => [el.textContent, el.hidden]), [["2", false], ["2", false]]);
  assert.deepEqual([...s.body().querySelectorAll(".sk-section")].map((el) => el.getAttribute("data-section")), ["onset", "broll", "post", "comments"]);
  assert.equal(s.body().querySelectorAll('.sk-row[data-section="broll"]').length, 2);
});

test("a row drills into the inspector, the steppers move within its section and Esc backs out to the row", (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  s.mounted.openBeat();
  const row = s.body().querySelector<HTMLElement>('.sk-row[data-section="broll"][data-item="s1"]');
  assert.ok(row);
  row.focus();
  s.h.fire(row, "mousedown");
  s.mounted.render();
  assert.equal(s.h.document.activeElement, row);
  s.h.fire(row, "click");
  assert.ok(s.body().querySelector(".sk-inspector"));
  assert.equal(s.body().querySelector(".sk-insp-pos")?.textContent, "1/2");
  assert.equal(s.h.document.activeElement, s.body().querySelector(".sk-insp-title"));
  s.h.fire(s.body().querySelector('[data-inspector="next"]') as Element, "click");
  assert.equal(s.body().querySelector(".sk-insp-pos")?.textContent, "2/2");
  s.h.fire(s.body().querySelector('[data-inspector="open"]') as Element, "click");
  assert.deepEqual(s.calls, ["shot:s2"]);
  const escape = new s.h.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  s.body().dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(s.body().querySelector(".sk-inspector"), null);
  assert.equal(s.h.document.activeElement?.getAttribute("data-item"), "s2");
  const unclaimed = new s.h.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  s.body().dispatchEvent(unclaimed);
  assert.equal(unclaimed.defaultPrevented, false, "Esc outside the inspector is left to the panel");
});

test("section links and the inspector's open button reach other parts only through the wiring", (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  s.mounted.openBeat();
  for (const selector of ['[data-workspace="production"]', '[data-workspace="post"]', '[data-link="broll"]', '[data-link="comments"]']) {
    s.h.fire(s.body().querySelector(selector) as Element, "click");
  }
  s.h.fire(s.body().querySelector('.sk-row[data-item="prop:pentax"]') as Element, "click");
  s.h.fire(s.body().querySelector('[data-inspector="open"]') as Element, "click");
  s.h.fire(s.body().querySelector('[data-inspector="back"]') as Element, "click");
  s.h.fire(s.body().querySelector('.sk-row[data-item="c1"]') as Element, "click");
  s.h.fire(s.body().querySelector('[data-inspector="open"]') as Element, "click");
  assert.deepEqual(s.calls, ["workspace:production", "workspace:post", "broll", "comments", "tag:a:prop:pentax", "comment:c1"]);
});

test("the beat steppers pin the next beat and ask the script to show it", (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  s.mounted.openBeat();
  s.h.fire(s.body().querySelector('[data-step-beat="1"]') as Element, "click");
  assert.deepEqual(s.calls, ["row:b"]);
  assert.equal(s.body().querySelector(".sk-beat-id")?.textContent, "A.2");
  s.focus("c");
  s.h.document.getElementById("rows")?.dispatchEvent(new s.h.window.FocusEvent("focusin", { bubbles: true }));
  s.mounted.render();
  assert.equal(s.body().querySelector(".sk-beat-id")?.textContent, "A.3", "focusing the script lets the beat follow it again");
});

test("the tabs swap between the Beat and Comments panels, and the toggle closes whichever is open", (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  s.mounted.openBeat();
  s.h.fire(s.h.document.querySelector('#beat-panel [data-sidekick-tab="comments"]') as Element, "click");
  s.h.fire(s.h.document.querySelector('#beat-panel [data-sidekick-tab="beat"]') as Element, "click");
  assert.deepEqual(s.calls, ["comments"]);
  s.sidePanels.panels.open("comments-panel");
  s.h.fire(s.h.document.querySelector('#comments-panel [data-sidekick-tab="beat"]') as Element, "click");
  assert.equal(s.mounted.shown(), true);
  s.mounted.toggle();
  assert.deepEqual(s.sidePanels.closed, ["beat-panel"]);
  s.sidePanels.panels.open("comments-panel");
  s.mounted.toggle();
  assert.deepEqual(s.sidePanels.closed, ["beat-panel", "comments-panel"]);
  s.mounted.toggle();
  assert.equal(s.mounted.shown(), true);
  s.h.fire(s.h.el("btn-sidekick"), "click");
  s.h.fire(s.h.el("beat-panel-close"), "click");
  assert.deepEqual(s.calls.slice(1), ["run:panel-beat"]);
  assert.equal(s.mounted.shown(), false);
});

test("dispose removes every listener the sidekick added", (t) => {
  const s = setup();
  t.after(() => { s.h.window.close(); });
  assert.ok(s.h.entries.length > s.before);
  assert.ok(s.doc.listenerCount() > 0);
  s.mounted.dispose();
  s.mounted.dispose();
  assert.equal(s.h.entries.length, s.before);
  assert.equal(s.doc.listenerCount(), 0);
});

test("the panel-beat action toggles the sidekick and is refused until it is mounted or under an overlay", (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  const realm = globalThis as unknown as Record<string, unknown>;
  const previous = realm.document;
  realm.document = s.h.document;
  t.after(() => { realm.document = previous; });
  const screen = fakeScreen();
  let current: typeof s.mounted | null = null;
  const registry = createActionRegistry();
  registerAll(registry, sidekickActions(() => current, screen.screen));
  assert.equal(registry.view("panel-beat")?.enabled, false);
  current = s.mounted;
  assert.equal(registry.view("panel-beat")?.enabled, true);
  assert.equal(registry.view("panel-beat")?.visible, true);
  assert.equal(registry.invoke("panel-beat", "button").kind, "ran");
  assert.equal(s.mounted.shown(), true);
  screen.state.writer = true;
  assert.equal(registry.view("panel-beat")?.enabled, true, "the sidekick also opens beside the writer");
  screen.state.prompter = true;
  assert.equal(registry.invoke("panel-beat", "button").kind, "unavailable");
});
