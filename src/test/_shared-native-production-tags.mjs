import "./_legacy-solo.mjs";
import { legacyNativeState } from "./_legacy-native-state.mjs";
import assert from "node:assert/strict";
import { after } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { sharedCommandRefusalNotice } from "../bootstrap/wiring/ports/shared-command-notices.ts";
import { adoptReplacement, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { forceLeaveSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { undoOwner } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { enterNativeShared, nativeEntrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);
export const visual = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
export const tick = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
export const target = { beat: "r1", cell: "visual" };
export function adoptScript(visualText, extra) {
  adoptReplacement(migrateRows({ schema: 2, title: "Shared tags", paragraphsDecided: true,
    rows: [{ id: "r1", audioText: "Narration", visualText }], ...extra }));
}
export async function start(t, visualText, extra = {}, legacy = false) {
  const fixture = nativeEntrySwitchFixture();
  const { errors } = fixture;
  const ports = { ...fixture.ports, commandRefused: sharedCommandRefusalNotice(notices) };
  adoptScript(visualText, extra);
  undoOwner().flush();
  writerControls().openWriter();
  const native = await enterNativeShared(ports, legacy ? legacyNativeState : undefined);
  writerControls().closeWriter();
  const peer = openNativeSession({ kind: "state", state: native.encodeState() }, { actor: "Peer" });
  t.after(() => { peer.close(); forceLeaveSharedSession(); assert.deepEqual(errors, []); });
  return { native, peer };
}
export function select(from, to = from) {
  const node = visual();
  node.focus();
  setCellSelection(node, from, to);
}
export function fieldInput() {
  const input = document.querySelector(".tag-field .tag-field-input");
  assert.ok(input, "the tag field is open");
  return input;
}
export function fieldType(value) {
  const input = fieldInput();
  input.value = value;
  input.setSelectionRange(value.length, value.length);
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
}
export function asNew(cat) {
  const row = document.querySelector(`.tag-field .tag-field-new[data-tag-cat="${cat}"]`);
  assert.ok(row, "the list offers the category");
  row.click();
}
export function shownVisual() {
  return visual().textContent.replaceAll(String.fromCharCode(0x200b), "");
}
export function tagButton() {
  visual().closest(".field-wrap").querySelector('[data-cmd="tag"]').click();
}
export function toolbar(from, to, cat) {
  select(from, to);
  tagButton();
  assert.ok(document.querySelector(".tag-field"), "selection opens the tag field");
  asNew(cat);
  assert.equal(document.querySelector(".tag-field"), null);
}
export function type(text, cell = visual) {
  for (const char of text) {
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: char });
    Object.defineProperty(event, "getTargetRanges", { value: () => [document.getSelection().getRangeAt(0).cloneRange()] });
    assert.equal(cell().dispatchEvent(event), false);
  }
}
export function tab() {
  return keydown("Tab");
}
export function keydown(key) {
  return visual().dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key }));
}
export const lamp = words => `<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Lamp">${words}</span>`;
export const COMMENTED = { comments: [{ id: "c1", author: "Ann", createdAt: "2026-11-13T10:00:00.000Z", rowId: "r1", field: "visualText",
  anchorId: "c1", body: "note", quotedText: "Hat", resolved: false, resolvedAt: null, resolvedBy: null, replies: [] }] };
export const hat = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Hat">Hat</span>';
export const peerWrites = (peer, cell, from, to, text) => {
  const at = peer.commands.anchorText({ beat: "r1", cell }, from, to);
  assert.equal(at.kind, "anchored");
  const outcome = text ? peer.commands.typeText(at.range, text, {}) : peer.commands.deleteText(at.range);
  assert.equal(outcome.kind, "written");
};
export async function exchange(native, peer) {
  assert.equal(applyNativePeerUpdate(native, peer.encodeState()), true);
  assert.equal(applyNativePeerUpdate(peer, native.encodeState()), true);
  await tick();
  assert.deepEqual(currentDocument(), native.document());
  assert.deepEqual(native.document(), peer.document());
}
export function tags() {
  return [...visual().querySelectorAll(".tag-anchor")].map(tag => [tag.dataset.tagCat, tag.dataset.tagName, tag.textContent]);
}
export function refusesSelection(t, native, from, to) {
  const show = t.mock.method(notices, "show", () => {});
  const before = native?.encodeState(), html = visual().innerHTML;
  select(from, to);
  tagButton();
  assert.equal(document.querySelector(".tag-field"), null);
  assert.deepEqual(show.mock.calls.map(call => call.arguments),
    [["That selection touches an existing tag. Select only untagged words, or click in the tag and press Tag to change it.", "warn"]]);
  assert.equal(visual().innerHTML, html);
  assert.deepEqual(native?.encodeState(), before);
  show.mock.restore();
}
export const shortcut = cell => cell.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "L", ctrlKey: true, shiftKey: true }));
export const audioCell = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
export function changeShown() {
  const field = document.querySelector(".tag-field.is-change");
  return field ? { cat: field.querySelector(".tag-field-kind.is-on")?.getAttribute("data-tag-cat"), name: fieldInput().value } : null;
}
export function pickKind(cat) {
  document.querySelector(`.tag-field .tag-field-kind[data-tag-cat="${cat}"]`).click();
  assert.equal(document.querySelector(".tag-field"), null, "the change field closes");
}
export function changedHtml(html, cat) {
  return html.replaceAll('data-tag-cat="prop"', `data-tag-cat="${cat}"`);
}
export const steps = (cat, words) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="footstep">${words}</span>`;
export const KEPT_BOTH = ["Joined the beats and kept both visuals.", "ok"];
