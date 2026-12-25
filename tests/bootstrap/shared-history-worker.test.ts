import "../../src/test/_dom.mjs";
import "../../src/test/_project-file-services-started.mjs";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Worker as Thread } from "node:worker_threads";
import * as Y from "yjs";
import { historyWorkerJs } from "../../build.mjs";
import { createSharedHistory } from "../../src/bootstrap/wiring/shared-history.ts";
import { createSharedHistoryPanel } from "../../src/features/history/shared-panel.ts";
import type { HistoryWorkerReply, HistoryWorkerRequest } from "../../src/adapters/collab/native/history-worker-entry.ts";
import { upgradeNativeToFormat4 } from "../../src/adapters/collab/format4/convert.ts";
import { convertJoinHead } from "../../src/adapters/collab/native/convert-joins.ts";
import { startHistoryWorker } from "../../src/adapters/collab/native/history-worker.ts";
import { toHtml } from "../../src/core/text/html.ts";
import { buildExportDocument } from "../../src/core/document/export-document.ts";
import { migrateRows } from "../../src/bootstrap/document-ports.ts";
import { startExportKit } from "../../src/bootstrap/wiring/export-capture.ts";
import { fileDelivery } from "../../src/bootstrap/wiring/ports/files.ts";
import { pictureArrivals, pictures } from "../../src/bootstrap/wiring/ports/pictures.ts";
import { image } from "../../src/test/golden-helpers.mjs";
import { anchor, open, seed, written } from "../adapters/collab/native/restore-harness.ts";
import { seedSession } from "../adapters/collab/native/local-store-fixture.ts";
import { fakeNotices } from "../features/fakes.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function flush() {
  return new Promise<void>(resolve => setTimeout(resolve, 25));
}

