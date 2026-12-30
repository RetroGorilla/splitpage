import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import "../../../../src/test/_project-file-services-started.mjs";
import * as Y from "yjs";
import { refsIn } from "../../../../shared/blob-policy.ts";
import { PICTURES_IN_USE_FULL } from "../../../../shared/collaboration-transfer.ts";
import { changeNativePackaging } from "../../../../src/adapters/collab/native/packaging.ts";
import { sharedPictureHttp } from "../../../../src/adapters/collab/native/picture-http.ts";
import { startSharedPictures } from "../../../../src/adapters/collab/native/shared-pictures.ts";
import { IDLE_COLLABORATION_SNAPSHOT, refusedPictureMessage } from "../../../../src/application/collaboration/state.ts";
import { sharedSaveStatus } from "../../../../src/application/save/status.ts";
import { createBlobStore, createMemoryBlobBackend } from "../../../../src/adapters/storage/blob-store.ts";
import { buildSplitpageFile, fileImagesMissing } from "../../../../src/adapters/formats/project-file.ts";
import { blobStore, setBackend } from "../../../../src/adapters/storage/02c-blobs.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { buildExportDocument } from "../../../../src/core/document/export-document.ts";
import { imageRecordOf } from "../../../../src/core/document/media.ts";
import { enterSharedDocument } from "../../../../src/core/migrate.ts";
import { NAME, serverHarness } from "./server-harness.ts";
import { eventResult } from "./indexeddb-fixture.ts";
import { convertedScript, joinedScript, png } from "./helpers.ts";

const picture = imageRecordOf(png);
assert.ok(picture);
const pictureHash = picture.sha256;

test("a storage retry during a held attempt preserves one immediate retry before backoff", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const store = localStore();
  store.intern(png);
  const held = eventResult<string[]>();
  let calls = 0;
  const failing = { ...store, persist: async () => ++calls === 2 ? held.promise : [pictureHash] };
  const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", () => assert.fail("Unexpected request"));
  const worker = startSharedPictures(http, failing, () => {});
  try {
    worker.track([pictureHash]);
    t.mock.timers.tick(0);
    await nextTurn();
    assert.equal(worker.storageError(), true);
    t.mock.timers.tick(500);
    await nextTurn();
    assert.equal(calls, 2);
    worker.retryStorage();
    worker.retryStorage();
    t.mock.timers.tick(0);
    assert.equal(calls, 2);
    held.resolve([pictureHash]);
    await nextTurn();
    t.mock.timers.tick(0);
    await nextTurn();
    assert.equal(Date.now(), 500);
    assert.equal(calls, 3);
    t.mock.timers.tick(1999);
    await nextTurn();
    assert.equal(calls, 3);
    t.mock.timers.tick(1);
    await nextTurn();
    assert.equal(calls, 4);
  } finally { worker.stop(); }
});

test("download validation refusal suppresses retries until that reference is removed", async () => {
  for (const status of [413, 415, 422]) {
    const calls: string[] = [];
    const original = pictureHash, replacement = "f".repeat(64);
    let settled = () => {};
    const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", async url => {
      calls.push(String(url).split("/").at(-1) ?? "");
      return new Response(null, { status });
    });
    const worker = startSharedPictures(http, localStore(), () => settled());
    async function reject(sha: string) {
      const done = new Promise<void>(resolve => { settled = resolve; });
      worker.track([sha]);
      await done;
      assert.ok(worker.rejected([sha]));
    }
    try {
      await reject(original);
      await worker.prepareExport([original]);
      assert.deepEqual(calls, [original]);
      await reject(replacement);
      assert.equal(worker.rejected([original]), false);
      await reject(original);
      assert.deepEqual(calls, [original, replacement, original]);
    } finally { worker.stop(); }
  }
});

function localStore() {
  const store = createBlobStore({
    preferred: null, fallback: createMemoryBlobBackend, objectUrl: () => "",
    revokeObjectUrl() {}, later: queueMicrotask, warn() {}
  });
  store.setBackend({ ...createMemoryBlobBackend(), persistent: true });
  return store;
}

test("a guest tracks and requires a packaging thumbnail, and its saved copy inlines the picture", { timeout: 5000 }, async t => {
  const cover = Uint8Array.from([...png, 0]);
  const coverRef = imageRecordOf(cover);
  assert.ok(coverRef);
  const document = migrateRows({
    schema: 2, title: "T", docId: "d", rev: 0, rows: [{ id: "R1", audioText: "Hello", visualText: "" }],
    comments: [], people: [], productionTags: [], brollShots: [],
    packaging: { thumbnails: [{ id: "T1", imageRef: coverRef, name: "Cover", note: "", layers: {} }], titles: [], pairs: [] }
  });
  const owner = convertedScript(document, 1), guest = joinedScript(owner, 2);
  t.after(() => { owner.doc.destroy(); guest.doc.destroy(); });
  const references = guest.reader.pictureReferences();
  assert.deepEqual(references.required, [coverRef.sha256]);
  assert.deepEqual(references.tracked, [coverRef.sha256]);

  setBackend({ ...createMemoryBlobBackend(), persistent: true });
  const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", async () => new Response(cover.slice(), { status: 200 }));
  const worker = startSharedPictures(http, blobStore, () => {});
  t.after(worker.stop);
  worker.track(references.tracked);
  for (let i = 0; i < 250 && !worker.ready(references.required); i++) await delay(10, undefined, { signal: t.signal });
  assert.ok(worker.ready(references.required));
  const captured = buildExportDocument(enterSharedDocument(guest.reader.document()), "2026-01-01T00:00:00Z", {
    production: [], commentNumbers: {}, broll: []
  });
  assert.deepEqual(fileImagesMissing(captured), []);
  const cold = buildSplitpageFile(captured);
  blobStore.retainDataUrls(references.required);
  t.after(() => blobStore.retainDataUrls([]));
  assert.equal(buildSplitpageFile(captured), cold);
  assert.equal(buildSplitpageFile(captured), cold);
  const dataUrl = "data:image/png;base64," + Buffer.from(cover).toString("base64");
  assert.equal(blobStore.cachedDataUrlChars(), dataUrl.length);
  const saved = JSON.parse(cold) as { packaging: { thumbnails: Record<string, unknown>[] } };
  const thumbnail = saved.packaging.thumbnails[0];
  assert.ok(thumbnail);
  assert.equal(thumbnail.visualImage, dataUrl);
  assert.equal(thumbnail.imageRef, undefined);

  const plain = buildExportDocument(enterSharedDocument({ ...guest.reader.document(), packaging: undefined }),
    "2026-01-01T00:00:00Z", { production: [], commentNumbers: {}, broll: [] });
  const withoutPictures = buildSplitpageFile(plain);
  blobStore.retainDataUrls([]);
  assert.equal(buildSplitpageFile(plain), withoutPictures);
});

