import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import * as Y from "yjs";
import { nativeStoreSession } from "../../../../src/adapters/collab/native/local-store.ts";
import { openNativeRelay } from "../../../../src/adapters/collab/native/relay.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import { fixture } from "./local-store-fixture.ts";
import { IMAGE } from "./record-harness.ts";
import { appendText, serverHarness } from "./server-harness.ts";

const OPTIONS = { actor: "writer", sanitize: String, noticeJournal: true as const };
type Session = ReturnType<typeof openNativeSession>;

function title(session: Session): Y.Text {
  const text = session.ydoc.getMap("meta").get("title");
  assert.ok(text instanceof Y.Text);
  return text;
}

const offlineEdits: readonly (readonly [string, boolean, (session: Session) => void])[] = [
  ["nothing", false, () => {}],
  ["typed words", true, session => appendText(session, "Unsent ", 0)],
  ["a title addition", true, session => title(session).insert(0, "Unsent ")],
  ["a title deletion only", true, session => title(session).delete(0, 2)]
];

for (const [who, before] of [["an editor who became a viewer", true], ["someone who only ever viewed", undefined]] as const) {
  test(`a picture the relay has no file for, with stand-in picture evidence: the stored copy of ${who}`, { timeout: 20_000 }, async t => {
    const kit = serverHarness(t, 15_000);
    const run = kit.launch();
    const port = await run.port();
    const replica = await fixture().store.open("deployment/viewer", OPTIONS);
    assert.equal(replica.kind, "opened");
    const { session } = replica;
    const source = openNativeSession({ kind: "state", state: kit.seed("source") }, OPTIONS);
    const editor = before ? session : source;
    if (before) Y.applyUpdate(session.ydoc, source.encodeState(), "initial copy");
    const row = editor.document().rows[0];
    assert.ok(row);
    assert.equal(editor.commands.setField({ kind: "gallery", id: row.id }, { imageRef: IMAGE }).kind, "written");
    if (!before) Y.applyUpdate(session.ydoc, source.encodeState(), "initial copy");
    source.close();
    assert.deepEqual(session.pictureReferences().required, [IMAGE.sha256]);
    const store = nativeStoreSession(session);
    assert.ok(store);
    assert.equal(store.unconfirmed(), before);
    const { scriptId } = await run.createScriptWithCredentials(randomUUID(), session.encodeState());
    const issued = await run.owner(`scripts/${scriptId}/invitations`, { method: "POST", body: '{"role":"viewer","label":"Screening"}' });
    assert.equal(issued.status, 201);
    const { token } = await issued.json() as { token: string };
    kit.redact(token);
    let changed = () => {}, stored = false;
    const relay = openNativeRelay(session, {
      url: `ws://127.0.0.1:${port}`, name: scriptId, token, readOnly: true, sessionOptions: OPTIONS, reopen: replica.reopen,
      pictureEvidence: { confirmed: () => stored, reconnect() {} },
      onEvent() { changed(); }
    });
    t.after(async () => { relay.close(); await replica.closed; });
    while (!relay.status().firstSyncDone) await new Promise<void>(resolve => { changed = resolve; });
    assert.equal(!!relay.status().unsent, false, "the relay has the reference");
    relay.refreshPictures();
    assert.equal(store.unconfirmed(), before, "but not the file");
    stored = true;
    relay.refreshPictures();
    assert.equal(store.unconfirmed(), false, "the file is there too");
  });
}

for (const [what, unsent, edit] of offlineEdits) {
  test(`a stored viewer copy with an unconfirmed title counts as ${unsent ? "still unconfirmed" : "confirmed"} once the relay compared it holding ${what} more`, { timeout: 20_000 }, async t => {
    const kit = serverHarness(t, 15_000);
    const run = kit.launch();
    const port = await run.port();
    const replica = await fixture().store.open("deployment/viewer", OPTIONS);
    assert.equal(replica.kind, "opened");
    const { session } = replica;
    Y.applyUpdate(session.ydoc, kit.seed("source"), "initial copy");
    title(session).insert(0, "Title ");
    const store = nativeStoreSession(session);
    assert.equal(store?.unconfirmed(), true, "setup: an editor's change was never confirmed");
    const { scriptId } = await run.createScriptWithCredentials(randomUUID(), session.encodeState());
    const issued = await run.owner(`scripts/${scriptId}/invitations`, { method: "POST", body: '{"role":"viewer","label":"Screening"}' });
    assert.equal(issued.status, 201);
    const { token } = await issued.json() as { token: string };
    kit.redact(token);
    edit(session);
    let changed = () => {};
    const relay = openNativeRelay(session, {
      url: `ws://127.0.0.1:${port}`, name: scriptId, token, readOnly: true, sessionOptions: OPTIONS, reopen: replica.reopen,
      onEvent() { changed(); }
    });
    t.after(async () => { relay.close(); await replica.closed; });
    while (!relay.status().firstSyncDone) await new Promise<void>(resolve => { changed = resolve; });
    assert.equal(store.unconfirmed(), unsent);
  });

  test(`a viewer copy holding ${what} says whether the relay lacks it, and an editor then sends it`, { timeout: 20_000 }, async t => {
    const kit = serverHarness(t, 15_000);
    const run = kit.launch();
    const port = await run.port();
    const source = openNativeSession({ kind: "state", state: kit.seed("source") }, OPTIONS);
    title(source).insert(0, "Title ");
    const state = source.encodeState();
    source.close();
    const { scriptId, guest } = await run.createScriptWithCredentials(randomUUID(), state);
    assert.ok(guest);
    const issued = await run.owner(`scripts/${scriptId}/invitations`, { method: "POST", body: '{"role":"viewer","label":"Screening"}' });
    assert.equal(issued.status, 201);
    const { token: viewer } = await issued.json() as { token: string };
    kit.redact(viewer);

    const session = openNativeSession({ kind: "state", state }, OPTIONS);
    edit(session);
    const before = Y.encodeStateVector(session.ydoc);
    let changed = () => {};
    const relay = openNativeRelay(session, {
      url: `ws://127.0.0.1:${port}`, name: scriptId, token: viewer, readOnly: true, sessionOptions: OPTIONS,
      onEvent() { changed(); }
    });
    t.after(() => relay.close());
    async function until(check: () => boolean) {
      while (!check()) await new Promise<void>(resolve => { changed = resolve; });
    }
    await until(() => relay.status().firstSyncDone);
    assert.equal(!!relay.status().unsent, unsent);
    assert.deepEqual(Y.encodeStateVector(session.ydoc), before, "a viewer's words stay as they were");

    relay.reconnectWithToken(guest.token, false);
    assert.equal(!!relay.status().unsent, false);
    await until(() => relay.status().firstSyncDone && relay.status().pendingChangeCount === 0);

    const reader = kit.copy(port, { kind: "empty" }, scriptId, guest.token);
    await kit.until(() => reader.session.document().rows.length ? true : undefined);
    assert.equal(reader.text(), session.document().rows[0]?.audioText);
    assert.equal(title(reader.session).toString(), title(session).toString());
  });
}
