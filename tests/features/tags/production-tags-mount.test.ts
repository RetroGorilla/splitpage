import test from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { startProductionTags, findOrAddPerson, registerProductionTag, scheduleProductionRefresh, scheduleUntaggedScan, tagsInField, onTagged, announceTagged, tagEveryMention, tagOneOccurrence, changeTagOccurrence, healTagRegistry } from "../../../src/features/tags/production-tags.ts";
import { createRichText } from "../../../src/adapters/richtext/richtext.ts";
import { changeSet } from "../../../src/application/session/change-set.ts";
import { createSessionCapabilities } from "../../../src/application/session/capabilities.ts";
import type { CommandOutcome } from "../../../src/application/session/document-session.ts";
import type { ProductionTagPorts } from "../../../src/features/tags/ports.ts";
import { fakeDocument, fakeEdits, fakeNotices, fakeSharedCommands, fakeStandaloneRecords } from "../fakes.ts";
import { sharedCommandGuard } from "../../../src/bootstrap/wiring/ports/shared-command-notices.ts";
import { fakeReplica, sharedHarness } from "../../application/session/shared-session-support.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { createProductionIndex } from "../../../src/application/production/production-index.ts";
import { deepFreeze } from "../../../src/core/document/freeze.ts";
import { createEffectScheduler } from "../../../src/application/session/effects.ts";
import { fakeClock } from "../../application/session-fakes.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { NOTHING_RAN, RECORD_CHANGED } from "../../../src/application/commands/shared-records.ts";
import type { RegistryEditor } from "../../../src/application/commands/registry-editor.ts";

const win = jsdomWindow() as unknown as Window & typeof globalThis;
const realm = globalThis as unknown as Record<string, unknown>;
realm.window = win;
realm.document = win.document;
realm.CSS = win.CSS;
realm.NodeFilter = win.NodeFilter;

function fixture() {
  const migration = fakeMigration();
  const reader = fakeDocument(null);
  const edits = fakeEdits();
  const jobs: string[] = [];
  const index = createProductionIndex(migration.ports.readers, deepFreeze);
  const notices = fakeNotices();
  const ports: ProductionTagPorts = {
    sharedCommands: fakeSharedCommands(),
    document: reader.document,
    edits: edits.edits,
    shared: fakeStandaloneRecords(),
    refresh: { request: (job) => { jobs.push(job); }, cancel: () => {} },
    stamping: { stamp: () => { throw new Error("No stamp expected"); } },
    text: {
      cellOf: () => [], scriptCellOf: () => [], productionReaders: migration.ports.readers,
      inertBody: () => win.document.body, sanitizeHtml: (html) => String(html ?? "")
    },
    production: () => index,
    editing: {
      cells: () => ({ edit: () => null, leave: () => null }),
      focus: () => ({ promptMutedFor: () => null })
    },
    undo: { breakCoalescing: () => { throw new Error("No undo break expected"); } },
    view: () => ({ writerOpen: () => false }),
    notices: notices.notices,
    ids: migration.ids
  };
  return { ports, jobs, edits, migration, notices };
}

test("rule 73: tagging selected words refuses single and bulk tagging without a success toast or standalone undo", () => {
  for (const all of [false, true]) {
    const replica = fakeReplica({ rows: [{ id: "R1", audioText: "words" }] });
    const shared = sharedHarness(replica.port), h = fixture();
    const mounted = startProductionTags({ ...h.ports,
      sharedCommands: sharedCommandGuard(() => shared.session.read(doc => doc !== null), h.notices.notices),
      undo: { breakCoalescing: () => { assert.fail("standalone undo reached"); } }
    });
    try {
      const before = replica.port.project();
      if (all) assert.equal(tagEveryMention("Cup", "prop", "Cup"), 0);
      else assert.equal(tagOneOccurrence({ rowId: "R1", field: "visualText", words: "Cup", cellText: "Cup", from: 0, to: 3 }, "prop", "Cup"), false);
      assert.deepEqual(h.notices.shown.map(item => [item.message, item.kind]), [["This is not available in a shared session yet.", "warn"]]);
      assert.deepEqual(replica.port.project(), before);
      assert.deepEqual([h.edits.ran, shared.undo], [[], []]);
    } finally { mounted.dispose(); shared.session.dispose(); }
  }
});

