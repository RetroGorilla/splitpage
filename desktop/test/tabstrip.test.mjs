import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const css = readFileSync(new URL("../tabstrip/tabstrip.css", import.meta.url), "utf8");
const script = readFileSync(new URL("../tabstrip/tabstrip.js", import.meta.url), "utf8");
const state = {
  windowId: "window-a", activeTabId: "a".repeat(32),
  tabs: [
    { tabId: "a".repeat(32), title: "<First>", dirty: true, crashed: false, fullPathForTooltip: null },
    { tabId: "b".repeat(32), title: "Second", dirty: false, crashed: true, fullPathForTooltip: "C:/second.splitpage" }
  ]
};

async function page({ bridge = true, overlay = null, before = null } = {}) {
  const dom = new JSDOM('<!doctype html><div id="tabstrip"></div>', { runScripts: "outside-only" });
  const calls = [];
  let changed;
  if (bridge) {
    dom.window.splitpageTabStrip = {
      windowId: state.windowId, platform: "win32",
      getShellState: () => Promise.resolve(state),
      onShellStateChanged: callback => { changed = callback; }
    };
    for (const name of ["newTab", "activateTab", "closeTab", "reorderTab", "moveTabHere", "tearOffToNewWindow", "openTabMenu"]) {
      dom.window.splitpageTabStrip[name] = (...args) => { calls.push([name, ...args]); };
    }
  }
  const announced = [];
  let heard;
  dom.window.BroadcastChannel = class {
    addEventListener(_type, listener) { heard = listener; }
    postMessage(value) { announced.push(value); }
  };
  if (overlay) Object.defineProperty(dom.window.navigator, "windowControlsOverlay", { value: overlay(dom.window) });
  before?.(dom.window);
  dom.window.eval(script);
  await new Promise(resolve => setImmediate(resolve));
  return { dom, calls, announced, hear: value => heard({ data: value }), change: next => changed(next) };
}

function drag(window, target, type, data, fields = {}) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: data });
  for (const [key, value] of Object.entries(fields)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
}

{
  const { dom } = await page({ bridge: false });
  try { assert.equal(dom.window.document.querySelector("#tabstrip").children.length, 0); }
  finally { dom.window.close(); }
}

{
  const { dom, calls, change } = await page();
  try {
    const document = dom.window.document;
    const tabs = document.querySelectorAll(".tab");
    assert.equal(tabs.length, 2);
    assert.equal(tabs[0].querySelector(".tab__title").textContent, "<First>");
    assert.equal(tabs[0].getAttribute("aria-selected"), "true");
    assert.ok(tabs[0].querySelector(".tab__dot"));
    assert.ok(tabs[1].querySelector(".tab__broken"));
    assert.match(tabs[1].title, /^C:\/second\.splitpage/);
    document.querySelector(".tabstrip__new").click();
    tabs[0].click();
    tabs[0].querySelector(".tab__close").click();
    tabs[1].dispatchEvent(new dom.window.MouseEvent("auxclick", { button: 1 }));
    assert.deepEqual(calls, [["newTab"], ["activateTab", state.tabs[0].tabId], ["closeTab", state.tabs[0].tabId], ["closeTab", state.tabs[1].tabId]]);
    assert.equal(document.documentElement.style.getPropertyValue("--titlebar-inset"), "150px");
    change(null);
    assert.equal(document.querySelectorAll(".tab").length, 0);
  } finally { dom.window.close(); }
}

