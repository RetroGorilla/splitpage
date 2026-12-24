import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createCrashedTabs } = require("../crashed-tabs.ts");

function world(loadURL) {
  const made = [];
  function WebContentsView() {
    const view = { urls: [], closed: false, setBackgroundColor() {}, setBounds() {}, setVisible() {} };
    view.webContents = {
      loadURL: url => loadURL(view, url), on() {}, setWindowOpenHandler() {}, isDestroyed: () => false,
      close() { view.closed = true; }
    };
    made.push(view);
    return view;
  }
  const crashed = createCrashedTabs({ WebContentsView, background: () => "#0F0E0C" });
  const win = { contentView: { addChildView() {}, removeChildView() {} } };
  const cover = title => crashed.cover({ id: "tab", title, crashedNotReloaded: true, source: { kind: "blank" }, view: null },
    { win }, true, {});
  return { crashed, made, cover };
}

test("a title cut inside an emoji still opens the crash page", () => {
  const { crashed, made, cover } = world(async (view, url) => { view.urls.push(decodeURIComponent(url)); });
  assert.equal(cover("a".repeat(299) + "🎬".slice(0, 1)), true);
  assert.match(made[0].urls[0], /a\uFFFD crashed and was not reloaded/);
  assert.equal(crashed.page("tab"), made[0]);
});

test("a page that cannot be built is closed and not registered", () => {
  const { crashed, made, cover } = world(() => { throw new Error("no page"); });
  assert.equal(cover("Script"), true);
  assert.equal(made[0].closed, true);
  assert.equal(crashed.page("tab"), undefined);
});
