import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { viewMenuTemplate } = createRequire(import.meta.url)("../view-menu.ts");

function clickAll(packaged) {
  const sent = [];
  const menu = viewMenuTemplate({ send: (command) => { sent.push(command); }, packaged });
  for (const item of menu.submenu) item.click?.();
  return { sent, menu };
}

test("the View menu sends each command to the page, Compact beats after Minimise rundown and without a shortcut", () => {
  const { sent, menu } = clickAll(true);
  assert.equal(menu.label, "View");
  assert.deepEqual(sent, [
    "toggle-production", "toggle-gear", "toggle-comments", "write", "present", "prompter-open-in-browser",
    "toggle-hide-shot", "toggle-rundown-min", "toggle-compact-beats",
    "script-zoom-reset", "script-zoom-in", "script-zoom-out"
  ]);
  const compact = menu.submenu.find((item) => item.label === "Compact beats");
  assert.deepEqual(Object.keys(compact).sort(), ["click", "label"]);
});

test("only a development build offers Reload and the developer tools", () => {
  const roles = (packaged) => clickAll(packaged).menu.submenu.map((item) => item.role).filter(Boolean);
  assert.deepEqual(roles(true), ["togglefullscreen"]);
  assert.deepEqual(roles(false), ["reload", "toggleDevTools", "togglefullscreen"]);
});
