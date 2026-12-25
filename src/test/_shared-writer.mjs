import assert from "node:assert/strict";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { VIEWER_READ_ONLY } from "../application/collaboration/state.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { sharedCommandRefusalNotice } from "../bootstrap/wiring/ports/shared-command-notices.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { enterSharedSession, forceLeaveSharedSession, leaveRunningSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { nativeEntrySwitchFixture as entrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";

const app = () => currentDocument();

export const root = () => document.getElementById("writer-doc");
export const flow = () => writerControls().writerFlowControl();

export function shape(doc, keys = []) {
  return structuredClone({
    rows: doc.rows.map(row => {
      const fields = { ...row };
      delete fields.updatedAt;
      delete fields.updatedBy;
      return fields;
    }),
    sections: doc.sections ?? [],
    ...Object.fromEntries(keys.map(key => [key, doc[key]]))
  });
}

export function select(anchor, head = anchor) {
  root().focus();
  flow().place({ anchor, head });
  document.dispatchEvent(new window.Event("selectionchange"));
}

export function caret() {
  const range = flow().selection();
  return range && [range.anchor.kind, range.anchor.rowId ?? range.anchor.sceneId, range.anchor.offset, range.head.offset];
}

export function keydown(key, modifiers = {}) {
  const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers });
  root().dispatchEvent(event);
  return event.defaultPrevented;
}

export function beforeinput(inputType, data = null) {
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
  const range = document.getSelection().getRangeAt(0).cloneRange();
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  root().dispatchEvent(event);
  return event.defaultPrevented;
}

export function press(key, inputType) {
  if (!keydown(key)) beforeinput(inputType);
}

export function standalone(source, run, view = shape) {
  const writer = writerControls();
  writer.closeWriter();
  adoptReplacement(migrateRows(structuredClone(source)));
  writer.openWriter();
  const show = [];
  const actual = notices.show;
  notices.show = (...args) => { show.push(args); };
  try {
    const before = view(app());
    run();
    return { before, after: view(app()), caret: caret(), notices: show };
  } finally {
    notices.show = actual;
    writer.closeWriter();
  }
}

export async function enter(t, source, { listeners, edit = true, comment = true, stored } = {}) {
  const writer = writerControls();
  writer.closeWriter();
  const fixture = entrySwitchFixture();
  adoptReplacement(migrateRows(structuredClone(source)));
  const show = t.mock.method(notices, "show", () => {});
  let editable = edit;
  const ports = { ...fixture.ports, common: { ...fixture.ports.common,
    edit: () => editable ? fixture.ports.common.edit()
      : { allowed: false, reason: comment ? "Editing is paused." : VIEWER_READ_ONLY },
    comment: () => comment ? fixture.ports.common.comment() : { allowed: false, reason: VIEWER_READ_ONLY }
  }, commandRefused: sharedCommandRefusalNotice(notices) };
  let native;
  const baseline = listeners();
  assert.deepEqual(await enterSharedSession(ports, (script, failed) => {
    const opened = openNativeEditor(ports, script, failed, stored?.(script));
    native = opened.native;
    return opened.backend;
  }), { ok: true });
  t.after(() => {
    try {
      assert.deepEqual(fixture.errors, []);
    } finally {
      if (sharedSession() && !leaveRunningSharedSession().ok) {
        forceLeaveSharedSession();
        const allowed = () => ({ allowed: true });
        adoptReplacement(migrateRows({ title: "Standby", rows: [] }),
          createSessionCapabilities("standalone", { edit: allowed, comment: allowed }));
      }
      writer.closeWriter();
    }
  });
  const peer = openNativeSession({ kind: "state", state: native.encodeState() }, { actor: "Peer", sanitize: sanitizeHtml });
  t.after(peer.close);
  writer.openWriter();
  return { native, peer, writer, baseline, source, notices: () => show.mock.calls.map(call => call.arguments),
    refuseEdit: () => { editable = false; return () => { editable = edit; }; } };
}

export function send(from, to) {
  assert.equal(applyNativePeerUpdate(to, from.encodeState()), true);
}

export function written(result) {
  assert.equal(result.kind, "written");
  return result;
}

export async function agree(f) {
  send(f.peer, f.native);
  send(f.native, f.peer);
  await Promise.resolve();
  assert.deepEqual(f.native.document(), app());
  assert.deepEqual(f.peer.document(), app());
}
