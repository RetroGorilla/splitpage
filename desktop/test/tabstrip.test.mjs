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

async function page({ bridge = true, overlay = null } = {}) {
  const dom = new JSDOM('<!doctype html><div id="tabstrip"></div>', { runScripts: "outside-only" });
  const calls = [];
  let changed;
  if (bridge) {
    dom.window.splitpageTabStrip = {
      windowId: state.windowId, platform: "win32",
      getShellState: () => Promise.resolve(state),
      onShellStateChanged: callback => { changed = callback; }
    };
    for (const name of ["newTab", "activateTab", "closeTab", "reorderTab", "moveTabHere", "tearOffToNewWindow"]) {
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
  let overlay;
  const { dom } = await page({ overlay: window => {
    overlay = new window.EventTarget();
    overlay.getTitlebarAreaRect = () => new window.DOMRect(0, 0, 800, 30);
    return overlay;
  } });
  try {
    assert.equal(dom.window.document.documentElement.style.getPropertyValue("--titlebar-inset"), "224px");
    Object.defineProperty(dom.window, "innerWidth", { value: 1200 });
    overlay.dispatchEvent(new dom.window.Event("geometrychange"));
    assert.equal(dom.window.document.documentElement.style.getPropertyValue("--titlebar-inset"), "400px");
  } finally { dom.window.close(); }
}

console.log("ALL PASS (tab strip rendering, in-place updates, controls, drop forwarding, tear-off and titlebar geometry)");
