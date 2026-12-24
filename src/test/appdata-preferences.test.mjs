import { createWorkspaceViewStore } from "../application/preferences/workspace.ts";
import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import { readFileSync } from "node:fs";
import { PERSON_COLORS } from "../core/document/person-colors.ts";
import assert from "node:assert/strict";
import { onPreferenceChange, preferences, viewFlags } from "../bootstrap/wiring/preferences-owner.ts";
import { createTableColumnLayouts, TABLE_COLUMN_LAYOUTS_KEY } from "../application/preferences/table-column-layout.ts";
import { brollView, changes, commentSorting } from "../bootstrap/wiring/ports/preferences.ts";
import { setHideShotBeats } from "../bootstrap/wiring/hide-shot.ts";
import { prompterControls } from "../bootstrap/wiring/prompter.ts";
import { applyTagIcons, applyTheme } from "../features/settings/appearance.ts";
import { openBrollPanel } from "../features/broll/panel.ts";
import { openCommentsPanel } from "../features/comments/comments.ts";
import { openProductionPanel, openGearPanel } from "../features/tags/panels.ts";
import { loadTestDocument } from "./_document.mjs";
import { writerControls } from "../bootstrap/wiring/writer.ts";

await bootApp();
const nodeCustomEvent = globalThis.CustomEvent;
globalThis.CustomEvent = window.CustomEvent;
after(async () => { globalThis.CustomEvent = nodeCustomEvent; await closeApp(); });

const EXPORTED_PREFS = '{"onboarding":null,"tourDone":null,"commentAuthor":null,"writerSize":null,"taggingHelpDismissed":null,"autosave":null,"commentsSort":"recent","panelGrouping":null,"theme":null,"clock":null,"personColor":null,"defaultWpm":null,"hideShot":null,"prompterMirror":null,"prompterFlip":null,"prompterSceneMode":null,"prompterColor":null,"rundownMin":null,"videoThumbs":null,"tagIcons":null,"compactBeats":null,"scriptScale":null,"tableColumnLayouts":null,"workspaceViews":null}';
const PARSED_PREFS = '{"onboarding":null,"tourDone":null,"commentAuthor":null,"commentsSort":"recent","panelGrouping":null,"writerSize":null,"taggingHelpDismissed":null,"autosave":null,"theme":null,"clock":null,"personColor":null,"defaultWpm":null,"hideShot":null,"prompterMirror":null,"prompterFlip":null,"prompterSceneMode":null,"prompterColor":null,"rundownMin":null,"videoThumbs":null,"tagIcons":null,"compactBeats":null,"scriptScale":null,"tableColumnLayouts":null,"workspaceViews":null}';

test("app data: comments sort round trip keeps the exported and parsed preference bytes", async () => {
  localStorage.clear();
  preferences().setCommentsSort("recent");
  preferences().setCommentFilter({ mode: "resolved", assignee: "Ada" });
  const exported = await window.__appDataTest.build();
  assert.equal(JSON.stringify(exported.prefs), EXPORTED_PREFS);
  const text = JSON.stringify(exported);
  assert.equal(JSON.stringify(window.__appDataTest.parse(text).prefs), PARSED_PREFS);
  localStorage.clear();
  await window.__appDataTest.importText(text);
  assert.equal(preferences().commentsSort(), "recent");
  assert.equal(commentSorting.current(), "recent");
  assert.deepEqual(preferences().commentFilter(), { mode: "open", assignee: "" });
  assert.equal(JSON.stringify((await window.__appDataTest.build()).prefs), EXPORTED_PREFS);
});

test("app data: panel choices survive export and import", async () => {
  localStorage.clear();
  preferences().setPanelGrouping("broll", "by-scene");
  preferences().setCommentsSort("by-scene");
  const exported = await window.__appDataTest.build();
  localStorage.clear();
  await window.__appDataTest.importText(JSON.stringify(exported));
  assert.equal(preferences().panelGrouping("broll"), "by-scene");
  assert.equal(preferences().commentsSort(), "by-scene");
  assert.equal(commentSorting.current(), "by-scene");
  localStorage.clear();
  commentSorting.choose("position");
});