test("in a shared script, tagging words as a differently named Prop is refused as before and rewrites nothing", () => {
  for (const all of [false, true]) {
    const replica = fakeReplica({ rows: [{ id: "R1", audioText: "the cup" }] });
    const shared = sharedHarness(replica.port), h = fixture();
    const mounted = startProductionTags({ ...h.ports,
      sharedCommands: sharedCommandGuard(() => shared.session.read(doc => doc !== null), h.notices.notices),
      undo: { breakCoalescing: () => { assert.fail("standalone undo reached"); } }
    });
    try {
      const before = replica.port.project();
      if (all) tagEveryMention("cup", "prop", "Blue mug");
      else tagOneOccurrence({ rowId: "R1", field: "audioText", words: "cup", cellText: "the cup", from: 4, to: 7 }, "prop", "Blue mug");
      assert.deepEqual(h.notices.shown.map(item => [item.message, item.kind]), [["This is not available in a shared session yet.", "warn"]]);
      assert.deepEqual(replica.port.project(), before);
      assert.deepEqual([h.edits.ran, shared.undo], [[], []]);
    } finally { mounted.dispose(); shared.session.dispose(); }
  }
});

test("in a native shared script, tagging every mention goes through the shared editor under the item's spelling, with no standalone edit", () => {
  const h = fixture();
  const doc = migrateRows({ rows: [{ id: "R1", audioText: "the blue mug" }], productionTags: [{ id: "t1", cat: "prop", name: "Blue Mug" }] }, h.migration.ports);
  const calls: unknown[] = [];
  const native = { tagPhraseMentions: (phrase: string, tag: unknown) => { calls.push([phrase, tag]); return { run: RECORD_CHANGED, hits: 2 }; } };
  const mounted = startProductionTags({ ...h.ports, document: fakeDocument(doc).document,
    shared: { ...fakeStandaloneRecords(), native: () => native as unknown as RegistryEditor } });
  try {
    assert.equal(tagEveryMention(" blue mug ", "prop", "blue mug"), 2);
    assert.deepEqual(calls, [["blue mug", { cat: "prop", name: "Blue Mug" }]]);
    assert.deepEqual(h.edits.ran, []);
    assert.deepEqual(h.notices.shown, []);
  } finally { mounted.dispose(); }
});

test("in a native shared script, tagging one occurrence goes through the shared editor under the item's spelling, and a miss says so", () => {
  const h = fixture();
  const doc = migrateRows({ rows: [{ id: "R1", audioText: "the blue mug" }], productionTags: [{ id: "t1", cat: "prop", name: "Blue Mug" }] }, h.migration.ports);
  const calls: unknown[] = [];
  let hits = 1;
  const native = { tagOccurrence: (target: unknown, tag: unknown) => { calls.push([target, tag]); return { run: hits ? RECORD_CHANGED : NOTHING_RAN, hits }; } };
  const mounted = startProductionTags({ ...h.ports, document: fakeDocument(doc).document,
    shared: { ...fakeStandaloneRecords(), native: () => native as unknown as RegistryEditor } });
  const target = { rowId: "R1", field: "audioText", words: "blue mug", cellText: "the blue mug", from: 4, to: 12 };
  try {
    assert.equal(tagOneOccurrence(target, "prop", "blue mug"), true);
    assert.deepEqual(calls, [[target, { cat: "prop", name: "Blue Mug" }]]);
    assert.equal(h.notices.shown.length, 0);
    hits = 0;
    assert.equal(tagOneOccurrence(target, "sound", "blue mug"), false);
    assert.deepEqual(calls.at(-1), [target, { cat: "sound", name: "blue mug" }]);
    assert.deepEqual(h.notices.shown.map(item => [item.message, item.kind]), [["Could not find that text any more.", "warn"]]);
    assert.deepEqual(h.edits.ran, []);
  } finally { mounted.dispose(); }
});

test("production tags mount with fake ports and keep reader identity, edit commands and refresh jobs", () => {
  const h = fixture();
  const mounted = startProductionTags(h.ports);
  try {
    assert.equal(document.querySelectorAll("#tag-icon-style").length, 1);
    assert.equal(tagsInField, h.ports.text.productionReaders.tagsInField);
    scheduleProductionRefresh();
    scheduleUntaggedScan();
    assert.deepEqual(h.jobs, ["production", "untagged"]);
    registerProductionTag("prop", "Kettle");
    assert.equal(h.edits.ran.length, 1);
    assert.equal(h.edits.ran[0]?.name, "register-tag");
    let heard = 0;
    const off = mounted.onTagged(() => { heard++; });
    announceTagged();
    off();
    announceTagged();
    assert.equal(heard, 1);
  } finally {
    mounted.dispose();
  }
  assert.equal(document.getElementById("tag-icon-style"), null);
});