test("a thumbnail added in the shared session is required by a guest, inlined in its saved copy, and tracked after removal", { timeout: 5000 }, async t => {
  const cover = Uint8Array.from([...png, 1]);
  const coverRef = imageRecordOf(cover);
  assert.ok(coverRef);
  const document = migrateRows({ schema: 2, title: "T", docId: "d", rev: 0, rows: [{ id: "R1", audioText: "Hello", visualText: "" }] });
  const owner = convertedScript(document, 1), guest = joinedScript(owner, 2);
  t.after(() => { owner.doc.destroy(); guest.doc.destroy(); });
  const added = changeNativePackaging(owner, { kind: "addThumbnail", imageRef: coverRef, name: "Cover" });
  assert.ok("created" in added);
  Y.applyUpdate(guest.doc, Y.encodeStateAsUpdate(owner.doc), "peer");
  const references = guest.reader.pictureReferences();
  assert.deepEqual(references.required, [coverRef.sha256]);

  setBackend({ ...createMemoryBlobBackend(), persistent: true });
  const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", async () => new Response(cover.slice(), { status: 200 }));
  const worker = startSharedPictures(http, blobStore, () => {});
  t.after(worker.stop);
  worker.track(references.tracked);
  for (let i = 0; i < 250 && !worker.ready(references.required); i++) await delay(10, undefined, { signal: t.signal });
  assert.ok(worker.ready(references.required));
  const captured = buildExportDocument(enterSharedDocument(guest.reader.document()), "2026-01-01T00:00:00Z", {
    production: [], commentNumbers: {}, broll: []
  });
  assert.deepEqual(fileImagesMissing(captured), []);
  const saved = JSON.parse(buildSplitpageFile(captured)) as { packaging: { thumbnails: Record<string, unknown>[] } };
  assert.equal(saved.packaging.thumbnails[0]?.id, added.created);
  assert.match(String(saved.packaging.thumbnails[0]?.visualImage), /^data:image\/png;base64,/);

  assert.equal(changeNativePackaging(owner, { kind: "removeThumbnail", id: added.created }).kind, "written");
  assert.deepEqual(owner.reader.pictureReferences(), { required: [], tracked: [coverRef.sha256] });
});

test("after a relay restart a writer uploads only missing or damaged pictures", { timeout: 15_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const first = kit.launch();
  let port = await first.port();
  const store = localStore();
  const images = [png, sized(1), sized(2)];
  const refs = images.map(bytes => {
    store.intern(bytes);
    const record = imageRecordOf(bytes);
    assert.ok(record);
    return record.sha256;
  });
  assert.deepEqual(await store.persist(refs), []);
  const requests: string[] = [];
  const http = sharedPictureHttp("http://127.0.0.1", NAME, kit.invitation().token, async (input, init) => {
    const url = new URL(String(input));
    url.port = String(port);
    const response = await fetch(url, init);
    requests.push([init?.method, refs.indexOf(url.pathname.split("/").at(-1) ?? ""), response.status].join(" "));
    return response;
  });
  let done = eventResult<undefined>();
  const start = (alreadyInScript?: readonly string[]) => {
    const tracker = startSharedPictures(http, store, () => {
      if (tracker.confirmedOnRelay(refs)) done.resolve(undefined);
    }, undefined, undefined, false, undefined, alreadyInScript);
    t.after(tracker.stop);
    return tracker;
  };
  let worker = start();
  worker.track(refs);
  await done.promise;
  assert.deepEqual(requests, ["PUT 0 201", "PUT 1 201", "PUT 2 201"]);
  assert.equal((await first.stop("clean")).code, 0);
  const paths = refs.map(sha => join(kit.directory, "pictures", sha));
  const [, missing, damaged] = paths;
  assert.ok(missing && damaged);
  await rm(missing);
  await writeFile(damaged, Uint8Array.from([...png, 0, 1]));
  port = await kit.launch().port();
  requests.length = 0;
  done = eventResult<undefined>();
  worker.stop();
  worker = start(refs);
  worker.track(refs);
  assert.equal(worker.confirmedOnRelay(refs), false);
  await done.promise;
  assert.deepEqual(requests, ["HEAD 0 200", "HEAD 1 404", "PUT 1 204", "HEAD 2 409", "PUT 2 204"]);
  for (const [i, path] of paths.entries()) assert.deepEqual(new Uint8Array(await readFile(path)), images[i]);
});

test("unverified HEAD responses fall back to upload and an access denial stops transfers", { timeout: 5000 }, async t => {
  const store = localStore();
  store.intern(png);
  assert.deepEqual(await store.persist([pictureHash]), []);
  const methods: string[] = [];
  let head: Response | undefined;
  const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", async (_url, init) => {
    methods.push(String(init?.method));
    if (init?.method === "PUT") return new Response(null, { status: 204 });
    if (!head) throw new TypeError("Legacy relay denied the HEAD preflight");
    return head;
  });
  let done = eventResult<undefined>();
  const start = (alreadyInScript?: readonly string[]) => {
    const tracker = startSharedPictures(http, store, () => {}, undefined, undefined, false, undefined, alreadyInScript);
    t.after(tracker.stop);
    tracker.subscribeCounts(counts => { if (!counts.uploading) done.resolve(undefined); });
    tracker.track([pictureHash]);
    return tracker;
  };
  let worker = start();
  await done.promise;
  for (head of [undefined, new Response(null, { status: 405 }), new Response(null, { status: 204 }),
    new Response(null, { headers: { "X-Splitpage-Verified-Sha256": "0".repeat(64) } }),
    new Response(null, { status: 422, headers: { "X-Splitpage-Verified-Sha256": pictureHash } }),
    new Response(null, { status: 403 })]) {
    methods.length = 0;
    done = eventResult<undefined>();
    worker.stop();
    worker = start([pictureHash]);
    await done.promise;
    const refused = head?.status === 403;
    assert.deepEqual(methods, refused ? ["HEAD"] : ["HEAD", "PUT"]);
    assert.equal(worker.refused(), refused);
    assert.equal(worker.confirmedOnRelay([pictureHash]), !refused);
  }
});