test("app data restores missing workspace views and keeps existing choices", async () => {
  localStorage.clear();
  const views = createWorkspaceViewStore({ storage: () => localStorage });
  views.save("post", "assets");
  views.save("production", "packing");
  const exported = await window.__appDataTest.build();
  localStorage.clear();
  views.save("production", "items");
  assert.deepEqual((await window.__appDataTest.importText(JSON.stringify(exported))).prefs, ["workspaceViews"]);
  assert.equal(views.read("post"), "assets");
  assert.equal(views.read("production"), "items");
  assert.deepEqual((await window.__appDataTest.importText(JSON.stringify(exported))).prefs, []);
  localStorage.clear();
});

test("app data: custom table column order and widths survive a backup round trip", async () => {
  localStorage.clear();
  const columns = [
    { id: "name", label: "Name", defaultWidth: 160, minWidth: 80 },
    { id: "notes", label: "Notes", defaultWidth: 220, minWidth: 100 }
  ];
  const tables = createTableColumnLayouts({ storage: () => localStorage });
  const layout = { order: ["notes", "name"], widths: { name: 195, notes: 350 } };
  tables.write("gear", layout, columns);

  const exported = await window.__appDataTest.build();
  assert.deepEqual(JSON.parse(exported.prefs.tableColumnLayouts), { gear: layout });
  assert.doesNotThrow(() => window.__appDataTest.assertNoSecrets(exported));
  localStorage.clear();

  const result = await window.__appDataTest.importText(JSON.stringify(exported));
  assert.deepEqual(result.prefs, ["tableColumnLayouts"]);
  assert.deepEqual(tables.read("gear", columns), layout);
  assert.equal(localStorage.getItem(TABLE_COLUMN_LAYOUTS_KEY), exported.prefs.tableColumnLayouts);
  localStorage.clear();
});

test("app data: Production and Gear choices round trip independently and update open panels", async () => {
  localStorage.clear();
  preferences().setPanelGrouping("production", "by-scene");
  preferences().setPanelGrouping("gear", "by-scene");
  const exported = await window.__appDataTest.build();
  localStorage.clear();
  preferences().setPanelGrouping("broll", "flat");
  openProductionPanel();
  openGearPanel();
  await window.__appDataTest.importText(JSON.stringify(exported));
  assert.equal(preferences().panelGrouping("broll"), "flat");
  assert.equal(preferences().panelGrouping("production"), "by-scene");
  assert.equal(preferences().panelGrouping("gear"), "by-scene");
  assert.equal(document.querySelector('#gear-modes [data-group="by-scene"]').getAttribute("aria-checked"), "true");
  openProductionPanel();
  assert.equal(document.querySelector('#production-modes [data-group="by-scene"]').getAttribute("aria-checked"), "true");
  localStorage.clear();
});

test("app data: existing Production and Gear choices survive a conflicting import", async () => {
  localStorage.clear();
  preferences().setPanelGrouping("production", "cat");
  preferences().setPanelGrouping("gear", "flat");
  await window.__appDataTest.importText(JSON.stringify({ format: "splitpage-app-data", version: 1, history: { docs: [], older: [] }, prefs: { panelGrouping: '{"production":"by-scene","gear":"by-scene"}' } }));
  assert.equal(preferences().panelGrouping("production"), "cat");
  assert.equal(preferences().panelGrouping("gear"), "flat");
  localStorage.clear();
});

test("app data: imported legacy grouping uses the Comments sort as its single source", async () => {
  localStorage.clear();
  await window.__appDataTest.importText(JSON.stringify({ format: "splitpage-app-data", version: 1, history: { docs: [], older: [] }, prefs: { panelGrouping: '{"comments":"by-scene"}' } }));
  assert.equal(preferences().commentsSort(), "by-scene");
  assert.equal(localStorage.getItem("splitpage-panel-grouping"), null);
  openCommentsPanel();
  preferences().setCommentsSort("recent");
  assert.equal(commentSorting.current(), "recent");
  assert.equal(document.getElementById("comments-sort").value, "recent");
  localStorage.clear();
});

