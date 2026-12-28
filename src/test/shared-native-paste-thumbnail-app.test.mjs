import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { pictures } from "../bootstrap/wiring/ports/pictures.ts";
import { rowSlots } from "../core/document/gallery.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const hook = window.__sharedTest;
const VIDEO = "https://youtu.be/dQw4w9WgXcQ";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const slots = () => Object.values(hook.read()).map(copy => rowSlots(copy.rows[0]));

async function until(predicate, message) {
  for (let tick = 0; tick < 60 && !predicate(); tick++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(predicate(), message);
}

test("a video link pasted into a shared script gets its thumbnail on both copies without a click", async t => {
  adoptReplacement(migrateRows({ title: "Shared video", rows: [{ id: "r1", audioText: "Hello", visualText: "Look" }] }));
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { if (sharedSession()) hook.leave(); });
  t.mock.method(pictures, "persist", async () => []);
  t.mock.method(pictures, "isDurable", () => true);
  const asked = [];
  window.__videoTest.setFetch(url => {
    asked.push(url);
    return Promise.resolve(new Response(png, { headers: { "content-type": "image/png" } }));
  });
  t.after(() => window.__videoTest.setFetch(null));

  const cell = document.querySelector('#rows .cell-editable[data-field="visualText"][data-id="r1"]');
  cell.focus();
  document.getSelection().collapse(cell.firstChild, 4);
  const paste = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", { value: { files: [], types: ["text/plain"], getData: type => type === "text/plain" ? VIDEO : "" } });
  assert.equal(cell.dispatchEvent(paste), false);

  await until(() => slots().every(found => found.length === 1), "the pasted link reached both copies");
  await until(() => slots().every(found => found[0].ref), "the thumbnail reached both copies");
  assert.deepEqual(asked, ["https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"]);
  assert.deepEqual(slots().map(found => found[0].links.map(link => link.href)), [[VIDEO], [VIDEO]]);
});