test("a picture the script already had is asked about first, and one added later is sent at once", { timeout: 5000 }, async () => {
  const added = sized(1);
  const addedHash = imageRecordOf(added)?.sha256;
  assert.ok(addedHash);
  const store = localStore();
  store.intern(png);
  store.intern(added);
  assert.deepEqual(await store.persist([pictureHash, addedHash]), []);
  for (const [answer, expected] of [
    [verifiedHead, ["HEAD"]],
    [() => new Response(null, { status: 404 }), ["HEAD", "PUT"]],
    [() => new Response(null, { status: 409 }), ["HEAD", "PUT"]],
    [() => new Response(null, { status: 405 }), ["HEAD", "PUT"]],
    [() => Promise.reject(new TypeError("Legacy relay denied the HEAD preflight")), ["HEAD", "PUT"]]
  ] as const) {
    const methods: string[] = [];
    const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", async (_url, init) => {
      methods.push(String(init?.method));
      return init?.method === "HEAD" ? answer() : new Response(null, { status: 204 });
    });
    let done = eventResult<undefined>();
    let waiting = [pictureHash];
    const worker = startSharedPictures(http, store, () => {
      if (worker.confirmedOnRelay(waiting)) done.resolve(undefined);
    }, undefined, undefined, false, undefined, [pictureHash]);
    try {
      worker.track([pictureHash]);
      assert.equal(worker.confirmedOnRelay([pictureHash]), false);
      await done.promise;
      assert.deepEqual(methods.splice(0), expected);
      done = eventResult<undefined>();
      waiting = [pictureHash, addedHash];
      worker.track(waiting);
      await done.promise;
      assert.deepEqual(methods, ["PUT"]);
    } finally { worker.stop(); }
  }
});

test("a verification reply from the previous connection cannot confirm the next one", { timeout: 5000 }, async t => {
  const store = localStore();
  store.intern(png);
  assert.deepEqual(await store.persist([pictureHash]), []);
  const uploaded = eventResult<undefined>(), verifying = eventResult<undefined>(), late = eventResult<Response>();
  const refused = eventResult<undefined>();
  let checks = 0, puts = 0;
  const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", async (_url, init) => {
    if (init?.method === "PUT") return new Response(null, { status: ++puts === 1 ? 201 : 413 });
    if (++checks > 1) return new Response(null, { status: 404 });
    verifying.resolve(undefined);
    return late.promise;
  });
  const start = (alreadyInScript?: readonly string[]) => {
    const tracker = startSharedPictures(http, store, () => {}, undefined, undefined, false, undefined, alreadyInScript);
    t.after(tracker.stop);
    tracker.subscribeCounts(counts => {
      if (counts.refused) refused.resolve(undefined);
      else if (!counts.uploading) uploaded.resolve(undefined);
    });
    tracker.track([pictureHash]);
    return tracker;
  };
  let worker = start();
  await uploaded.promise;
  worker.stop();
  worker = start([pictureHash]);
  await verifying.promise;
  worker.stop();
  worker = start([pictureHash]);
  late.resolve(new Response(null, { headers: { "X-Splitpage-Verified-Sha256": pictureHash } }));
  await refused.promise;
  assert.equal(checks, 2);
  assert.equal(puts, 2);
  assert.equal(worker.confirmedOnRelay([pictureHash]), false);
  assert.equal(worker.counts().refused, "full");
});

const verifiedHead = () => new Response(null, { headers: { "X-Splitpage-Verified-Sha256": pictureHash } });

async function reconnectMidUpload(t: TestContext, head: () => Response | Promise<Response>) {
  const store = localStore();
  store.intern(png);
  assert.deepEqual(await store.persist([pictureHash]), []);
  const methods: string[] = [];
  const started = eventResult<undefined>(), held = eventResult<Response>(), settled = eventResult<undefined>();
  const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", async (_url, init) => {
    methods.push(String(init?.method));
    if (init?.method === "HEAD") return head();
    if (methods.length > 1) return new Response(null, { status: 204 });
    started.resolve(undefined);
    return held.promise;
  });
  const before = startSharedPictures(http, store, () => {});
  t.after(before.stop);
  before.track([pictureHash]);
  await started.promise;
  const finishUpload = (status = 201) => held.resolve(new Response(null, { status }));
  let unsubscribe = () => {};
  const run = { worker: before, methods, settled: settled.promise, finishUpload, reconnect() {
    unsubscribe();
    run.worker.stop();
    run.worker = startSharedPictures(http, store, () => {}, undefined, undefined, false, undefined, [pictureHash]);
    t.after(run.worker.stop);
    unsubscribe = run.worker.subscribeCounts(counts => { if (!counts.uploading) settled.resolve(undefined); });
    run.worker.track([pictureHash]);
  } };
  run.reconnect();
  return run;
}

test("an upload whose answer is lost across a reconnect is asked about before it is sent again", { timeout: 5000 }, async t => {
  const run = await reconnectMidUpload(t, verifiedHead);
  run.finishUpload(503);
  await run.settled;
  assert.deepEqual(run.methods, ["PUT", "HEAD"]);
  assert.equal(run.worker.confirmedOnRelay([pictureHash]), true);
});

test("a picture downloaded before a reconnect is checked on the relay, not sent back", { timeout: 5000 }, async t => {
  const methods: string[] = [];
  let done = eventResult<undefined>();
  const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", async (_url, init) => {
    methods.push(init?.method ?? "GET");
    return init?.method === "HEAD" ? verifiedHead() : new Response(png.slice(), { status: 200 });
  });
  const store = localStore();
  const start = (alreadyInScript?: readonly string[]) => {
    const tracker = startSharedPictures(http, store, () => {
      if (tracker.confirmedOnRelay([pictureHash])) done.resolve(undefined);
    }, undefined, undefined, false, undefined, alreadyInScript);
    t.after(tracker.stop);
    tracker.track([pictureHash]);
    return tracker;
  };
  const before = start();
  await done.promise;
  before.stop();
  done = eventResult<undefined>();
  start([pictureHash]);
  await done.promise;
  assert.deepEqual(methods, ["GET", "HEAD"]);
});

