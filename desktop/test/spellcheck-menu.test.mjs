import { stripTypeScriptTypes } from "node:module";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const { createContextMenus, pageMenuTemplate } = createRequire(import.meta.url)("../context-menus.ts");
const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.join(here, "..");
const MAIN = stripTypeScriptTypes(fs.readFileSync(path.join(desktop, "main.ts"), "utf8"));

function functionBody(src, name) {
  const at = src.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `function ${name} found in main.ts`);
  const openAt = src.indexOf("{", at);
  let depth = 0;
  for (let i = openAt; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(openAt, i + 1);
    }
  }
  throw new Error(`function ${name}: no matching closing brace found`);
}

const wireTabView = functionBody(MAIN, "wireTabView");
const createTabWindow = functionBody(MAIN, "createTabWindow");

const cases = [];
const test = (name, fn) => cases.push({ name, fn });

test("wireTabView (the document tab's own webContents) registers a context-menu handler", () => {
  assert.match(wireTabView, /contents\.on\(\s*"context-menu"/);
});

test("the tab strip's webContents (createTabWindow) gets no context-menu handler", () => {
  assert.doesNotMatch(createTabWindow, /context-menu/);
});

function menu(fields = {}) {
  const calls = [];
  const call = name => (...args) => { calls.push([name, ...args]); };
  const contents = {
    cut: call("cut"), copy: call("copy"), paste: call("paste"), selectAll: call("selectAll"),
    replaceMisspelling: call("replace"), send: call("send"),
    session: { addWordToSpellCheckerDictionary: call("add") }
  };
  const template = pageMenuTemplate(contents, {
    misspelledWord: "", dictionarySuggestions: [], selectionText: "", linkURL: "", mediaType: "none",
    isEditable: true, formControlType: "input-text", editFlags: {}, ...fields
  });
  return { calls, template, labels: template.map(item => item.label ?? "-"), click: label => template.find(item => item.label === label).click() };
}

test("the handler shows what pageMenuTemplate builds", () => {
  assert.match(wireTabView, /contextMenus\.popup\(pageMenuTemplate\(contents, params\)/);
});

test("a misspelled word offers its dictionary suggestions through replaceMisspelling", () => {
  const made = menu({ misspelledWord: "harbor", dictionarySuggestions: ["harbour"], selectionText: "harbor" });
  assert.deepEqual(made.labels, ["harbour", "-", "Add to dictionary", "-"]);
  made.click("harbour");
  made.click("Add to dictionary");
  assert.deepEqual(made.calls, [["replace", "harbour"], ["add", "harbor"]]);
  assert.equal(menu({ misspelledWord: "zz" }).template[0].enabled, false);
});

test("Cut/Copy/Paste/Select all are gated on params.editFlags", () => {
  const all = menu({ editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true } });
  assert.deepEqual(all.labels, ["Cut", "Copy", "Paste", "Select all"]);
  for (const label of all.labels) all.click(label);
  assert.deepEqual(all.calls, [["cut"], ["copy"], ["paste"], ["selectAll"]]);
  assert.deepEqual(menu({ editFlags: { canCopy: true } }).labels, ["Copy"]);
});

test("empty space offers Paste, Find, the command menu and Select all", () => {
  const made = menu({ isEditable: false, editFlags: { canPaste: true, canSelectAll: true } });
  assert.deepEqual(made.labels, ["Paste", "Find…", "Command menu…", "-", "Select all"]);
  for (const label of made.labels.filter(label => label !== "-")) made.click(label);
  assert.deepEqual(made.calls, [["paste"], ["send", "splitpage:menu-command", "find"],
    ["send", "splitpage:menu-command", "command-menu"], ["selectAll"]]);
  assert.deepEqual(made.template.filter(item => item.accelerator).map(item => item.registerAccelerator), [false, false, false, false]);
});

test("empty space that can't take text has Paste greyed out", () => {
  assert.equal(menu({ isEditable: false }).template[0].enabled, false);
});

test("a script cell with nothing selected offers the same menu, with Paste on", () => {
  const made = menu({ formControlType: "none", editFlags: { canPaste: true } });
  assert.deepEqual(made.labels, ["Paste", "Find…", "Command menu…", "-", "Select all"]);
  assert.equal(made.template[0].enabled, true);
});

test("text boxes, selected text, links and pictures keep the menus they had", () => {
  for (const fields of [{ isEditable: true }, { formControlType: "text-area" },
    { formControlType: "none", selectionText: "gulls" }, { formControlType: "none", linkURL: "https://example.org/" },
    { isEditable: false, selectionText: "gulls" },
    { isEditable: false, linkURL: "https://example.org/" }, { isEditable: false, mediaType: "image" }]) {
    assert.deepEqual(menu({ ...fields, editFlags: { canCopy: true } }).labels, ["Copy"]);
  }
});

test("an empty menu never pops up", () => {
  const built = [];
  const contextMenus = createContextMenus({ Menu: { buildFromTemplate: template => { built.push(template); return { popup() {} }; } }, testMode: false });
  contextMenus.popup(menu({ mediaType: "image" }).template);
  assert.deepEqual(built, []);
});

const failures = [];
for (const c of cases) {
  try {
    await c.fn();
    console.log(`ok   - ${c.name}`);
  } catch (err) {
    failures.push(c.name);
    console.log(`FAIL - ${c.name}\n       ${String((err && err.stack) || err).split("\n").slice(0, 6).join("\n       ")}`);
  }
}

if (failures.length) {
  console.log(`\n${failures.length} FAILED of ${cases.length}`);
  process.exit(1);
}
console.log(`\nALL PASS (${cases.length} cases)`);
