import { saveChanges } from "../bootstrap/wiring/save-owners.ts";
import { liveSession } from "../bootstrap/wiring/session-owner.ts";
import { undoOwner } from "../bootstrap/wiring/undo.ts";

export const removals = [];

export function chromiumRemoval(run) {
  const proto = window.Element.prototype;
  const nodeProto = window.Node.prototype;
  const inner = Object.getOwnPropertyDescriptor(proto, "innerHTML");
  const replaceChild = nodeProto.replaceChild;
  const removeChild = nodeProto.removeChild;
  const insertBefore = nodeProto.insertBefore;
  const appendChild = nodeProto.appendChild;
  function leaving(subtree) {
    const active = document.activeElement;
    if (!active || active === document.body || !subtree || !subtree.contains || !subtree.contains(active)) return;
    removals.push({ id: active.getAttribute && active.getAttribute("data-id"), writer: !!active.closest("#writer-doc"), connected: active.isConnected, text: active.textContent });
    active.dispatchEvent(new window.FocusEvent("blur"));
    active.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
  }
  Object.defineProperty(proto, "innerHTML", {
    configurable: true,
    get() { return inner.get.call(this); },
    set(value) {
      const active = document.activeElement;
      if (active && active !== this && this.contains(active)) leaving(this);
      inner.set.call(this, value);
    }
  });
  nodeProto.replaceChild = function (fresh, old) { leaving(old); return replaceChild.call(this, fresh, old); };
  nodeProto.removeChild = function (child) { leaving(child); return removeChild.call(this, child); };
  nodeProto.insertBefore = function (child, ref) { if (child.isConnected) leaving(child); return insertBefore.call(this, child, ref); };
  nodeProto.appendChild = function (child) { if (child.isConnected) leaving(child); return appendChild.call(this, child); };
  removals.length = 0;
  try {
    return run();
  } finally {
    Object.defineProperty(proto, "innerHTML", inner);
    nodeProto.replaceChild = replaceChild;
    nodeProto.removeChild = removeChild;
    nodeProto.insertBefore = insertBefore;
    nodeProto.appendChild = appendChild;
  }
}

export const observing = (published, ...alsoCleared) => (run) => {
  undoOwner().flush();
  const session = liveSession();
  const seq = saveChanges(), generation = session.generation(), sizes = undoOwner().sizes();
  for (const list of [published, ...alsoCleared]) list.length = 0;
  const value = chromiumRemoval(run);
  undoOwner().flush();
  return {
    value: value,
    edits: published.filter((k) => k === "edit").length,
    seq: saveChanges() - seq,
    generation: session.generation() - generation,
    undo: undoOwner().sizes().undo - sizes.undo
  };
};

export const NO_EDIT = { edits: 0, seq: 0, generation: 0, undo: 0 };
export const noEdit = (got) => ({ edits: got.edits, seq: got.seq, generation: got.generation, undo: got.undo });