{
  const { dom, calls } = await page();
  try {
    const target = dom.window.document.querySelector(".tabstrip__tabs");
    const drop = payload => drag(dom.window, target, "drop", { getData: () => payload }, { clientX: 0 });
    drop(JSON.stringify({ tabId: state.tabs[0].tabId, sourceWindowId: state.windowId }));
    drop(JSON.stringify({ tabId: state.tabs[1].tabId, sourceWindowId: "window-b" }));
    drop(JSON.stringify({ tabId: 42, sourceWindowId: state.windowId }));
    drop(JSON.stringify({ tabId: { unexpected: true }, sourceWindowId: "window-b" }));
    for (const value of ["null", "42", "[]", "not JSON", '{"tabId":0}']) drop(value);
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
      ["reorderTab", state.tabs[0].tabId, 2], ["moveTabHere", state.tabs[1].tabId, 2]
    ]);
    const data = { effectAllowed: null, setData: (type, value) => { data.type = type; data.value = value; }, dropEffect: "none" };
    const tab = dom.window.document.querySelector(".tab");
    drag(dom.window, tab, "dragstart", data);
    assert.equal(data.effectAllowed, "move");
    assert.equal(data.type, "application/x-splitpage-tab");
    assert.deepEqual(JSON.parse(data.value), { tabId: state.tabs[0].tabId, sourceWindowId: state.windowId });
    drag(dom.window, tab, "dragend", data, { clientX: -1, clientY: 0, screenX: 30, screenY: 40 });
    assert.deepEqual(calls.at(-1), ["tearOffToNewWindow", state.tabs[0].tabId, 30, 40]);
  } finally { dom.window.close(); }
}

{
  const { dom, calls } = await page();
  try {
    const document = dom.window.document;
    const payload = JSON.stringify({ tabId: "c".repeat(32), sourceWindowId: "window-b" });
    const over = (target, types) => {
      const data = { types, getData: () => payload, dropEffect: "none" };
      const event = new dom.window.Event("dragover", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: data });
      target.dispatchEvent(event);
      return [event.defaultPrevented, data.dropEffect];
    };
    for (const selector of ["#tabstrip", ".tabstrip__new"]) {
      const target = document.querySelector(selector);
      assert.deepEqual(over(target, ["application/x-splitpage-tab"]), [true, "move"], selector + " takes a dragged tab");
      assert.deepEqual(over(target, ["Files"]), [false, "none"], selector + " takes nothing else");
      calls.length = 0;
      drag(dom.window, target, "drop", { getData: () => payload }, { clientX: 900 });
      assert.deepEqual(JSON.parse(JSON.stringify(calls)), [["moveTabHere", "c".repeat(32), 2]], selector + " adds it at the end");
    }
    calls.length = 0;
    drag(dom.window, document.querySelector(".tab"), "drop", { getData: () => payload }, { clientX: 900 });
    assert.equal(calls.length, 1, "a drop on a tab is handled once");
  } finally { dom.window.close(); }
}

{
  const { dom, announced, hear } = await page();
  try {
    const document = dom.window.document;
    const strip = document.querySelector("#tabstrip");
    const dropping = () => strip.classList.contains("tabstrip--dropping");
    const tick = () => new Promise(resolve => dom.window.setTimeout(resolve, 0));
    const tab = document.querySelector(".tab");
    const data = { setData: () => {}, getData: () => "", dropEffect: "move" };
    assert.match(css.replace(/\r\n/g, "\n"), /\.tabstrip--dropping \{\n {2}-webkit-app-region: no-drag;\n\}/);

    drag(dom.window, tab, "dragstart", data);
    await tick();
    assert.deepEqual([dropping(), announced], [true, [true]], "a tab drag opens this strip and tells the others");
    drag(dom.window, tab, "dragend", data);
    assert.deepEqual([dropping(), announced], [false, [true, false]], "its end gives the strips back to the window");

    hear(true);
    assert.equal(dropping(), true, "another window's drag opens this strip");
    hear(false);
    assert.equal(dropping(), false);

    hear(true);
    drag(dom.window, strip, "drop", data);
    assert.deepEqual([dropping(), announced.at(-1)], [false, false], "a drop ends it even if the source window has closed");

    hear(true);
    strip.dispatchEvent(new dom.window.MouseEvent("mousemove", { buttons: 1, bubbles: true }));
    assert.equal(dropping(), true);
    strip.dispatchEvent(new dom.window.MouseEvent("mousemove", { buttons: 0, bubbles: true }));
    assert.equal(dropping(), false, "a pointer moving with no button held means no drag is left");
  } finally { dom.window.close(); }
}

