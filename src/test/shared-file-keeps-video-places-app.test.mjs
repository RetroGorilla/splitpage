import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { bootApp, closeApp, until } from "./_app-boot.mjs";
import { nativeGalleryOf } from "../adapters/collab/native/values.ts";
import { desktopPort, restoreDesktop, useDesktopForTest } from "../adapters/desktop/desktop-port.ts";
import { makeFakeDesktopBackend } from "../adapters/desktop/fake-desktop.ts";
import { buildMarkdownProject, buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { intern } from "../adapters/storage/02c-blobs.ts";
import { projectRecord } from "../../shared/video-embed.ts";
import { desktopTestCipher, replicasAt } from "../../tests/adapters/collab/native/desktop-local-store-fixture.ts";
import { makePng, serverHarness, storedState } from "../../tests/adapters/collab/native/server-harness.ts";

const require = createRequire(import.meta.url);
const { createSharedFileCopies } = require("../../desktop/shared-file-copy.ts");
const { createFileRegistry, fileFingerprint, readFileEntry } = require("../../desktop/file-service.ts");

globalThis.SPLITPAGE_COLLAB_UI = true;
await bootApp(undefined, { onboarded: true });
const { openSolo, settle, splitCell, textOf, typeAt } = await import("./_solo-format4.mjs");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { collaborationState } = await import("../bootstrap/wiring/collaboration-owner.ts");
const { flushDraftNow } = await import("../bootstrap/wiring/recovery-owners.ts");
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { leaveRunningSharedSession } = await import("../bootstrap/wiring/shared-session.ts");
const { currentHome, setHome } = await import("../bootstrap/wiring/location-owner.ts");
const { appActions } = await import("../bootstrap/wiring/ports/actions.ts");
const { retainedSharingControls } = await import("../bootstrap/wiring/retained-shared-script.ts");
const { currentDocument, sharedSession } = await import("../bootstrap/wiring/session-owner.ts");
const { unsavedChanges } = await import("../bootstrap/wiring/save-owners.ts");
const { sharedEntry } = await import("../bootstrap/wiring/shared-entry.ts");
const { documentOpenings } = await import("../bootstrap/wiring/transition-owners.ts");
const { sharedFileCopy } = await import("../bootstrap/wiring/shared-file-copy.ts");
after(() => { delete globalThis.SPLITPAGE_COLLAB_UI; closeApp(); });

const cover = { name: "take.mp4", size: 42, location: { kind: "path", path: "D:\\private-shoot\\take.mp4" }, poster: true };
const second = { name: "wide.mov", size: 7, location: { kind: "path", path: "D:\\private-shoot\\wide.mov" } };
const beside = { name: "cut.mp4", size: 9, location: { kind: "bundled", name: "beside-script (2).mp4" } };
const picture = tag => intern(new Uint8Array(makePng(tag).bytes));
const linked = (id, text) => ({ id, audioText: text, visualText: "Look", imageRef: picture("a"), imageLinks: [structuredClone(cover)],
  moreImages: [{ imageRef: picture("b"), links: [structuredClone(second)] }, { imageRef: picture("c"), links: [structuredClone(beside)] }] });
const linksOf = row => [row.imageLinks, ...(row.moreImages ?? []).map(item => item.links)].flat().filter(Boolean);
const placesOf = doc => [...doc.rows, ...(doc.archivedBeats ?? [])].flatMap(linksOf)
  .map(({ name, location }) => [name, location?.path ?? location?.name ?? null]);
const ALL = [cover, second, beside].map(({ name, location }) => [name, location.path ?? location.name]);
const NONE = ALL.map(([name]) => [name, null]);

async function open(t, { format = "splitpage", body, read, choose, rows = [linked("r1", "Hello"), linked("r2", "There")] } = {}) {
  openSolo(t, { title: "Pilot", rows, archivedBeats: [linked("r3", "Cut")] });
  const directory = await mkdtemp(join(tmpdir(), "splitpage-file-places-"));
  const file = join(directory, "Pilot." + format), replacement = join(directory, "Copy.splitpage");
  const saved = (format === "md" ? buildMarkdownProject : buildSplitpageFile)(exportDocumentOf(currentDocument()));
  await writeFile(file, body ? body(saved) : saved);
  const writes = [];
  const kit = serverHarness(t), run = kit.launch({ SPLITPAGE_DEPLOYMENT_ID: "local" });
  const port = await run.port(), address = "http://127.0.0.1:" + port;
  const state = { version: 2, windows: [], recents: [], sharedFileCopies: [] };
  const files = createFileRegistry();
  const copies = createSharedFileCopies({ read: () => state, async write(change) { change(state); return true; } }, files, async () => false);
  const replicas = replicasAt(directory, undefined, desktopTestCipher(randomBytes(32))).window();
  let created;
  const desktop = makeFakeDesktopBackend();
  useDesktopForTest({
    ...desktop, isDesktop: true,
    relayOwner: { status: async () => ({ address }) },
    shareScript: {
      async create(id, _hash, bytes) {
        created = await run.createScriptWithCredentials(id, bytes);
        const { scriptId, owner, guest } = created;
        state.sharedFileCopies = [{ deployment: "local", script: scriptId, absPath: file, docId: currentDocument().docId,
          fingerprint: fileFingerprint(await readFile(file)), missing: 0 }];
        return { kind: "created", address, deployment: "local", scriptId, owner: owner.token, guest: guest.token };
      },
      abandon: async () => true, complete: async () => true
    },
    async nativeReplica(request) {
      const [operation, key] = request;
      if (operation === "note-shared") return { kind: "stored" };
      if (operation === "file-copy-status") return copies.status(key);
      if (operation === "file-copy-read") return read ? read(() => copies.read(key)) : copies.read(key);
      if (operation === "file-copy-choice") {
        assert.ok(choose, "asked about " + request[2]);
        return { kind: "file-copy-choice", choice: choose(request[2]) };
      }
      if (operation === "file-copy-write") {
        writes.push(request[4]);
        return copies.write(key, request[2], request[3], request[4], request[5], async () => replacement, request[6]);
      }
      const result = await replicas.invoke(request);
      if (operation === "forget" && result.kind === "stored") await copies.releaseOrphan(key);
      return result;
    },
    manageSharing: async operation => {
      assert.equal(operation, "stop");
      return { kind: "membership", record: { token: created.owner.token, role: "owner" } };
    },
    readFile: async id => readFileEntry(id, files.pathOf(id))
  });
  t.after(async () => {
    if (sharedSession()) await sharedEntry()?.leave();
    restoreDesktop();
    await rm(directory, { recursive: true, force: true, maxRetries: 4 });
  });
  return {
    file, writes,
    write: text => writeFile(file, text),
    home: async () => setHome("file", { handle: null, name: "Pilot." + format, format, diskBase: migrateRows(projectRecord(await readFile(file, "utf8"))), lastModified: null }),
    async reopen() {
      await until(() => leaveRunningSharedSession(false).ok, undefined, 5000);
      await until(async () => (await sharedEntry().enter({ deployment: "local", script: created.scriptId, relayUrl: "ws://127.0.0.1:" + port })).ok, undefined, 5000);
      await until(() => sharedFileCopy.read().file, undefined, 5000);
    },
    async share() {
      assert.equal(appActions.invoke("share-script", "menu").kind, "ran");
      const dialog = document.getElementById("share-script-modal"), start = dialog.querySelector("[data-share=start]");
      await until(() => !start.hidden, undefined, 2000);
      start.click();
      await until(() => sharedSession() && sharedFileCopy.read().file, undefined, 10_000);
      dialog.querySelector("[data-share=close]")?.click();
    },
    async coWriter() {
      const copy = kit.copy(port, { kind: "state", state: storedState(kit.directory, created.scriptId) }, created.scriptId, created.guest.token);
      await kit.until(() => copy.relay.status().firstSyncDone || undefined);
      return copy.session;
    },
    leaked: () => ["private-shoot", "beside-script"].filter(word => Buffer.from(storedState(kit.directory, created.scriptId)).includes(word)),
    leave: async () => assert.deepEqual(await sharedEntry().leave(), { ok: true }),
    async edit(word) {
      typeAt(splitCell("r1"), 5, word);
      await settle();
      await sharedFileCopy.retry();
    },
    async stop() {
      await until(() => collaborationState().snapshot().relay.connected, undefined, 5000);
      await retainedSharingControls().manage("stop");
      assert.equal(sharedSession(), false);
    },
    async moveOutside() {
      const moved = (await readFile(file, "utf8")).replaceAll("private-shoot", "moved-shoot");
      await writeFile(file, moved);
      return moved;
    },
    draft: () => JSON.parse(desktop._drafts.current.stateJson),
    text: () => readFile(file, "utf8"),
    read: async (path = file) => projectRecord(await readFile(path, "utf8")),
    replacement
  };
}

for (const format of ["splitpage", "md"]) {
  test(`the original .${format} keeps the places of its linked files through a share, an edit and Leave, and a second share`, { timeout: 40_000 }, async t => {
    const h = await open(t, { format });
    const all = [...ALL, ...ALL, ...ALL], none = [...NONE, ...NONE, ...NONE];
    for (const word of [" again", " and"]) {
      await h.share();
      await h.edit(word);
      const during = await h.read(), shown = placesOf(currentDocument()), theirs = placesOf((await h.coWriter()).document());
      await h.leave();
      const written = await h.read();
      assert.equal(unsavedChanges(), false);
      assert.match(written.rows[0].audioText, new RegExp("Hello" + word));
      assert.deepEqual({
        shown, theirs, during: placesOf(during), written: placesOf(written), open: placesOf(currentDocument()), base: placesOf(currentHome().diskBase),
        leaked: h.leaked()
      }, { shown: none, theirs: none, during: all, written: all, open: all, base: all, leaked: [] });
    }
    typeAt(splitCell("r1"), 5, " later");
    await settle();
    assert.equal((await flushDraftNow()).ok, true);
    assert.match(h.draft().rows[0].audioText, /Hello later/);
    assert.deepEqual(placesOf(h.draft()), all);
  });
}

for (const [name, picked, route] of [
  ["is cancelled", null, null],
  ["goes to another tab", { id: "other", name: "Other.splitpage" }, "new-tab"]
]) {
  test("the original is still written, and both writers still see each other, after an Open that " + name, { timeout: 40_000 }, async t => {
    const h = await open(t);
    await h.share();
    const theirs = await h.coWriter(), docId = currentDocument().docId;
    const references = [];
    desktopPort().sharedReference = async request => { references.push(request); return true; };
    let asked = 0;
    t.mock.method(desktopPort(), "openFileDialog", async () => { asked++; typeAt(splitCell("r1"), 5, " during"); return picked; });
    t.mock.method(desktopPort(), "routeOpen", async () => ({ where: route }));
    assert.equal(appActions.invoke("open", "menu").kind, "ran");
    await until(() => asked === 1 && !documentOpenings.openingPending(), undefined, 5000);
    assert.deepEqual([sharedSession(), currentDocument().docId, collaborationState().snapshot().active, references], [true, docId, true, []]);
    await h.edit(" again");
    assert.equal((await h.read()).rows[0].audioText, "Hello again during");
    await until(() => theirs.document().rows[0].audioText === "Hello again during", undefined, 5000);
    const at = theirs.commands.anchorText({ beat: "r1", cell: "narration" }, 5, 5);
    assert.equal(theirs.commands.typeText(at.range, " theirs", {}).kind, "written");
    await until(() => currentDocument().rows[0].audioText === "Hello theirs again during", undefined, 5000);
    await sharedFileCopy.retry();
    assert.equal((await h.read()).rows[0].audioText, "Hello theirs again during");
  });
}

test("a beat, a link and a file replaced by a co-writer do not come back with the places",{ timeout: 40_000 }, async t => {
  const h = await open(t);
  await h.share();
  const theirs = await h.coWriter();
  const gallery = structuredClone(nativeGalleryOf(theirs.document().rows[0]));
  gallery.imageLinks[0].size = 43;
  delete gallery.moreImages[0].links;
  assert.equal(theirs.commands.setField({ kind: "gallery", id: "r1" }, gallery).kind, "written");
  assert.equal(theirs.commands.removeRows(["r2"]).kind, "written");
  await until(() => currentDocument().rows.length === 1 && linksOf(currentDocument().rows[0]).length === 2, undefined, 5000);
  await h.leave();
  const written = await h.read();
  for (const doc of [written, currentDocument()]) {
    assert.deepEqual(placesOf(doc), [["take.mp4", null], ALL[2], ...ALL]);
    assert.deepEqual(doc.rows.map(row => row.id), ["r1"]);
  }
});

test("a place that a co-writer's older app sends is neither shown nor written, and the original keeps its own", { timeout: 40_000 }, async t => {
  const h = await open(t);
  await h.share();
  const theirs = await h.coWriter(), fields = theirs.ydoc.getMap("fields");
  theirs.ydoc.transact(() => {
    for (const [key, value] of fields) if (key.includes("/link:")) {
      fields.set(key, { ...value, link: { ...value.link, location: { kind: "path", path: "D:\\their-shoot\\" + value.link.name } } });
    }
  });
  const title = theirs.commands.anchorText({ beat: "r1", cell: "narration" }, 5, 5);
  assert.equal(theirs.commands.typeText(title.range, " too", {}).kind, "written");
  await until(() => currentDocument().rows[0].audioText === "Hello too", undefined, 5000);
  assert.ok(Buffer.from(theirs.encodeState()).includes("their-shoot"));
  const shown = [placesOf(currentDocument()), buildSplitpageFile(exportDocumentOf(currentDocument())), buildMarkdownProject(exportDocumentOf(currentDocument()))];
  await h.leave();
  assert.deepEqual(shown[0], [...NONE, ...NONE, ...NONE]);
  for (const text of [...shown.slice(1), await h.text(), JSON.stringify(currentDocument())]) assert.ok(!text.includes("their-shoot"));
  for (const doc of [await h.read(), currentDocument()]) assert.deepEqual(placesOf(doc), [...ALL, ...ALL, ...ALL]);
});

test("Stop sharing keeps the places in the original and in the open script", { timeout: 40_000 }, async t => {
  const h = await open(t);
  await h.share();
  await h.edit(" again");
  await h.stop();
  for (const doc of [await h.read(), currentDocument()]) assert.deepEqual(placesOf(doc), [...ALL, ...ALL, ...ALL]);
});

const elsewhere = (word = "moved-shoot") => ALL.map(([name, place]) => [name, place.replace("private-shoot", word)]);
const thrice = places => [...places, ...places, ...places];

for (const reopened of [false, true]) {
  test("an original changed outside is still refused, and replacing it keeps " + (reopened ? "the places it holds now" : "the places of the script that was shared"), { timeout: 40_000 }, async t => {
    const h = await open(t);
    await h.share();
    await h.edit(" again");
    if (reopened) {
      await h.reopen();
      await h.edit(" and");
    }
    const outside = await h.moveOutside();
    await h.edit(" once");
    assert.equal(sharedFileCopy.read().problem, "changed");
    assert.equal(await h.text(), outside);
    await sharedFileCopy.overwrite();
    assert.equal(sharedFileCopy.read().problem, null);
    assert.match((await h.read()).rows[0].audioText, /Hello once (and )?again/);
    assert.deepEqual(placesOf(await h.read()), thrice(reopened ? elsewhere() : ALL));
  });
}

for (const [name, body] of [
  ["linked again", text => text.replaceAll("private-shoot", "old-shoot")],
  ["linked for the first time", () => buildSplitpageFile(exportDocumentOf(migrateRows({ title: "Pilot", rows: [{ id: "r1", audioText: "Hello", visualText: "" }] })))]
]) {
  test("a file " + name + " and not saved before Share keeps its place, also with no edit after it", { timeout: 40_000 }, async t => {
    const h = await open(t, { body });
    await h.home();
    await h.share();
    for (let tries = 0; tries < 50 && !(await h.text()).includes("private-shoot"); tries++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(placesOf(await h.read()), thrice(ALL));
    assert.equal(h.writes.length, 1);
    await h.edit(" again");
    await h.leave();
    for (const doc of [await h.read(), currentDocument(), currentHome().diskBase]) assert.deepEqual(placesOf(doc), thrice(ALL));
    assert.deepEqual(h.leaked(), []);
  });
}

test("a share whose places are all in the file writes nothing before an edit, and never reads the file", { timeout: 40_000 }, async t => {
  const h = await open(t, { read: () => assert.fail("read") });
  await h.home();
  await h.share();
  await new Promise(resolve => setTimeout(resolve, 2500));
  assert.deepEqual(h.writes, []);
  await h.edit(" again");
  assert.deepEqual(placesOf(await h.read()), thrice(ALL));
});

test("Leave without updating a changed original opens the script with its places", { timeout: 40_000 }, async t => {
  const h = await open(t, { choose: () => "continue" });
  await h.share();
  await h.edit(" again");
  const outside = await h.moveOutside();
  typeAt(splitCell("r1"), 5, " once");
  await settle();
  await h.leave();
  assert.equal(await h.text(), outside);
  assert.deepEqual(placesOf(currentDocument()), thrice(ALL));
  assert.equal(currentHome().kind, "none");
});

test("a copy saved under a new name on Leave holds no places, and the changed original stays as it is", { timeout: 40_000 }, async t => {
  const asked = [];
  const h = await open(t, { choose: problem => { asked.push(problem); return "new"; } });
  await h.share();
  await h.edit(" again");
  const outside = await h.moveOutside();
  typeAt(splitCell("r1"), 5, " once");
  await settle();
  await h.leave();
  assert.deepEqual(asked, ["changed"]);
  assert.equal(await h.text(), outside);
  for (const doc of [await h.read(h.replacement), currentDocument()]) assert.deepEqual(placesOf(doc), [...NONE, ...NONE, ...NONE]);
});

test("a file saved under a new name while shared holds no places, and neither do later writes to it", { timeout: 40_000 }, async t => {
  const h = await open(t);
  await h.share();
  await h.edit(" again");
  await sharedFileCopy.saveAs();
  assert.deepEqual(placesOf(await h.read(h.replacement)), [...NONE, ...NONE, ...NONE]);
  await h.edit(" once");
  const later = await h.read(h.replacement);
  assert.match(later.rows[0].audioText, /Hello once again/);
  assert.deepEqual(placesOf(later), [...NONE, ...NONE, ...NONE]);
  assert.deepEqual(placesOf(await h.read()), [...ALL, ...ALL, ...ALL]);
});

test("a reopened script whose original is no script is still written, without places", { timeout: 40_000 }, async t => {
  const h = await open(t);
  await h.share();
  await h.edit(" again");
  await h.reopen();
  await h.write("not a script");
  await sharedFileCopy.retry();
  typeAt(splitCell("r1"), 5, " once");
  await settle();
  await sharedFileCopy.overwrite();
  assert.match((await h.read()).rows[0].audioText, /Hello once again/);
  assert.deepEqual(placesOf(await h.read()), thrice(NONE));
});

for (const [name, answer] of [["throws", () => { throw new Error("no answer"); }], ["is refused", () => ({ kind: "file-copy-problem", problem: "unavailable" })]]) {
  test("a read that " + name + " after reopening writes nothing, and the next write keeps the places", { timeout: 40_000 }, async t => {
    let reads = 0;
    const h = await open(t, { read: real => reads++ ? real() : answer() });
    await h.share();
    await h.edit(" again");
    await h.reopen();
    const before = await h.text(), writes = h.writes.length;
    await h.edit(" once");
    assert.equal(sharedFileCopy.read().problem, "unavailable");
    assert.equal(h.writes.length, writes);
    assert.equal(await h.text(), before);
    assert.match(textOf(), /Hello once again/);
    await sharedFileCopy.retry();
    assert.equal(sharedFileCopy.read().problem, null);
    assert.match((await h.read()).rows[0].audioText, /Hello once again/);
    await h.leave();
    for (const doc of [await h.read(), currentDocument()]) assert.deepEqual(placesOf(doc), thrice(ALL));
  });
}

for (const [name, away] of [
  ["is away", async (h, real) => { await rename(h.file, h.file + ".away"); const got = await real(); await rename(h.file + ".away", h.file); return got; }],
  ["holds another version", async (h, real) => { const mine = await h.text(); await h.moveOutside(); const got = await real(); await h.write(mine); return got; }]
]) {
  for (const always of [false, true]) {
    test("an original that " + name + (always ? " at every read" : " at the first read") + (always ? " is not written, and the tries end" : " after reopening is read again before the write"), { timeout: 40_000 }, async t => {
      let reads = 0, fails = always;
      const h = await open(t, { read: async real => !reads++ || fails ? away(h, real) : real() });
      await h.share();
      await h.edit(" again");
      await h.reopen();
      const before = await h.text();
      await h.edit(" once");
      if (always) {
        assert.equal(sharedFileCopy.read().problem, "unavailable");
        assert.equal(await h.text(), before);
        assert.equal(reads, 3);
        fails = false;
        await sharedFileCopy.retry();
      }
      assert.equal(sharedFileCopy.read().problem, null);
      assert.match((await h.read()).rows[0].audioText, /Hello once again/);
      assert.deepEqual(placesOf(await h.read()), thrice(ALL));
    });
  }
}

test("edits by both writers during the read of a reopened original are written", { timeout: 40_000 }, async t => {
  let during;
  const h = await open(t, { read: async real => { const got = await real(); await during?.(); return got; } });
  await h.share();
  await h.edit(" again");
  await h.reopen();
  const theirs = await h.coWriter();
  during = async () => {
    during = null;
    typeAt(splitCell("r1"), 5, " mid");
    assert.equal(theirs.commands.removeRows(["r2"]).kind, "written");
    await until(() => currentDocument().rows.length === 1, undefined, 5000);
  };
  await sharedFileCopy.retry();
  await h.edit(" once");
  await h.leave();
  const doc = await h.read();
  assert.equal(doc.rows[0].audioText, "Hello once mid again");
  assert.equal(currentDocument().rows[0].audioText, "Hello once mid again");
  assert.deepEqual(doc.rows.map(row => row.id), ["r1"]);
  for (const place of [doc, currentDocument(), currentHome().diskBase]) assert.deepEqual(placesOf(place), [...ALL, ...ALL]);
});

async function waitingRead(t) {
  let go, reading = false, held = false;
  const gate = new Promise(resolve => { go = resolve; });
  const h = await open(t, { read: async real => { const got = await real(); if (held) { reading = true; await gate; } return got; } });
  await h.share();
  await h.edit(" again");
  await h.reopen();
  held = true;
  const edit = h.edit(" once");
  await until(() => reading, undefined, 5000);
  return { ...h, edit, go };
}

test("another script opens while the original is read: nothing is written", { timeout: 40_000 }, async t => {
  const h = await waitingRead(t);
  const before = await h.text(), writes = h.writes.length;
  await until(() => leaveRunningSharedSession(false).ok, undefined, 5000);
  h.go();
  await h.edit;
  assert.equal(h.writes.length, writes);
  assert.equal(await h.text(), before);
});

test("Save as and Leave during the read of the original keep its places and give the new file none", { timeout: 40_000 }, async t => {
  const h = await waitingRead(t);
  const saveAs = sharedFileCopy.saveAs(), leave = h.leave();
  h.go();
  await Promise.all([h.edit, saveAs, leave]);
  assert.deepEqual(placesOf(await h.read()), thrice(ALL));
  for (const doc of [await h.read(h.replacement), currentHome().diskBase, currentDocument()]) assert.deepEqual(placesOf(doc), thrice(NONE));
});

test("another script opened right after Share leaves the unsaved places in the file, and a reopened script reads them", { timeout: 40_000 }, async t => {
  const h = await open(t, { body: text => text.replaceAll("private-shoot", "old-shoot") });
  await h.home();
  await h.share();
  await h.reopen();
  await h.edit(" again");
  assert.deepEqual(placesOf(await h.read()), thrice(ALL));
});

test("an equal link added and not saved before Share keeps both places after the script is opened again", { timeout: 40_000 }, async t => {
  const extra = links => ({ ...linked("r1", "Hello"), imageLinks: [structuredClone(second)], moreImages: [{ imageRef: picture("b"), ...(links && { links }) }] });
  const h = await open(t, { rows: [extra([structuredClone(second)])],
    body: () => buildSplitpageFile(exportDocumentOf(migrateRows({ title: "Pilot", rows: [extra()], archivedBeats: [linked("r3", "Cut")] }))) });
  await h.home();
  await h.share();
  await h.reopen();
  await h.edit(" again");
  assert.deepEqual(placesOf(await h.read()), [ALL[1], ALL[1], ...ALL]);
});

test("a read answer without a fingerprint writes nothing", { timeout: 40_000 }, async t => {
  let drop = true;
  const h = await open(t, { read: async real => { const got = await real(); if (drop) delete got.fingerprint; return got; } });
  await h.share();
  await h.edit(" again");
  await h.reopen();
  const before = await h.text(), writes = h.writes.length;
  await h.edit(" once");
  assert.equal(sharedFileCopy.read().problem, "unavailable");
  assert.equal(h.writes.length, writes);
  assert.equal(await h.text(), before);
  drop = false;
  await sharedFileCopy.retry();
  assert.deepEqual(placesOf(await h.read()), thrice(ALL));
});