test("disposal removes listeners before a fresh mount", () => {
  const h = fixture();
  document.body.innerHTML = "";
  const first = startProductionTags(h.ports);
  const retained = (win as unknown as Record<string, unknown>).__cacheTest as {
    index: () => unknown; frozen: () => unknown[]; writes: () => unknown[];
  };
  let heard = 0;
  const listener = () => { heard++; };
  const oldOff = onTagged(listener);
  first.dispose();
  const second = startProductionTags(h.ports);
  try {
    first.dispose();
    assert.equal(retained.index(), null);
    assert.deepEqual(retained.frozen(), []);
    assert.deepEqual(retained.writes(), []);
    announceTagged();
    assert.equal(heard, 0);
    const off = second.onTagged(listener);
    oldOff();
    announceTagged();
    assert.equal(heard, 1);
    off();
    assert.equal(document.querySelectorAll("#tag-icon-style").length, 1);
  } finally {
    second.dispose();
  }
});

test("a failed timer cancellation still clears injected ports and disconnects retained refresh", () => {
  const h = fixture();
  document.body.innerHTML = "";
  const failure = new Error("cancel failed");
  const mounted = startProductionTags({ ...h.ports, refresh: { ...h.ports.refresh, cancel: () => { throw failure; } } });
  assert.throws(() => mounted.dispose(), (error) => error === failure);
  assert.equal(document.getElementById("tag-icon-style"), null);
  assert.equal(tagsInField, null);
  assert.doesNotThrow(() => mounted.refresh(new Set(["untagged"])));
  assert.doesNotThrow(() => mounted.dispose());
});

for (const [outcome, apply, committed] of [["rejected", true, 0], ["applied", true, 1], ["rejected", false, 1]] as const) {
  test(`the registry heal commits its cue snapshot only when its stamp lands: ${outcome}, ${apply ? "with" : "without"} work`, () => {
    const h = fixture();
    let commits = 0, stamped = 0;
    const index = h.ports.production();
    const mounted = startProductionTags({ ...h.ports,
      production: () => ({ ...index, recordsPlan: () => ({ apply: apply ? () => 1 : null, commit: () => { commits++; } }) }),
      stamping: { stamp: () => { stamped++; return { kind: outcome, reason: "shared-plan-required" } as unknown as CommandOutcome; } } });
    try {
      healTagRegistry();
      assert.deepEqual({ commits, stamped }, { commits: committed, stamped: apply ? 1 : 0 });
    } finally { mounted.dispose(); }
  });
}

for (const remount of [false, true]) {
  test("a real scheduled scan held across disposal cannot read ports or restore highlights" + (remount ? " after remount" : ""), () => {
    const highlights = new Map<string, Set<Range>>();
    const css = win.CSS as unknown as Record<string, unknown>;
    const oldHighlights = css.highlights;
    const oldHighlight = (win as unknown as Record<string, unknown>).Highlight;
    css.highlights = highlights;
    class TestHighlight extends Set<Range> {}
    (win as unknown as Record<string, unknown>).Highlight = TestHighlight;
    realm.Highlight = TestHighlight;
    document.body.innerHTML = '<div id="rows"><div class="visual-cell"><div class="cell-editable">Hat</div></div></div>';
    const h = fixture();
    const doc = migrateRows({ schema: 2, rows: [], productionTags: [{ id: "t_hat", cat: "prop", name: "Hat" }] }, h.migration.ports);
    const clock = fakeClock();
    const held: (() => void)[] = [];
    let current: ReturnType<typeof startProductionTags> | null = null;
    let reads = 0;
    let replacementReads = 0;
    const scheduler = createEffectScheduler({
      dirty: () => {}, draft: () => {}, save: () => {},
      refresh: (jobs) => { current?.refresh(jobs); }
    }, { ...clock, start: (run, ms) => { held.push(run); return clock.start(run, ms); } });
    const ports: ProductionTagPorts = {
      ...h.ports,
      document: { ...h.ports.document, current: () => { reads++; return doc; } },
      refresh: { request: scheduler.refresh, cancel: scheduler.cancelRefresh }
    };
    current = startProductionTags(ports);
    try {
      scheduleUntaggedScan();
      clock.advance(180);
      assert.equal(highlights.has("splitpage-untagged"), true);
      scheduleUntaggedScan();
      const retired = held[held.length - 1] as () => void;
      const first = current;
      current = null;
      first.dispose();
      const afterDispose = reads;
      assert.equal(tagsInField, null);
      assert.equal(highlights.has("splitpage-untagged"), false);
      assert.equal(clock.armed(), 0);
      if (remount) {
        current = startProductionTags({
          ...ports,
          document: { ...ports.document, current: () => { replacementReads++; return doc; } }
        });
      }
      first.refresh(new Set(["untagged"]));
      retired();
      clock.advance(1000);
      assert.equal(reads, afterDispose);
      assert.equal(replacementReads, 0);
      assert.equal(highlights.has("splitpage-untagged"), false);
      if (remount) {
        scheduleUntaggedScan();
        retired();
        assert.deepEqual(scheduler.pending(), ["untagged"]);
        assert.equal(replacementReads, 0);
        clock.advance(180);
        assert.ok(replacementReads > 0);
        assert.equal(highlights.has("splitpage-untagged"), true);
      }
    } finally {
      current?.dispose();
      scheduler.dispose();
      css.highlights = oldHighlights;
      (win as unknown as Record<string, unknown>).Highlight = oldHighlight;
      realm.Highlight = oldHighlight;
    }
  });
}

