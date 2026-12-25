import assert from "node:assert/strict";
import { after } from "node:test";
import { standaloneFlowCommand } from "../application/commands/flow.ts";
import { joinWithPrevious } from "../core/flow/flow.ts";
import { deleteBeatCommand, moveBeatCommand } from "../application/commands/rows.ts";
import { moveSceneCommand } from "../application/commands/scenes.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { cycleRowStatus, setBeatFilmed } from "../bootstrap/wiring/beat-status.ts";
import { sceneView } from "../bootstrap/wiring/editor-owners.ts";
import { setHideShotBeats } from "../bootstrap/wiring/hide-shot.ts";
import { currentDocument, projectedSession, runCommand, sessionStamps } from "../bootstrap/wiring/session-owner.ts";
import { sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";
import { writerFlowPorts } from "../bootstrap/wiring/writer.ts";
import { sceneForBeat, sceneGroups } from "../core/document/scenes.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { paintRowTimes } from "../features/rows/render.ts";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument } from "./_m4-solo.mjs";
import { checkRowsReference } from "./_rows-reference.mjs";
import { splitCell, typeAt } from "./_solo-format4.mjs";
import { soloUndo } from "./_solo-undo.mjs";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const HAT = 'Wide <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Hat" contenteditable="false">Hat</span>';

export function open() {
  const rows = Array.from({ length: 16 }, (_, i) => ({
    id: "b" + i, audioText: "A few words", visualText: i % 4 ? "" : HAT, status: i % 5 ? "todo" : "shot",
    ...(i % 3 ? {} : { updatedBy: "Sam", updatedAt: "2026-01-0" + (1 + i % 9) + "T09:00:00.000Z" }),
    ...(i % 6 === 2 ? { videoLinks: [{ href: "https://example.com/clip" + i, name: "Clip " + i }] } : {}),
    ...(i % 7 === 3 ? { lengthSeconds: 1 } : {})
  }));
  const sections = [0, 5, 10].map(i => ({ id: "s" + i, firstSceneId: "b" + i, name: "Scene " + i }));
  openSoloDocument(migrateRows({ schema: 5, paragraphsDecided: true, title: "Structural sequence", rows, sections }));
}

function random(seed) {
  return count => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % count;
  };
}

function key(id, offset, name, modifiers = {}) {
  const cell = splitCell(id);
  cell.focus();
  setCellSelection(cell, offset, offset);
  cell.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...modifiers }));
}

function setLength(id, value) {
  document.querySelector('#rows > .row[data-id="' + id + '"] .row-read').click();
  const input = document.querySelector(".row-read-input");
  input.value = value;
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
}

function state() {
  const doc = currentDocument();
  return JSON.stringify([doc.rows.map(row => [row.id, row.audioText, row.visualText, row.status, row.lengthSeconds]),
    doc.sections, doc.sections?.map(section => sceneView().folded(section.id)),
    [...document.querySelectorAll("#rows .hidden-shot-strip")].map(el => el.getAttribute("data-ids"))]);
}