test("app data: importing a choice updates an already open B-roll panel", async () => {
  localStorage.clear();
  brollView.setGroup("scene");
  openBrollPanel();
  await window.__appDataTest.importText(JSON.stringify({ format: "splitpage-app-data", version: 1, history: { docs: [], older: [] }, prefs: { panelGrouping: '{"broll":"by-scene"}' } }));
  assert.equal(window.__brollTest.view().group, "by-scene");
  localStorage.clear();
});

test("app data: importing a choice updates an already open Comments panel", async () => {
  localStorage.clear();
  commentSorting.choose("position");
  openCommentsPanel();
  await window.__appDataTest.importText(JSON.stringify({ format: "splitpage-app-data", version: 1, history: { docs: [], older: [] }, prefs: { commentsSort: "by-scene" } }));
  assert.equal(document.getElementById("comments-sort").value, "by-scene");
  localStorage.clear();
});

test("app data: imported comments grouping preserves an existing legacy sort after restart", async () => {
  localStorage.clear();
  preferences().setCommentsSort("recent");
  commentSorting.choose("recent");
  await window.__appDataTest.importText(JSON.stringify({
    format: "splitpage-app-data", version: 1, history: { docs: [], older: [] },
    prefs: { panelGrouping: '{"comments":"by-scene"}' }
  }));
  assert.equal(commentSorting.current(), "recent");
  assert.equal(preferences().commentsSort(), "recent");
  localStorage.clear();
});

test("app data: imported B-roll grouping applies when the panel is opened", async () => {
  localStorage.clear();
  brollView.setGroup("scene");
  await window.__appDataTest.importText(JSON.stringify({
    format: "splitpage-app-data", version: 1, history: { docs: [], older: [] },
    prefs: { panelGrouping: '{"broll":"by-scene"}' }
  }));
  openBrollPanel();
  assert.equal(window.__brollTest.view().group, "by-scene");
  localStorage.clear();
});

test("app data: imported Comments grouping updates the sort control on open", async () => {
  localStorage.clear();
  commentSorting.choose("position");
  await window.__appDataTest.importText(JSON.stringify({
    format: "splitpage-app-data", version: 1, history: { docs: [], older: [] },
    prefs: { panelGrouping: '{"comments":"by-scene"}' }
  }));
  openCommentsPanel();
  assert.equal(document.getElementById("comments-sort").value, "by-scene");
  localStorage.clear();
  commentSorting.choose("position");
});

test("app data: comments sort validation and preservation of a local value stay unchanged", async () => {
  for (const value of ["position", "recent", "by-scene", "unknown", "Recent", "", 1, null]) {
    localStorage.removeItem("splitpage-comments-sort");
    const text = JSON.stringify({
      format: "splitpage-app-data", version: 1, history: { docs: [], older: [] }, prefs: { commentsSort: value }
    });
    await window.__appDataTest.importText(text);
    assert.equal(localStorage.getItem("splitpage-comments-sort"), value === "position" || value === "recent" || value === "by-scene" ? value : null);
  }
  preferences().setCommentsSort("position");
  await window.__appDataTest.importText(JSON.stringify({
    format: "splitpage-app-data", version: 1, history: { docs: [], older: [] }, prefs: { commentsSort: "recent" }
  }));
  assert.equal(preferences().commentsSort(), "position");
});

function resetVisibleSettings() {
  localStorage.clear();
  setHideShotBeats(false);
  prompterControls()?.setPrompterMirror(false);
  prompterControls()?.setPrompterFlip(false);
  prompterControls()?.setPrompterBeatMode(false);
  localStorage.clear();
  applyTheme(window, "system");
  applyTagIcons(window, false);
}

function listenForPreferenceNotices() {
  const repainted = [];
  const announced = [];
  const stopRepainted = onPreferenceChange((change) => { repainted.push(preferences().nameOf(change.key)); });
  const stopAnnounced = changes.onChange(({ name }) => { announced.push(name); }, { elsewhere: false });
  return { repainted, announced, stop() { stopRepainted(); stopAnnounced(); } };
}