for (const [relay, head, expected] of [
  ["that has the picture is asked, not sent it again", verifiedHead, ["PUT", "HEAD"]],
  ["that lost the picture is sent it again", () => new Response(null, { status: 404 }), ["PUT", "HEAD", "PUT"]],
  ["from 0.9.2 without the check is sent it again", () => new Response(null, { status: 405 }), ["PUT", "HEAD", "PUT"]],
  ["whose check fails is sent it again", () => Promise.reject(new TypeError("offline")), ["PUT", "HEAD", "PUT"]]
] as const) {
  test("after a reconnect during an upload, a relay " + relay, { timeout: 5000 }, async t => {
    const confirmedWhenAsked: boolean[] = [];
    const run = await reconnectMidUpload(t, () => {
      confirmedWhenAsked.push(run.worker.confirmedOnRelay([pictureHash]));
      return head();
    });
    run.finishUpload();
    await run.settled;
    assert.deepEqual(run.methods, expected);
    assert.deepEqual(confirmedWhenAsked, [false]);
    assert.equal(run.worker.confirmedOnRelay([pictureHash]), true);
  });
}

test("a second reconnect during the check of an interrupted upload asks the relay again", { timeout: 5000 }, async t => {
  const asked = eventResult<undefined>(), late = eventResult<Response>();
  let checks = 0;
  const run = await reconnectMidUpload(t, () => {
    if (++checks > 1) return new Response(null, { status: 404 });
    asked.resolve(undefined);
    return late.promise;
  });
  run.finishUpload();
  await asked.promise;
  run.reconnect();
  late.resolve(verifiedHead());
  await run.settled;
  assert.deepEqual(run.methods, ["PUT", "HEAD", "HEAD", "PUT"]);
  assert.equal(run.worker.confirmedOnRelay([pictureHash]), true);
});

for (const moment of ["upload", "check"] as const) {
  for (const leaving of ["removed from the script", "left with its script"] as const) {
    test("a picture " + leaving + " during the " + moment + " after a reconnect is not counted as stored", { timeout: 5000 }, async t => {
      const asked = eventResult<undefined>(), late = eventResult<Response>();
      const run = await reconnectMidUpload(t, () => {
        asked.resolve(undefined);
        return late.promise;
      });
      if (moment === "check") {
        run.finishUpload();
        await asked.promise;
      }
      if (leaving === "left with its script") run.worker.stop();
      else run.worker.track([]);
      run.finishUpload();
      late.resolve(verifiedHead());
      await delay(20, undefined, { signal: t.signal });
      const sent = moment === "check" ? ["PUT", "HEAD"] : ["PUT"];
      assert.deepEqual(run.methods, sent);
      assert.equal(run.worker.confirmedOnRelay([pictureHash]), false);
      if (leaving === "left with its script") return;
      run.worker.track([pictureHash]);
      await delay(20, undefined, { signal: t.signal });
      assert.deepEqual(run.methods, [...sent, "PUT"]);
    });
  }
}

test("only positive relay picture evidence survives the transfer, and reconnect clears it", { timeout: 5000 }, async t => {
  const store = localStore();
  store.intern(png);
  assert.deepEqual(await store.persist([pictureHash]), []);
  let status = 413;
  let settled = () => {};
  const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", async () => new Response(null, { status }));
  const start = (alreadyInScript?: readonly string[]) => {
    const tracker = startSharedPictures(http, store, () => {}, undefined, undefined, false, undefined, alreadyInScript);
    t.after(tracker.stop);
    tracker.subscribeCounts(counts => {
      if (counts.uploading === 0) settled();
    });
    tracker.track([pictureHash]);
    return tracker;
  };
  const rejected = new Promise<void>(resolve => { settled = resolve; });
  let worker = start();
  await rejected;
  assert.equal(worker.confirmedOnRelay([pictureHash]), false);

  status = 204;
  worker.stop();
  const uploaded = new Promise<void>(resolve => { settled = resolve; });
  worker = start([pictureHash]);
  await uploaded;
  assert.equal(worker.confirmedOnRelay([pictureHash]), true);

  status = 413;
  worker.stop();
  const rejectedAgain = new Promise<void>(resolve => { settled = resolve; });
  worker = start([pictureHash]);
  assert.equal(worker.confirmedOnRelay([pictureHash]), false);
  await rejectedAgain;
  assert.equal(worker.confirmedOnRelay([pictureHash]), false);
});

test("a refused upload is reported while the script uses the picture, until an upload succeeds", { timeout: 5000 }, async t => {
  const store = localStore();
  store.intern(png);
  assert.deepEqual(await store.persist([pictureHash]), []);
  let status = 413;
  const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", async () => new Response(null, { status }));
  const told: string[] = [];
  const start = (alreadyInScript?: readonly string[]) => {
    const tracker = startSharedPictures(http, store, () => {}, undefined, undefined, false,
      (sha, reason) => told.push(sha + " " + reason), alreadyInScript);
    t.after(tracker.stop);
    return tracker;
  };
  let worker = start();
  async function reaches(refused: string | undefined) {
    while (worker.counts().uploading || worker.counts().refused !== refused) await delay(5, undefined, { signal: t.signal });
  }
  worker.track([pictureHash]);
  await reaches("full");
  assert.ok(told.includes(pictureHash + " full"));
  assert.equal(sharedSaveStatus({
    ...IDLE_COLLABORATION_SNAPSHOT,
    active: true,
    relay: { connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false },
    pictures: worker.counts()
  }).title, "Written on this device. This script’s shared pictures are full. A picture is only on this device, so co-writers can’t see it.");

  worker.track([pictureHash], []);
  assert.equal(worker.counts().refused, undefined);
  worker.track([pictureHash]);
  assert.equal(worker.counts().refused, "full");

  status = 415;
  worker.stop();
  worker = start([pictureHash]);
  worker.track([pictureHash]);
  await reaches("rejected");
  status = 204;
  worker.stop();
  worker = start([pictureHash]);
  worker.track([pictureHash]);
  await reaches(undefined);
  assert.equal(worker.confirmedOnRelay([pictureHash]), true);
});

function sized(size: number): Uint8Array {
  const bytes = new Uint8Array(png.length + size);
  bytes.set(png);
  return bytes;
}

