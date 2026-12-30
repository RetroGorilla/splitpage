import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { decodeStateVector, encodeStateVector, applyUpdate, Doc } from "yjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { openDocument } from "../bootstrap/wiring/transition-owners.ts";
import { buildSplitpageCopy } from "../adapters/formats/project-file.ts";
import { documentToFormat4 } from "../adapters/collab/format4/convert.ts";
import { readInvitationSeed } from "../adapters/collab/native/invitation-snapshot.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { cells } from "../../tests/adapters/collab/native/helpers.ts";
import { appendText, serverHarness, storedState } from "../../tests/adapters/collab/native/server-harness.ts";

await bootApp();
after(closeApp);

test("offline uploads below the frame limit can merge to a larger head and still export", { timeout: 30_000 }, async t => {
  const kit = serverHarness(t);
  const base = kit.seed();
  const run = kit.launch();
  const port = await run.port();
  const token = kit.invitation().token;
  const options = { actor: "writer", sanitize: text => typeof text === "string" ? text : "" };
  function offline(label) {
    const copy = openNativeSession({ kind: "state", state: base }, options);
    try {
      copy.ydoc.getMap("fixture").set(label, new Uint8Array(8_000_000));
      appendText(copy, " " + label, 4);
      const state = copy.encodeState();
      assert.ok(state.byteLength < 16_000_000);
      return state;
    } finally { copy.close(); }
  }
  const first = kit.copy(port, { kind: "state", state: offline("first") });
  const witness = kit.copy(port);
  await kit.until(() => first.pending() === 0 && witness.text() === "word first" || undefined);
  const second = kit.copy(port, { kind: "state", state: offline("second") });
  const event = await kit.until(() => second.events.find(event =>
    event.kind === "merge-too-large" || (event.kind === "status" && event.status.firstSyncDone && event.status.pendingChangeCount === 0)));
  assert.equal(event.kind, "status");
  await kit.until(() => witness.text().includes("second") && first.text() === witness.text() || undefined);
  const combined = witness.text();
  assert.match(combined, /^word(?: first second| second first)$/);
  assert.equal(second.text(), combined);
  assert.equal(first.text(), combined);
  assert.ok(second.session.encodeState().byteLength > 16_000_000);

  const bytes = buildSplitpageCopy(exportDocumentOf(second.session.document()));
  assert.equal(bytes.includes(token), false);
  assert.equal("docId" in JSON.parse(bytes), false);
  await openDocument({ kind: "file", file: new File([bytes], "local-copy.splitpage"), handle: null });
  const reopened = currentDocument();
  assert.equal(reopened.rows[0].audioText, combined);
  assert.notEqual(reopened.docId, second.session.document().docId);
  const created = await run.createScriptWithCredentials(randomUUID(), documentToFormat4(reopened, cells));
  const seed = await readInvitationSeed("ws://127.0.0.1:" + port, created.scriptId, created.owner.token, t.signal);
  const fresh = kit.copy(port, { kind: "state", state: seed.state }, created.scriptId, created.owner.token);
  await kit.until(() => fresh.relay.status().firstSyncDone && fresh.pending() === 0 || undefined);
  const newPeer = kit.copy(port, { kind: "state", state: seed.state }, created.scriptId, created.guest.token);
  await kit.until(() => newPeer.relay.status().firstSyncDone || undefined);
  assert.equal(newPeer.text(), combined);
  assert.deepEqual(fresh.session.commands.undo(), { kind: "unchanged" });
  const oldClients = decodeStateVector(encodeStateVector(second.session.ydoc));
  for (const client of decodeStateVector(encodeStateVector(newPeer.session.ydoc)).keys()) {
    assert.equal(oldClients.has(client), false);
  }
  assert.deepEqual(await run.stop("clean"), { code: 0, exitSignal: null });
  const saved = new Doc();
  try {
    const state = storedState(kit.directory);
    assert.ok(state.byteLength > 16_000_000);
    applyUpdate(saved, state);
    assert.deepEqual([...saved.getMap("fixture").keys()].sort(), ["first", "second"]);
  } finally { saved.destroy(); }
  assert.equal((run.errors() + run.output()).includes(token), false);
});
