import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { TestContext } from "node:test";
import { bootApp, closeApp } from "../../../../src/test/_app-boot.mjs";
import { STORE_OPTIONS, storedEntries, typeAt } from "./local-store-fixture.ts";
import { finishStartup, sharedHook as hook } from "./shared-hook.ts";
import { NAME, serverHarness } from "./server-harness.ts";
import { cells, png } from "./helpers.ts";
import { createNativeShareSnapshot } from "../../../../src/adapters/collab/native/convert.ts";
import { convertGalleryHead } from "../../../../src/adapters/collab/native/convert-gallery.ts";
import { convertJoinHead } from "../../../../src/adapters/collab/native/convert-joins.ts";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { createBrowserNativeLocalStore } from "../../../../src/adapters/collab/native/browser-local-store.ts";
import { StateFirstProvider } from "../../../../src/adapters/collab/native/state-first-provider.ts";
import { intern, persist } from "../../../../src/adapters/storage/02c-blobs.ts";
import { OLDER_FORMAT_COPY, VIEWER_READ_ONLY } from "../../../../src/application/collaboration/state.ts";
import type { DocumentStructureIntent } from "../../../../src/application/session/document-session.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { cycleRowStatus } from "../../../../src/bootstrap/wiring/beat-status.ts";
import { localFileMenuControls } from "../../../../src/bootstrap/wiring/local-files.ts";
import { notices } from "../../../../src/bootstrap/wiring/ports/effects.ts";
import { retainedSharingControls } from "../../../../src/bootstrap/wiring/retained-shared-script.ts";
import { confirmedMergeBase, nativeEditorFind, nativeEditorRecords, nativeOfflineReview } from "../../../../src/bootstrap/wiring/shared-session.ts";
import { currentCapabilities, currentDocument, runCommand, sharedSession } from "../../../../src/bootstrap/wiring/session-owner.ts";
import { sharedUndoRoute } from "../../../../src/bootstrap/wiring/undo.ts";
import { writerControls } from "../../../../src/bootstrap/wiring/writer.ts";
import { BEATS_MIME, buildBeatPayload } from "../../../../src/features/clipboard/beat-clip.ts";
import { pasteBeatsAt } from "../../../../src/features/clipboard/beat-select.ts";
import type { ValidatedDocument } from "../../../../src/core/document/validated.ts";

const FORMATS = [1, 2, 3] as const;
type OlderFormat = typeof FORMATS[number];
const OFFLINE_RELAY = "ws://127.0.0.1:9";
const at = "2026-11-19T00:00:00.000Z";

before(async () => {
  await bootApp(undefined, { onboarded: true });
  await finishStartup();
});
after(closeApp);

async function script(): Promise<ValidatedDocument> {
  const picture = intern(png);
  assert.ok(picture);
  assert.deepEqual(await persist([picture.sha256]), []);
  return migrateRows({
    schema: 2, title: "Older script", paragraphsDecided: true, wordsPerMinute: 142,
    rows: [
      { id: "A", audioText: 'Take the <span class="cmt-anchor" data-cmt="c1">blue</span> cup', visualText: "Wide shot", status: "ready",
        imageRef: picture, imageName: "Cup.png", imageLinks: [{ href: "https://example.test/cup" }] },
      { id: "B", audioText: 'The <span class="tag-anchor" data-tag-cat="prop" data-tag-name="lamp">lamp</span> is on', visualText: "Close up",
        lengthSeconds: 4, paragraphStart: true },
      { id: "C", audioText: "The end", visualText: "" }
    ],
    sections: [{ id: "S", name: "Opening", firstSceneId: "A" }, { id: "T", name: "Middle", firstSceneId: "B" }],
    comments: [{ id: "c1", rowId: "A", field: "audioText", anchorId: "c1", author: "Alice", body: "Check this", createdAt: at,
      quotedText: "blue", kind: "anchor", resolved: false, replies: [{ id: "rp1", author: "Bob", body: "Done", createdAt: at }] }],
    people: [{ id: "p1", name: "Alice" }],
    productionTags: [{ id: "t1", cat: "prop", name: "lamp", status: "todo", owner: "p1", notes: "Brass" }],
    brollShots: [{ id: "bs1", name: "Street", origin: "list" }],
    packaging: {
      thumbnails: [{ id: "thumb", imageRef: picture, name: "First", note: "Try red" }],
      titles: [{ id: "title", text: "A title" }],
      pairs: [{ id: "pair", thumb: "thumb", title: "title" }]
    }
  });
}

function storedAs(format: OlderFormat, source: ValidatedDocument): Uint8Array {
  const first = createNativeShareSnapshot(source, { cells, creation: source.docId, at, by: "Writer" });
  if (format === 1) return first;
  const second = convertGalleryHead(first, []).state;
  return format === 2 ? second : convertJoinHead(second).state;
}