async function elapse(t: TestContext, ms: number) {
  for (let at = 0; at <= ms; at += 100) {
    t.mock.timers.tick(at ? 100 : 0);
    for (let turn = 0; turn < 4; turn++) await nextTurn();
  }
}

async function fullScript(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const store = localStore(), used = "e".repeat(64), other = "d".repeat(64), names = new Map<string, string>();
  const add = (name: string, size: number) => {
    const bytes = sized(size), sha = imageRecordOf(bytes)?.sha256;
    assert.ok(sha);
    store.intern(bytes);
    names.set(sha, name);
    return sha;
  };
  const refs = [add("large", 1000), add("small", 1)], late = add("late", 10);
  await store.persist([...refs, late]);
  const relay = { reply: (): Response | Promise<Response> => new Response(PICTURES_IN_USE_FULL, { status: 413 }), calls: [] as string[] };
  const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", async (url, init) => {
    if (init?.method !== "PUT") return new Response(null, { status: 404 });
    relay.calls.push(names.get(String(url).split("/").at(-1) ?? "") ?? "");
    return relay.reply();
  });
  const start = (alreadyInScript?: readonly string[]) => {
    const tracker = startSharedPictures(http, store, () => {}, undefined, undefined, false, undefined, alreadyInScript);
    t.after(tracker.stop);
    tracker.track([...refs, used, other]);
    return tracker;
  };
  const worker = start();
  const pass = (ms: number) => elapse(t, ms);
  const uploads = () => relay.calls.splice(0);
  await pass(1000);
  assert.deepEqual(uploads(), ["large", "small"]);
  await pass(120_000);
  assert.deepEqual(uploads(), []);
  const reconnected = () => {
    worker.stop();
    return start(refs);
  };
  return { worker, reconnected, relay, refs, late, used, other, pass, uploads };
}

test("pictures refused by a full script are shared once pictures are removed, the smallest first", async t => {
  const { worker, relay, refs, other, pass, uploads } = await fullScript(t);
  assert.equal(worker.counts().refused, "in-use-full");
  assert.match(refusedPictureMessage("in-use-full"), /Remove other pictures to make room/);
  relay.reply = () => new Response(null, { status: 201 });
  worker.track([...refs, other]);
  await pass(1000);
  assert.deepEqual(uploads(), ["small", "large"]);
  assert.equal(worker.confirmedOnRelay(refs), true);
  assert.equal(worker.counts().refused, undefined);
});

test("a script that stays full after a removal is asked three times and then left alone", async t => {
  const { worker, refs, other, pass, uploads } = await fullScript(t);
  worker.track([...refs, other]);
  await pass(120_000);
  assert.deepEqual(uploads(), ["small", "small", "small"]);
  worker.track(refs.slice(1).concat(other));
  await pass(120_000);
  assert.deepEqual(uploads(), []);
  assert.equal(worker.counts().refused, "in-use-full");
});

test("a removal whose first try never arrives is followed by another when the relay has not heard of it yet", async t => {
  const { worker, relay, refs, other, pass, uploads } = await fullScript(t);
  const refuse = relay.reply;
  relay.reply = () => { throw new TypeError("offline"); };
  worker.track([...refs, other]);
  await pass(1000);
  uploads();
  relay.reply = refuse;
  await pass(1000);
  assert.deepEqual(uploads(), ["small"]);
  relay.reply = () => new Response(null, { status: 201 });
  await pass(6000);
  assert.deepEqual(uploads().toSorted(), ["large", "small"]);
  assert.equal(worker.confirmedOnRelay(refs), true);
});

test("a picture refused before this copy's own changes reached the relay is sent again once they have", async t => {
  const { reconnected, relay, refs, pass, uploads } = await fullScript(t);
  const worker = reconnected();
  await pass(120_000);
  assert.deepEqual(uploads(), ["large", "small"]);
  relay.reply = () => new Response(null, { status: 201 });
  worker.changesArrived();
  await pass(1000);
  assert.deepEqual(uploads(), ["small", "large"]);
  assert.equal(worker.confirmedOnRelay(refs), true);
  assert.equal(worker.counts().refused, undefined);
});

test("a script that stays full once this copy's changes have arrived is asked one more time", async t => {
  const { reconnected, pass, uploads } = await fullScript(t);
  const worker = reconnected();
  await pass(1000);
  uploads();
  worker.changesArrived();
  await pass(120_000);
  assert.deepEqual(uploads(), ["small"]);
  worker.changesArrived();
  await pass(120_000);
  assert.deepEqual(uploads(), []);
  assert.equal(worker.counts().refused, "in-use-full");
});

test("an upload under way when this copy's changes arrive is sent again after its refusal", async t => {
  const { reconnected, relay, refs, pass, uploads } = await fullScript(t);
  const refuse = relay.reply, held = eventResult<Response>();
  relay.reply = () => held.promise;
  const worker = reconnected();
  await pass(1000);
  assert.deepEqual(uploads(), ["large"]);
  worker.changesArrived();
  relay.reply = () => new Response(null, { status: 201 });
  held.resolve(refuse() as Response);
  await pass(1000);
  assert.deepEqual(uploads().toSorted(), ["large", "small"]);
  assert.equal(worker.confirmedOnRelay(refs), true);
});

test("a refusal before and one after this copy's changes arrive share one more try", async t => {
  const { reconnected, relay, pass, uploads } = await fullScript(t);
  const refuse = relay.reply, held = eventResult<Response>();
  let puts = 0;
  relay.reply = () => ++puts === 2 ? held.promise : refuse();
  const worker = reconnected();
  await pass(1000);
  assert.deepEqual(uploads(), ["large", "small"]);
  worker.changesArrived();
  await pass(1000);
  assert.deepEqual(uploads(), []);
  held.resolve(refuse() as Response);
  await pass(120_000);
  assert.deepEqual(uploads(), ["small"]);
  assert.equal(worker.counts().refused, "in-use-full");
});

test("a large picture refused early is sent again when the upload under way fits", async t => {
  const { reconnected, relay, refs, pass, uploads } = await fullScript(t);
  const refuse = relay.reply, held = eventResult<Response>();
  let puts = 0;
  relay.reply = () => ++puts === 1 ? refuse() : puts === 2 ? held.promise : new Response(null, { status: 201 });
  const worker = reconnected();
  await pass(1000);
  worker.changesArrived();
  held.resolve(new Response(null, { status: 201 }));
  await pass(1000);
  assert.deepEqual(uploads(), ["large", "small", "large"]);
  assert.equal(worker.confirmedOnRelay(refs), true);
});

