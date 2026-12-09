import test from "node:test";
import assert from "node:assert/strict";
import { mountPhoneBar } from "../../../src/features/notices/phone-bar.ts";
import { heldTimers, viewHarness } from "../view-harness.ts";

test("the Script tab gives up its current state to an open Beat panel and closes it when tapped", { timeout: 5000 }, async t => {
  const h = viewHarness();
  t.after(() => h.window.close());
  for (const [name, value] of Object.entries({ Element: h.window.Element, MutationObserver: h.window.MutationObserver })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name); });
  }
  const owner = mountPhoneBar({ window: h.window });
  t.after(owner.dispose);
  const script = h.document.querySelector<HTMLElement>('.phone-tab[data-for="script"]');
  assert.ok(script);
  assert.equal(script.getAttribute("aria-current"), "page");

  const panel = h.el("beat-panel");
  t.mock.method(h.el("beat-panel-close"), "click", () => { panel.hidden = true; });
  panel.hidden = false;
  await Promise.resolve();
  const currentWhileOpen = script.getAttribute("aria-current");
  script.click();
  await Promise.resolve();

  assert.deepEqual({ currentWhileOpen, closed: panel.hidden, current: script.getAttribute("aria-current") },
    { currentWhileOpen: null, closed: true, current: "page" });
});

test("phone bar: dispose removes the listener, disconnects the observer and leaves no timers", (t) => {
  const h = viewHarness();
  t.after(() => h.window.close());
  const notifications: (() => void)[] = [];
  let disconnected = 0;
  const observed: Node[] = [];
  class Observer {
    constructor(callback: () => void) { notifications.push(callback); }
    observe(node: Node): void { observed.push(node); }
    disconnect(): void { disconnected++; }
  }
  for (const [name, value] of Object.entries({ Element: h.window.Element, MutationObserver: Observer })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name); });
  }
  const timers = heldTimers(h.window, 180);
  t.after(() => timers.dispose());
  const owner = mountPhoneBar({ window: h.window });
  assert.deepEqual(h.entries.map((entry) => entry.key), ["phone-bar:click/B"]);
  assert.ok(observed.includes(h.el("production-panel")));
  assert.ok(observed.includes(h.el("production-badge")));
  const tab = h.document.querySelector<HTMLElement>('.phone-tab[data-for="btn-production"]');
  assert.ok(tab);
  let clicks = 0;
  t.mock.method(h.el("btn-production"), "click", (): void => { clicks++; });
  h.fire(tab, "click");
  assert.equal(clicks, 1);
  h.el("production-badge").hidden = false;
  h.el("production-badge").textContent = "2";
  const notify = notifications[0];
  assert.ok(notify);
  notify();
  const count = tab.querySelector<HTMLElement>(".phone-tab-count");
  assert.ok(count);
  assert.equal(count.textContent, "2");
  assert.match(tab.getAttribute("aria-label") ?? "", /2 items$/);
  assert.ok(observed.includes(h.el("workspace")));
  const script = h.document.querySelector<HTMLElement>('.phone-tab[data-for="script"]');
  assert.ok(script);
  h.el("workspace").hidden = false;
  notify();
  assert.equal(tab.getAttribute("aria-current"), "page");
  assert.equal(script.hasAttribute("aria-current"), false);
  let splits = 0;
  t.mock.method(h.el("btn-split"), "click", (): void => { splits++; h.el("workspace").hidden = true; });
  h.fire(script, "click");
  assert.equal(splits, 1);
  notify();
  assert.equal(tab.hasAttribute("aria-current"), false);
  assert.equal(script.getAttribute("aria-current"), "page");
  owner.dispose();
  owner.dispose();
  assert.equal(h.entries.length, 0);
  assert.equal(disconnected, 1);
  assert.equal(timers.pending.size, 0);
  h.fire(tab, "click");
  assert.equal(clicks, 1);
  h.el("production-badge").textContent = "3";
  notify();
  assert.equal(count.textContent, "2");
});
