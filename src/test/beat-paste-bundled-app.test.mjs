import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { currentDocument } = await import("../bootstrap/wiring/session-owner.ts");
const { notices } = await import("../bootstrap/wiring/ports/effects.ts");
const { BEATS_MIME, buildBeatPayload } = await import("../features/clipboard/beat-clip.ts");
const { pasteBeatsAt } = await import("../features/clipboard/beat-select.ts");

const link = { name: "Harbour.mp4", size: 3, location: { kind: "bundled", name: "Harbour.mp4" } };
const script = (title, links) => migrateRows({ title, rows: [{ id: "r1", audioText: "Hello", visualText: "Look", ...(links && { imageLinks: links }) }] });

function copied() {
  const out = buildBeatPayload(currentDocument(), ["r1"]);
  const data = { [BEATS_MIME]: out.json, "text/html": out.html, "text/plain": out.text };
  return { getData: type => data[type] || "" };
}

function pasteAfterFirst(clip) {
  const cell = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
  assert.equal(pasteBeatsAt(clip, cell), true);
  return currentDocument().rows.at(-1).imageLinks;
}

testOnBothEditors("a bundled file does not follow its beat into another script, and the person is told", async t => {
  const said = [];
  t.mock.method(notices, "showAction", message => said.push(message));
  t.mock.method(notices, "show", message => said.push(message));
  openSoloDocument(script("Source", [link]));
  const clip = copied();
  openSoloDocument(script("Other"));

  const pasted = pasteAfterFirst(clip);

  assert.deepEqual(pasted.map(item => [item.name, item.location]), [["Harbour.mp4", undefined]]);
  assert.match(said.join("\n"), /Harbour\.mp4.*did not come.*drop the file onto its beat/);
});

testOnBothEditors("a copy saved under a new identity keeps the bundled file the open script also links", async t => {
  const said = [];
  t.mock.method(notices, "showAction", message => said.push(message));
  openSoloDocument(script("Source", [link]));
  const clip = copied();
  openSoloDocument(script("Source", [link]));

  const pasted = pasteAfterFirst(clip);

  assert.deepEqual(pasted.map(item => item.location), [link.location]);
  assert.doesNotMatch(said.join("\n"), /did not come/);
});

testOnBothEditors("a same-named bundled file of another size does not let the location through", async t => {
  const said = [];
  t.mock.method(notices, "showAction", message => said.push(message));
  openSoloDocument(script("Source", [link]));
  const clip = copied();
  openSoloDocument(script("Other", [{ ...link, size: 4 }]));

  const pasted = pasteAfterFirst(clip);

  assert.deepEqual(pasted.map(item => item.location), [undefined]);
  assert.match(said.join("\n"), /did not come.*drop the file onto its beat/);
});

testOnBothEditors("a beat copied inside its own script keeps its bundled file", async t => {
  const said = [];
  t.mock.method(notices, "showAction", message => said.push(message));
  openSoloDocument(script("Source", [link]));

  const pasted = pasteAfterFirst(copied());

  assert.deepEqual(pasted.map(item => item.location), [link.location]);
  assert.doesNotMatch(said.join("\n"), /did not come/);
});

test("pasting another script's beat into a shared script leaves the bundled file behind and says so", async t => {
  const said = [];
  t.mock.method(notices, "showAction", message => said.push(message));
  t.mock.method(notices, "show", message => said.push(message));
  openSoloDocument(script("Source", [link]));
  const clip = copied();
  openSoloDocument(script("Shared"));
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  t.after(() => window.__sharedTest.leave());

  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { files: [], items: [], types: [BEATS_MIME], getData: clip.getData } });
  document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]').dispatchEvent(event);

  const theirs = () => window.__sharedTest.read().peer.rows.flatMap(row => row.imageLinks ?? []);
  for (let turn = 0; turn < 200 && !theirs().length; turn++) await new Promise(resolve => setTimeout(resolve, 5));
  const links = theirs();
  assert.deepEqual(links.map(item => [item.name, item.location]), [["Harbour.mp4", undefined]]);
  assert.match(said.join("\n"), /Harbour\.mp4.*did not come with the beats, only its name\./);
  assert.doesNotMatch(said.join("\n"), /drop/);
});
