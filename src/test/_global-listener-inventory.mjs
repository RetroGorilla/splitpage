import { after } from "node:test";

function labelOf(target) {
  if (target === window) return "window";
  if (target === document) return "document";
  if (target.id) return "#" + target.id;
  if (target.tagName) {
    const classes = typeof target.className === "string" ? target.className.trim().split(/\s+/).filter(Boolean) : [];
    return target.tagName.toLowerCase() + classes.map((c) => "." + c).join("");
  }
  return target.constructor.name;
}

function minus(a, b) {
  const out = {};
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const d = (a.get(key) ?? 0) - (b.get(key) ?? 0);
    if (d) out[key] = d;
  }
  return out;
}

export function trackAllListeners() {
  const live = new Map();
  const proto = window.EventTarget.prototype, realAdd = proto.addEventListener, realRemove = proto.removeEventListener;
  const captureOf = (options) => (typeof options === "boolean" ? options : !!(options && options.capture));
  proto.addEventListener = function (type, listener, options) {
    if (listener) {
      let entries = live.get(this);
      if (!entries) live.set(this, entries = []);
      const capture = captureOf(options);
      if (!entries.some((e) => e.type === type && e.capture === capture && e.listener === listener)) entries.push({ type, capture, listener });
    }
    return realAdd.call(this, type, listener, options);
  };
  proto.removeEventListener = function (type, listener, options) {
    const entries = live.get(this);
    if (entries) {
      const capture = captureOf(options);
      const at = entries.findIndex((e) => e.type === type && e.capture === capture && e.listener === listener);
      if (at >= 0) entries.splice(at, 1);
    }
    return realRemove.call(this, type, listener, options);
  };
  after(() => {
    proto.addEventListener = realAdd;
    proto.removeEventListener = realRemove;
  });
  const snapshot = () => {
    const counts = new Map();
    for (const [target, entries] of live) {
      for (const e of entries) {
        const key = `${labelOf(target)} ${e.type}/${e.capture ? "C" : "B"}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return counts;
  };
  return { snapshot, minus };
}

export function trackGlobalListeners() {
  const globalListeners = new Map();
  const listenerProto = window.EventTarget.prototype, realAdd = listenerProto.addEventListener, realRemove = listenerProto.removeEventListener;
  const listenerSlot = (target, type, options) => (target === window ? "window " : "document ") + type
    + ((typeof options === "boolean" ? options : Boolean(options?.capture)) ? "/C" : "/B");
  listenerProto.addEventListener = function (type, listener, options) {
    const signal = options?.signal;
    if ((this === window || this === document) && listener && !signal?.aborted) {
      const slot = listenerSlot(this, type, options);
      if (!globalListeners.has(slot)) globalListeners.set(slot, new Set());
      const listeners = globalListeners.get(slot);
      if (!listeners.has(listener)) {
        listeners.add(listener);
        signal?.addEventListener("abort", () => listeners.delete(listener), { once: true });
      }
    }
    return realAdd.call(this, type, listener, options);
  };
  listenerProto.removeEventListener = function (type, listener, options) {
    if (this === window || this === document) globalListeners.get(listenerSlot(this, type, options))?.delete(listener);
    return realRemove.call(this, type, listener, options);
  };
  const listenerCounts = () => Object.fromEntries([...globalListeners].map(([slot, set]) => [slot, set.size]).filter(([, size]) => size > 0).sort());
  after(() => {
    listenerProto.addEventListener = realAdd;
    listenerProto.removeEventListener = realRemove;
  });
  return listenerCounts;
}
