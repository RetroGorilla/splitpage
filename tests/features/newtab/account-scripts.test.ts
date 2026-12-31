import test from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { createAccountScripts } from "../../../src/features/newtab/account-scripts.ts";
import type { AccountScriptRow, AccountScriptsView } from "../../../src/features/newtab/ports.ts";

const win = jsdomWindow() as unknown as Window & typeof globalThis;
Object.assign(globalThis, { window: win, document: win.document });

const row = (key: string, more: Partial<AccountScriptRow> = {}): AccountScriptRow =>
  ({ key, title: key, level: "owner", at: null, openId: "shared:" + key, ...more });

function mount(t: test.TestContext, first: AccountScriptsView | null) {
  win.document.body.innerHTML = '<div class="newtab-main"><section id="newtab-recents"></section></div>';
  const main = win.document.querySelector<HTMLElement>(".newtab-main");
  assert.ok(main);
  let next = first, loads = 0, changes = 0, shown = true, accountChanged = () => {};
  const section = createAccountScripts({ main, shown: () => shown, changed: () => { changes++; }, source: {
    load: async show => { loads++; show(next); }, join: () => {},
    onAccountChange: listener => { accountChanged = listener; return () => { accountChanged = () => {}; }; }
  } });
  t.after(section.dispose);
  return { section, main, answer: (view: AccountScriptsView | null) => { next = view; }, hide: () => { shown = false; },
    loads: () => loads, changes: () => changes, accountChanged: () => { accountChanged(); },
    titles: () => Array.from(main.querySelectorAll("#newtab-shared-list .newtab-recent-title"), item => item.textContent),
    search(value: string) {
      const box = main.querySelector("input") as HTMLInputElement;
      box.value = value;
      box.dispatchEvent(new win.Event("input", { bubbles: true }));
      return box;
    } };
}

test("rows show a role only when it is not the owner's and say how each script opens", async t => {
  const m = mount(t, { offline: false, scripts: [row("mine"), row("theirs", { level: "editor", openId: null }),
    row("read", { level: "viewer", openId: null }), row("guest", { level: null, title: "<b>" })] });
  await m.section.refresh();
  const rows = Array.from(m.main.querySelectorAll("#newtab-shared-list .newtab-recent-open"));
  assert.deepEqual(rows.map(item => item.querySelector(".newtab-shared-meta")?.textContent), [undefined, "Editor", "Viewer", "Only on this device"]);
  assert.deepEqual(rows.map(item => [item.getAttribute("data-newtab-action"), item.getAttribute("data-file-id") ?? item.getAttribute("data-script")]), [
    ["open-recent", "shared:mine"], ["join-account-script", "theirs"], ["join-account-script", "read"], ["open-recent", "shared:guest"]]);
  assert.equal(m.titles()[3], "<b>");
  assert.equal(m.main.classList.contains("has-shared"), true);
  assert.equal(m.changes(), 1);
});

test("offline, only the scripts on this device can be opened", async t => {
  const m = mount(t, { offline: true, scripts: [row("here"), row("away", { level: "editor", openId: null })] });
  await m.section.refresh();
  const [here, away] = Array.from(m.main.querySelectorAll("#newtab-shared-list button"));
  assert.match(m.main.querySelector("#newtab-shared-note")?.textContent ?? "", /^Offline/);
  assert.equal(here?.getAttribute("data-newtab-action"), "open-recent");
  assert.equal(away?.getAttribute("aria-disabled"), "true");
  assert.equal(away?.hasAttribute("data-newtab-action"), false);
  assert.match(away?.textContent ?? "", /Needs a connection/);
});

test("search narrows by title, survives a refresh, and clears before anything else closes", async t => {
  const m = mount(t, { offline: false, scripts: [row("Desk tour"), row("Holiday"), row("none", { title: "" })] });
  await m.section.refresh();
  const box = m.search(" DESK ");
  assert.deepEqual(m.titles(), ["Desk tour"]);
  await m.section.refresh();
  assert.deepEqual(m.titles(), ["Desk tour"]);
  m.search("untitled");
  assert.deepEqual(m.titles(), ["Untitled Script"]);
  m.search("zzz");
  assert.match(m.main.textContent, /No shared scripts match/);
  assert.equal(m.section.clearSearch(win.document.body), false);
  assert.equal(m.section.clearSearch(box), true);
  assert.equal(m.titles().length, 3);
  assert.equal(m.section.clearSearch(box), false);
});

test("a refresh keeps the focused row, and rows that did not change are not rebuilt", async t => {
  const m = mount(t, { offline: false, scripts: [row("one"), row("two", { openId: null })] });
  await m.section.refresh();
  const two = m.main.querySelectorAll<HTMLElement>("#newtab-shared-list button")[1];
  two?.focus();
  await m.section.refresh();
  assert.equal(win.document.activeElement, two);
  m.answer({ offline: false, scripts: [row("three"), row("two")] });
  await m.section.refresh();
  assert.equal(win.document.activeElement?.getAttribute("data-file-id"), "shared:two");
});

test("coming back online or back to the page refreshes a visible list", async t => {
  const m = mount(t, { offline: false, scripts: [] });
  win.dispatchEvent(new win.Event("online"));
  win.document.dispatchEvent(new win.Event("visibilitychange"));
  assert.equal(m.loads(), 2);
  m.hide();
  win.dispatchEvent(new win.Event("online"));
  assert.equal(m.loads(), 2);
});

test("an account change refreshes a visible list, and signing out takes the section away", async t => {
  const m = mount(t, { offline: false, scripts: [] });
  await m.section.refresh();
  assert.match(m.main.textContent, /Nothing shared yet/);
  m.answer(null);
  m.accountChanged();
  await Promise.resolve();
  assert.equal(m.main.querySelector<HTMLElement>("#newtab-shared")?.hidden, true);
  assert.equal(m.section.showing(), false);
  m.hide();
  m.accountChanged();
  assert.equal(m.loads(), 2);
});

test("a slower earlier load does not replace a later one, and disposal leaves nothing behind", async () => {
  win.document.body.innerHTML = '<div class="newtab-main"></div>';
  const main = win.document.querySelector<HTMLElement>(".newtab-main");
  assert.ok(main);
  const shows: ((view: AccountScriptsView | null) => void)[] = [];
  const section = createAccountScripts({ main, shown: () => true, changed: () => {}, source: {
    load: async show => { shows.push(show); }, join: () => {}, onAccountChange: () => () => {} } });
  await section.refresh();
  await section.refresh();
  shows[1]?.({ offline: false, scripts: [row("later")] });
  shows[0]?.({ offline: false, scripts: [row("earlier")] });
  assert.equal(main.querySelector(".newtab-recent-title")?.textContent, "later");
  section.dispose();
  shows[1]?.(null);
  assert.equal(main.innerHTML, "");
  assert.equal(main.classList.contains("has-shared"), false);
});