{
  const { dom, change } = await page();
  try {
    const document = dom.window.document;
    const withDirty = (dirty, title = "<First>") => ({
      ...state, tabs: [{ ...state.tabs[0], dirty, title }, state.tabs[1]]
    });
    const first = document.querySelector(".tab");
    const slot = first.querySelector(".tab__slot");
    const title = first.querySelector(".tab__title");
    const dot = first.querySelector(".tab__dot");
    const shape = () => Array.from(first.children, child => child.className);
    assert.ok(dot);
    assert.deepEqual(shape(), ["tab__title", "tab__slot", "tab__close"]);
    change(withDirty(true));
    assert.equal(first.querySelector(".tab__dot"), dot);
    change(withDirty(false));
    assert.equal(document.querySelector(".tab"), first);
    assert.equal(first.querySelector(".tab__dot"), null);
    assert.deepEqual(shape(), ["tab__title", "tab__slot", "tab__close"]);
    change(withDirty(true, "Renamed"));
    assert.equal(document.querySelector(".tab"), first);
    assert.equal(first.querySelector(".tab__slot"), slot);
    assert.equal(first.querySelector(".tab__title"), title);
    assert.equal(title.textContent, "Renamed");
    assert.equal(first.querySelector(".tab__close").getAttribute("aria-label"), "Close Renamed");
    assert.ok(slot.querySelector(".tab__dot"));
    const second = document.querySelectorAll(".tab")[1];
    assert.ok(second.querySelector(".tab__slot .tab__broken"));
    change({ ...state, activeTabId: state.tabs[1].tabId, tabs: [state.tabs[0], { ...state.tabs[1], crashed: false }] });
    assert.equal(document.querySelectorAll(".tab")[1], second);
    assert.equal(second.querySelector(".tab__broken"), null);
    assert.equal(second.classList.contains("tab--crashed"), false);
    assert.equal(second.getAttribute("aria-selected"), "true");
    assert.equal(first.getAttribute("aria-selected"), "false");
    assert.equal(first.classList.contains("tab--active"), false);
    change({ ...state, tabs: [state.tabs[1], state.tabs[0]] });
    assert.notEqual(document.querySelector(".tab"), first);
    assert.equal(document.querySelector(".tab").dataset.tabId, state.tabs[1].tabId);
  } finally { dom.window.close(); }
}

{
  const css = readFileSync(new URL("../tabstrip/tabstrip.css", import.meta.url), "utf8");
  const rule = selector => css.match(new RegExp("\\n" + selector.replace(".", "\\.") + " \\{([^}]*)\\}"))[1];
  assert.match(rule(".tab__slot"), /flex: 0 0 12px;/);
  assert.match(rule(".tab__slot"), /width: 12px;/);
  assert.match(rule(".tab__dot"), /animation: tab-dot-appear 380ms/);
}

{
  const rule = css.replace(/\r\n/g, "\n").match(/\n\.tabstrip \{([^}]*)\}/)[1];
  assert.ok(rule.includes("padding-right: calc(100% - env(titlebar-area-x, 0px) - env(titlebar-area-width, calc(100% - var(--titlebar-inset))));"));
  const { dom } = await page({ overlay: window => new window.EventTarget() });
  try { assert.equal(dom.window.document.documentElement.style.getPropertyValue("--titlebar-inset"), ""); }
  finally { dom.window.close(); }
}

const ids = ["a", "b", "c", "d"].map(letter => letter.repeat(32));
const many = (order, active) => ({
  windowId: state.windowId, activeTabId: ids[active],
  tabs: order.map(i => ({ tabId: ids[i], title: "Tab " + i, dirty: true, crashed: false, fullPathForTooltip: null }))
});