test("a picture refused early gets the extra try when the upload under way fails for a moment, not one that starts later", async t => {
  const { reconnected, relay, refs, late, used, other, pass, uploads } = await fullScript(t);
  const refuse = relay.reply, held = eventResult<Response>();
  let puts = 0;
  relay.reply = () => ++puts === 2 ? held.promise : relay.calls.at(-1) === "small" ? new Response(null, { status: 201 }) : refuse();
  const worker = reconnected();
  await pass(1000);
  assert.deepEqual(uploads(), ["large", "small"]);
  worker.changesArrived();
  worker.track([...refs, used, other, late]);
  held.resolve(new Response(null, { status: 503 }));
  await pass(400);
  assert.deepEqual(uploads().toSorted(), ["large", "late"]);
  await pass(1000);
  assert.deepEqual(uploads(), ["small"]);
});

test("a picture refused early gets the extra try when the upload under way is cancelled, not one that starts later", async t => {
  const { reconnected, relay, refs, late, used, other, pass, uploads } = await fullScript(t);
  const refuse = relay.reply, held = Promise.withResolvers<Response>();
  let puts = 0;
  relay.reply = () => ++puts === 2 ? held.promise : refuse();
  const worker = reconnected();
  await pass(1000);
  assert.deepEqual(uploads(), ["large", "small"]);
  worker.changesArrived();
  worker.track([refs[0] ?? "", used, other, late]);
  held.reject(new DOMException("Cancelled", "AbortError"));
  await pass(400);
  assert.deepEqual(uploads().toSorted(), ["large", "late"]);
});

test("a picture refused after this copy's changes arrived is not asked about again", async t => {
  const { reconnected, pass, uploads } = await fullScript(t);
  const worker = reconnected();
  worker.changesArrived();
  await pass(120_000);
  assert.deepEqual(uploads(), ["large", "small"]);
});

test("a relay that does not say removing pictures helps is not asked again after a removal", async t => {
  const { reconnected, relay, refs, other, pass, uploads } = await fullScript(t);
  relay.reply = () => new Response(null, { status: 413 });
  const worker = reconnected();
  await pass(1000);
  assert.equal(uploads().length, 2);
  assert.equal(worker.counts().refused, "full");
  assert.doesNotMatch(refusedPictureMessage("full"), /Remove/);
  worker.changesArrived();
  worker.track([...refs, other]);
  await pass(120_000);
  assert.deepEqual(uploads(), []);
});

test("a picture the relay already holds lets the next try for room be scheduled while one is running", { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const store = localStore(), names = new Map<string, string>();
  const refs = ([["small", sized(1)], ["large", sized(1000)], ["held", png]] as const).map(([name, bytes]) => {
    const sha = imageRecordOf(bytes)?.sha256;
    assert.ok(sha);
    store.intern(bytes);
    names.set(sha, name);
    return sha;
  });
  assert.deepEqual(await store.persist(refs), []);
  const calls: string[] = [];
  const check = eventResult<Response>(), retried = eventResult<Response>();
  const full = () => new Response(PICTURES_IN_USE_FULL, { status: 413 });
  let puts = 0;
  const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", async (url, init) => {
    calls.push(init?.method + " " + names.get(String(url).split("/").at(-1) ?? ""));
    if (init?.method === "HEAD") return check.promise;
    return ++puts === 3 ? retried.promise : full();
  });
  const worker = startSharedPictures(http, store, () => {}, undefined, undefined, false, undefined, [pictureHash]);
  t.after(worker.stop);
  worker.track(refs);
  await elapse(t, 500);
  assert.deepEqual(calls.splice(0), ["PUT small", "PUT large", "HEAD held"]);
  worker.track(refs, [...refs, "e".repeat(64)]);
  worker.track(refs);
  await elapse(t, 600);
  assert.deepEqual(calls, []);
  check.resolve(verifiedHead());
  await elapse(t, 6000);
  assert.deepEqual(calls.splice(0), ["PUT small"]);
  retried.resolve(full());
  await elapse(t, 1000);
  assert.deepEqual(calls, ["PUT large"]);
});

for (const status of [201, 413]) {
  test("an upload answered " + status + " after its picture was removed is sent again when it returns", { timeout: 5000 }, async t => {
    const store = localStore();
    store.intern(png);
    assert.deepEqual(await store.persist([pictureHash]), []);
    const started = eventResult<undefined>(), held = eventResult<Response>();
    let puts = 0;
    const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", async () => {
      if (++puts > 1) return new Response(null, { status: 201 });
      started.resolve(undefined);
      return held.promise;
    });
    const worker = startSharedPictures(http, store, () => {});
    t.after(worker.stop);
    worker.track([pictureHash]);
    await started.promise;
    worker.track([]);
    held.resolve(new Response(null, { status }));
    await delay(20, undefined, { signal: t.signal });
    worker.track([pictureHash]);
    await delay(20, undefined, { signal: t.signal });
    assert.equal(puts, 2);
    assert.equal(worker.counts().refused, undefined);
    assert.equal(worker.confirmedOnRelay([pictureHash]), true);
  });
}

test("a picture over the size limit is refused without a request", async () => {
  const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", () => assert.fail("Unexpected request"));
  assert.equal(await http.upload(pictureHash, new Uint8Array(16 * 1024 * 1024 + 1), "image/png", new AbortController().signal), "too-large");
});

