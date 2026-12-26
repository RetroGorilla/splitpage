import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mountPhoneBar } from "../../../src/features/notices/phone-bar.ts";
import { heldTimers, viewHarness } from "../view-harness.ts";

function installDom(t: TestContext, window: Window & typeof globalThis, observer: unknown = window.MutationObserver): void {
  for (const [name, value] of Object.entries({ Element: window.Element, MutationObserver: observer })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name); });
  }
}

test("the Script tab gives up its current state to an open Beat panel and closes it when tapped", { timeout: 5000 }, async t => {
  const h = viewHarness();
  t.after(() => h.window.close());
  installDom(t, h.window);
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

test("Script owns both modes, resumes Write from a panel and stays current if Write refuses to close", { timeout: 5000 }, async t => {
  const h = viewHarness();
  t.after(() => h.window.close());
  installDom(t, h.window);
  const owner = mountPhoneBar({ window: h.window });
  t.after(owner.dispose);
  const tab = (name: string): HTMLElement => {
    const found = h.document.querySelector<HTMLElement>('#phone-bar [data-for="' + name + '"]');
    assert.ok(found, name);
    return found;
  };
  const lit = (): (string | null)[] => [...h.document.querySelectorAll('#phone-bar [aria-current="page"]')].map(el => el.getAttribute("data-for"));
  const writer = h.el("writer"), comments = h.el("comments-panel");
  let settles = true;
  const clicks: string[] = [];
  t.mock.method(h.el("btn-write"), "click", () => { clicks.push("write"); writer.hidden = false; });
  t.mock.method(h.el("wr-close"), "click", () => { clicks.push("close"); if (settles) writer.hidden = true; });
  t.mock.method(h.el("btn-sidekick"), "click", () => { clicks.push("beat"); h.el("beat-panel").hidden = false; });
  t.mock.method(h.el("beat-panel-close"), "click", () => { h.el("beat-panel").hidden = true; });
  t.mock.method(h.el("btn-comments"), "click", () => { clicks.push("comments"); comments.hidden = !comments.hidden; });
  t.mock.method(h.el("comments-panel-close"), "click", () => { comments.hidden = true; });

  const split = h.el("phone-modes").querySelector<HTMLElement>('[data-mode="split"]');
  const write = h.el("phone-modes").querySelector<HTMLElement>('[data-mode="write"]');
  assert.ok(split && write);
  assert.equal(split.getAttribute("aria-pressed"), "true");
  write.click();
  await Promise.resolve();
  assert.deepEqual(lit(), ["script"]);
  assert.equal(write.getAttribute("aria-pressed"), "true");
  tab("script").click();
  assert.equal(writer.hidden, false);
  split.click();
  await Promise.resolve();
  assert.deepEqual([writer.hidden, lit()], [true, ["script"]]);

  writer.hidden = false;
  clicks.length = 0;
  tab("btn-sidekick").click();
  assert.deepEqual([clicks, h.document.activeElement === h.el("phone-more")], [["close", "beat"], true]);
  await Promise.resolve();
  assert.equal(tab("script").hasAttribute("popovertarget"), false);
  tab("script").click();
  await Promise.resolve();
  assert.deepEqual([clicks, writer.hidden, lit()], [["close", "beat", "write"], false, ["script"]]);

  writer.hidden = false;
  comments.hidden = false;
  await Promise.resolve();
  assert.deepEqual(lit(), ["btn-comments"]);
  assert.equal(h.el("phone-more").getAttribute("aria-label"), "More, Comments");
  assert.equal(tab("btn-comments").parentElement, h.el("phone-views"));
  tab("script").click();
  await Promise.resolve();
  assert.deepEqual([writer.hidden, comments.hidden, lit()], [false, true, ["script"]]);
  comments.hidden = false;
  clicks.length = 0;
  tab("btn-comments").click();
  assert.deepEqual([writer.hidden, comments.hidden, clicks], [false, true, ["comments"]]);

  settles = false;
  clicks.length = 0;
  tab("btn-sidekick").click();
  await Promise.resolve();
  assert.deepEqual([clicks, lit()], [["close"], ["script"]]);
});

test("More and Comments both reflect the open comment count, including while another view is current", async t => {
  const h = viewHarness();
  t.after(() => h.window.close());
  installDom(t, h.window);
  const owner = mountPhoneBar({ window: h.window });
  t.after(owner.dispose);
  const more = h.el("phone-more");
  const badge = h.el("comments-badge");
  const counts = h.el("phone-bar").querySelectorAll<HTMLElement>('[data-badge="comments-badge"] .phone-tab-count');
  assert.equal(counts.length, 2);
  badge.hidden = false;
  badge.textContent = "1";
  await Promise.resolve();
  assert.equal(more.getAttribute("aria-label"), "More, 1 open comment");
  assert.ok([...counts].every(count => !count.hidden && count.textContent === "1"));
  h.el("beat-panel").hidden = false;
  badge.textContent = "99+";
  await Promise.resolve();
  assert.equal(more.getAttribute("aria-label"), "More, Beat, 99+ open comments");
  assert.ok([...counts].every(count => !count.hidden && count.textContent === "99+"));
  badge.hidden = true;
  await Promise.resolve();
  assert.equal(more.getAttribute("aria-label"), "More, Beat");
  assert.ok([...counts].every(count => count.hidden));
  h.el("beat-panel").hidden = true;
  for (const panel of ["gear-panel", "broll-panel", "production-panel"]) {
    h.el(panel).hidden = false;
    await Promise.resolve();
    assert.equal(more.hasAttribute("aria-label"), false);
    assert.equal(h.el("phone-bar").querySelector('[aria-current]')?.getAttribute("data-for"), "btn-production");
    h.el(panel).hidden = true;
  }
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
  installDom(t, h.window, Observer);
  const timers = heldTimers(h.window, 180);
  t.after(() => timers.dispose());
  const owner = mountPhoneBar({ window: h.window });
  assert.deepEqual(h.entries.map((entry) => entry.key), ["phone-bar:click/B", "document:keydown/C"]);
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