function responseJson(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function responseBytes(bytes: Uint8Array) {
  return new Response(Buffer.from(bytes), { status: 200, headers: { "content-type": "application/octet-stream" } });
}

function openReply(title: string): HistoryWorkerReply {
  const session = seedSession({ A: title });
  const existing = session.document().title;
  const range = session.commands.anchorText({ beat: "", cell: "title" }, 0, existing.length);
  assert.equal(range.kind, "anchored");
  assert.equal(session.commands.replaceTitle(range.range, title).kind, "written");
  const state = session.document();
  session.close();
  return {
    kind: "opened",
    projection: {
      beforeUpgrade: false,
      state,
      outline: [{ beat: { id: "A", row: "A", placement: { scene: null, left: null, right: null, sceneOrder: [] }, joined: null, visual: [], narration: [{ text: title, marks: {} }], fields: {} } }],
      hashes: []
    }
  };
}

function compareReply(): HistoryWorkerReply {
  return {
    kind: "compared",
    diff: { hasChanges: false, title: { changed: false, text: "V2" }, entries: [] },
    hashes: []
  };
}

test("a picture that version history downloads is announced, past a listener that throws", { timeout: 10_000 }, async t => {
  const wanted = image("png", 37, 23);
  class ComparedWorker {
    onmessage?: (event: { data: HistoryWorkerReply }) => void;
    postMessage() {
      const diff = { hasChanges: false, title: { changed: false, text: "V2" }, entries: [] };
      queueMicrotask(() => this.onmessage?.({ data: { kind: "compared", diff, hashes: [wanted.sha256] } }));
    }
    terminate() {}
  }
  Reflect.set(globalThis, "SPLITPAGE_HISTORY_WORKER", "/* test worker */");
  Reflect.set(globalThis, "Worker", ComparedWorker);
  t.after(() => {
    Reflect.deleteProperty(globalThis, "Worker");
    Reflect.deleteProperty(globalThis, "SPLITPAGE_HISTORY_WORKER");
  });
  t.mock.method(URL, "createObjectURL", () => "blob:https://splitpage.test/picture");
  t.mock.method(URL, "revokeObjectURL", () => {});
  t.mock.method(globalThis, "fetch", async (input: URL | string | Request) =>
    responseBytes(String(input).endsWith("/pictures/" + wanted.sha256) ? Uint8Array.from(wanted.bytes) : new Uint8Array([1, 2, 3])));

  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const source = createSharedHistory("https://relay.test", "pictured", lifetime.signal, () => "token", () => true,
    () => true, async () => new Uint8Array([9]));
  const heard: boolean[] = [];
  t.after(pictureArrivals.subscribe(() => { throw new Error("a view that fails to redraw"); }));
  t.after(pictureArrivals.subscribe(() => { heard.push(pictures.has(wanted.sha256)); }));
  const version = { id: "2", sequence: 2, at: 2000, names: ["Ada"], kind: "store" as const, name: null };
  const compared = await source.compare(version, version, lifetime.signal);
  await compared.loadPictures(lifetime.signal);
  assert.deepEqual(heard, [true]);
});

test("Back during an outstanding comparison or need-base fetch lets the next version open despite late completions", async t => {
  document.body.innerHTML = `
    <div id="history-panel"><button id="history-close" type="button">Close</button>
    <p id="history-subtitle"></p><div id="history-list"></div></div>
  `;
  Reflect.set(globalThis, "SPLITPAGE_HISTORY_WORKER", "/* test worker */");
  let workerMode: "hold-compare" | "need-base" = "hold-compare";
  const created: {
    readonly index: number;
    terminated: boolean;
    readonly posted: HistoryWorkerRequest[];
    deliver: (reply: HistoryWorkerReply) => void;
  }[] = [];
  let heldCompare: { deliver: (reply: HistoryWorkerReply) => void } | undefined;

  class HeldWorker {
    onmessage?: (event: { data: HistoryWorkerReply }) => void;
    onerror?: () => void;
    onmessageerror?: () => void;
    readonly record: (typeof created)[number];
    constructor() {
      const record = {
        index: created.length,
        terminated: false,
        posted: [] as HistoryWorkerRequest[],
        deliver: (reply: HistoryWorkerReply) => this.onmessage?.({ data: reply })
      };
      this.record = record;
      created.push(record);
    }
    postMessage(input: HistoryWorkerRequest) {
      this.record.posted.push(input);
      if (input.kind === "compare" && workerMode === "hold-compare") {
        heldCompare = { deliver: this.record.deliver };
        return;
      }
      if ((input.kind === "snapshot" || input.kind === "compare") && workerMode === "need-base" && !input.base) {
        queueMicrotask(() => this.record.deliver({ kind: "need-base" }));
        return;
      }
      queueMicrotask(() => this.record.deliver(input.kind === "compare" ? compareReply() : openReply("Cut " + this.record.index)));
    }
    terminate() { this.record.terminated = true; }
  }

  Reflect.set(globalThis, "Worker", HeldWorker);
  t.mock.method(URL, "createObjectURL", () => "blob:https://splitpage.test/worker");
  t.mock.method(URL, "revokeObjectURL", () => {});
  t.after(() => {
    Reflect.deleteProperty(globalThis, "Worker");
    Reflect.deleteProperty(globalThis, "SPLITPAGE_HISTORY_WORKER");
  });

  const cuts = [
    { sequence: 2, createdAt: 2000, editors: ["Ada"], kind: "store", name: null },
    { sequence: 1, createdAt: 1000, editors: ["Ada"], kind: "store", name: null }
  ];
  t.mock.method(globalThis, "fetch", async (input: URL | string | Request) => {
    const url = String(input);
    if (url.endsWith("/history/v1")) return responseJson({ cuts, canName: false });
    if (url.endsWith("/history/v1/2") || url.endsWith("/history/v1/1")) return responseBytes(new Uint8Array([1, 2, 3]));
    throw new Error("Unexpected fetch: " + url);
  });

  let heldBase: ReturnType<typeof deferred<Uint8Array>> | undefined;
  const baseSignals: AbortSignal[] = [];
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const source = createSharedHistory(
    "https://relay.test", "script-1", lifetime.signal, () => "token-1", () => true, () => true,
    async signal => {
      baseSignals.push(signal);
      if (heldBase) {
        const pending = heldBase;
        heldBase = undefined;
        return pending.promise;
      }
      return new Uint8Array([9, 8, 7]);
    }
  );
  const panel = createSharedHistoryPanel(
    { active: () => true, current: () => source, onChange: () => () => {}, sendOpenBoxes: async () => true, openBoxNames: () => [] },
    () => "Today", fakeNotices().notices.show, async () => {}
  );
  t.after(panel.dispose);
  const list = document.getElementById("history-list") as HTMLElement;
  list.addEventListener("click", event => { panel.click(event); });
  const click = (selector: string) => {
    const button = list.querySelector<HTMLButtonElement>(selector);
    assert.ok(button, selector);
    button.click();
  };

  await panel.render();
  click('[data-shared-version="2"]');
  await flush();
  assert.ok(list.querySelector(".shared-history-preview"));
  assert.equal(created.length, 1);

  click('[data-shared-history="changes"]');
  await flush();
  assert.ok(heldCompare);
  click('[data-shared-history="back"]');
  await flush();
  click('[data-shared-version="1"]');
  await flush();
  heldCompare.deliver(compareReply());
  await flush();
  assert.ok(list.querySelector(".shared-history-preview"));
  assert.equal(list.querySelector("h3")?.textContent, "Cut 1");
  assert.equal(created[0]?.terminated, true);
  assert.ok(created[1]?.posted.some(req => req.kind === "snapshot"));

  workerMode = "need-base";
  const firstBase = deferred<Uint8Array>();
  heldBase = firstBase;
  click('[data-shared-history="back"]');
  await flush();
  click('[data-shared-version="2"]');
  await flush();
  assert.equal(baseSignals.length, 1);
  panel.reset();
  assert.equal(baseSignals[0]?.aborted, true);
  await panel.render();
  workerMode = "hold-compare";
  click('[data-shared-version="1"]');
  await flush();
  firstBase.resolve(new Uint8Array([4, 5, 6]));
  await flush();
  assert.ok(list.querySelector(".shared-history-preview"));
  assert.equal(list.querySelector("h3")?.textContent, "Cut 2");

  const compareBase = deferred<Uint8Array>();
  heldBase = compareBase;
  workerMode = "need-base";
  click('[data-shared-history="back"]');
  await flush();
  click('[data-shared-version="2"]');
  await flush();
  assert.equal(baseSignals.length, 2);
  compareBase.resolve(new Uint8Array([4, 5, 6]));
  await flush();
  const secondCompareBase = deferred<Uint8Array>();
  heldBase = secondCompareBase;
  click('[data-shared-history="changes"]');
  await flush();
  assert.equal(baseSignals.length, 3);
  click('[data-shared-history="back"]');
  await flush();
  assert.equal(baseSignals[2]?.aborted, true);
  workerMode = "hold-compare";
  click('[data-shared-version="1"]');
  await flush();
  secondCompareBase.resolve(new Uint8Array([7, 8, 9]));
  await flush();
  assert.ok(list.querySelector(".shared-history-preview"));
  assert.equal(list.querySelector("h3")?.textContent, "Cut 3");
});

function installRealHistoryWorker(t: TestContext, deliver?: (reply: HistoryWorkerReply, send: () => void) => void) {
  const bundle = historyWorkerJs();
  Reflect.set(globalThis, "SPLITPAGE_HISTORY_WORKER", bundle);
  const threads = new Set<Thread>();
  class RealWorker {
    onmessage?: (event: { data: HistoryWorkerReply }) => void;
    onerror?: (error: Error) => void;
    readonly thread = new Thread(`
      const { parentPort } = require("node:worker_threads");
      globalThis.postMessage = data => parentPort.postMessage(data);
      ${bundle}
      parentPort.on("message", data => globalThis.onmessage({data}));
    `, { eval: true });
    constructor() {
      threads.add(this.thread);
      this.thread.on("message", (data: HistoryWorkerReply) => {
        const send = () => this.onmessage?.({ data });
        if (deliver) deliver(data, send);
        else send();
      });
      this.thread.on("error", (error: Error) => this.onerror?.(error));
    }
    postMessage(value: unknown) { this.thread.postMessage(value); }
    terminate() { void this.thread.terminate(); }
  }
  Reflect.set(globalThis, "Worker", RealWorker);
  t.mock.method(URL, "createObjectURL", () => "blob:https://splitpage.test/real-worker");
  t.mock.method(URL, "revokeObjectURL", () => {});
  t.after(async () => {
    await Promise.all([...threads].map(thread => thread.terminate()));
    Reflect.deleteProperty(globalThis, "Worker");
    Reflect.deleteProperty(globalThis, "SPLITPAGE_HISTORY_WORKER");
  });
}

test("history reads both sides of conversion, saves a Format 4 copy and puts a beat back", async t => {
  installRealHistoryWorker(t);
  const before = open(convertJoinHead(seed()).state);
  t.after(before.close);
  const marker = (session: typeof before) => Y.encodeSnapshotV2(Y.snapshot(session.ydoc));
  const markers = [marker(before)];
  const live = open(upgradeNativeToFormat4(before.encodeState()));
  t.after(live.close);
  markers.push(marker(live));
  written(live.commands.typeText(anchor(live, 5), "!", {}));
  markers.push(marker(live));
  written(live.commands.removeRows(["A"]));
  const base = live.encodeState();
  const version = (sequence: number) => ({ id: String(sequence), sequence, at: sequence, names: ["Ada"], kind: "store" as const, name: null });
  t.mock.method(globalThis, "fetch", async (url: URL | string | Request) => {
    const bytes = markers[Number(String(url).split("/").at(-1)) - 1];
    assert.ok(bytes);
    return responseBytes(bytes);
  });
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const { signal } = lifetime;
  let reads = 0;
  const source = createSharedHistory("https://relay.test", "converted", signal, () => "token", () => true,
    beat => live.commands.putBack(beat).kind === "written", async () => { reads++; return base.slice(); });
  const current = await source.read(version(3), signal);
  assert.equal(current.title, "Before");
  assert.equal(current.beforeUpgrade, false);
  const entry = current.outline[0];
  assert.ok(entry && "beat" in entry);
  assert.equal(entry.beat.narration[0]?.text, "alpha!");
  const original = await source.read(version(1), signal);
  assert.equal(original.beforeUpgrade, true);
  assert.deepEqual(original.outline, before.historyOutline());
  assert.equal((await source.compare(version(2), version(1), signal)).diff.hasChanges, false);
  for (const previous of [1, 2]) {
    const diff = (await source.compare(version(3), version(previous), signal)).diff;
    const beat = diff.entries[0];
    assert.ok(beat?.kind === "beat");
    assert.deepEqual(beat.narration.parts, [{ kind: "same", text: "alpha" }, { kind: "added", text: "!" }]);
  }
  assert.equal(reads, 1);
  t.after(startExportKit({
    captureExportDocument: () => assert.fail(), loadExportAssets: () => assert.fail(),
    exportDocumentOf: (state, options) => buildExportDocument(migrateRows(state), "2026-12-16", {
      production: [], commentNumbers: {}, broll: []
    }, options)
  }));
  const delivered = t.mock.method(fileDelivery, "deliver", async () => true);
  assert.equal(await current.saveCopy(signal), true);
  const saved = JSON.parse(String(delivered.mock.calls[0]?.arguments[1])) as { docId: string; rows: { audioText: string }[] };
  assert.notEqual(saved.docId, live.document().docId);
  assert.equal(saved.rows[0]?.audioText, "alpha!");
  assert.equal(source.putBack?.(entry.beat), true);
  assert.notEqual(live.document().rows[0]?.id, "A");
  assert.deepEqual(live.document().rows.map(row => row.audioText), ["alpha!", "x", "charlie"]);
  written(live.commands.undo());
  assert.deepEqual(live.document().rows.map(row => row.audioText), ["x", "charlie"]);
});

test("the panel's own buttons put a beat back with its deleted shot, item and owner, and name what else changed", async t => {
  installRealHistoryWorker(t);
  const visualText = toHtml([{ atom: "broll", id: "bs1", text: "B-roll:", marks: {} }, { text: " Harbour", marks: {} }]);
  const audioText = toHtml([{ text: "The ", marks: {} }, { text: "lamp", marks: { tag: "t:prop:lamp" } }]);
  const live = open(upgradeNativeToFormat4(seed({
    rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText, visualText }],
    people: [{ id: "p1", name: "Jordan" }],
    productionTags: [{ id: "t_lamp", cat: "prop", name: "lamp", owner: "p1", notes: "brass", status: "have" }],
    brollShots: [{ id: "bs1", name: "Harbour", desc: "", status: "shot", reshoot: true, notes: "at dawn", owner: "p1", audioRef: "",
      location: "", props: [{ id: "t_lamp", name: "lamp" }], origin: "script" }]
  })));
  t.after(live.close);
  const markers: Uint8Array[] = [];
  const mark = () => markers.push(Y.encodeSnapshotV2(Y.snapshot(live.ydoc)));
  const records = () => {
    const { people, productionTags, brollShots } = live.document();
    return { people, productionTags, brollShots };
  };
  const before = records();
  mark();
  written(live.commands.changeRegistry({ kind: "set", collection: "tags", ids: ["t_lamp"], fields: { notes: "steel" } }));
  mark();
  written(live.commands.undo());
  written(live.commands.removeRows(["B"]));
  for (const [collection, id] of [["shots", "bs1"], ["tags", "t_lamp"], ["people", "p1"]] as const) {
    written(live.commands.changeRegistry({ kind: "remove", collection, ids: [id] }));
  }
  const base = live.encodeState();
  t.mock.method(globalThis, "fetch", async (url: URL | string | Request) => {
    const bytes = markers[Number(String(url).split("/").at(-1)) - 1];
    assert.ok(bytes);
    return responseBytes(bytes);
  });
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const reader = createSharedHistory("https://relay.test", "details", lifetime.signal, () => "token", () => true,
    beat => live.commands.putBack(beat).kind === "written", async () => base.slice());
  const cuts = [2, 1].map(sequence => ({ id: String(sequence), sequence, at: sequence, names: ["Ada"], kind: "store" as const, name: null }));
  const source = { ...reader, list: async () => ({ cuts, canName: false, canRestore: false, restoreSupported: false }) };
  document.body.innerHTML = '<section id="history-panel"><div id="history-list"></div></section>';
  const list = document.querySelector<HTMLElement>("#history-list");
  assert.ok(list);
  const panel = createSharedHistoryPanel({
    active: () => true, current: () => source, onChange: () => () => {}, restoredSequence: () => null, dismissRestore: () => {},
    sendOpenBoxes: async () => true, openBoxNames: () => []
  }, time => time.toISOString(), fakeNotices().notices.show, async () => {}, () => "Ada", () => {});
  t.after(panel.dispose);
  list.addEventListener("click", event => { panel.click(event); });
  const click = async (selector: string) => {
    for (let turn = 0; turn < 400 && !list.querySelector(selector); turn++) await new Promise(resolve => setTimeout(resolve, 10));
    const button = list.querySelector<HTMLButtonElement>(selector);
    assert.ok(button, selector);
    button.click();
  };
  await panel.render();
  await click('[data-shared-version="2"]');
  await click('[data-shared-history="changes"]');
  await click('[data-shared-history="changes"][aria-pressed="true"]:not([disabled])');
  await click('[data-shared-history="changes"][aria-pressed="false"]:not([disabled])');
  assert.match(list.querySelector(".shared-history-compare-meta")?.textContent ?? "", /^The words are the same as in .+, but Production items changed · Edited by Ada$/);
  await click('[data-shared-history="back"]');
  await click('[data-shared-version="1"]');
  await click('[data-shared-history="put-back"][data-beat-index="1"]');
  assert.equal(live.document().rows.length, 2);
  assert.deepEqual(records(), before);
  written(live.commands.undo());
  assert.deepEqual(records(), { people: [], productionTags: [], brollShots: [] });
  assert.equal(live.document().rows.length, 1);
});

