import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { fakeImageDecoder } from "./_fake-image.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, sessionStamps, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { pictureArrivals, pictures } from "../bootstrap/wiring/ports/pictures.ts";
import { showFlowStep } from "../bootstrap/wiring/flow.ts";
import { documentReader } from "../bootstrap/wiring/ports/document.ts";
import { nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const hook = window.__sharedTest;
const find = selector => document.querySelector(selector);
const settle = () => new Promise(resolve => setImmediate(resolve));
const both = pick => Object.values(hook.read()).map(copy => pick(copy.packaging));

async function until(predicate, message = "the expected update reached the copies") {
  for (let tick = 0; tick < 60 && !predicate(); tick++) await settle();
  assert.ok(predicate(), message);
}

async function enter(t) {
  adoptReplacement(migrateRows({ title: "Shared packaging", rows: [{ id: "r1", audioText: "Hello", visualText: "Look" }] }));
  const show = t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { showFlowStep("split"); if (sharedSession()) hook.leave(); });
  showFlowStep("packaging");
  await until(() => !!find("#workspace .pk-board"));
  return show;
}

function addFile(name) {
  const input = find("#workspace .pk-file");
  Object.defineProperty(input, "files", { configurable: true, value: [new window.File(["x"], name, { type: "image/png" })] });
  input.dispatchEvent(new window.Event("change", { bubbles: true }));
}

function enterTitle(text) {
  const input = find("#workspace .pk-title-input");
  input.focus();
  input.value = text;
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
}

function history(redo = false) {
  document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, shiftKey: redo, bubbles: true, cancelable: true }));
}

test("Packaging in a shared script writes thumbnails, titles, pairs and layers to both copies, and undo takes them back", async t => {
  const show = await enter(t);
  fakeImageDecoder(t);
  const stored = [];
  t.mock.method(pictures, "isDurable", () => true);
  t.mock.method(pictures, "persist", async shas => {
    stored.push([shas.length, hook.read().app.packaging?.thumbnails.length ?? 0]);
    return [];
  });

  addFile("Harbour wide.png");
  await until(() => both(p => p?.thumbnails.length ?? 0).every(n => n === 1));
  assert.deepEqual(stored, [[1, 0]], "the picture was stored durably before its reference was written");
  assert.deepEqual(both(p => p.thumbnails[0].name), ["Harbour wide", "Harbour wide"]);
  const thumb = hook.read().app.packaging.thumbnails[0].id;
  await until(() => find(`#workspace .pk-tile[data-id="${thumb}"]`));

  enterTitle("How the harbour wakes");
  await until(() => both(p => p?.titles.length ?? 0).every(n => n === 1));
  const title = hook.read().peer.packaging.titles[0];
  assert.equal(title.text, "How the harbour wakes");

  find("#workspace .pk-keep").click();
  await until(() => both(p => p?.pairs.length ?? 0).every(n => n === 1));
  assert.deepEqual(both(p => [p.pairs[0].thumb, p.pairs[0].title]), [[thumb, title.id], [thumb, title.id]]);
  await until(() => find("#workspace .pk-pair .pk-pair-id")?.textContent === "A1");

  const marks = [{ kind: "pen", color: "#e5383b", width: 0.01, points: [0.1, 0.1, 0.5, 0.5] }];
  assert.equal(hook.nativePeer.packaging({ kind: "layerMarks", id: thumb, person: "Peer", marks }).kind, "written");
  await until(() => both(p => Object.keys(p.thumbnails[0].layers).length).every(n => n === 1));
  assert.deepEqual(both(p => Object.values(p.thumbnails[0].layers)[0].by), ["Peer", "Peer"]);
  assert.equal(hook.read().app.packaging.thumbnails[0].imageRef.sha256, hook.read().peer.packaging.thumbnails[0].imageRef.sha256);
  await until(() => find(`#workspace .pk-tile[data-id="${thumb}"] .pk-tile-marked`)?.title === "Marked up by Peer");

  const name = find(`#workspace .pk-tile[data-id="${thumb}"] .pk-tile-name`);
  name.value = "Cover";
  name.dispatchEvent(new window.Event("change", { bubbles: true }));
  await until(() => both(p => p.thumbnails[0].name).every(n => n === "Cover"));

  document.activeElement?.blur();
  assert.equal(document.activeElement, document.body);
  history();
  await until(() => both(p => p.thumbnails[0].name).every(n => n === "Harbour wide"));
  history(true);
  await until(() => both(p => p.thumbnails[0].name).every(n => n === "Cover"));
  assert.equal(Object.keys(hook.read().app.packaging.thumbnails[0].layers).length, 1, "the peer's layer is not the app's to undo");
  assert.deepEqual(show.mock.calls.filter(call => /not available in a shared session/.test(call.arguments[0])), []);
});

