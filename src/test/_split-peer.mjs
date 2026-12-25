import assert from "node:assert/strict";

export function compose(node, stage, data = "") {
  node.dispatchEvent(new window.CompositionEvent("composition" + stage, { bubbles: true, data }));
}

export function startPreedit(node, text) {
  compose(node, "start");
  compose(node, "update", text);
  const range = document.getSelection().getRangeAt(0);
  const before = new window.InputEvent("beforeinput", {
    bubbles: true, cancelable: false, inputType: "insertCompositionText", data: text, isComposing: true
  });
  Object.defineProperty(before, "getTargetRanges", { value: () => [range.cloneRange()] });
  assert.equal(node.dispatchEvent(before), true);
  const inserted = document.createTextNode(text);
  range.insertNode(inserted);
  document.getSelection().collapse(inserted, text.length);
  node.dispatchEvent(new window.InputEvent("input", {
    bubbles: true, inputType: "insertCompositionText", data: text, isComposing: true
  }));
}

export function typePQ(peer) {
  const packets = [];
  const stop = peer.subscribeLocalUpdates(bytes => packets.push(bytes));
  for (const [offset, letter] of [[0, "P"], [1, "Q"]]) {
    const at = peer.commands.anchorText({ beat: "r2", cell: "narration" }, offset);
    assert.equal(at.kind, "anchored");
    assert.equal(peer.commands.typeText(at.range, letter, {}).kind, "written");
  }
  stop();
  return packets;
}
