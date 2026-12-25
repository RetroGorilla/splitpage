import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();
const { mountOverlayFeature } = await import("../bootstrap/wiring/overlay.ts");
after(closeApp);

function install() {
  const owner = mountOverlayFeature();
  owner.mountToolbar(); owner.mountCommentsEscape(); owner.mountWriterBar(); owner.mountWriterFocus();
  return owner;
}

test("overlay app: captured menu dismissal and selection retention use the live ports after remount", () => {
  const rows = document.getElementById("rows");
  assert.ok(rows);
  const wrap = document.createElement("div");
  wrap.className = "row-menu-wrap";
  wrap.innerHTML = '<button class="row-more" aria-expanded="true"></button><div class="row-menu"><button>Item</button></div>';
  rows.appendChild(wrap);
  const menu = wrap.querySelector(".row-menu");
  const item = menu?.querySelector("button");
  const outside = document.createElement("button");
  document.body.appendChild(outside);
  outside.addEventListener("mousedown", (event) => { event.stopPropagation(); });
  const toolbarButton = document.querySelector(".toolbar .btn");
  const writerButton = document.querySelector(".writer-bar .wr-fmt");
  assert.ok(menu && item && toolbarButton && writerButton);
  let owner = install();
  owner.dispose();
  owner = install();
  const down = (target) => {
    const event = new window.MouseEvent("mousedown", { bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };
  try {
    down(item);
    assert.equal(menu.hidden, false);
    down(outside);
    assert.equal(menu.hidden, true);
    assert.equal(down(toolbarButton).defaultPrevented, true);
    assert.equal(down(writerButton).defaultPrevented, true);
    owner.dispose(); menu.hidden = false;
    down(outside);
    assert.equal(menu.hidden, false);
    assert.equal(down(toolbarButton).defaultPrevented, false);
    assert.equal(down(writerButton).defaultPrevented, false);
  } finally { owner.dispose(); wrap.remove(); outside.remove(); }
});
