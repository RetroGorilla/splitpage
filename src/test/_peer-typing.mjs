import assert from "node:assert/strict";
import { after } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { sharedCommandRefusalNotice } from "../bootstrap/wiring/ports/shared-command-notices.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { enterSharedSession, forceLeaveSharedSession, leaveRunningSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { readSelection } from "../features/common/cell-dom.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { nativeEntrySwitchFixture as entrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

export const flush = () => window.dispatchEvent(new window.Event("pagehide"));
export const written = outcome => assert.equal(outcome.kind, "written");
const shape = doc => doc.rows.map(row => row.visualText ? [row.audioText, row.visualText] : row.audioText);

export function replica(source) {
  return openNativeSession({ kind: "state", state: source.encodeState() }, { actor: "Bob", sanitize: sanitizeHtml });
}

export async function enterPeerTyping(t, view, rows, stored) {
  const fixture = entrySwitchFixture(), show = t.mock.method(notices, "show", () => {});
  const ports = { ...fixture.ports, commandRefused: sharedCommandRefusalNotice(notices) };
  const writer = writerControls();
  adoptReplacement(migrateRows({ title: "Typing beside a co-writer", paragraphsDecided: true,
    rows: rows.map(([id, audioText, visualText = ""]) => ({ id, audioText, visualText })) }));
  let local;
  assert.deepEqual(await enterSharedSession(ports, (doc, failed) => {
    const opened = openNativeEditor(ports, doc, failed, stored?.(doc));
    local = opened.native;
    return opened.backend;
  }), { ok: true });
  const peer = replica(local);
  t.after(() => {
    if (sharedSession() && !leaveRunningSharedSession().ok) {
      forceLeaveSharedSession();
      const allowed = () => ({ allowed: true });
      adoptReplacement(migrateRows({ title: "Standby", rows: [] }),
        createSessionCapabilities("standalone", { edit: allowed, comment: allowed }));
    }
    peer.close();
    writer.closeWriter();
    assert.deepEqual(fixture.errors, []);
  });
  if (view === "Writer") writer.openWriter();

  const cell = id => document.querySelector(view === "Writer" ? `#writer-doc .wr-beat[data-id="${id}"]`
    : `#rows .cell-editable[data-id="${id}"][data-field="audioText"]`);
  const rowAt = index => local.document().rows[index].id;
  const root = host => view === "Writer" ? document.getElementById("writer-doc") : host;
  const hostOf = node => (node?.nodeType === 1 ? node : node?.parentElement)?.closest(view === "Writer" ? ".wr-beat" : ".cell-editable");
  function select(id, anchor, head = anchor) {
    root(cell(id)).focus();
    setCellSelection(cell(id), Math.min(anchor, head), Math.max(anchor, head));
    const selection = document.getSelection();
    if (head < anchor) selection.setBaseAndExtent(selection.focusNode, selection.focusOffset, selection.anchorNode, selection.anchorOffset);
  }
  function place(id, anchor, head) {
    select(id, anchor, head);
    document.dispatchEvent(new window.Event("selectionchange"));
  }
  function caret() {
    const host = hostOf(document.getSelection().focusNode);
    if (!host) return null;
    const { anchor, head } = readSelection(host, document.getSelection());
    return { row: local.document().rows.findIndex(row => row.id === host.dataset.id), anchor, head };
  }
  function press(inputType, data = null, target = null) {
    const host = hostOf(document.getSelection().focusNode);
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
    if (target) {
      const range = document.createRange(), selection = document.getSelection();
      const held = selection.getRangeAt(0).cloneRange();
      setCellSelection(host, ...target);
      const chosen = selection.getRangeAt(0);
      range.setStart(chosen.startContainer, chosen.startOffset);
      range.setEnd(chosen.endContainer, chosen.endOffset);
      selection.removeAllRanges();
      selection.addRange(held);
      Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
    }
    root(host).dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  }
  function key(name, options = {}) {
    const event = new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: name, ...options });
    root(hostOf(document.getSelection().focusNode)).dispatchEvent(event);
    return event.defaultPrevented;
  }
  const type = text => { for (const letter of text) press("insertText", letter); };
  const send = (from, to) => assert.equal(applyNativePeerUpdate(to, from.encodeState()), true);
  function peerSplits(offset, id = "r1") {
    const at = peer.commands.anchorText({ beat: id, cell: "narration" }, offset);
    written(peer.commands.splitRow(at.range));
  }
  async function agree(expected) {
    await Promise.resolve();
    flush();
    send(local, peer);
    send(peer, local);
    await Promise.resolve();
    assert.deepEqual(shape(local.document()), expected, "this writer's copy");
    assert.deepEqual(shape(peer.document()), expected, "the co-writer's copy");
    assert.deepEqual(shape(currentDocument()), expected, "published script");
    local.document().rows.forEach((row, index) => {
      assert.equal(cell(row.id)?.textContent.replace(/\u200b/g, ""), [expected[index]].flat()[0], `${view} row ${index}`);
    });
  }
  return { local, peer, cell, rowAt, select, place, caret, press, key, type, send, peerSplits, agree, show };
}