test("app data: imported visible settings take effect at once on a device that had none", async () => {
  resetVisibleSettings();
  const root = document.documentElement;
  assert.equal(root.getAttribute("data-theme"), null);
  assert.equal(root.hasAttribute("data-tag-icons"), false);
  assert.equal(viewFlags().hideShot(), false);
  const notices = listenForPreferenceNotices();
  try {
    const result = await window.__appDataTest.importText(JSON.stringify({
      format: "splitpage-app-data", version: 1, history: { docs: [], older: [] },
      prefs: {
        theme: "dark", tagIcons: "1", clock: "24", personColor: "#73D4AC", commentAuthor: "Ada", hideShot: "1",
        prompterMirror: "1", prompterFlip: "1", prompterSceneMode: "1", videoThumbs: "0", defaultWpm: "180",
        rundownMin: "1", scriptScale: "1.5"
      }
    }));
    assert.deepEqual([...result.prefs].sort(), ["clock", "commentAuthor", "defaultWpm", "hideShot", "personColor", "prompterFlip",
      "prompterMirror", "prompterSceneMode", "rundownMin", "scriptScale", "tagIcons", "theme", "videoThumbs"]);
    assert.equal(root.getAttribute("data-theme"), "dark");
    assert.equal(root.hasAttribute("data-tag-icons"), true);
    assert.equal(viewFlags().hideShot(), true);
    assert.equal(document.getElementById("prompter-scroll").classList.contains("mirror"), true);
    assert.equal(document.getElementById("prompter-scroll").classList.contains("flip"), true);
    assert.equal(document.getElementById("pp-scene-mode").getAttribute("aria-pressed"), "true");
    assert.equal(document.getElementById("identity-name").textContent, "Ada");
    for (const name of ["clock", "personColor", "commentAuthor"]) assert.ok(notices.repainted.includes(name), name);
    assert.equal(preferences().videoThumbs(), false);
    assert.equal(preferences().defaultWpm(), 180);
  } finally {
    notices.stop();
    resetVisibleSettings();
  }
});

test("app data: imported zoom and rundown are stored but wait for the next start", async () => {
  resetVisibleSettings();
  const scale = document.getElementById("root").style.getPropertyValue("--script-scale");
  const notices = listenForPreferenceNotices();
  try {
    const result = await window.__appDataTest.importText(JSON.stringify({
      format: "splitpage-app-data", version: 1, history: { docs: [], older: [] },
      prefs: { theme: "dark", rundownMin: "1", scriptScale: "1.5" }
    }));
    assert.deepEqual(result.prefs, ["theme", "rundownMin", "scriptScale"]);
    assert.equal(preferences().rundownMin(), true);
    assert.equal(preferences().scriptScale(), 1.5);
    assert.equal(document.getElementById("root").style.getPropertyValue("--script-scale"), scale);
    for (const name of ["rundownMin", "scriptScale"]) {
      assert.equal(notices.repainted.includes(name), false, name);
      assert.equal(notices.announced.includes(name), false, name);
    }
  } finally {
    notices.stop();
    resetVisibleSettings();
  }
});

test("app data: a setting already chosen on this device is not changed by an import", async () => {
  resetVisibleSettings();
  preferences().setTheme("light");
  preferences().setHideShot(false);
  preferences().setPrompterFlag("prompterMirror", false);
  assert.equal(document.documentElement.getAttribute("data-theme"), "light");
  try {
    const result = await window.__appDataTest.importText(JSON.stringify({
      format: "splitpage-app-data", version: 1, history: { docs: [], older: [] },
      prefs: { theme: "dark", hideShot: "1", prompterMirror: "1" }
    }));
    assert.deepEqual(result.prefs, []);
    assert.equal(document.documentElement.getAttribute("data-theme"), "light");
    assert.equal(preferences().theme(), "light");
    assert.equal(viewFlags().hideShot(), false);
    assert.equal(document.getElementById("prompter-scroll").classList.contains("mirror"), false);
  } finally {
    resetVisibleSettings();
  }
});