{
  const { dom, change } = await page();
  try {
    const document = dom.window.document;
    const els = () => Array.from(document.querySelectorAll(".tab"));
    change(many([0, 1, 2], 0));
    const [a, b, c] = els();
    const dots = els().map(el => el.querySelector(".tab__dot"));
    b.focus();
    const kept = order => {
      assert.deepEqual(els().map(el => el.dataset.tabId), order.map(i => ids[i]));
      assert.equal(document.activeElement, b, "focus stays on the same tab");
    };
    change(many([0, 1, 2, 3], 0));
    kept([0, 1, 2, 3]);
    change(many([1, 2, 3], 1));
    kept([1, 2, 3]);
    change(many([3, 1, 2], 1));
    kept([3, 1, 2]);
    change(many([2, 3, 1], 1));
    kept([2, 3, 1]);
    assert.deepEqual([els()[0], els()[2]], [c, b]);
    assert.equal(c.querySelector(".tab__dot"), dots[2]);
    assert.equal(a.isConnected, false);
    change(many([2, 3], 0));
    assert.equal(document.activeElement, els()[1], "a closed tab hands focus to the one in its place");
  } finally { dom.window.close(); }
}

{
  const { dom, calls, change } = await page();
  try {
    const document = dom.window.document;
    change(many([0, 1, 2], 1));
    const els = Array.from(document.querySelectorAll(".tab"));
    const stops = () => els.map(el => el.tabIndex);
    const key = (name, fields = {}) => {
      const event = new dom.window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...fields });
      document.activeElement.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const list = document.querySelector("[role=tablist]");
    assert.equal(list.getAttribute("aria-label"), "Open documents");
    assert.equal(list.contains(document.querySelector(".tabstrip__new")), false);
    assert.equal(document.querySelector(".tabstrip__new").title, "New tab (Ctrl+T)");
    assert.deepEqual(els.map(el => el.querySelector(".tab__close").title), ["Close tab", "Close tab (Ctrl+W)", "Close tab"]);
    assert.deepEqual(els.map(el => el.querySelector(".tab__close").tabIndex), [-1, -1, -1]);
    assert.deepEqual(stops(), [-1, 0, -1]);
    els[1].focus();
    for (const [name, at] of [["ArrowRight", 2], ["ArrowRight", 0], ["ArrowLeft", 2], ["Home", 0], ["End", 2]]) {
      assert.equal(key(name), true);
      assert.equal(document.activeElement, els[at], name);
      assert.deepEqual(stops(), els.map((_, i) => i === at ? 0 : -1));
    }
    assert.deepEqual(calls, [], "moving between tabs activates nothing");
    key("Enter");
    key(" ");
    key("Delete");
    assert.deepEqual(calls, [["activateTab", ids[2]], ["activateTab", ids[2]], ["closeTab", ids[2]]]);
    assert.equal(key("Delete", { ctrlKey: true }), false);
    assert.equal(key("Tab"), false);
    els[2].blur();
    assert.deepEqual(stops(), [-1, 0, -1], "the active tab is the tab stop again");
  } finally { dom.window.close(); }
}

