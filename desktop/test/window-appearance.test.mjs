import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { createThemeChoice, backgroundColorFor, titleBarOverlayFor, reachableBounds, boundsToSave, tabArea, tornOffBounds } = require(path.join(here, "..", "window-appearance.ts"));

const cases = [];
const test = (name, fn) => cases.push({ name, fn });

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-theme-"));
  return path.join(dir, "nested", "theme.json");
}

const display = (x, y, width, height) => ({ workArea: { x, y, width, height } });

test("with no theme file, or an unreadable or unknown one, the choice is system", () => {
  const file = tempFile();
  const choice = createThemeChoice({ filePath: () => file });
  assert.equal(choice.read(), "system");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "not json");
  assert.equal(choice.read(), "system");
  fs.writeFileSync(file, JSON.stringify({ theme: "purple" }));
  assert.equal(choice.read(), "system");
});

test("a written choice is read back, creating the folder", () => {
  const file = tempFile();
  const choice = createThemeChoice({ filePath: () => file });
  choice.write("dark");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { theme: "dark" });
  assert.equal(choice.read(), "dark");
  choice.write("light");
  assert.equal(choice.read(), "light");
});

test("writing the choice already stored leaves the file alone", () => {
  const file = tempFile();
  const choice = createThemeChoice({ filePath: () => file });
  choice.write("system");
  assert.equal(fs.existsSync(file), false);
  choice.write("dark");
  fs.utimesSync(file, new Date(0), new Date(0));
  choice.write("dark");
  assert.equal(fs.statSync(file).mtimeMs, 0);
});

test("a failed write is swallowed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-theme-"));
  const blocker = path.join(dir, "file");
  fs.writeFileSync(blocker, "");
  const choice = createThemeChoice({ filePath: () => path.join(blocker, "theme.json") });
  choice.write("dark");
  assert.equal(choice.read(), "system");
});

test("window and title bar colours follow dark or light", () => {
  assert.equal(backgroundColorFor(true), "#0F0E0C");
  assert.equal(backgroundColorFor(false), "#F1F0ED");
  assert.deepEqual(titleBarOverlayFor(true, 36), { color: "#0F0E0C", symbolColor: "#ECEBE7", height: 36 });
  assert.deepEqual(titleBarOverlayFor(false, 36), { color: "#F1F0ED", symbolColor: "#171613", height: 36 });
});

test("saved bounds are kept where enough title bar can be dragged", () => {
  const displays = [display(0, 0, 1920, 1040), display(1920, 0, 1280, 1000)];
  const onFirst = { x: 100, y: 100, width: 800, height: 600 };
  const onSecond = { x: 2000, y: 50, width: 800, height: 600 };
  const straddling = { x: -500, y: 100, width: 800, height: 600 };
  const atTheBottom = { x: 100, y: 904, width: 800, height: 600 };
  const nudgedUp = { x: 100, y: -8, width: 800, height: 600 };
  for (const kept of [onFirst, onSecond, straddling, atTheBottom, nudgedUp]) assert.equal(reachableBounds(kept, displays), kept);
  assert.equal(reachableBounds(null, displays), null);
  assert.equal(reachableBounds({ x: "1" }, displays), null);
  assert.equal(reachableBounds(onFirst, []), null);
});

test("a window with too little title bar on screen moves into the nearest work area at its size", () => {
  const displays = [display(0, 0, 1920, 1040), display(1920, 0, 1280, 1000)];
  const moved = (x, y, width = 800, height = 600) => reachableBounds({ x, y, width, height }, displays);
  assert.deepEqual(reachableBounds({ x: 1500, y: 940, width: 1200, height: 800 }, [display(0, 0, 1536, 976)]),
    { x: 336, y: 176, width: 1200, height: 800 });
  assert.deepEqual(moved(4000, 100), { x: 2400, y: 100, width: 800, height: 600 });
  assert.deepEqual(moved(-700, 100), { x: 0, y: 100, width: 800, height: 600 }, "only the caption buttons showed");
  assert.deepEqual(moved(100, -300), { x: 100, y: 0, width: 800, height: 600 }, "title bar above the screen");
  assert.deepEqual(moved(100, 1030), { x: 100, y: 440, width: 800, height: 600 }, "title bar below the screen");
  assert.deepEqual(moved(100, 1022), { x: 100, y: 440, width: 800, height: 600 }, "title bar on screen with nothing under it");
  assert.deepEqual(moved(100, 905), { x: 100, y: 440, width: 800, height: 600 }, "too little under the title bar");
  assert.deepEqual(moved(-5000, 0, 4000, 3000), { x: 0, y: 0, width: 1920, height: 1040 }, "too big to keep its size");
});

