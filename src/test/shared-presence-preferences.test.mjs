import assert from "node:assert/strict";
import { test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { collaborationState } from "../bootstrap/wiring/collaboration-owner.ts";
import { sharedPresence } from "../bootstrap/wiring/ports/presence.ts";
import { preferences } from "../bootstrap/wiring/preferences-owner.ts";

test("idle online presence follows imported identity, settings and other tabs until disconnected", async t => {
  t.after(closeApp);
  globalThis.SPLITPAGE_COLLAB_UI = true;
  try {
    await bootApp();
  } finally {
    delete globalThis.SPLITPAGE_COLLAB_UI;
  }
  const published = [];
  const binding = sharedPresence().bind(({ name, color }) => published.push({ name, color }));
  t.after(binding.dispose);
  const collaboration = collaborationState();
  const relay = { connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  collaboration.enter({ relay });
  t.mock.timers.tick(100);
  assert.equal(published.length, 1);
  assert.equal(published[0].name, "Anonymous");

  const result = await window.__appDataTest.importText(JSON.stringify({
    format: "splitpage-app-data", version: 1, history: { docs: [], older: [] },
    prefs: { commentAuthor: "Ada", personColor: "#73D4AC" }
  }));
  assert.deepEqual(result.prefs.sort(), ["commentAuthor", "personColor"]);
  t.mock.timers.tick(100);
  assert.deepEqual(published[1], { name: "Ada", color: "#73D4AC" });

  preferences().setMyColor("#EF958E");
  t.mock.timers.tick(100);
  assert.deepEqual(published[2], { name: "Ada", color: "#EF958E" });
  localStorage.setItem("splitpage-comment-author", "Bea");
  window.dispatchEvent(new window.StorageEvent("storage", { key: "splitpage-comment-author", newValue: "Bea" }));
  t.mock.timers.tick(100);
  assert.deepEqual(published[3], { name: "Bea", color: "#EF958E" });

  preferences().setClock("24");
  t.mock.timers.tick(100);
  assert.equal(published.length, 4);
  collaboration.setRelay({ ...relay, connected: false });
  preferences().setCommentAuthor("Cam");
  t.mock.timers.tick(100);
  assert.equal(published.length, 4);
});
