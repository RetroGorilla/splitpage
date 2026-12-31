import test from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { createAccountScripts } from "../../../src/features/newtab/account-scripts.ts";
import { fakeNotices } from "../fakes.ts";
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
  const { notices, shown: said } = fakeNotices();
  const asked: string[] = [], calls: string[] = [];
  const answers = { copy: "sent" as "sent" | "unsent" | "open" | "failed", standing: "listed" as "listed" | "gone" | "unknown", removed: true, left: "left" as "left" | "offline" | "failed", confirmed: true };
  const section = createAccountScripts({ main, shown: () => shown, changed: () => { changes++; },
    notices, confirm: message => { asked.push(message); return answers.confirmed; }, source: {
    async checkCopy(key) {
      calls.push("check " + key);
      const { copy } = answers;
      return copy === "open" || copy === "failed" ? copy
        : { sent: copy === "sent", remove: async () => { calls.push("remove " + key); return answers.removed; } };
    },
    standing: async key => { calls.push("standing " + key); return answers.standing; },
    leave: async key => { calls.push("leave " + key); return answers.left; },
    load: async show => { loads++; show(next); }, join: () => {},
    onAccountChange: listener => { accountChanged = listener; return () => { accountChanged = () => {}; }; }
  } });
  t.after(section.dispose);
  const menuItems = () => Array.from(main.querySelectorAll<HTMLElement>(".newtab-menu:not([hidden]) button"));
  const openMenu = (key: string) => { main.querySelector<HTMLElement>('[data-script-menu="' + key + '"]')?.click(); return menuItems().map(item => item.textContent); };
  async function choose(key: string, label: string) {
    openMenu(key);
    said.length = asked.length = calls.length = 0;
    const item = menuItems().find(button => button.textContent === label);
    assert.ok(item, label);
    item.click();
    await new Promise(resolve => setTimeout(resolve));
    return { calls: [...calls], asked: asked.join(" "), said: said.map(notice => notice.message).join(" ") };
  }
  return { section, main, answers, openMenu, choose, answer: (view: AccountScriptsView | null) => { next = view; }, hide: () => { shown = false; },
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
  const [here, away] = Array.from(m.main.querySelectorAll("#newtab-shared-list .newtab-recent-open"));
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
  const two = m.main.querySelectorAll<HTMLElement>("#newtab-shared-list .newtab-recent-open")[1];
  two?.focus();
  await m.section.refresh();
  assert.equal(win.document.activeElement, two);
  m.answer({ offline: false, scripts: [row("three"), row("two")] });
  await m.section.refresh();
  assert.equal(win.document.activeElement?.getAttribute("data-file-id"), "shared:two");
});

test("each script offers only what its role and this device allow", async t => {
  const scripts = [row("mine"), row("mine-away", { openId: null }), row("edit", { level: "editor" }),
    row("view-away", { level: "viewer", openId: null }), row("guest", { level: null })];
  const m = mount(t, { offline: false, scripts });
  await m.section.refresh();
  assert.deepEqual(m.openMenu("mine"), ["Open to stop sharing", "Remove from this device"]);
  assert.deepEqual(m.openMenu("mine-away"), ["Open to stop sharing"]);
  assert.deepEqual(m.openMenu("edit"), ["Remove from this device", "Leave script…"]);
  assert.deepEqual(m.openMenu("view-away"), ["Leave script…"]);
  assert.deepEqual(m.openMenu("guest"), ["Remove from this device"]);
  m.answer({ offline: true, scripts });
  await m.section.refresh();
  assert.equal(m.main.querySelector('[data-script-menu="mine-away"]'), null);
});

