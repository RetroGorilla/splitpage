import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

const require = createRequire(import.meta.url);
const { createWindowReveal } = require("../window-reveal.ts");

let nextId = 0;

let desk;

function window_() {
  const win = new EventEmitter();
  win.id = ++nextId;
  win.destroyed = false;
  win.isDestroyed = () => win.destroyed;
  const take = () => {
    if (desk.focused !== win) desk.taken.push(win.id);
    desk.focused = win;
  };
  win.maximized = false;
  win.maximize = () => { win.maximized = true; take(); };
  win.show = () => { desk.shows.push([win.id, win.maximized]); take(); desk.top = win; };
  win.showInactive = () => { desk.shows.push([win.id, win.maximized]); desk.top = win; };
  win.moveTop = () => { desk.top = win; };
  win.focus = take;
  return win;
}

function page() {
  const contents = { throttling: [], asked: 0, destroyed: false };
  contents.isDestroyed = () => contents.destroyed;
  contents.setBackgroundThrottling = (on) => contents.throttling.push(on);
  contents.capturePage = (rect, options) => {
    assert.deepEqual(options, { stayHidden: true });
    contents.asked++;
    return new Promise((resolve, reject) => { contents.painted = resolve; contents.fail = reject; });
  };
  return contents;
}

function fixture(t, throttle = true) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  desk = { shows: [], taken: [], behind: [], focused: null, top: null };
  const made = createWindowReveal({ focused: () => desk.focused, hidden: false, throttle });
  const reveal = { ...made, hold: (win, maximize) => made.hold(win, maximize, () => desk.behind.push(win.id)) };
  return { reveal, shows: desk.shows, reasons: () => reveal.shown().map((entry) => entry.reason) };
}

test("a window that turns up later leaves the focus and the front with the first one shown", async (t) => {
  for (const maximize of [false, true]) {
    await t.test(maximize ? "restored maximized" : "restored", (t) => {
      const { reveal, shows } = fixture(t);
      const slow = window_(), quick = window_();
      reveal.hold(slow, maximize);
      reveal.hold(quick, false);
      slow.emit("ready-to-show");
      quick.emit("ready-to-show");
      reveal.now(quick, "content");
      desk.taken.length = 0;
      t.mock.timers.tick(1500);
      assert.deepEqual(shows, [[quick.id, false], [slow.id, maximize]]);
      assert.equal(desk.focused, quick);
      assert.equal(desk.top, quick);
      assert.deepEqual(desk.taken, maximize ? [slow.id, quick.id] : []);
      assert.deepEqual(desk.behind, [slow.id]);
    });
  }
});

test("the window the person asked for takes the focus and the front, whichever is drawn first", async (t) => {
  for (const askedFirst of [false, true]) {
    await t.test(askedFirst ? "it is drawn first" : "another is drawn first", (t) => {
      const { reveal } = fixture(t);
      const other = window_(), asked = window_();
      reveal.hold(other, false);
      reveal.hold(asked, false);
      assert.equal(reveal.prefer(asked), true);
      for (const win of askedFirst ? [asked, other] : [other, asked]) reveal.now(win, "content");
      assert.equal(desk.focused, asked);
      assert.equal(desk.top, asked);
      assert.deepEqual(desk.taken.filter((id) => id === other.id), []);
      assert.deepEqual(desk.behind, [other.id]);
      assert.equal(reveal.prefer(asked), false);
    });
  }
});

test("the last window asked for keeps the focus, also when it was on screen already", (t) => {
  const { reveal } = fixture(t);
  const open = window_(), waiting = window_();
  reveal.hold(open, false);
  reveal.hold(waiting, false);
  reveal.prefer(waiting);
  reveal.now(open, "content");
  assert.equal(reveal.prefer(open), false);
  open.focus();
  reveal.now(waiting, "content");
  assert.equal(desk.focused, open);
  assert.equal(desk.top, open);
});

test("a later window of a launch takes nothing from another app, and a window opened afterwards is focused", (t) => {
  const { reveal } = fixture(t);
  const first = window_(), second = window_();
  reveal.hold(first, false);
  reveal.hold(second, false);
  reveal.now(first, "content");
  desk.focused = null;
  const opened = window_();
  reveal.hold(opened, false);
  reveal.now(second, "content");
  assert.equal(desk.focused, null);
  reveal.now(opened, "content");
  assert.equal(desk.focused, opened);
});

test("a test build shows no window at all", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  desk = { shows: [], taken: [], focused: null, top: null };
  const reveal = createWindowReveal({ focused: () => null, hidden: true, throttle: true });
  const win = window_();
  reveal.hold(win, true);
  reveal.now(win, "asked");
  assert.deepEqual([desk.shows, desk.taken], [[], []]);
  assert.equal(reveal.shown().length, 1);
});