for (const upload of [true, false]) {
  test(upload ? "two copies discover a late upload and refetch damaged bytes" : "a copy exports with a warning when the uploader never returns",
    { timeout: 15_000 }, async t => {
      const kit = serverHarness(t);
      kit.seed();
      const run = kit.launch();
      const port = await run.port();
      const first = kit.copy(port), second = kit.copy(port);
      await kit.until(() => first.relay.status().firstSyncDone && second.relay.status().firstSyncDone || undefined);
      const origin = "http://127.0.0.1:" + port;
      const token = kit.invitation().token;
      let get = 0, damaged = 0;
      const statuses: number[] = [];
      const readerHttp = sharedPictureHttp(origin, NAME, token, async (url, init) => {
        assert.equal(new Headers(init?.headers).get("authorization") === "Bearer " + token, true);
        get++;
        const response = await fetch(url, init);
        statuses.push(response.status);
        if (response.status !== 200 || damaged) return response;
        damaged++;
        await response.body?.cancel();
        const bytes = png.slice();
        bytes[30] = (bytes[30] ?? 0) ^ 1;
        return new Response(bytes, { status: 200 });
      });
      const writerStore = localStore(), readerStore = localStore();
      const putStatuses: number[] = [];
      const writerHttp = sharedPictureHttp(origin, NAME, token, async (url, init) => {
        const response = await fetch(url, init);
        putStatuses.push(response.status);
        return response;
      });
      const writer = startSharedPictures(writerHttp, writerStore, () => {});
      const reader = startSharedPictures(readerHttp, readerStore, () => {});
      t.after(() => { writer.stop(); reader.stop(); });
      const row = first.session.document().rows[0];
      assert.ok(row);
      writerStore.intern(png);
      assert.deepEqual(await writerStore.persist([picture.sha256]), []);
      assert.equal(first.session.commands.setField({ kind: "gallery", id: row.id }, { imageRef: picture }).kind, "written");
      await kit.until(() => refsIn(second.session.document()).includes(picture.sha256) || undefined);
      reader.track(refsIn(second.session.document()));
      while (!statuses.length) await delay(10, undefined, { signal: t.signal });
      assert.equal(statuses[0], 404);
      assert.equal(readerStore.bytesFor(picture.sha256), null);
      if (upload) {
        writer.track(refsIn(first.session.document()));
        for (let i = 0; i < 250 && !reader.ready([picture.sha256]); i++) await delay(10, undefined, { signal: t.signal });
        assert.ok(reader.ready([picture.sha256]), JSON.stringify({ putStatuses, statuses, damaged }));
        assert.equal(damaged, 1);
        assert.ok(get >= 3);
        assert.deepEqual(readerStore.bytesFor(picture.sha256), png);
      } else {
        first.close();
        writer.stop();
        const captured = buildExportDocument(enterSharedDocument(second.session.document()), "2026-01-01T00:00:00Z", {
          production: [], commentNumbers: {}, broll: []
        });
        await reader.prepareExport(refsIn(captured.document));
        assert.deepEqual(fileImagesMissing(captured), [picture.sha256]);
        assert.deepEqual(refsIn(second.session.document()), [picture.sha256]);
        run.send("revoke:" + kit.invitation().id);
        await kit.until(() => second.events.some(event => event.kind === "authentication-failed") || undefined);
        reader.stop();
        const returned = startSharedPictures(readerHttp, readerStore, () => {});
        t.after(returned.stop);
        returned.track(refsIn(second.session.document()));
        while (!returned.refused()) await delay(10, undefined, { signal: t.signal });
        assert.equal(statuses.at(-1), 403);
        const refusedCount = get;
        await returned.prepareExport([picture.sha256]);
        assert.equal(get, refusedCount);
      }
    });
}

test("picture session exposes downloading counts with change notifications", { timeout: 10_000 }, async t => {
  const downloadStarted = eventResult<undefined>(), downloadFinish = eventResult<Response>();
  const downloadStore = localStore();
  const downloadHttp = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", (_url, init) => {
    assert.equal(init?.method ?? "GET", "GET");
    downloadStarted.resolve(undefined);
    return downloadFinish.promise;
  });
  const downloader = startSharedPictures(downloadHttp, downloadStore, () => {});
  const downloadSnapshots: { checking: number; uploading: number; downloading: number }[] = [];
  const stopDownloadCounts = downloader.subscribeCounts(counts => downloadSnapshots.push({ ...counts }));
  try {
    downloader.track([pictureHash]);
    await downloadStarted.promise;
    assert.deepEqual(downloader.counts(), { checking: 0, uploading: 0, downloading: 1 });
    downloadFinish.resolve(new Response(png, { status: 200 }));
    while (downloader.counts().downloading > 0 || downloader.counts().checking > 0) await delay(5, undefined, { signal: t.signal });
    assert.deepEqual(downloader.counts(), { checking: 0, uploading: 0, downloading: 0 });
    assert.equal(downloadSnapshots.some(s => s.downloading === 1), true);
    assert.deepEqual(downloadSnapshots.at(-1), { checking: 0, uploading: 0, downloading: 0 });
  } finally {
    stopDownloadCounts();
    downloader.stop();
  }
});

test("queued remote pictures are counted as downloading instead of checking so status stays syncing or offline", async t => {
  const remoteA = pictureHash, remoteB = "a".repeat(64), remoteC = "b".repeat(64);
  const firstStarted = eventResult<undefined>(), releaseFirst = eventResult<Response>();
  const store = localStore();
  const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", url => {
    if (String(url).endsWith(remoteA)) {
      firstStarted.resolve(undefined);
      return releaseFirst.promise;
    }
    return new Promise<Response>(() => {});
  });
  const worker = startSharedPictures(http, store, () => {});
  try {
    worker.track([remoteA, remoteB, remoteC]);
    assert.deepEqual(worker.counts(), { checking: 0, uploading: 0, downloading: 3 });
    await firstStarted.promise;
    assert.equal(worker.counts().checking, 0);
    assert.ok(worker.counts().downloading >= 2);
    const online = sharedSaveStatus({
      ...IDLE_COLLABORATION_SNAPSHOT,
      active: true,
      relay: { connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false },
      pictures: worker.counts()
    });
    assert.equal(online.label, "Saved on this device · syncing");
    const offline = sharedSaveStatus({
      ...IDLE_COLLABORATION_SNAPSHOT,
      active: true,
      relay: { connected: false, firstSyncDone: false, pendingChangeCount: 0, serverSaved: false },
      pictures: worker.counts()
    });
    assert.equal(offline.label, "Offline · saved on this device");
  } finally {
    releaseFirst.resolve(new Response(null, { status: 503 }));
    worker.stop();
  }
  await delay(1, undefined, { signal: t.signal });
});

