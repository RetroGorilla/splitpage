import assert from "node:assert/strict";
import test from "node:test";
import { box, hook, need, nextTurn, open, peerSet, pressEnter, script, SHARED, settle, shotOf, type } from "./_open-boxes.mjs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { replay } from "./_m4-solo.mjs";

test("a shot two people renamed at once keeps its note and place in the side panel through both people's Undo", async t => {
  const source = script("Two names");
  source.brollShots.push({ id: "b2", name: "Dock", origin: "script", status: "shot", notes: "Keep it low", location: "Pier" });
  await open(t, SHARED, source);
  const name = box("the B-roll side panel name of a shot in the script");
  name.show();
  need(name.box).select();
  hook.nativePeer.hold();
  assert.equal(hook.nativePeer.registry({ kind: "renameScriptShot", id: "b2", rowId: "r2", previous: "Dock", name: "Lighthouse" }).kind, "written");
  type("Quay");
  pressEnter(name.box);
  await nextTurn();
  hook.nativePeer.deliver();
  await settle();
  const kept = () => {
    const { app, peer } = hook.read();
    assert.deepEqual(app, peer);
    const { status, notes, location } = shotOf(currentDocument(), "b2") ?? {};
    assert.deepEqual({ status, notes, location }, { status: "shot", notes: "Keep it low", location: "Pier" });
  };
  kept();
  replay();
  await nextTurn();
  kept();
  assert.equal(hook.nativePeer.undoPeer().kind, "written");
  await nextTurn();
  kept();
  peerSet("shots", "b2", { notes: "Keep it high" });
  await nextTurn();
  assert.equal(shotOf(currentDocument(), "b2").notes, "Keep it high");
});
