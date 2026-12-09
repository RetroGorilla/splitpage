import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../../../src/core/migrate.ts";
import { productionReaders } from "../../../src/bootstrap/document-ports.ts";
import { cellOf } from "../../../src/bootstrap/richtext.ts";
import { renderRundown, startRundown } from "../../../src/features/rundown/rundown.ts";
import type { RundownPorts } from "../../../src/features/rundown/ports.ts";
import { fakeActions, fakeDocument, fakePreferenceChanges } from "../fakes.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";

const FAMILY = "\u{1F468}‍\u{1F469}‍\u{1F467}";

function snippetsOf(t: TestContext, audio: readonly string[]): string[] {
  document.body.innerHTML = '<div id="rundown"><div class="rundown-ruler"></div><div class="rundown-track"><div class="rundown-blocks"></div></div></div>';
  const track = document.querySelector<HTMLElement>(".rundown-track") as HTMLElement;
  Object.defineProperty(track, "clientWidth", { configurable: true, get: () => 800 });
  const doc = migrateRows({ rows: audio.map((text, i) => ({ id: "s" + i, audioText: text })) }, fakeMigration().ports);
  const ports: RundownPorts = {
    document: fakeDocument(doc).document,
    text: { cellOf, productionReaders, cacheSeal: ((value: unknown) => value) as RundownPorts["text"]["cacheSeal"] },
    rowDrag: { dragging: () => null, end: () => {} },
    cells: { moveRow: () => {} },
    actions: fakeActions().actions,
    minimized: { rundownMin: () => false, setRundownMin: () => {} },
    changes: fakePreferenceChanges().changes
  };
  const owner = startRundown(ports);
  t.after(() => { owner.dispose(); });
  renderRundown();
  return [...document.querySelectorAll(".rd-block")].map((block) => block.querySelector(".rd-snip")?.textContent ?? "");
}

test("a beat's snippet is cut before a joined emoji, never inside it (#1894 item 14)", (t) => {
  const x = (n: number): string => "x".repeat(n);
  const snips = snippetsOf(t, [x(85) + FAMILY + " tail", x(82) + FAMILY + " tail", "Short " + FAMILY]);
  assert.deepEqual(snips, [x(85), x(82) + FAMILY, "Short " + FAMILY]);
});
