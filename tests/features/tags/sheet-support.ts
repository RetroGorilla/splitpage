import { createTableColumnLayouts } from "../../../src/application/preferences/table-column-layout.ts";
import { createProductionIndex } from "../../../src/application/production/production-index.ts";
import type { RecordCommandRun } from "../../../src/application/commands/shared-records.ts";
import { deepFreeze } from "../../../src/core/document/freeze.ts";
import type { TagCategoryId } from "../../../src/core/document/tags.ts";
import type { BrollEntry } from "../../../src/core/production/broll.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import type { WorkspaceScope } from "../../../src/features/common/workspace-scope.ts";
import type { TagSheetPorts, TagSheetWriters } from "../../../src/features/tags/ports.ts";
import type { TagSheetRenderContext } from "../../../src/features/tags/sheet-table.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { fakeDocument } from "../fakes.ts";

export type SheetCall = readonly unknown[];

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
    map
  };
}

export function sheetFixture(options: { canPick?: boolean; picked?: string | null; shots?: readonly BrollEntry[] } = {}) {
  const win = jsdomWindow() as unknown as Window & typeof globalThis;
  const migration = fakeMigration();
  const tag = (cat: TagCategoryId, name: string) => ({ text: name, marks: { tag: "t:" + cat + ":" + name } });
  const doc = migrateRows({
    schema: 2,
    rows: [
      { id: "r1", visualText: migration.cell([tag("prop", "Hat"), { text: " at ", marks: {} }, tag("location", "Beach")]), audioText: "One", status: "shot" },
      { id: "r2", visualText: migration.cell([tag("location", "Beach"), { text: " ", marks: {} }, tag("cast", "Ada")]), audioText: "Two words here" },
      { id: "r3", visualText: migration.cell([tag("vfx", "Explosion"), { text: " ", marks: {} }, tag("gear", "Drone")]), audioText: "Three" },
      { id: "r4", visualText: migration.cell([tag("sound", "Boom")]), audioText: "Four" }
    ],
    people: [{ id: "p1", name: "Ada Crew" }],
    productionTags: [
      { id: "t_hat", cat: "prop", name: "Hat", owner: "p1", notes: "Felt https://example.com/hat" },
      { id: "t_beach", cat: "location", name: "Beach" },
      { id: "t_ada", cat: "cast", name: "Ada" },
      { id: "t_drone", cat: "gear", name: "Drone" },
      { id: "t_tripod", cat: "gear", name: "Tripod" },
      { id: "t_boom", cat: "vfx", name: "Explosion", path: "https://example.com/explosion" },
      { id: "t_sfx", cat: "sound", name: "Boom", path: "edit/sfx/boom.wav" },
      { id: "t_title", cat: "vfx", name: "Title card" }
    ]
  }, migration.ports);
  const document = fakeDocument(doc);
  const calls: SheetCall[] = [];
  const done: RecordCommandRun = { changed: true, held: false };
  const drafts = new Map<string, string>();
  const notShown: number[] = [];
  const writers: TagSheetWriters = {
    setStatus: (key, status) => { calls.push(["status", key, status]); },
    setStatusOf: (keys, status, hidden) => { calls.push(["status-of", [...keys], status]); notShown.push(hidden); },
    setOwner: (key, person) => { calls.push(["owner", key, person]); },
    setNotes: (key, text, resubmit) => { calls.push(["notes", key, text, resubmit ?? false]); },
    setPath: (key, text, resubmit) => { calls.push(["path", key, text, resubmit ?? false]); },
    draft: (field, key) => drafts.get(field + "|" + key) ?? null,
    rename: (key, name) => { calls.push(["rename", key, name]); return key.split(" ")[0] + " " + name.toLowerCase(); },
    removeLabel: key => { calls.push(["remove", key]); },
    deleteFromList: key => { calls.push(["delete", key]); },
    tagAll: key => { calls.push(["tag-all", key]); },
    untagged: key => key === "prop hat" ? 2 : 0,
    addItem: (cat, name, path) => { calls.push(["add", cat, name, path]); return done; },
    addPerson: name => { calls.push(["person", name]); return done; },
    dropNewPerson: () => {}
  };
  const storage = memoryStorage();
  const columns = createTableColumnLayouts({ storage: () => storage });
  let picks = 0;
  const ports: TagSheetPorts = {
    document: document.document,
    sessions: document.sessions,
    production: createProductionIndex(migration.ports.readers, deepFreeze),
    footage: { entries: () => options.shots ?? [] },
    overview: {
      showView: id => { calls.push(["view", id]); },
      openItem: id => { calls.push(["open-item", id]); },
      script: () => { calls.push(["script"]); }
    },
    text: { productionReaders: migration.ports.readers, scriptCellOf: html => migration.ports.readers.cellOf(String(html ?? "")) },
    columns,
    writers,
    saves: { dueNow: () => { calls.push(["save"]); } },
    beats: { reveal: id => { calls.push(["jump", id]); } },
    files: {
      reveal: path => { calls.push(["reveal", path]); },
      pick: () => { picks++; return Promise.resolve(options.picked === undefined ? "D:/media/picked.mov" : options.picked); },
      canPick: () => options.canPick ?? true
    },
    links: { open: url => { calls.push(["link", url]); } },
    personColors: { personColor: () => "blue" }
  };
  const list = win.document.createElement("div");
  const inspectorHost = win.document.createElement("div");
  const bulkHost = win.document.createElement("div");
  win.document.body.append(list, inspectorHost, bulkHost);
  const shell = {
    renders: 0, opened: [] as string[], closed: 0, query: "", selectMode: false, inspectedId: null as string | null,
    scope: null as WorkspaceScope | null
  };
  const ctx: TagSheetRenderContext = {
    get query() { return shell.query; },
    get scope() { return shell.scope; },
    get selectMode() { return shell.selectMode; },
    get inspectedId() { return shell.inspectedId; },
    openInspector: id => { shell.opened.push(id); shell.inspectedId = id; },
    closeInspector: () => { shell.closed++; shell.inspectedId = null; },
    render: () => { shell.renders++; }
  };
  const tagged = (cat: TagCategoryId, name: string, words: string) => migration.cell([{ ...tag(cat, name), text: words }]);
  const cue = (words: string) => migration.cell([{ text: words, marks: { cue: true } }]);
  return { win, doc, tagged, cue, document, ports, writers, calls, notShown, drafts, storage, columns, list, inspectorHost, bulkHost, shell, ctx, picks: () => picks };
}

export function beatScope(label: string, ...rowIds: string[]): WorkspaceScope {
  return { kind: rowIds.length > 1 ? "scene" : "beat", id: rowIds[0] ?? "", label, rowIds: new Set(rowIds) };
}

export function click(el: Element | null | undefined): void {
  if (!el) throw new Error("nothing to click");
  el.dispatchEvent(new (el.ownerDocument.defaultView as Window & typeof globalThis).MouseEvent("click", { bubbles: true, cancelable: true }));
}

export function rowKeys(host: Element): string[] {
  return [...host.querySelectorAll<HTMLElement>("tr.srow")].map(row => row.dataset["key"] ?? "");
}

export async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
}