{
  const shown = [];
  let resized;
  const { dom, change } = await page({ before: window => {
    window.Element.prototype.scrollIntoView = function (options) { shown.push([this.dataset.tabId, options.inline]); };
    window.ResizeObserver = class {
      constructor(callback) { resized = callback; }
      observe() {}
    };
  } });
  try {
    const document = dom.window.document;
    shown.length = 0;
    change(many([0, 1, 2], 2));
    assert.deepEqual(shown, [[ids[2], "nearest"]]);
    change(many([0, 1, 2], 2));
    change(many([0, 1, 2, 3], 2));
    assert.equal(shown.length, 1, "the user's scrolling is left alone while the active tab is the same");
    resized();
    assert.deepEqual(shown.at(-1), [ids[2], "nearest"]);
    const list = document.querySelector(".tabstrip__tabs");
    const wheel = fields => {
      const event = new dom.window.WheelEvent("wheel", { bubbles: true, cancelable: true, ...fields });
      document.querySelector(".tabstrip__new").dispatchEvent(event);
      return [event.defaultPrevented, list.scrollLeft];
    };
    assert.deepEqual(wheel({ deltaY: 100 }), [true, 100]);
    assert.deepEqual(wheel({ deltaY: -1, deltaMode: 1 }), [true, 60]);
    assert.deepEqual(wheel({ deltaX: 50, deltaY: 1 }), [false, 60]);
    assert.deepEqual(wheel({ deltaY: 100, ctrlKey: true }), [false, 60]);
  } finally { dom.window.close(); }
}

{
  const { dom } = await page();
  try {
    const tab = dom.window.document.querySelector(".tab");
    const over = types => {
      const data = { types, dropEffect: "none" };
      const event = new dom.window.Event("dragover", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: data });
      Object.defineProperty(event, "clientX", { value: 0 });
      tab.dispatchEvent(event);
      return [event.defaultPrevented, data.dropEffect, tab.matches(".tab--drop-before, .tab--drop-after")];
    };
    assert.deepEqual(over(["Files"]), [false, "none", false]);
    assert.deepEqual(over(["text/plain"]), [false, "none", false]);
    assert.deepEqual(over(["application/x-splitpage-tab"]), [true, "move", true]);
  } finally { dom.window.close(); }
}

