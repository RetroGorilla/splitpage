import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../../../src/core/migrate.ts";
import { renderRundown, startRundown } from "../../../src/features/rundown/rundown.ts";
import { fakeDocument, fakePreferenceChanges } from "../fakes.ts";
import { fakeRundownPorts } from "./support.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";

Object.assign(globalThis, { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} });

const script = (ids: readonly string[]) =>
  migrateRows({ title: "T", rows: ids.map((id) => ({ id, audioText: "Beat " + id, lengthSeconds: 10 })) }, fakeMigration().ports);

function setup(ids: readonly string[]) {
  document.body.innerHTML = '<div id="rows"></div><button id="elsewhere"></button><div id="rundown"><div class="rundown-sections"></div><div class="rundown-ruler"></div>' +
    '<div class="rundown-track"><div class="rundown-blocks"></div><div class="rundown-playhead"></div></div></div>';
  Object.defineProperty(document.querySelector(".rundown-track"), "clientWidth", { configurable: true, get: () => 1200 });
  const source = fakeDocument(script(ids)), changes = fakePreferenceChanges();
  let minimized = false;
  const owner = startRundown(fakeRundownPorts(source.document, { minimized: { rundownMin: () => minimized, setRundownMin: () => {} }, changes: changes.changes }));
  renderRundown();
  const blocks = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(".rd-block")];
  return {
    owner, blocks,
    stops: () => blocks().filter((el) => el.tabIndex === 0).map((el) => el.dataset.row),
    focused: () => document.activeElement?.closest<HTMLElement>(".rd-block")?.dataset.row,
    focus: (id: string) => { blocks().find((el) => el.dataset.row === id)?.focus(); },
    key: (key: string) => { document.activeElement?.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); },
    show: (next: readonly string[]) => { source.edit(script(next)); renderRundown(); },
    caret: (id: string) => {
      const host = document.getElementById("rows") as HTMLElement;
      host.innerHTML = '<div class="row" data-id="' + id + '"><button></button></div>';
      host.querySelector("button")?.focus();
    },
    minimize: (on: boolean) => { minimized = on; changes.emit({ name: "rundownMin", value: on ? "1" : "0", elsewhere: false }); }
  };
}

test("rundown Tab stop: an arrow key from a clicked beat takes it from the beat that had it", () => {
  const f = setup(["a", "b", "c", "d"]);
  f.focus("c");
  assert.deepEqual(f.stops(), ["a"]);
  f.key("ArrowRight");
  assert.equal(f.focused(), "d");
  assert.deepEqual(f.stops(), ["d"]);
  f.owner.dispose();
});

test("rundown Tab stop: it moves with the beat reached by arrow key, and goes back to the current beat when that one is deleted", () => {
  const f = setup(["a", "b", "c", "d"]);
  f.caret("b");
  f.focus("c");
  f.key("ArrowRight");
  f.show(["d", "a", "b", "c"]);
  assert.deepEqual([f.focused(), f.stops()], ["d", ["d"]]);
  f.show(["a", "b", "c"]);
  assert.deepEqual(f.stops(), ["b"]);
  f.owner.dispose();
});

function random(seed: number): (n: number) => number {
  let s = seed;
  return (n) => { s = (s * 48271) % 2147483647; return s % n; };
}

test("rundown Tab stop: generated focus, keys, edits and repaints always leave exactly one", () => {
  const seen = new Map<string, number>();
  for (let seed = 1; seed <= 200; seed++) {
    const at = random(seed * 7919);
    let made = 0, small = false;
    let ids = Array.from({ length: 1 + at(9) }, () => "b" + made++);
    const f = setup(ids);
    const steps: string[] = [];
    for (let i = 0; i < 20; i++) {
      const id = ids[at(ids.length)] as string;
      const op = ["focus", "focus", "key", "key", "caret", "insert", "delete", "move", "repaint", "minimize", "blur"][at(11)] as string;
      const from = f.focused();
      if (op === "focus") f.focus(id);
      else if (op === "key") f.key(["ArrowLeft", "ArrowRight", "Home", "End"][at(4)] as string);
      else if (op === "caret") f.caret(id);
      else if (op === "insert") { ids = ids.toSpliced(at(ids.length + 1), 0, "b" + made++); f.show(ids); }
      else if (op === "delete" && ids.length > 1) { const gone = at(2) && f.focused() || id; ids = ids.filter((x) => x !== gone); f.show(ids); }
      else if (op === "move") { ids = ids.filter((x) => x !== id); ids.splice(at(ids.length + 1), 0, id); f.show(ids); }
      else if (op === "minimize") f.minimize(small = !small);
      else if (op === "blur") document.getElementById("elsewhere")?.focus();
      else renderRundown();
      steps.push(op);
      const focused = f.focused(), stops = f.stops();
      if (from) seen.set(op, (seen.get(op) ?? 0) + 1);
      assert.equal(stops.length, small ? 0 : 1, "seed " + seed + ": " + steps.join(", ") + " left " + stops.join());
      if (op === "key" && focused !== from) assert.deepEqual(stops, [focused], "seed " + seed + ": " + steps.join(", "));
    }
    f.owner.dispose();
  }
  for (const op of ["key", "insert", "delete", "move", "repaint"]) assert.ok((seen.get(op) ?? 0) > 50, op + " ran from a focused beat");
});