test("the worker prepares a Format 4 restore without changing its generation", async t => {
  installRealHistoryWorker(t);
  const live = open(upgradeNativeToFormat4(seed()));
  t.after(live.close);
  const generation = live.ydoc.getMap("meta").get("generation");
  const marker = Y.encodeSnapshotV2(Y.snapshot(live.ydoc)), original = live.document();
  written(live.commands.typeText(anchor(live, 5), "!", {}));
  written(live.commands.removeRows(["C"]));
  const worker = startHistoryWorker(() => assert.fail());
  t.after(worker.close);
  const reply = await worker.request({ kind: "prepare-restore", base: live.encodeState(), marker });
  assert.equal(reply.kind, "prepared-restore");
  assert.ok(reply.proposal.update);
  assert.ok(Y.equalSnapshots(Y.snapshot(live.ydoc), Y.decodeSnapshotV2(reply.proposal.expectedSnapshot)));
  Y.applyUpdate(live.ydoc, reply.proposal.update);
  assert.deepEqual(live.document(), original);
  assert.equal(live.ydoc.getMap("meta").get("generation"), generation);
});

test("snapshot-to-legacy boundary compares cleanly across a need-base worker retry", async t => {
  installRealHistoryWorker(t);
  const session = seedSession({ A: "legacy line" });
  const legacyBytes = session.encodeState();
  const range = session.commands.anchorText({ beat: "A", cell: "narration" }, 11);
  assert.equal(range.kind, "anchored");
  assert.equal(session.commands.typeText(range.range, " snapshot", {}).kind, "written");
  const marker = Y.encodeSnapshotV2(Y.snapshot(session.ydoc));
  const baseBytes = session.encodeState();
  session.close();

  const legacyId = "11111111-2222-4333-8444-555555555555";
  t.mock.method(globalThis, "fetch", async (input: URL | string | Request) => {
    const url = String(input);
    if (url.endsWith("/history/v1/2")) return responseBytes(marker);
    if (url.endsWith("/versions/" + legacyId)) return responseBytes(legacyBytes);
    throw new Error("Unexpected fetch: " + url);
  });

  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  let baseReads = 0;
  const source = createSharedHistory(
    "https://relay.test", "script-boundary", lifetime.signal, () => "token-1", () => true, () => true,
    async () => { baseReads++; return new Uint8Array(baseBytes); }
  );
  const compared = await source.compare(
    { id: "2", sequence: 2, at: 2000, names: ["Ada"], kind: "store", name: null },
    { id: legacyId, at: 1000, names: ["Ada"], kind: "legacy", name: null },
    lifetime.signal
  );
  assert.equal(baseReads, 1);
  assert.equal(compared.diff.hasChanges, true);
  const beat = compared.diff.entries.find(entry => entry.kind === "beat");
  assert.ok(beat && beat.kind === "beat");
  assert.deepEqual(beat.narration.parts, [
    { kind: "same", text: "legacy line" },
    { kind: "added", text: " snapshot" }
  ]);
});

