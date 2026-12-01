import test from "node:test";
import assert from "node:assert/strict";
import {
  TABLE_COLUMN_LAYOUTS_KEY,
  TABLE_COLUMN_WIDTH_MAX,
  clampTableColumnWidth,
  createTableColumnLayouts,
  defaultTableColumnLayout,
  isTableColumnLayoutCustom,
  normalizeTableColumnLayout,
  type TableColumnDef
} from "../../src/application/preferences/table-column-layout.ts";
import type { KeyValueStorage } from "../../src/application/recovery/conflict-stash.ts";
import type { PreferenceChange } from "../../src/application/preferences/preferences.ts";

const DEFS: readonly TableColumnDef[] = [
  { id: "shot", label: "Shot", defaultWidth: 80, minWidth: 50 },
  { id: "scene", label: "Scene", defaultWidth: 160, minWidth: 90 },
  { id: "notes", label: "Notes", defaultWidth: 240, minWidth: 120 }
];

function memoryStorage(): KeyValueStorage {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: (key) => { data.delete(key); }
  };
}

test("normalizeTableColumnLayout drops unknown IDs, deduplicates, appends missing defaults, and clamps widths", () => {
  const layout = normalizeTableColumnLayout({
    order: ["notes", "ghost", "notes", "shot"],
    widths: {
      shot: 12,
      scene: 9999,
      notes: "bad",
      ghost: 300
    }
  }, DEFS);

  assert.deepEqual(layout.order, ["notes", "shot", "scene"]);
  assert.deepEqual(layout.widths, {
    shot: 50,
    scene: TABLE_COLUMN_WIDTH_MAX,
    notes: 240
  });
});

test("clampTableColumnWidth handles non-finite values and bounds", () => {
  const def = DEFS[0];
  assert.ok(def);
  assert.equal(clampTableColumnWidth(NaN, def), 80);
  assert.equal(clampTableColumnWidth(Infinity, def), 80);
  assert.equal(clampTableColumnWidth("100", def), 80);
  assert.equal(clampTableColumnWidth(10, def), 50);
  assert.equal(clampTableColumnWidth(1500, def), TABLE_COLUMN_WIDTH_MAX);
  assert.equal(clampTableColumnWidth(123.6, def), 124);
});

test("isTableColumnLayoutCustom detects order or width differences from defaults", () => {
  const defaults = defaultTableColumnLayout(DEFS);
  assert.equal(isTableColumnLayoutCustom(defaults, DEFS), false);
  assert.equal(isTableColumnLayoutCustom({
    order: ["scene", "shot", "notes"],
    widths: { ...defaults.widths }
  }, DEFS), true);
  assert.equal(isTableColumnLayoutCustom({
    order: [...defaults.order],
    widths: { ...defaults.widths, notes: 300 }
  }, DEFS), true);
});

test("createTableColumnLayouts persists per-table layouts, clears defaults, and resets cleanly", () => {
  const storage = memoryStorage();
  const changes: PreferenceChange[] = [];
  const layouts = createTableColumnLayouts({
    storage: () => storage,
    announce: (change) => { changes.push(change); }
  });

  assert.deepEqual(layouts.read("prod", DEFS), defaultTableColumnLayout(DEFS));

  const savedProd = layouts.write("prod", {
    order: ["notes", "shot", "scene"],
    widths: { shot: 100, scene: 160, notes: 320 }
  }, DEFS);
  assert.deepEqual(savedProd.order, ["notes", "shot", "scene"]);
  assert.equal(savedProd.widths["notes"], 320);
  assert.equal(changes.length, 1);
  assert.equal(changes[0]?.key, TABLE_COLUMN_LAYOUTS_KEY);

  const savedBroll = layouts.write("broll", {
    order: ["shot", "scene", "notes"],
    widths: { shot: 95, scene: 160, notes: 240 }
  }, DEFS);
  assert.equal(savedBroll.widths["shot"], 95);

  assert.deepEqual(layouts.read("prod", DEFS), savedProd);
  assert.deepEqual(layouts.read("broll", DEFS), savedBroll);
  assert.deepEqual(layouts.read("post", DEFS), defaultTableColumnLayout(DEFS));

  const resetProd = layouts.reset("prod", DEFS);
  assert.deepEqual(resetProd, defaultTableColumnLayout(DEFS));
  assert.deepEqual(layouts.read("prod", DEFS), defaultTableColumnLayout(DEFS));
  assert.deepEqual(layouts.read("broll", DEFS), savedBroll);

  layouts.write("broll", defaultTableColumnLayout(DEFS), DEFS);
  assert.equal(storage.getItem(TABLE_COLUMN_LAYOUTS_KEY), null);
});

test("createTableColumnLayouts recovers from corrupt JSON in storage", () => {
  const storage = memoryStorage();
  storage.setItem(TABLE_COLUMN_LAYOUTS_KEY, "{not-valid-json");
  const layouts = createTableColumnLayouts({ storage: () => storage });
  assert.deepEqual(layouts.read("prod", DEFS), defaultTableColumnLayout(DEFS));
});
