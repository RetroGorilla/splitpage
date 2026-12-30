import "./_dom.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { startupReady } from "../application/startup-signal.ts";
import { trackAllListeners } from "./_global-listener-inventory.mjs";

const { snapshot, minus } = trackAllListeners();
const proto = window.EventTarget.prototype;

const { bootApp, closeApp, rewireApp } = await import("./_app-boot.mjs");
await bootApp();
const app = await import("../bootstrap/app.ts");
const { rootRoutesTaken } = await import("../bootstrap/wiring/editor.ts");
const { ROOT_CLICK_ORDER, ROOT_MOUSEDOWN_ORDER } = await import("../features/routing/root-router.ts");

async function restart() {
  app.startApp(await rewireApp());
  await startupReady();
}

after(() => {
  app.stopApp();
  closeApp();
});

test("one throwing disposer does not stop the rest: every other mount is released, the app counts as stopped, and the failure is reported", async () => {
  app.stopApp();
  const stopped = snapshot();
  await restart();

  const rows = document.getElementById("rows");
  const failure = new Error("rows cleanup failed");
  rows.removeEventListener = function (type, listener, options) {
    if (type === "dragstart") throw failure;
    return proto.removeEventListener.call(this, type, listener, options);
  };
  let thrown = null;
  try {
    app.stopApp();
  } catch (error) {
    thrown = error;
  }
  delete rows.removeEventListener;

  assert.ok(thrown instanceof AggregateError, "stop reports the collected failures");
  assert.deepEqual(thrown.errors, [failure]);
  assert.deepEqual(rootRoutesTaken(), { click: [], mousedown: [] }, "features mounted before and after the failing one released their routes");
  assert.deepEqual(minus(snapshot(), stopped), {
    "#rows dragstart/B": 1,
    "#rows dragend/B": 1,
    "document mouseup/B": 1,
    "window dragover/B": 1,
    "document keydown/C": 1
  }, "only the listeners of the disposer that threw survive");

  const wiring = await rewireApp();
  assert.doesNotThrow(() => app.startApp(wiring), "the app is not left marked as running");
  await startupReady();
  assert.deepEqual(rootRoutesTaken(), { click: [...ROOT_CLICK_ORDER], mousedown: [...ROOT_MOUSEDOWN_ORDER] });
});

test("two throwing disposers are both reported, each cuts only its own feature short, and the app can be started again", async () => {
  app.stopApp();
  const stopped = snapshot();
  await restart();

  const rows = document.getElementById("rows");
  const title = document.getElementById("doc-title");
  const rowsFailure = new Error("rows cleanup failed");
  const titleFailure = new Error("title cleanup failed");
  rows.removeEventListener = function (type, listener, options) {
    if (type === "dragstart") throw rowsFailure;
    return proto.removeEventListener.call(this, type, listener, options);
  };
  title.removeEventListener = function (type, listener, options) {
    if (type === "input") throw titleFailure;
    return proto.removeEventListener.call(this, type, listener, options);
  };
  let thrown = null;
  try {
    app.stopApp();
  } catch (error) {
    thrown = error;
  }
  delete rows.removeEventListener;
  delete title.removeEventListener;

  assert.ok(thrown instanceof AggregateError, "stop reports the collected failures");
  assert.equal(thrown.errors.length, 2, "both failures are reported");
  assert.ok(thrown.errors.includes(rowsFailure) && thrown.errors.includes(titleFailure), "each failure is the one its disposer threw");
  assert.deepEqual(rootRoutesTaken(), { click: [], mousedown: [] }, "the other features released their routes");
  assert.deepEqual(minus(snapshot(), stopped), {
    "#rows dragstart/B": 1,
    "#rows dragend/B": 1,
    "document mouseup/B": 1,
    "window dragover/B": 1,
    "document keydown/C": 1,
    "#doc-title input/B": 1,
    "#writer-title input/B": 1,
    "#doc-title keydown/B": 1,
    "#writer-title keydown/B": 1,
    "#doc-title beforeinput/B": 1,
    "#writer-title beforeinput/B": 1,
    "#doc-title blur/B": 1,
    "#writer-title blur/B": 1
  }, "only the listeners of the two disposers that threw survive");

  const wiring = await rewireApp();
  assert.doesNotThrow(() => app.startApp(wiring), "the app is not left marked as running");
  await startupReady();
});