test("a tag change in a Writer beat is one tagging edit of the stored beat between two undo breaks, and a stale beat writes nothing", () => {
  const h = fixture();
  const rich = createRichText({ DOMParser: win.DOMParser, images: { known: () => null, fromDataUrl: () => null }, ids: { id: () => "unused", docId: () => "unused" } });
  const html = 'now <span class="tag-anchor" data-tag-cat="sound" data-tag-name="rain on umbrella" contenteditable="false"><em>Rain</em></span> falls';
  const doc = migrateRows({ title: "Writer", rows: [{ id: "R1" }] }, h.migration.ports);
  Object.assign(doc.rows[0] as object, { audioText: html });
  const { document } = fakeDocument(doc);
  const left: Element[] = [];
  let breaks = 0;
  win.document.body.innerHTML = '<div id="writer"><div id="writer-doc"><span class="wr-beat" data-id="R1" data-field="audioText"></span></div></div>';
  const owner = startProductionTags({ ...h.ports, document,
    text: { ...h.ports.text, scriptCellOf: html => rich.decode(String(html ?? "")) },
    editing: { ...h.ports.editing, cells: () => ({ edit: () => null, leave: cell => { left.push(cell); } }) },
    undo: { breakCoalescing: () => { breaks++; } }
  });
  try {
    const change = { rowId: "R1", field: "audioText", span: { from: 4, to: 8, depth: 0, id: "t:sound:rain on umbrella" }, cat: "prop", name: "rain on umbrella",
      completion: "rain on umbrella" } as const;
    assert.equal(changeTagOccurrence({ ...change, text: "now Rain falls!" }), false, "a beat whose stored text differs is stale");
    assert.deepEqual([h.edits.ran.length, breaks], [0, 0]);
    assert.equal(changeTagOccurrence({ ...change, text: "now Rain falls" }), false, "a refused edit is not reported as a change");
    h.edits.answer({ kind: "applied", generation: 1, changes: changeSet({}) });
    assert.equal(changeTagOccurrence({ ...change, text: "now Rain falls" }), true);
    assert.deepEqual(left, Array.from({ length: 3 }, () => win.document.querySelector(".wr-beat")));
    assert.deepEqual([h.edits.ran.map(command => command.name), breaks], [["tag-change", "tag-change"], 4]);
    const plan = (h.edits.ran[1] as NonNullable<(typeof h.edits.ran)[0]>).plan(doc, createSessionCapabilities("standalone", { edit: () => ({ allowed: true }), comment: () => ({ allowed: true }) }));
    assert.ok(plan && !("refused" in plan));
    plan.apply(doc);
    assert.equal(doc.rows[0]?.audioText,
      'now <span class="tag-anchor" data-tag-cat="prop" data-tag-name="rain on umbrella" contenteditable="false"><em>rain on umbrella</em></span> falls');
    assert.ok(doc.productionTags?.some(tag => tag?.cat === "prop" && tag.name === "rain on umbrella"));
  } finally { owner.dispose(); win.document.body.innerHTML = ""; }
});

test("registering a tag and finding a new person plan shared registry writes in isolation", () => {
  const h = fixture();
  const doc = migrateRows({ title: "Production", rows: [{ id: "R1" }] }, h.migration.ports);
  const { document } = fakeDocument(doc);
  const shared = { author: () => ({ id: "editor_1", by: "Ada" }), ranks: () => [], heads: () => [] };
  const owner = startProductionTags({ ...h.ports, document, shared: { ports: () => shared, refused: () => assert.fail("registry write refused") } });
  try {
    registerProductionTag("prop", "Mug");
    findOrAddPerson("Ada");
    assert.deepEqual(h.edits.ran.map(command => command.name), ["register-tag", "add-person"]);
    const capabilities = createSessionCapabilities("shared", { edit: () => ({ allowed: true }), comment: () => ({ allowed: true }) });
    for (const command of h.edits.ran) {
      const plan = command.plan(doc, capabilities);
      assert.ok(plan && !("refused" in plan) && plan.shared);
      assert.deepEqual(plan.shared.operations.map(operation => operation.kind), ["record-create"]);
    }
  } finally { owner.dispose(); }
});