test("a shared markup Done with marks and a note is one undo step on both copies, and one redo puts both back", async t => {
  await enter(t);
  fakeImageDecoder(t);
  t.mock.method(pictures, "isDurable", () => true);
  t.mock.method(pictures, "persist", async () => []);
  addFile("Pier.png");
  await until(() => both(p => p?.thumbnails.length ?? 0).every(n => n === 1));
  const thumb = hook.read().app.packaging.thumbnails[0].id;
  const marks = [{ kind: "pen", color: "#e5383b", width: 0.01, points: [0.1, 0.1, 0.5, 0.5] }];
  assert.equal(nativeEditorRecords().packaging.saveMarkup(thumb, "Ada", marks, "Crop tighter").changed, true);
  const marked = p => [Object.keys(p.thumbnails[0].layers).length, p.thumbnails[0].note];
  await until(() => both(marked).every(([layers, note]) => layers === 1 && note === "Crop tighter"));

  document.activeElement?.blur();
  history();
  await until(() => both(marked).every(([layers, note]) => layers === 0 && note === ""), "one Undo takes back the marks and the note");
  history(true);
  await until(() => both(marked).every(([layers, note]) => layers === 1 && note === "Crop tighter"), "one Redo puts both back");
  assert.equal(both(p => p.thumbnails.length).join(), "1,1", "the thumbnail itself stays");
});