test("a window is shown once, when both its own page and the tab's page have painted", async (t) => {
  for (const shellFirst of [true, false]) {
    await t.test(shellFirst ? "shell first" : "tab first", async (t) => {
      const { reveal, shows, reasons } = fixture(t);
      const win = window_(), contents = page();
      reveal.hold(win, false);
      if (shellFirst) win.emit("ready-to-show");
      assert.deepEqual(contents.throttling, []);
      reveal.contentReady(win, contents);
      assert.deepEqual(contents.throttling, [false]);
      assert.deepEqual(shows, []);
      contents.painted();
      await setImmediate();
      if (!shellFirst) {
        assert.deepEqual(shows, []);
        win.emit("ready-to-show");
      }
      assert.deepEqual(shows, [[win.id, false]]);
      assert.deepEqual(reasons(), ["content"]);
      assert.deepEqual(contents.throttling, [false, true]);
      reveal.contentReady(win, contents);
      reveal.now(win, "asked");
      t.mock.timers.tick(5000);
      assert.equal(shows.length, 1);
      assert.equal(contents.asked, 1);
    });
  }
});

test("a page that never says it has painted holds the window 1.5 seconds past ready-to-show", (t) => {
  const { reveal, shows, reasons } = fixture(t);
  const win = window_();
  reveal.hold(win, true);
  t.mock.timers.tick(60_000);
  assert.deepEqual(shows, []);
  win.emit("ready-to-show");
  t.mock.timers.tick(1499);
  assert.deepEqual(shows, []);
  t.mock.timers.tick(1);
  assert.deepEqual(shows, [[win.id, true]]);
  assert.deepEqual(reasons(), ["fallback"]);
  assert.equal(reveal.waiting(win), false);
});

test("a capture that fails is asked for again until the page has drawn", async (t) => {
  const { reveal, shows } = fixture(t);
  const win = window_(), contents = page();
  reveal.hold(win, false);
  win.emit("ready-to-show");
  reveal.contentReady(win, contents);
  contents.fail(new Error("no surface yet"));
  await setImmediate();
  assert.equal(contents.asked, 1);
  t.mock.timers.tick(16);
  assert.equal(contents.asked, 2);
  contents.painted();
  await setImmediate();
  assert.equal(shows.length, 1);
});

test("a page is woken once it has loaded, before it says it is ready, and drawn then", async (t) => {
  const { reveal, shows } = fixture(t);
  const win = window_(), contents = page();
  reveal.warm(win, contents);
  assert.deepEqual([contents.throttling, contents.asked], [[], 0]);
  reveal.hold(win, false);
  reveal.warm(win, contents);
  reveal.warm(win, contents);
  assert.deepEqual([contents.throttling, contents.asked], [[false], 1]);
  contents.fail(new Error("no surface yet"));
  await setImmediate();
  win.emit("ready-to-show");
  assert.deepEqual(shows, []);
});

test("a failed page, a question and a second start show the window at once", (t) => {
  const { reveal, shows, reasons } = fixture(t);
  const failed = window_();
  reveal.hold(failed, false);
  reveal.now(failed, "failed");
  const first = window_(), second = window_();
  reveal.hold(first, false);
  reveal.hold(second, false);
  reveal.all("dialog");
  assert.deepEqual(shows.map(([id]) => id), [failed.id, first.id, second.id]);
  assert.deepEqual(reasons(), ["failed", "dialog", "dialog"]);
});

test("a second start before the windows exist shows them as soon as their own page is ready", (t) => {
  const { reveal, shows, reasons } = fixture(t);
  reveal.hurry();
  const win = window_();
  reveal.hold(win, false);
  assert.deepEqual(shows, []);
  win.emit("ready-to-show");
  assert.deepEqual(shows, [[win.id, false]]);
  assert.deepEqual(reasons(), ["asked"]);
});

test("a second start during launch hurries only the windows of that launch", (t) => {
  const { reveal, shows, reasons } = fixture(t);
  reveal.hurry();
  const launched = window_(), later = window_();
  reveal.hold(launched, false);
  reveal.hurry(false);
  reveal.hold(later, false);
  launched.emit("ready-to-show");
  later.emit("ready-to-show");
  assert.deepEqual(shows.map(([id]) => id), [launched.id]);
  t.mock.timers.tick(1500);
  assert.deepEqual(reasons(), ["asked", "fallback"]);
});

test("a window closed or destroyed while waiting is never shown", (t) => {
  const { reveal, shows } = fixture(t);
  const closed = window_(), destroyed = window_();
  reveal.hold(closed, false);
  reveal.hold(destroyed, false);
  closed.emit("ready-to-show");
  closed.emit("closed");
  destroyed.destroyed = true;
  reveal.all("asked");
  t.mock.timers.tick(5000);
  assert.deepEqual(shows, []);
});

test("a build that never throttles its pages is left that way", (t) => {
  const { reveal } = fixture(t, false);
  const win = window_(), contents = page();
  reveal.hold(win, false);
  reveal.contentReady(win, contents);
  reveal.now(win, "asked");
  assert.deepEqual(contents.throttling, [false]);
});
