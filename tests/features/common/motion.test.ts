import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { jumpBehavior, setShown, whenFaded } from "../../../src/features/common/motion.ts";
import { fakeAnimations } from "../fakes.ts";
import { fakeFade } from "../fake-fade.ts";

const win = jsdomWindow() as unknown as Window & typeof globalThis;

test("a hidden layer is inert at once and a shown one is not", () => {
  const layer = win.document.createElement("div");
  setShown(layer, false);
  assert.deepEqual([layer.hidden, layer.inert], [true, true]);
  setShown(layer, true);
  assert.deepEqual([layer.hidden, layer.inert], [false, false]);
});

test("whenFaded waits for the running fade, also a cancelled one, and runs at once without one", async () => {
  const layer = win.document.createElement("div");
  const ran: string[] = [];
  whenFaded(layer, () => { ran.push("still"); });
  assert.deepEqual(ran, ["still"]);
  const fade = fakeFade(layer);
  whenFaded(layer, () => { ran.push("faded"); });
  assert.deepEqual(ran, ["still"]);
  await fade.end();
  assert.deepEqual(ran, ["still", "faded"]);
  Object.defineProperty(layer, "getAnimations", { configurable: true, value: () => [{ finished: Promise.reject(new Error("cancelled")) }] });
  whenFaded(layer, () => { ran.push("cancelled"); });
  await new Promise<void>(resolve => { setImmediate(resolve); });
  assert.deepEqual(ran, ["still", "faded", "cancelled"]);
});

test("a jump is smooth, and immediate with reduced motion", () => {
  fakeAnimations(win);
  assert.equal(jumpBehavior(win), "smooth");
  fakeAnimations(win, true);
  assert.equal(jumpBehavior(win), "instant");
});

test("no feature asks for a smooth jump without the reduced-motion check", () => {
  const features = fileURLToPath(new URL("../../../src/features/", import.meta.url));
  const own = readdirSync(features, { recursive: true, encoding: "utf8" })
    .filter(file => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .filter(file => /behavior:\s*["']smooth["']/.test(readFileSync(join(features, file), "utf8")));
  assert.deepEqual(own, []);
});
