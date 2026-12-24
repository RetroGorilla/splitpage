import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createPageFullScreen } = require("../page-full-screen.ts");

function world({ windowFull = false } = {}) {
  const win = { full: windowFull, isDestroyed: () => false, isFullScreen: () => win.full, setFullScreen: value => { win.full = value; } };
  const pages = createPageFullScreen({ windowsById: new Map([["w", { win }]]) });
  const tab = { id: "a", windowId: "w" };
  const contents = {
    scripts: [], gone: false, isDestroyed: () => contents.gone, isCrashed: () => false,
    executeJavaScript: async script => { contents.scripts.push(script); }
  };
  const pageGoesFull = () => { pages.asked(tab); win.full = true; pages.entered(tab, contents); };
  return { win, pages, contents, pageGoesFull };
}

test("showing another tab makes the page leave its full screen, and the window with it", () => {
  const { win, pages, contents, pageGoesFull } = world();
  pageGoesFull();
  pages.leaveOthers("w", "a");
  assert.equal(win.full, true);
  pages.leaveOthers("w", "b");
  assert.equal(win.full, false);
  assert.match(contents.scripts.join(), /exitFullscreen/);
});

test("a window that was already full screen stays so", () => {
  const { win, pages, contents, pageGoesFull } = world({ windowFull: true });
  pageGoesFull();
  pages.leaveOthers("w", "b");
  assert.equal(win.full, true);
  assert.equal(contents.scripts.length, 1);
});

test("a tab that closes gives the window back", () => {
  const { win, pages, pageGoesFull } = world();
  pageGoesFull();
  pages.leave("a");
  assert.equal(win.full, false);
});

test("a full screen the person has taken over since is left alone", () => {
  const { win, pages, pageGoesFull } = world();
  pageGoesFull();
  win.full = false;
  pages.windowLeft("w");
  win.full = true;
  pages.leave("a");
  assert.equal(win.full, true);
});

test("a page that already left is not asked again", () => {
  const { win, pages, contents, pageGoesFull } = world();
  pageGoesFull();
  pages.exited("a");
  pages.leaveOthers("w", "b");
  assert.equal(win.full, true);
  assert.equal(contents.scripts.length, 0);
});
