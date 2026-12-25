import { createProductionPrepState } from "../../../src/application/production/prep-state.ts";
import { createProductionSelection } from "../../../src/application/editing/production-selection.ts";
import { createDeleteConfirm } from "../../../src/application/editing/delete-confirm.ts";
import { createProductionIndex } from "../../../src/application/production/production-index.ts";
import { deepFreeze } from "../../../src/core/document/freeze.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import type { TagPanelPorts } from "../../../src/features/tags/ports.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fakeDocument, fakeEdits, fakeNotices, fakeSharedCommands, fakeStandaloneRecords } from "../fakes.ts";

export function tagPanelFixture(win: Window & typeof globalThis, tag: { id: string; cat: string; name: string }, migration = fakeMigration()) {
  const doc = migrateRows({ schema: 2, rows: [], productionTags: [tag] }, migration.ports);
  const document = fakeDocument(doc);
  const edits = fakeEdits();
  const timers = { start: () => 0, stop: () => {} };
  const ports: TagPanelPorts = {
    sharedCommands: fakeSharedCommands(),
    preferences: { panelGrouping: () => null },
    changes: { onChange: () => () => {} },
    focus: { lastRow: () => null },
    beats: { setFilmed: () => {}, reveal: () => {} },
    footage: { entries: () => [], open: () => {} },
    view: {
      prep: () => createProductionPrepState(),
      gearGroupBy: () => "flat", productionGroupBy: () => "cat",
      setGearGroupBy: () => {}, setProductionGroupBy: () => {},
      setTagAddingPerson: () => {}, setTagRenaming: () => {},
      tagAddingPersonKey: () => null, tagRenamingKey: () => null,
      tagExpandedKey: () => null, setTagExpanded: () => {}
    },
    document: document.document,
    lifetime: document.lifetime,
    edits: edits.edits,
    shared: fakeStandaloneRecords(),
    production: createProductionIndex(migration.ports.readers, deepFreeze),
    text: {
      productionReaders: migration.ports.readers,
      cellOf: () => deepFreeze([]),
      scriptCellOf: () => deepFreeze([]),
      inertBody: (html) => { const body = win.document.createElement("div"); body.innerHTML = String(html ?? ""); return body; },
      retagBody: (body) => body.innerHTML,
      sanitizeHtml: (html) => String(html ?? "")
    },
    deletion: createDeleteConfirm(timers),
    selection: createProductionSelection(timers),
    shotHiding: { reveal: () => {} },
    panels: { open: () => {} },
    personColors: { personColor: () => "blue" },
    undo: { undo: () => {}, last: () => null, breakCoalescing: () => {} },
    notices: fakeNotices().notices,
    ids: migration.ids,
    bulkTag: () => ({ hits: 0, inTags: 0, skipped: 0 })
  };
  return { ports, doc, document, edits, migration };
}