async function keepCopy(format: OlderFormat, role: "owner" | "guest" | "viewer" = "owner") {
  const entry = { deployment: "older-format", script: randomUUID() }, name = entry.deployment + "/" + entry.script;
  const copy = await createBrowserNativeLocalStore().open(name, { ...STORE_OPTIONS, noticeJournal: true });
  assert.equal(copy.kind, "opened");
  assert.equal(copy.seed(storedAs(format, await script())), true);
  assert.equal(copy.session.ydoc.getMap("meta").get("format"), format);
  await copy.membership?.join({ role, token: randomBytes(32).toString("base64url") });
  typeAt(copy.session, 0, "Unsent words. ");
  assert.equal(copy.session.pendingEdits?.hasPending(), true);
  const held = structuredClone(copy.session.document());
  copy.session.close();
  assert.equal((await copy.closed).kind, "stored");
  return { entry, held, bytes: () => storedEntries(window.indexedDB, name) };
}

async function open(t: TestContext, format: OlderFormat, role?: "owner" | "guest" | "viewer") {
  const live: string[] = [];
  t.mock.method(StateFirstProvider.prototype, "attach", function (this: StateFirstProvider) {
    const { url } = this.configuration.websocketProvider.configuration;
    if (new URL(String(url)).searchParams.get("gallery") !== "read") live.push(String(url));
  });
  t.after(async () => {
    writerControls()?.closeWriter();
    if (sharedSession()) await hook().leave();
  });
  const copy = await keepCopy(format, role);
  const kept = await copy.bytes();
  const shown = t.mock.method(notices, "show", () => ({ dismiss() {} }));
  assert.deepEqual(await hook().enterRetained({ ...copy.entry, relayUrl: OFFLINE_RELAY }), { ok: true });
  assert.deepEqual(live, [], "the copy never joins a live session");
  return { ...copy, kept, shown };
}

const content = (document: unknown) => ({ ...structuredClone(document) as Record<string, unknown>, docId: "", rev: 0 });
const settled = () => new Promise(resolve => { setTimeout(resolve, 150); });

function typing(target: Element, inputType: string, data: string | null): void {
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
  const selection = document.getSelection();
  const range = selection?.rangeCount ? [selection.getRangeAt(0).cloneRange()] : [];
  Object.defineProperty(event, "getTargetRanges", { value: () => range });
  target.dispatchEvent(event);
}

function clipboard(target: Element, kind: "paste" | "cut" | "drop", types: Readonly<Record<string, string>>): void {
  const event = new window.Event(kind, { bubbles: true, cancelable: true });
  const data = { files: [], types: Object.keys(types), getData: (type: string) => types[type] ?? "", setData() {}, clearData() {} };
  Object.defineProperty(event, kind === "drop" ? "dataTransfer" : "clipboardData", { value: data });
  target.dispatchEvent(event);
}

const STRUCTURE: readonly DocumentStructureIntent[] = [
  { kind: "insert-beat", id: "A" },
  { kind: "archive-beat", id: "A", restore: false },
  { kind: "remove-beat", id: "A" },
  { kind: "remove-beats", ids: ["A", "B"] },
  { kind: "remove-heading", id: "T" },
  { kind: "add-heading", id: "N", beat: "C", name: "New" },
  { kind: "rename-heading", id: "S", name: "Renamed" },
  { kind: "move-heading", id: "T", target: "A", after: false },
  { kind: "join-beats", id: "C", selection: null },
  { kind: "move-beat", id: "C", target: "A", after: false },
  { kind: "move-beats", ids: ["B", "C"], target: "A", after: false },
  { kind: "swap-beats", id: "B", direction: 1 },
  { kind: "shift-beats", ids: ["B"], direction: 1 }
];

