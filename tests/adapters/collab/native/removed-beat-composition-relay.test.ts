import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { DocumentShape } from "../../../../src/core/document/validated.ts";
import type { RetainedSharedScript } from "../../../../src/bootstrap/wiring/retained-shared-script.ts";
import type { SharedSwitchOutcome } from "../../../../src/bootstrap/wiring/shared-session.ts";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { openFormat4Relay } from "../../../../src/adapters/collab/format4/relay.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { sharedHistoryHttp } from "../../../../src/adapters/collab/native/version-http.ts";
import { openWriter } from "../../../../collab-server/storage.ts";
import { clientSocketFrom } from "./relay-harness.ts";
import { NAME, ORIGIN, serverHarness } from "./server-harness.ts";

Object.assign(globalThis, { SPLITPAGE_COLLAB_UI: true });
const { bootApp, closeApp } = await import("../../../../src/test/_app-boot.mjs");
const { currentDocument } = await import("../../../../src/bootstrap/wiring/session-owner.ts");
const { collaborationSnapshot } = await import("../../../../src/bootstrap/wiring/collaboration-owner.ts");
const { localFilesOwner } = await import("../../../../src/bootstrap/wiring/local-files.ts");
const { notices } = await import("../../../../src/bootstrap/wiring/ports/effects.ts");
const { setCellSelection } = await import("../../../../src/features/common/cell-selection.ts");
const { migrateRows } = await import("../../../../src/bootstrap/document-ports.ts");
const { sanitizeHtml, scriptCellOf } = await import("../../../../src/bootstrap/richtext.ts");

const OPTIONS = { actor: "Peer", sanitize: sanitizeHtml };
const REMOVED = "Typing was discarded because a peer removed this beat.";
const hook = () => (window as unknown as { __sharedTest: {
  enterRetained: (entry: RetainedSharedScript) => Promise<SharedSwitchOutcome>;
  leave: () => SharedSwitchOutcome | Promise<SharedSwitchOutcome>;
} }).__sharedTest;
const words = (doc: Pick<DocumentShape, "rows"> | null | undefined) => (doc?.rows ?? []).map(row => row.audioText ?? "");

before(async () => {
  window.Element.prototype.scrollBy = () => {};
  window.Element.prototype.scrollIntoView = () => {};
  localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
  await bootApp();
  await localFilesOwner().tryResumeLastProject();
});
after(closeApp);

async function until(t: TestContext, ready: () => unknown, what: string): Promise<void> {
  for (let attempt = 0; attempt < 600; attempt++) {
    if (ready()) return;
    await delay(10, undefined, { signal: t.signal });
  }
  assert.fail(`timed out: ${what} ${JSON.stringify(words(currentDocument()))}`);
}

function cell(id: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`#rows .cell-editable[data-id="${id}"][data-field="audioText"]`);
  assert.ok(found, id);
  return found;
}

function place(id: string, at: number): HTMLElement {
  const target = cell(id);
  target.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true }));
  target.focus();
  setCellSelection(target, at, at);
  document.dispatchEvent(new window.Event("selectionchange"));
  return target;
}

for (const how of ["deletes the beat", "restores a version without the beat"]) {
  test(`a word composed while a co-writer ${how} leaves both copies the same and editing on`, { timeout: 60_000 }, async t => {
    const kit = serverHarness(t, 90_000), port = await kit.launch().port();
    const rows = ["Alpha", "Beta", "Last"].map((audioText, index) => ({ id: "r" + String(index + 1), audioText, visualText: "" }));
    const restoring = how.startsWith("restores");
    const first = openFormat4LiveSession({ kind: "document", document: migrateRows({ schema: 2, title: "Shared", paragraphsDecided: true,
      rows: restoring ? rows.filter(row => row.id !== "r2") : rows }),
      conversion: { cells: scriptCellOf, creation: "d" + "1".repeat(32), at: "2026-01-01T00:00:00.000Z", by: "Ann" } }, OPTIONS);
    const state = first.encodeState();
    first.close();
    { using db = openWriter(kit.directory); db.prepare("INSERT OR REPLACE INTO documents (name, state) VALUES (?, ?)").run(NAME, state); }
    const { token } = kit.invitation(), relayUrl = `ws://127.0.0.1:${String(port)}`;
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, writable: true, value: clientSocketFrom(ORIGIN) });
    const peer = openFormat4LiveSession({ kind: "stored-script", state }, OPTIONS);
    const relay = openFormat4Relay(peer, { url: relayUrl, name: NAME, token, sessionOptions: OPTIONS, onEvent() {} });
    t.after(() => relay.close());
    await until(t, () => relay.status().firstSyncDone, "co-writer joins");
    const peerTypes = (beat: string, text: string) => {
      const at = peer.commands.anchorText({ beat, cell: "narration" }, 0);
      assert.ok(at.kind === "anchored");
      assert.equal(peer.commands.typeText(at.range, text, {}).kind, "written");
    };
    let remove = async () => { assert.equal(peer.commands.removeRows(["r2"]).kind, "written"); };
    let beat = "r2";
    if (restoring) {
      const http = sharedHistoryHttp(`http://127.0.0.1:${String(port)}`, NAME, token);
      peerTypes("r1", "V");
      let cut: number | undefined;
      for (let attempt = 0; attempt < 300 && cut === undefined; attempt++) {
        cut = ((await http.list(t.signal)).cuts as { sequence?: number }[]).find(item => item.sequence !== undefined)?.sequence;
        if (cut === undefined) await delay(20);
      }
      assert.ok(cut !== undefined);
      const sequence = cut;
      const added = peer.commands.insertAdjacentBeat("r1", "below");
      assert.ok(added.kind === "written");
      beat = peer.document().rows[1]?.id ?? "";
      peerTypes(beat, "Beta");
      remove = async () => {
        const proposal = prepareNativeHistoryRestore(await relay.readHistoryBase(t.signal), await http.read(sequence, t.signal));
        assert.equal(await http.restore(sequence, proposal, "Ada", t.signal), "restored");
      };
    }
    assert.deepEqual(await hook().enterRetained({ deployment: "composition-" + String(port), script: NAME, relayUrl, invitation: { token } }), { ok: true });
    t.after(async () => { if (collaborationSnapshot().active) await hook().leave(); });
    await until(t, () => words(currentDocument())[1] === "Beta" && collaborationSnapshot().relay.firstSyncDone, "writer joins");
    const said: string[] = [];
    t.mock.method(notices, "show", (message: unknown) => { said.push(String(message)); return { dismiss() {} }; });

    const target = place(beat, 4);
    target.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    target.append(document.createTextNode("Zebra"));
    target.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", data: "Zebra", isComposing: true }));
    await remove();
    await until(t, () => !words(peer.document()).includes("Beta"), "removal");
    await delay(200);
    target.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "Zebra" }));
    await delay(200);
    peerTypes("r1", "Q");
    await until(t, () => words(currentDocument())[0]?.startsWith("Q"), "co-writer's later words");
    place("r1", 1).dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "!" }));
    await until(t, () => words(peer.document())[0]?.startsWith("Q!"), "writer's next words");

    const both = restoring ? ["Q!VAlpha", "Last"] : ["Q!Alpha", "Zebra", "Last"];
    assert.deepEqual(words(peer.document()), both);
    assert.deepEqual(words(currentDocument()), both);
    assert.deepEqual(said, restoring ? [REMOVED] : []);
    assert.deepEqual(await hook().leave(), { ok: true });
    assert.deepEqual(words(currentDocument()), both);
  });
}