test("a size a scaled display reads a pixel off is not saved", () => {
  const saved = { x: 100, y: 80, width: 1401, height: 901 };
  const seen = { x: 100, y: 80, width: 1402, height: 902 };
  assert.equal(boundsToSave(seen, seen, saved).saved, saved);
  const jitter = boundsToSave({ x: 99, y: 80, width: 1401, height: 903 }, seen, saved);
  assert.equal(jitter.saved, saved);
  assert.equal(jitter.seen, seen, "the baseline does not follow a change that was left out");
  assert.equal(boundsToSave(seen, seen, null).saved, null);
});

test("a move or a resize is saved, and leaves what the person did not change", () => {
  const saved = { x: 100, y: 80, width: 1401, height: 901 };
  const seen = { x: 100, y: 80, width: 1402, height: 902 };
  assert.deepEqual(boundsToSave({ x: 300, y: 80, width: 1402, height: 902 }, seen, saved).saved, { x: 300, y: 80, width: 1401, height: 901 });
  assert.deepEqual(boundsToSave({ x: 100, y: 80, width: 900, height: 700 }, seen, saved).saved, { x: 100, y: 80, width: 900, height: 700 });
  const first = { x: 5, y: 6, width: 700, height: 500 };
  assert.equal(boundsToSave(first, seen, null).saved, first);
});

test("small moves one after another are not lost", () => {
  let place = { saved: { x: 0, y: 0, width: 800, height: 600 }, seen: { x: 0, y: 0, width: 800, height: 600 } };
  for (let i = 1; i <= 20; i++) place = boundsToSave({ x: 10 * i, y: i, width: 800, height: 600 }, place.seen, place.saved);
  assert.equal(place.saved.x, 200);
  assert.ok(Math.abs(place.saved.y - 20) <= 1, "y was left at " + place.saved.y);
});

test("the page area leaves room for the tab strip except in full screen", () => {
  assert.deepEqual(tabArea({ width: 1400, height: 902 }, false, 36), { x: 0, y: 36, width: 1400, height: 866 });
  assert.deepEqual(tabArea({ width: 1536, height: 1024 }, true, 36), { x: 0, y: 0, width: 1536, height: 1024 });
  assert.deepEqual(tabArea({ width: 800, height: 20 }, false, 36), { x: 0, y: 36, width: 800, height: 0 });
});

test("a torn-off window keeps its size where it was dropped, inside that display", () => {
  const area = { x: 1920, y: 0, width: 1280, height: 680 };
  const size = { x: -8, y: -8, width: 900, height: 600 };
  assert.deepEqual(tornOffBounds(size, { x: 2000, y: 40 }, area), { x: 2000, y: 40, width: 900, height: 600 });
  assert.deepEqual(tornOffBounds(size, { x: 3100, y: 600 }, area), { x: 2300, y: 80, width: 900, height: 600 });
  assert.deepEqual(tornOffBounds(size, { x: 1800, y: -50 }, area), { x: 1920, y: 0, width: 900, height: 600 });
  assert.deepEqual(tornOffBounds({ width: 1936, height: 1048 }, { x: 2500, y: 300 }, area), area);
});

let failed = 0;
for (const c of cases) {
  try { await c.fn(); console.log("ok   " + c.name); } catch (e) { failed++; console.log("FAIL " + c.name + "\n     " + (e && e.stack || e)); }
}
if (failed) { console.log(failed + " FAILED"); process.exit(1); }
console.log("ALL PASS (" + cases.length + ")");