{
  const text = css.replace(/\r\n/g, "\n");
  assert.match(text, /@media \(hover: hover\) \{\n {2}@container \(max-width: 100px\) \{\n {4}\.tab:not\(\.tab--active\):not\(\.tab--pointed\) \.tab__close \{\n {6}display: none;/);
  assert.equal(text.match(/\.tab__close \{\n +display: none;/g).length, 1);
  assert.match(text, /\.tabstrip__new:focus-visible \{\n {2}outline: 2px solid var\(--visual\);/);
}

{
  const { dom, change } = await page();
  try {
    const document = dom.window.document;
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
    const slot = dirty => {
      change({ ...state, tabs: [{ ...state.tabs[0], dirty }] });
      const computed = dom.window.getComputedStyle(document.querySelector(".tab__slot"));
      return [computed.display, computed.flex, computed.width];
    };
    assert.deepEqual(slot(false), slot(true), "the title is as wide clean as unsaved");
    assert.deepEqual(slot(false), ["flex", "0 0 12px", "12px"]);
  } finally { dom.window.close(); }
}

{
  const { dom, calls, change } = await page();
  try {
    const document = dom.window.document;
    change(many([0, 1, 2], 0));
    const [active, other] = document.querySelectorAll(".tab");
    const mouse = (target, type, button = 0) => target.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true, button }));
    const data = dropEffect => ({ setData: () => {}, getData: () => JSON.stringify({ tabId: ids[1], sourceWindowId: state.windowId }), dropEffect });
    const press = button => {
      calls.length = 0;
      mouse(other, "mousedown", button);
      other.focus();
    };
    const released = (expected, message) => {
      assert.equal(document.activeElement, document.body, message);
      assert.deepEqual(calls.filter(call => call[0] !== "reorderTab"), expected, message);
    };
    const back = [["activateTab", ids[0]]];

    press(2);
    mouse(other, "mouseup", 2);
    released(back, "right-click");
    press(0);
    mouse(active, "mouseup");
    released(back, "release on another tab");
    press(0);
    mouse(other.querySelector(".tab__title"), "mouseup");
    released([], "a click activates the tab by itself");

    for (const [dropEffect, drop, clientX, expected, message] of [
      ["move", true, 10, back, "a reorder"],
      ["none", false, 10, back, "a cancelled drag"],
      ["move", false, 10, [], "a move to another window"],
      ["none", false, -1, [["tearOffToNewWindow", ids[1], 0, 0]], "a tear-off"]
    ]) {
      press(0);
      drag(dom.window, other, "dragstart", data(dropEffect));
      if (drop) drag(dom.window, other, "drop", data(dropEffect), { clientX: 0 });
      drag(dom.window, other, "dragend", data(dropEffect), { clientX, clientY: 5, screenX: 0, screenY: 0 });
      released(expected, message);
    }
  } finally { dom.window.close(); }
}

{
  const { dom, change } = await page();
  try {
    const document = dom.window.document;
    change(many([0, 1], 0));
    const [first, second] = document.querySelectorAll(".tab");
    const pointed = () => Array.from(document.querySelectorAll(".tab--pointed"));
    const point = (target, type, pointerType) => {
      const event = new dom.window.MouseEvent(type, { bubbles: type === "pointerover" });
      Object.defineProperty(event, "pointerType", { value: pointerType });
      target.dispatchEvent(event);
    };
    point(second.querySelector(".tab__title"), "pointerover", "mouse");
    assert.deepEqual(pointed(), [second]);
    change(many([0, 1], 0));
    assert.deepEqual(pointed(), [second]);
    point(first, "pointerover", "pen");
    assert.deepEqual(pointed(), [first]);
    point(document.querySelector("[role=tablist]"), "pointerleave", "mouse");
    assert.deepEqual(pointed(), []);
    point(second, "pointerover", "touch");
    assert.deepEqual(pointed(), [], "a finger reveals no close button to land on");
  } finally { dom.window.close(); }
}

{
  const { dom, calls, change } = await page();
  try {
    const document = dom.window.document;
    const tab = document.querySelectorAll(".tab")[1];
    const event = new dom.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
    tab.querySelector(".tab__title").dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual(calls, [["openTabMenu", state.tabs[1].tabId]]);

    const strip = document.querySelector("#tabstrip");
    const behind = () => strip.classList.contains("tabstrip--behind");
    assert.equal(behind(), false);
    change({ ...state, behind: true });
    assert.equal(behind(), true, "another app is in front");
    change(state);
    assert.equal(behind(), false, "the window is active again");
  } finally { dom.window.close(); }
}

{
  const text = css.replace(/\r\n/g, "\n");
  const rgb = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
  const luminance = colour => colour.map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [light, dark] = text.split("@media (prefers-color-scheme: dark)").map(part => name => part.match(new RegExp(`${name}: ([^;]+);`))[1]);
  for (const [theme, value] of [["light", light], ["dark", dark]]) {
    const alpha = Number(value("--behind-opacity"));
    const faded = name => rgb(value(name)).map((v, i) => alpha * v + (1 - alpha) * rgb(value("--bg"))[i]);
    const [a, b] = [luminance(faded("--text")), luminance(faded("--surface-2"))].sort((x, y) => y - x);
    const contrast = (a + 0.05) / (b + 0.05);
    assert.ok(contrast >= 4.5, `${theme}: the dimmed active tab's name is ${contrast.toFixed(2)}:1`);
  }
  assert.doesNotMatch(text, /https?:\/\//, "the strip asks the network for nothing");
  for (const [, file] of text.matchAll(/url\("([^"]+)"\)/g)) {
    assert.equal(readFileSync(new URL("../tabstrip/" + file, import.meta.url)).subarray(0, 4).toString(), "wOF2", file);
    for (const list of ["../stage.mjs", "../main.ts"]) assert.ok(readFileSync(new URL(list, import.meta.url), "utf8").includes(`"${file}"`), `${list} names ${file}`);
  }
}

console.log("ALL PASS (tab strip rendering, in-place updates, controls, keyboard, scrolling, drop forwarding, tear-off and titlebar space)");