for (const format of FORMATS) {
  test(`a device copy in Format ${format} opens with everything it holds, unsent words included, and says how to keep it`, async t => {
    const copy = await open(t, format);
    const app = currentDocument();
    assert.deepEqual(content(app), content(copy.held));
    assert.ok(app);
    assert.match(String(app.rows[0]?.audioText), /^Unsent words\. Take the/);
    const { sections, comments, productionTags, brollShots, packaging } = app as unknown as Record<string, readonly unknown[]> & {
      readonly packaging: { readonly thumbnails: readonly unknown[] } };
    assert.deepEqual([sections, comments, productionTags, brollShots, packaging.thumbnails].map(list => list?.length), [2, 1, 1, 1, 1]);
    assert.ok(app.rows[0]?.imageRef);

    const access = [currentCapabilities().edit(), currentCapabilities().comment()];
    assert.deepEqual(access, Array(2).fill({ allowed: false, reason: VIEWER_READ_ONLY }));
    const banner = document.getElementById("collab-access-banner");
    assert.equal(banner?.hidden, false);
    assert.equal(document.getElementById("collab-access-title")?.textContent, "Offline · local work kept");
    assert.equal(document.getElementById("collab-access-text")?.textContent, OLDER_FORMAT_COPY);
    assert.equal(retainedSharingControls()?.role, "viewer");
    assert.equal(retainedSharingControls()?.localOnlyEdits, true);
    await settled();
    assert.deepEqual(await copy.bytes(), copy.kept, "opening writes nothing to the copy");
  });

  test(`no edit reaches a device copy in Format ${format}`, async t => {
    const copy = await open(t, format);
    const before = JSON.stringify(currentDocument());
    const unchanged = (route: string) => { assert.equal(JSON.stringify(currentDocument()), before, route); };

    const cellsShown = [...document.querySelectorAll<HTMLElement>("#rows .cell-editable")];
    assert.equal(cellsShown.length, 6);
    assert.ok(cellsShown.every(cell => cell.getAttribute("contenteditable") === "false"));
    assert.equal((document.getElementById("doc-title") as HTMLInputElement).readOnly, true);

    const title = document.getElementById("doc-title");
    writerControls()?.openWriter();
    const writer = document.getElementById("writer-doc");
    assert.equal(writer?.getAttribute("contenteditable"), "false");
    for (const target of [...cellsShown.slice(0, 2), title, writer?.querySelector(".wr-beat"), writer?.querySelector(".wr-heading")]) {
      assert.ok(target);
      if (target instanceof window.HTMLElement) target.focus();
      if (target !== title) document.getSelection()?.selectAllChildren(target);
      typing(target, "insertText", "X");
      typing(target, "deleteContentBackward", null);
      typing(target, "insertParagraph", null);
      clipboard(target, "paste", { "text/plain": "Pasted", "text/html": "<b>Pasted</b>" });
      clipboard(target, "cut", {});
      clipboard(target, "drop", { "text/plain": "Dropped" });
      for (const key of ["a", "Enter", "Backspace", "Delete"]) {
        target.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      }
      for (const key of ["b", "z", "y"]) {
        target.dispatchEvent(new window.KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true }));
      }
      await settled();
      unchanged("typing in " + (target.id || target.className));
    }
    writerControls()?.closeWriter();

    for (const intent of STRUCTURE) {
      assert.equal(runCommand({ name: intent.kind, needs: "edit", structure: intent, plan: () => null }).kind, "rejected", intent.kind);
      unchanged(intent.kind);
    }
    const document_ = currentDocument();
    const cell = document.querySelector<HTMLElement>('#rows .cell-editable[data-id="C"]');
    assert.ok(document_ && cell);
    const beats = buildBeatPayload(document_, ["A"]);
    pasteBeatsAt({ getData: (type: string) => type === BEATS_MIME ? beats.json : "" } as DataTransfer, cell);
    unchanged("pasting a beat");

    const records = nativeEditorRecords();
    const find = nativeEditorFind(), reading = nativeOfflineReview()?.readBeat("A");
    assert.ok(records && find && reading);
    const { registry, packaging, comments } = records;
    const lamp = { cat: "prop", name: "lamp", id: "t1" };
    const routes: Readonly<Record<string, () => unknown>> = {
      status: () => { cycleRowStatus("A"); },
      length: () => records.beatField("A", "lengthSeconds", 9),
      setting: () => records.documentSetting({ field: "wordsPerMinute", value: 180 }),
      gallery: () => records.gallery("A", "", row => { row.imageName = "Other.png"; return true; }),
      person: () => registry.addPerson("Carol"),
      "remove person": () => registry.removePerson("p1"),
      "register tag": () => registry.registerTag("prop", "chair"),
      "update tag": () => registry.updateTags([lamp], { notes: "Changed" }),
      "rename tag": () => registry.renameTag("t1", "torch"),
      "remove tag": () => registry.removeTags(["t1"]),
      "tag mentions": () => registry.tagMentions({ cat: "prop", name: "cup" }),
      untag: () => registry.untagMentions([lamp], ["t1"]),
      gear: () => registry.gear("Tripod"),
      shot: () => registry.addShot("Aerial"),
      "change shot": () => registry.setShots(["bs1"], { status: "shot" }),
      "remove shot": () => registry.removeShot("bs1"),
      "shot prop": () => registry.addShotProp("bs1", "Umbrella"),
      thumbnail: () => packaging.renameThumbnail("thumb", "Second"),
      "remove thumbnail": () => packaging.removeThumbnail("thumb"),
      "packaging title": () => packaging.addTitle("Another"),
      "packaging pair": () => packaging.setPairReady("pair", true),
      "comment anchor": () => records.anchor("c2", "C", "audioText", 0, 3, "The end"),
      reply: () => comments.reply("c1", { id: "rp2", author: "Bob", body: "More", createdAt: at }),
      "comment body": () => comments.body("c1", undefined, "Changed"),
      resolve: () => comments.resolve("c1", true),
      assign: () => comments.assign("c1", "Alice"),
      "remove comment": () => comments.remove("c1"),
      replace: () => find.capture([{ kind: "visual", rowId: "A", from: 0, to: 4 }], "Wide", true)(null, "Tight"),
      "bulk tag": () => find.captureBulkTags(document_.rows, "shot", false)("prop"),
      "put back": () => nativeOfflineReview()?.putBack({ ...reading, id: "Z", placement: { scene: null, left: "A", right: null, sceneOrder: [] } }),
      undo: () => sharedUndoRoute()?.actions.undo(),
      redo: () => sharedUndoRoute()?.actions.redo()
    };
    for (const [name, run] of Object.entries(routes)) {
      copy.shown.mock.resetCalls();
      run();
      await Promise.resolve();
      unchanged(name);
      if (["undo", "redo", "put back"].includes(name)) continue;
      assert.deepEqual(copy.shown.mock.calls.map(call => (call.arguments as unknown[])[0]), [VIEWER_READ_ONLY], name);
    }
    await settled();
    unchanged("everything");
    assert.deepEqual(await copy.bytes(), copy.kept, "nothing was written to the copy");
  });

  test(`a device copy in Format ${format} saves as a file and leaves as an ordinary script with nothing lost`, async t => {
    const copy = await open(t, format);
    const file = await localFileMenuControls().buildFileData("splitpage", "Older script");
    assert.deepEqual(file.warnings, []);
    const saved = JSON.parse(String(file.data)) as Record<string, unknown>;
    assert.match(String(file.data), /data:image\/png;base64,/);
    assert.deepEqual(content(migrateRows(saved)), content(copy.held));

    assert.deepEqual(await hook().leave(), { ok: true });
    assert.equal(sharedSession(), false);
    assert.deepEqual(content(currentDocument()), content(copy.held));
    assert.equal(confirmedMergeBase(), null, "nothing else is known to hold these words");
    assert.equal(currentCapabilities().edit().allowed, true);
    assert.deepEqual(await copy.bytes(), []);
  });

  test(`a relay script in Format ${format} cannot be joined`, { timeout: 20_000 }, async t => {
    const kit = serverHarness(t);
    const run = kit.launch();
    const relayUrl = "ws://127.0.0.1:" + await run.port();
    const { scriptId, guest } = await run.createScriptWithCredentials(randomUUID(), storedAs(format, await script()));
    assert.ok(guest);
    const before = JSON.stringify(currentDocument());
    assert.deepEqual(await hook().enterRetained({ deployment: "older-join", script: scriptId, relayUrl, invitation: { token: guest.token } }),
      { ok: false, reason: "older-format" });
    assert.equal(sharedSession(), false);
    assert.equal(JSON.stringify(currentDocument()), before);
    assert.deepEqual(await storedEntries(window.indexedDB, "older-join/" + scriptId), []);
  });

  test(`a new share cannot start in Format ${format}`, async () => {
    const entry = { deployment: "older-share", script: randomUUID() };
    assert.deepEqual(await hook().enterRetained({ ...entry, relayUrl: OFFLINE_RELAY, created: {
      state: storedAs(format, await script()), membership: { role: "owner", token: randomBytes(32).toString("base64url") },
      complete: () => Promise.resolve(true)
    } }), { ok: false, reason: "enter-failed" });
    assert.equal(sharedSession(), false);
  });
}

for (const role of ["guest", "viewer"] as const) {
  test(`a ${role}'s device copy in an older format is read-only too`, async t => {
    const copy = await open(t, 3, role);
    assert.equal(currentCapabilities().edit().allowed, false);
    assert.deepEqual(content(currentDocument()), content(copy.held));
  });
}

test("a Format 4 device copy stays editable", async t => {
  const entry = { deployment: "current-format", script: NAME };
  const state = documentToFormat4(await script(), cells);
  assert.deepEqual(await hook().enterRetained({ ...entry, invitation: { token: randomBytes(32).toString("base64url"), state } }), { ok: true });
  t.after(() => hook().leave());
  assert.equal(currentCapabilities().edit().allowed, true);
  cycleRowStatus("A");
  await Promise.resolve();
  assert.notEqual(currentDocument()?.rows[0]?.status, "ready");
  assert.equal(document.getElementById("collab-access-banner")?.hidden, true);
});