for (const timing of ["while loading", "after drawing", "under another name"]) {
  test(`thumbnail marks delivered ${timing} survive Done on both copies`, async t => {
    const show = await enter(t);
    fakeImageDecoder(t);
    let available = timing !== "while loading";
    t.mock.method(URL, "createObjectURL", () => {
      if (!available) throw new Error("pending");
      return "blob:test/cover";
    });
    t.mock.method(window.HTMLCanvasElement.prototype, "getContext", () => new Proxy({}, {
      get: () => () => {}
    }));
    t.mock.method(pictures, "isDurable", () => true);
    t.mock.method(pictures, "persist", async () => []);
    addFile("Cover.png");
    await until(() => both(p => p?.thumbnails.length).every(n => n === 1) && find("#workspace .pk-tile [data-act=markup]"));
    const id = hook.read().app.packaging.thumbnails[0].id;
    const layers = () => both(p => Object.values(p.thumbnails[0].layers));
    const mine = sessionStamps.editor.name();
    const person = timing === "under another name" ? "Peer" : mine;
    const stroke = { kind: "pen", color: "#e5383b", width: 0.01, points: [0.9, 0.9, 0.8, 0.8] };
    async function markElsewhere() {
      assert.equal(hook.nativePeer.packaging({ kind: "layerMarks", id, person, marks: [stroke] }).kind, "written");
      await until(() => layers().every(list => list[0]?.rev === 1));
    }

    find("#workspace .pk-tile [data-act=markup]").click();
    const img = find(".pk-markup .annotate-img");
    if (!available) {
      await settle();
      assert.equal(img.src, "");
      await markElsewhere();
      available = true;
      pictureArrivals.announce();
    }
    await until(() => img.src);
    const box = find(".pk-markup .annotate-frame");
    t.mock.method(box, "getBoundingClientRect", () => new window.DOMRect(0, 0, 100, 100));
    Object.defineProperties(img, { naturalWidth: { configurable: true, value: 100 }, naturalHeight: { configurable: true, value: 100 } });
    img.dispatchEvent(new window.Event("load"));
    if (timing === "while loading") assert.equal(find(".pk-markup [data-aact=clear]").disabled, false, "the incoming mark is editable");
    for (const [type, x] of [["pointerdown", 10], ["pointerup", 60]]) {
      const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: x });
      Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "pen" } });
      box.dispatchEvent(event);
    }
    if (timing !== "while loading") await markElsewhere();
    find(".pk-markup [data-aact=done]").click();
    await until(() => layers().every(list => list.some(layer => layer.by === mine && layer.rev === (person === mine ? 2 : 1))));
    const drawn = { kind: "pen", color: "#e5383b", width: 0.008, points: [0.1, 0.1, 0.6, 0.6] };
    for (const list of layers()) {
      assert.equal(list.length, person === mine ? 1 : 2);
      if (person !== mine) assert.deepEqual(list.find(layer => layer.by === person).marks, [stroke]);
      assert.deepEqual(list.find(layer => layer.by === mine).marks, person === mine ? [stroke, drawn] : [drawn]);
    }
    assert.equal(show.mock.calls.some(call => /marks/.test(call.arguments[0])), timing === "after drawing");
    assert.equal(find(".pk-markup").hidden, true);
    document.activeElement?.blur();
    history();
    await until(() => layers().every(list => list.length === 1 && list[0].rev === 1));
    for (const [layer] of layers()) assert.deepEqual(layer.marks, [stroke], "undo leaves the delivered stroke alone");
  });
}

test("a standalone thumbnail whose picture could not be stored is not added, and says so", async t => {
  adoptReplacement(migrateRows({ title: "Local packaging", rows: [{ id: "r1", audioText: "Hello", visualText: "Look" }] }));
  const show = t.mock.method(notices, "show", () => {});
  t.after(() => { showFlowStep("split"); });
  showFlowStep("packaging");
  await until(() => !!find("#workspace .pk-board"));
  fakeImageDecoder(t);
  t.mock.method(pictures, "persist", async shas => shas);
  addFile("lost.png");
  await until(() => show.mock.calls.some(call => call.arguments[0] === "Could not store the picture, so it was not added."));
  await settle();
  assert.equal(documentReader.current().packaging?.thumbnails?.length ?? 0, 0);
});

test("a co-writer typing during picture storage keeps the edit and the thumbnail on both copies", async t => {
  await enter(t);
  fakeImageDecoder(t);
  t.mock.method(pictures, "isDurable", () => true);
  const writing = Promise.withResolvers();
  const persist = t.mock.method(pictures, "persist", () => writing.promise);
  addFile("Harbour.png");
  await until(() => persist.mock.calls.length > 0);
  assert.equal(hook.nativePeer.type("r1", 0, "Peer ").kind, "written");
  await until(() => hook.read().app.rows[0].audioText === "Peer Hello");
  writing.resolve([]);
  await until(() => both(p => p?.thumbnails[0]?.name).every(name => name === "Harbour"));
  assert.deepEqual(Object.values(hook.read()).map(copy => copy.rows[0].audioText), ["Peer Hello", "Peer Hello"]);
});

test("a shared thumbnail whose picture could not be stored is not written to either copy", async t => {
  const show = await enter(t);
  fakeImageDecoder(t);
  t.mock.method(pictures, "persist", async shas => shas);
  t.mock.method(pictures, "isDurable", () => false);
  addFile("lost.png");
  await until(() => show.mock.calls.some(call => call.arguments[0] === "Could not store the picture, so it was not added."));
  await settle();
  assert.deepEqual(both(p => p?.thumbnails.length ?? 0), [0, 0]);
});