test("picture persist failure notifies storageError and clears once retryStorage succeeds", async t => {
  const store = localStore();
  store.intern(png);
  let failPersist = true;
  const realPersist = store.persist;
  const wrappedStore = {
    ...store,
    persist: async (shas: unknown) => failPersist ? [...(Array.isArray(shas) ? shas as string[] : [])] : realPersist(shas)
  };
  const uploadDone = eventResult<undefined>();
  const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", () => {
    uploadDone.resolve(undefined);
    return Promise.resolve(new Response(null, { status: 201 }));
  });
  const worker = startSharedPictures(http, wrappedStore, () => {});
  const storageEvents: boolean[] = [];
  const stopStorage = worker.subscribeStorageError(failed => storageEvents.push(failed));
  try {
    worker.track([pictureHash]);
    while (!worker.storageError()) await delay(5, undefined, { signal: t.signal });
    assert.deepEqual(storageEvents, [true]);
    assert.equal(worker.counts().checking, 0);
    assert.equal(worker.counts().uploading, 1);

    failPersist = false;
    worker.retryStorage();
    await uploadDone.promise;
    while (worker.storageError() || worker.counts().uploading > 0) await delay(5, undefined, { signal: t.signal });
    assert.deepEqual(storageEvents, [true, false]);
    assert.deepEqual(worker.counts(), { checking: 0, uploading: 0, downloading: 0 });
  } finally {
    stopStorage();
    worker.stop();
  }
});

test("picture counts stay steady across transient retries and drop to zero on access refusal or rejection", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const store = localStore();
  store.intern(png);
  assert.deepEqual(await store.persist([pictureHash]), []);
  let attempts = 0;
  const firstAttempt = eventResult<undefined>(), releaseFirst = eventResult<Response>();
  const http = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", () => {
    attempts++;
    if (attempts === 1) {
      firstAttempt.resolve(undefined);
      return releaseFirst.promise;
    }
    return Promise.resolve(new Response(null, { status: 201 }));
  });
  const uploader = startSharedPictures(http, store, () => {});
  const seen: { checking: number; uploading: number; downloading: number }[] = [];
  const stopCounts = uploader.subscribeCounts(c => seen.push({ ...c }));
  try {
    uploader.track([pictureHash]);
    t.mock.timers.tick(0);
    await firstAttempt.promise;
    releaseFirst.resolve(new Response(null, { status: 503 }));
    await nextTurn();
    assert.deepEqual(uploader.counts(), { checking: 0, uploading: 1, downloading: 0 });
    t.mock.timers.tick(500);
    await nextTurn();
    assert.equal(attempts, 2);
    await nextTurn();
    assert.deepEqual(uploader.counts(), { checking: 0, uploading: 0, downloading: 0 });
    assert.deepEqual(seen, [
      { checking: 0, uploading: 1, downloading: 0 },
      { checking: 0, uploading: 0, downloading: 0 }
    ]);
  } finally {
    stopCounts();
    uploader.stop();
  }

  for (const status of [403, 422]) {
    const done = eventResult<undefined>();
    const dlStore = localStore();
    const dlHttp = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", () => {
      done.resolve(undefined);
      return Promise.resolve(new Response(null, { status }));
    });
    const worker = startSharedPictures(dlHttp, dlStore, () => {});
    try {
      worker.track([pictureHash]);
      t.mock.timers.tick(0);
      await done.promise;
      await nextTurn();
      await nextTurn();
      assert.deepEqual(worker.counts(), { checking: 0, uploading: 0, downloading: 0 });
    } finally {
      worker.stop();
    }
  }
});

test("track drop, stop while in flight, and stop during backoff keep counts and listeners clean", async t => {
  const storeA = localStore();
  let capturedSignal: AbortSignal | undefined;
  const startedA = eventResult<undefined>();
  const workerA = startSharedPictures(
    sharedPictureHttp("http://127.0.0.1", NAME, "fixture", (_u, init) => {
      capturedSignal = init?.signal ?? undefined;
      startedA.resolve(undefined);
      return new Promise<Response>(() => {});
    }),
    storeA,
    () => {}
  );
  try {
    workerA.track([pictureHash]);
    await startedA.promise;
    assert.equal(workerA.counts().downloading, 1);
    workerA.track([]);
    assert.equal(capturedSignal?.aborted, true);
    assert.deepEqual(workerA.counts(), { checking: 0, uploading: 0, downloading: 0 });
  } finally {
    workerA.stop();
  }

  const storeB = localStore();
  const startedB = eventResult<undefined>(), resolveB = eventResult<Response>();
  const workerB = startSharedPictures(
    sharedPictureHttp("http://127.0.0.1", NAME, "fixture", () => {
      startedB.resolve(undefined);
      return resolveB.promise;
    }),
    storeB,
    () => {}
  );
  const eventsB: { checking: number; uploading: number; downloading: number }[] = [];
  workerB.subscribeCounts(c => eventsB.push({ ...c }));
  workerB.track([pictureHash]);
  await startedB.promise;
  workerB.stop();
  assert.deepEqual(eventsB, [
    { checking: 0, uploading: 0, downloading: 1 },
    { checking: 0, uploading: 0, downloading: 0 }
  ]);
  resolveB.resolve(new Response(png, { status: 200 }));
  await delay(10);
  assert.equal(eventsB.length, 2);

  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  let calls = 0;
  const firstFail = eventResult<undefined>(), secondDone = eventResult<undefined>();
  const httpC = sharedPictureHttp("http://127.0.0.1", NAME, "fixture", () => {
    calls++;
    if (calls === 1) {
      firstFail.resolve(undefined);
      return Promise.resolve(new Response(null, { status: 503 }));
    }
    secondDone.resolve(undefined);
    return Promise.resolve(new Response(png, { status: 200 }));
  });
  const workerC = startSharedPictures(httpC, localStore(), () => {});
  const workerD = startSharedPictures(httpC, localStore(), () => {});
  try {
    workerC.track([pictureHash]);
    t.mock.timers.tick(0);
    await firstFail.promise;
    await nextTurn();
    assert.deepEqual(workerC.counts(), { checking: 0, uploading: 0, downloading: 1 });
    workerC.stop();
    assert.deepEqual(workerC.counts(), { checking: 0, uploading: 0, downloading: 0 });
    t.mock.timers.tick(500);
    await nextTurn();
    assert.equal(calls, 1);
    workerD.track([pictureHash]);
    t.mock.timers.tick(0);
    await secondDone.promise;
    await nextTurn();
    await nextTurn();
    assert.deepEqual(workerD.counts(), { checking: 0, uploading: 0, downloading: 0 });
  } finally {
    workerC.stop();
    workerD.stop();
  }
});
