import "../../src/test/_dom.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PreferenceChange } from "../../src/application/preferences/preferences.ts";
import { TABLE_COLUMN_LAYOUTS_KEY } from "../../src/application/preferences/table-column-layout.ts";
import { tableColumnLayouts } from "../../src/bootstrap/wiring/ports/table-columns.ts";
import { PREF_EVENT } from "../../src/bootstrap/wiring/preferences-owner.ts";

test("the shared column layouts persist and announce writes and resets", () => {
  const savedCustomEvent = globalThis.CustomEvent;
  globalThis.CustomEvent = window.CustomEvent;
  const changes: PreferenceChange[] = [];
  const announce = (event: Event): void => {
    changes.push((event as CustomEvent<PreferenceChange>).detail);
  };
  document.addEventListener(PREF_EVENT, announce);
  const defs = [
    { id: "name", label: "Name", defaultWidth: 120, minWidth: 60 },
    { id: "notes", label: "Notes", defaultWidth: 240, minWidth: 80 }
  ];
  const defaults = { order: ["name", "notes"], widths: { name: 120, notes: 240 } };
  const custom = { order: ["notes", "name"], widths: { name: 140, notes: 260 } };

  try {
    const layouts = tableColumnLayouts();
    assert.equal(tableColumnLayouts(), layouts);
    assert.deepEqual(layouts.read("post", defs), defaults);
    assert.deepEqual(changes, []);

    assert.deepEqual(layouts.write("post", custom, defs), custom);
    const stored = JSON.stringify({ post: custom });
    assert.equal(localStorage.getItem(TABLE_COLUMN_LAYOUTS_KEY), stored);
    assert.deepEqual(tableColumnLayouts().read("post", defs), custom);
    assert.deepEqual(changes, [{ key: TABLE_COLUMN_LAYOUTS_KEY, value: stored }]);

    assert.deepEqual(layouts.reset("post", defs), defaults);
    assert.equal(localStorage.getItem(TABLE_COLUMN_LAYOUTS_KEY), null);
    assert.deepEqual(layouts.read("post", defs), defaults);
    assert.deepEqual(changes, [
      { key: TABLE_COLUMN_LAYOUTS_KEY, value: stored },
      { key: TABLE_COLUMN_LAYOUTS_KEY, value: null }
    ]);
  } finally {
    document.removeEventListener(PREF_EVENT, announce);
    localStorage.removeItem(TABLE_COLUMN_LAYOUTS_KEY);
    globalThis.CustomEvent = savedCustomEvent;
  }
});