export async function sequence(t, seed, peer, done) {
  const pick = random(seed);
  const journal = [], full = {};
  let hidden = false;
  setHideShotBeats(hidden);
  t.after(() => setHideShotBeats(false));
  await checkRowsReference("opening fixture");
  for (let step = 0; step < 110; step++) {
    const doc = currentDocument();
    const visibleIds = new Set([...document.querySelectorAll("#rows > .row")].map(el => el.getAttribute("data-id")));
    const shown = doc.rows.filter(row => visibleIds.has(row.id));
    const visible = shown[pick(shown.length)];
    const whole = doc.rows[pick(doc.rows.length)];
    const groups = sceneGroups(doc);
    const starters = new Set(groups.map(group => group.scene.firstSceneId));
    const movable = shown.filter(row => !starters.has(row.id));
    const paired = movable.filter(row => shown.some(other => other !== row &&
      sceneForBeat(doc, row.id)?.id === sceneForBeat(doc, other.id)?.id));
    const moving = paired[pick(paired.length)];
    const targets = moving && shown.filter(row => row !== moving &&
      sceneForBeat(doc, moving.id)?.id === sceneForBeat(doc, row.id)?.id);
    const target = targets?.[pick(targets.length)];
    const pairs = doc.rows.flatMap((row, i) => {
      const prev = doc.rows[i - 1];
      return prev && !row.visualText && visibleIds.has(prev.id) && visibleIds.has(row.id) && !starters.has(row.id) ? [[prev, row]] : [];
    });
    const pair = pairs[pick(pairs.length)];
    const sceneAt = pick(groups.length);
    const nearby = groups[sceneAt + 1];
    const cut = shown.filter(row => row.audioText?.length > 8);
    const split = cut[pick(cut.length)];
    const deleting = movable[pick(movable.length)];
    const undo = sharedUndoRoute()?.actions ?? undoOwner();
    const choices = [
      ["fold", () => sceneView().toggle(groups[sceneAt].scene.id)],
      ["film", () => setBeatFilmed(whole.id, whole.status !== "shot")],
      ["hide", () => setHideShotBeats(hidden = !hidden)],
      ["status", () => cycleRowStatus(whole.id)],
      ["undo", () => undo.undo()],
      ["redo", () => undo.redo()]
    ];
    if (journal.at(-1) === "undo") for (let i = 0; i < 8; i++) choices.push(["redo", () => undo.redo()]);
    if (visible) {
      choices.push(["type", () => typeAt(splitCell(visible.id), 0, "Ab ")]);
      choices.push(["length", () => setLength(visible.id, visible.lengthSeconds ? "" : "0:0" + (2 + pick(7)))]);
    }
    if (visible && peer) choices.push(["peer type", () => peer.type(visible.id, 0, "Cd ")]);
    if (visible && doc.rows.length < 27) choices.push(["add", () => key(visible.id, 0, "Enter", { ctrlKey: true })]);
    if (split && doc.rows.length < 27) choices.push(["split", () => key(split.id, 4, "Enter", { altKey: true })]);
    if (pair && doc.rows.length > 6) choices.push(["join", () => projectedSession()
      ? key(pair[1].id, 0, "Backspace")
      : runCommand(standaloneFlowCommand("flow-join", current => joinWithPrevious(current, pair[1].id, writerFlowPorts), sessionStamps))]);
    if (deleting && doc.rows.length > 6) choices.push(["delete", () => runCommand(deleteBeatCommand(deleting.id))]);
    if (moving && target) choices.push(["move", () => runCommand(moveBeatCommand(moving.id, target.id, true))]);
    if (nearby) choices.push(["move scene", () => runCommand(moveSceneCommand(groups[sceneAt].scene.id, nearby.scene.id, true))]);
    if (peer && split && doc.rows.length < 26) choices.push(["peer split", () => peer.split(split.id, 4)]);
    if (peer && deleting && doc.rows.length > 6) choices.push(["peer delete", () => peer.removeBeat(deleting.id)]);
    if (peer && moving && target) choices.push(["peer move", () => peer.moveBeat(moving.id, { kind: "beat", id: target.id, side: "after" })]);
    if (peer) choices.push(["peer undo", () => peer.undoPeer()], ["peer redo", () => peer.redoPeer()]);
    const [name, action] = choices[pick(choices.length)];
    const before = state();
    window.__renderTest.reset();
    const result = action();
    soloUndo.flush();
    soloUndo.breakCoalescing();
    journal.push(name);
    for (const reason of Object.keys(window.__renderTest.work().fullPaints)) {
      full[name + ": " + reason] = (full[name + ": " + reason] ?? 0) + 1;
    }
    if (result?.kind === "failed") throw result.error;
    // why: typing and a set length leave the times to the next idle refresh, which this loop does not wait for
    if (name === "type" || name === "length") paintRowTimes();
    try {
      await checkRowsReference("seed " + seed + ", step " + step + ": " + name);
    } catch (error) {
      t.diagnostic(journal.join(", "));
      throw error;
    }
    if (before !== state()) done.add(name);
  }
  t.diagnostic("full paints " + JSON.stringify(full));
}

const LOCAL_EDITS = ["add", "split", "join", "delete", "move", "move scene", "fold", "film", "hide", "status", "length", "type", "undo", "redo"];
const PEER_EDITS = ["peer type", "peer split", "peer delete", "peer move", "peer undo", "peer redo"];

export function assertEveryEdit(done, peer) {
  const names = peer ? [...LOCAL_EDITS, ...PEER_EDITS] : LOCAL_EDITS;
  assert.deepEqual(names.filter(name => !done.has(name)), [], "every kind of edit changed the script at least once");
}