test("removing a sent copy asks nothing, and a warning comes first when changes or the way back would be lost", async t => {
  const m = mount(t, { offline: false, scripts: [row("mine"), row("guest", { level: null })] });
  await m.section.refresh();
  let done = await m.choose("mine", "Remove from this device");
  assert.deepEqual([done.calls, done.asked], [["check mine", "standing mine", "remove mine"], ""]);
  assert.match(done.said, /still in your shared scripts/);

  m.answers.copy = "unsent";
  m.answers.confirmed = false;
  done = await m.choose("mine", "Remove from this device");
  assert.deepEqual([done.calls, done.said], [["check mine", "standing mine"], ""]);
  assert.match(done.asked, /changes to “mine” may be only on this device/);
  m.answers.copy = "sent";
  for (const [standing, warning] of [["gone", /not in your account's list/], ["unknown", /Could not check that/]] as const) {
    m.answers.standing = standing;
    done = await m.choose("mine", "Remove from this device");
    assert.deepEqual(done.calls, ["check mine", "standing mine"], "a row from an older list is not proof that the script is still shared");
    assert.match(done.asked, warning);
    m.answers.confirmed = true;
    assert.doesNotMatch((await m.choose("mine", "Remove from this device")).said, /still in your/);
    m.answers.confirmed = false;
  }
  done = await m.choose("guest", "Remove from this device");
  assert.deepEqual(done.calls, ["check guest"]);
  assert.match(done.asked, /not in your account's list/);
  m.answers.confirmed = true;
  done = await m.choose("guest", "Remove from this device");
  assert.deepEqual([done.calls, done.said], [["check guest", "remove guest"], "Removed “guest” from this device."]);
});

test("a script that is open or cannot be checked is neither removed nor left", async t => {
  const m = mount(t, { offline: false, scripts: [row("edit", { level: "editor" })] });
  await m.section.refresh();
  for (const [copy, said] of [["open", /open on this device/], ["failed", /Could not check/]] as const) {
    m.answers.copy = copy;
    for (const label of ["Remove from this device", "Leave script…"]) {
      const done = await m.choose("edit", label);
      assert.deepEqual([done.calls, done.asked], [["check edit"], ""]);
      assert.match(done.said, said);
    }
  }
});

test("leaving always asks, deletes the copy only once the membership has ended, and reports what did not work", async t => {
  const m = mount(t, { offline: false, scripts: [row("edit", { level: "editor" }), row("away", { level: "viewer", openId: null })] });
  await m.section.refresh();
  m.answers.confirmed = false;
  assert.deepEqual((await m.choose("edit", "Leave script…")).calls, ["check edit", "standing edit"]);
  m.answers.confirmed = true;
  m.answers.copy = "unsent";
  let done = await m.choose("edit", "Leave script…");
  assert.deepEqual([done.calls, done.said], [["check edit", "standing edit", "leave edit", "remove edit"], "You left “edit”."]);
  assert.match(done.asked, /may be only on this device, and would be lost/);
  for (const [left, said] of [["offline", /Could not confirm/], ["failed", /Could not leave/]] as const) {
    m.answers.left = left;
    done = await m.choose("edit", "Leave script…");
    assert.deepEqual(done.calls, ["check edit", "standing edit", "leave edit"], "the copy stays while the membership does");
    assert.match(done.said, said);
  }
  m.answers.left = "left";
  m.answers.removed = false;
  assert.match((await m.choose("edit", "Leave script…")).said, /still on this device/);
  done = await m.choose("away", "Leave script…");
  assert.deepEqual([done.calls, done.said], [["leave away"], "You left “away”."]);
  assert.doesNotMatch(done.asked, /copy on this device/);
});

test("the menu follows its row through a refresh, and an owner's script opens instead of stopping from the list", async t => {
  const m = mount(t, { offline: false, scripts: [row("one"), row("two")] });
  await m.section.refresh();
  m.openMenu("two");
  m.answer({ offline: false, scripts: [row("two"), row("one"), row("three")] });
  await m.section.refresh();
  assert.equal(m.main.querySelector('[data-script-menu="two"]')?.getAttribute("aria-expanded"), "true");
  m.answer({ offline: false, scripts: [row("one")] });
  await m.section.refresh();
  assert.equal(m.main.querySelector<HTMLElement>(".newtab-menu")?.hidden, true);
  let opened = 0;
  m.main.querySelector(".newtab-recent-open")?.addEventListener("click", () => { opened++; });
  assert.deepEqual((await m.choose("one", "Open to stop sharing")).calls, []);
  assert.equal(opened, 1);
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
  const section = createAccountScripts({ main, shown: () => true, changed: () => {}, notices: fakeNotices().notices, confirm: () => false, source: {
    checkCopy: async () => "failed", standing: async () => "unknown", leave: async () => "failed",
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