for (const alreadyJoined of [false, true]) test(`comparison follows a surviving link in a ${alreadyJoined ? "previously" : "newly"} joined row`, { timeout: 10_000 }, async t => {
  document.body.innerHTML = '<div id="history-panel"><div id="history-list"></div></div>';
  const comparisonReady = deferred<() => void>();
  installRealHistoryWorker(t, (reply, send) => {
    if (reply.kind === "compared") comparisonReady.resolve(send);
    else send();
  });

  const session = seedSession({ A: "alpha", B: "seed" });
  t.after(() => session.close());
  session.ydoc.gc = false;
  const href = "https://example.com/same";
  const head = session.commands.anchorText({ beat: "A", cell: "narration" }, 0, 5);
  assert.equal(head.kind, "anchored");
  assert.equal(session.commands.replaceText(head.range, [{ text: "Beta", marks: { href } }]).kind, "written");
  const initial = session.commands.anchorText({ beat: "B", cell: "narration" }, 0, 4);
  assert.equal(initial.kind, "anchored");
  assert.equal(session.commands.replaceText(initial.range, alreadyJoined ? [{ text: "Beta", marks: { href } }] : [
    { text: "Other", marks: { href } }, { text: " ", marks: {} }, { text: "BetaY", marks: { href } }
  ]).kind, "written");
  if (alreadyJoined) assert.equal(session.commands.joinRow("B", "A", " ").kind, "written");
  const before = Y.encodeSnapshotV2(Y.snapshot(session.ydoc));
  if (alreadyJoined) {
    const extension = session.commands.anchorText({ beat: "B", cell: "narration" }, 4);
    assert.equal(extension.kind, "anchored");
    assert.equal(session.commands.typeText(extension.range, "Y", { href }).kind, "written");
  } else {
    const removed = session.commands.anchorText({ beat: "B", cell: "narration" }, 0, 6);
    assert.equal(removed.kind, "anchored");
    assert.equal(session.commands.replaceText(removed.range, []).kind, "written");
    assert.equal(session.commands.joinRow("B", "A", " ").kind, "written");
  }
  const after = Y.encodeSnapshotV2(Y.snapshot(session.ydoc));

  const cuts = [2, 1].map(sequence => ({ sequence, createdAt: sequence * 1000, editors: ["Ada"], kind: "store", name: null }));
  t.mock.method(globalThis, "fetch", async (input: URL | string | Request) => {
    const url = String(input);
    if (url.endsWith("/history/v1")) return responseJson({ cuts, canName: false });
    if (url.endsWith("/history/v1/2")) return responseBytes(after);
    if (url.endsWith("/history/v1/1")) return responseBytes(before);
    throw new Error("Unexpected fetch: " + url);
  });
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const source = createSharedHistory(
    "https://relay.test", "script-joined", lifetime.signal, () => "token-1", () => true, () => true,
    async () => session.encodeState()
  );
  const panel = createSharedHistoryPanel(
    { active: () => true, current: () => source, onChange: () => () => {}, sendOpenBoxes: async () => true, openBoxNames: () => [] },
    () => "Today", fakeNotices().notices.show, async () => {}
  );
  t.after(panel.dispose);
  const list = document.getElementById("history-list");
  assert.ok(list);
  list.addEventListener("click", event => { panel.click(event); });
  const click = (selector: string) => {
    const button = list.querySelector<HTMLButtonElement>(selector);
    assert.ok(button, selector);
    button.click();
  };
  async function waitFor<T extends Element>(selector: string): Promise<T> {
    for (let attempt = 0; attempt < 200; attempt++) {
      const element = list?.querySelector<T>(selector);
      if (element) return element;
      await flush();
    }
    assert.fail("Element did not appear: " + selector);
  }

  await panel.render();
  click('[data-shared-version="2"]');
  await waitFor('[data-shared-history="changes"]');
  click('[data-shared-history="changes"]');
  const memberLink = await waitFor<HTMLAnchorElement>('[data-beat-id="B"][data-beat-row="A"] a');
  assert.equal(memberLink.textContent, "BetaY");
  memberLink.focus();
  assert.equal(document.activeElement, memberLink);
  (await comparisonReady.promise)();
  const row = await waitFor('article[data-beat-id="A"][data-change="changed"]');
  const links = Array.from(row.querySelectorAll<HTMLAnchorElement>("a"));
  assert.deepEqual(links.map(link => link.textContent), alreadyJoined ? ["Beta", "Beta", "Y"] : ["Beta", "BetaY"]);
  const surviving = links[1];
  assert.equal(surviving?.textContent, alreadyJoined ? "Beta" : "BetaY");
  assert.equal(document.activeElement?.textContent, alreadyJoined ? "Beta" : "BetaY");
  assert.equal(document.activeElement, surviving);

  if (alreadyJoined) links[2]?.focus();
  click('[data-shared-history="changes"]');
  assert.equal(document.activeElement, list.querySelector('[data-beat-id="B"] a'));

  if (!alreadyJoined) {
    click('[data-shared-history="changes"]');
    const removedLink = await waitFor<HTMLAnchorElement>('article[data-beat-id="B"][data-change="removed"] a');
    assert.equal(removedLink.textContent, "Other");
    removedLink.focus();
    click('[data-shared-history="changes"]');
    assert.equal(document.activeElement, list.querySelector('[data-shared-history="changes"]'));
  }
});