test("another tab's change to every preference reaches what Settings shows and what the screen uses", () => {
  const source = readFileSync(new URL("../application/preferences/preferences.ts", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("const KEYS = Object.freeze({"));
  const keys = new Map([...block.slice(0, block.indexOf("});")).matchAll(/(\w+): "(splitpage-[a-z-]+)"/g)].map((m) => [m[1], m[2]]));
  const prompter = prompterControls();
  const root = document.documentElement;
  const owner = (name) => preferences()[name]();
  const box = (id) => () => document.getElementById("settings-" + id).checked;
  const field = (id) => () => document.getElementById("settings-" + id).value;
  const radio = (name) => () => document.querySelector('input[name="settings-' + name + '"]:checked')?.value;
  const color = PERSON_COLORS[3];
  const walk = {
    autosave: ["0", false, () => owner("autosave"), box("autosave")],
    clock: ["24", "24", () => owner("clock"), radio("clock")],
    commentAuthor: ["Ada", "Ada", () => owner("commentAuthor"), field("name")],
    commentsSort: ["recent", "recent", () => commentSorting.current()],
    commentFilter: ['{"mode":"all","assignee":""}', "all", () => owner("commentFilter").mode],
    compactBeats: ["1", true, () => document.getElementById("root").classList.contains("is-compact-beats"), box("compact-beats")],
    defaultWpm: ["230", 230, () => owner("defaultWpm"), () => Number(field("default-wpm")())],
    desktopNotice: ["1", true, () => owner("desktopNoticeDismissed")],
    exportDirections: ["1", true, () => owner("exportDirections")],
    hideShot: ["1", true, () => viewFlags().hideShot(), box("hide-shot")],
    microphone: ["desk-mic", "desk-mic", () => owner("microphone")],
    onboarding: ['{"v":1,"done":true}', true, () => owner("onboarding").done],
    panelGrouping: ['{"broll":"by-scene"}', "by-scene", () => brollView.current().group],
    personColor: [color, color, () => owner("myColor"), radio("person-color")],
    prompterColor: ["mint", "mint", () => document.getElementById("prompter").dataset.textColor],
    prompterFlip: ["1", true, () => prompter.flip(), box("prompter-flip")],
    prompterMirror: ["1", true, () => prompter.mirror(), box("prompter-mirror")],
    prompterSceneMode: ["1", true, () => prompter.beatMode(), box("prompter-scene")],
    rundownMin: ["0", true, () => !document.getElementById("rundown").classList.contains("is-min"), box("rundown-full")],
    scriptScale: ["1.35", "1.35", () => document.getElementById("root").style.getPropertyValue("--script-scale"),
      () => String(field("script-scale")() / 100)],
    tagIcons: ["1", true, () => root.hasAttribute("data-tag-icons"), box("tag-icons")],
    taggingHelp: ["1", "1", () => localStorage.getItem(keys.get("taggingHelp"))],
    theme: ["dark", "dark", () => root.dataset.theme, radio("theme")],
    tourDone: ["1", "1", () => localStorage.getItem(keys.get("tourDone"))],
    videoThumbs: ["0", false, () => owner("videoThumbs"), box("video-thumbs")],
    writerSize: ["26", "26", () => String(owner("writerSize")), field("writer-size")]
  };
  assert.deepEqual(Object.keys(walk).sort(), [...keys.keys()].sort());
  const publish = (name, value) => {
    const key = keys.get(name);
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    window.dispatchEvent(new window.StorageEvent("storage", { key, newValue: value, storageArea: localStorage }));
  };
  localStorage.clear();
  const scroll = window.Element.prototype.scrollIntoView;
  window.Element.prototype.scrollIntoView = () => {};
  const fromPoint = document.elementFromPoint;
  document.elementFromPoint = () => null;
  prompter.openPrompter();
  window.__settingsTest.open();
  try {
    for (const [name, [stored, shown, screen, settings]] of Object.entries(walk)) {
      publish(name, stored);
      assert.equal(screen(), shown, name + " on screen");
      if (settings) assert.equal(settings(), shown, name + " in Settings");
    }
    for (const [name, [stored]] of Object.entries(walk)) {
      assert.equal(localStorage.getItem(keys.get(name)), stored, name + " was written over");
    }
  } finally {
    window.__settingsTest.close();
    prompter.closePrompter();
    window.Element.prototype.scrollIntoView = scroll;
    for (const name of Object.keys(walk)) publish(name, null);
    document.elementFromPoint = fromPoint;
  }
  assert.equal(prompter.mirror(), false);
  assert.equal(viewFlags().hideShot(), false);
});

test("Writer applies text size from another tab while it is open", (t) => {
  const scroll = window.Element.prototype.scrollIntoView;
  window.Element.prototype.scrollIntoView = () => {};
  t.after(() => { window.Element.prototype.scrollIntoView = scroll; });
  loadTestDocument({ schema: 2, title: "Writer size", rows: [{ id: "r1", audioText: "Read this" }] });
  const writer = document.getElementById("writer");
  writerControls().openWriter();
  assert.equal(writer.hidden, false);
  try {
    const key = "splitpage-writer-size";
    localStorage.setItem(key, "26");
    window.dispatchEvent(new window.StorageEvent("storage", { key, newValue: "26", storageArea: localStorage }));
    assert.equal(writer.style.getPropertyValue("--wr-font"), "26px");
  } finally {
    preferences().setWriterSize(22);
    writerControls().closeWriter();
  }
});

const SWITCHES = [
  ["hide-shot", "Hide filmed beats", () => viewFlags().hideShot()],
  ["rundown-full", "the full rundown strip", () => !document.getElementById("rundown").classList.contains("is-min")],
  ["prompter-mirror", "Mirror", () => prompterControls().mirror()],
  ["prompter-flip", "Flip", () => prompterControls().flip()],
  ["prompter-scene", "One beat at a time", () => prompterControls().beatMode()]
];
const flip = (id, on) => {
  const input = document.getElementById("settings-" + id);
  input.checked = on;
  input.dispatchEvent(new window.Event("change", { bubbles: true }));
};
const switched = (id) => document.getElementById("settings-" + id).checked;
function unstorable(t) {
  localStorage.clear();
  window.__settingsTest.open();
  const broken = t.mock.method(window.Storage.prototype, "setItem", () => { throw new Error("full"); });
  t.after(() => {
    broken.mock.restore();
    window.__settingsTest.open();
    for (const [id] of SWITCHES) flip(id, false);
    window.__settingsTest.close();
    localStorage.clear();
  });
}

for (const [id, name, screen] of SWITCHES) {
  test(name + " that cannot be stored still holds in this tab, and every place shows it", (t) => {
    unstorable(t);
    flip(id, true);
    assert.equal(screen(), true, "on screen");
    assert.equal(switched(id), true, "in Settings");
  });
}

test("reopening Present keeps the switches that could not be stored", (t) => {
  const scroll = window.Element.prototype.scrollIntoView;
  window.Element.prototype.scrollIntoView = () => {};
  t.after(() => { window.Element.prototype.scrollIntoView = scroll; });
  unstorable(t);
  for (const [id] of SWITCHES) flip(id, true);
  window.__settingsTest.close();
  const prompter = prompterControls();
  for (let opening = 0; opening < 2; opening++) {
    prompter.openPrompter();
    assert.deepEqual(SWITCHES.map(([, , screen]) => screen()), Array(5).fill(true));
    prompter.closePrompter();
  }
});

test("another tab's later choice replaces one this tab could not store", (t) => {
  localStorage.clear();
  const broken = t.mock.method(window.Storage.prototype, "setItem", () => { throw new Error("full"); });
  preferences().setRundownMin(false);
  broken.mock.restore();
  assert.equal(preferences().rundownMin(), false);
  for (const value of ["1", "0"]) {
    localStorage.setItem("splitpage-rundown-min", value);
    window.dispatchEvent(new window.StorageEvent("storage", { key: "splitpage-rundown-min", newValue: value }));
    assert.equal(document.getElementById("rundown").classList.contains("is-min"), value === "1");
  }
  localStorage.clear();
});
