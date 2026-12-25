import { viewFlags } from "../bootstrap/wiring/preferences-owner.ts";
import { currentDocument, readSession, runCommand, sessionStamps } from "../bootstrap/wiring/session-owner.ts";
import { productionReaders as documentReaders } from "../bootstrap/document-ports.ts";
import { startTestSession } from "./_session.mjs";

export function wireSession(effects) {
  const given = Object.assign({
    dirty: () => {},
    draft: () => {},
    save: () => {},
    edit: () => ({ allowed: true }),
    editorName: () => "Anonymous",
    attribute: () => null
  }, effects);
  startTestSession({ effects: given, editorName: () => given.editorName(), refresh: () => {}, records: () => null });
  return given;
}

export const calls = [];
export const dirtied = [];

export function resetFanout(opts) {
  calls.length = 0;
  dirtied.length = 0;
  viewFlags().setHideShot(!!(opts && opts.hideShot));
}

export function shotHiding() {
  return {
    armGrace: function (id) { calls.push("armShotHideGrace:" + id); },
    clearGrace: function (id) { calls.push("clearShotHideGrace:" + id); }
  };
}

export function afterThisPaint(fn) { fn(); }
export function setRundownExtraSeconds() { calls.push("setRundownExtraSeconds"); }
export function renderRundown() { calls.push("renderRundown"); }
export function paintTargetOverlay() { calls.push("paintTargetOverlay"); }
export function showToast(text) { calls.push("showToast:" + text); }

export function undo() { calls.push("undo"); }
export function redo() { calls.push("redo"); }

const standaloneBeatField = () => null;

export function readTimePorts() {
  return {
    document: { current: currentDocument, read: readSession },
    text: { productionReaders: documentReaders },
    edits: { run: runCommand, stamps: sessionStamps },
    beatField: standaloneBeatField,
    undo: { undo, redo },
    paint: { afterThisPaint },
    notices: { show: showToast }
  };
}

export function beatStatusPorts() {
  return {
    document: { current: currentDocument, read: readSession },
    edits: { run: runCommand, stamps: sessionStamps },
    beatField: standaloneBeatField,
    text: { productionReaders: documentReaders },
    hideShot: () => viewFlags().hideShot(),
    shots: shotHiding(),
    element: (id) => document.getElementById(id)
  };
}
