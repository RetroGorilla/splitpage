import { test } from "node:test";
import assert from "node:assert/strict";
import { createPreferences, settingsAppData } from "../../../src/application/preferences/preferences.ts";
import type { AppDataPref, PreferenceChange } from "../../../src/application/preferences/preferences.ts";
import { TABLE_COLUMN_LAYOUTS_KEY, TABLE_COLUMN_WIDTH_MAX } from "../../../src/application/preferences/table-column-layout.ts";
import type { KeyValueStorage } from "../../../src/application/recovery/conflict-stash.ts";
import { memoryStorage } from "../memory-storage.ts";

function setup() {
  const storage = memoryStorage();
  const announced: PreferenceChange[] = [];
  const prefs = createPreferences({ storage: () => storage, announce: (change) => { announced.push(change); } });
  return { storage, announced, prefs };
}

test("panel grouping preferences persist independently across preference owners", () => {
  const { storage, prefs } = setup();
  prefs.setPanelGrouping("broll", "by-scene");
  prefs.setPanelGrouping("gear", "recent");
  prefs.setPanelGrouping("production", "by-scene");
  const restored = createPreferences({ storage: () => storage, announce: () => {} });
  assert.equal(restored.panelGrouping("broll"), "by-scene");
  assert.equal(restored.panelGrouping("gear"), "recent");
  assert.equal(restored.panelGrouping("production"), "by-scene");
});

test("app data adds missing panel choices while preserving each local choice", () => {
  const { prefs } = setup();
  prefs.setPanelGrouping("gear", "recent");
  assert.deepEqual(prefs.appDataImport({ panelGrouping: '{"broll":"by-scene","gear":"by-scene"}' }, []), ["panelGrouping"]);
  assert.equal(prefs.panelGrouping("broll"), "by-scene");
  assert.equal(prefs.panelGrouping("gear"), "recent");
});

test("app data imports only usable table column layout fields and widths", () => {
  const { prefs, storage } = setup();
  const tableColumnLayouts = `{
    "gear": {
      "order": ["notes", 4, null, {}, "name"],
      "widths": {"name": 1, "notes": ${TABLE_COLUMN_WIDTH_MAX}, "aboveMax": ${TABLE_COLUMN_WIDTH_MAX + 1},
        "infinite": 1e999, "negative": -1, "zero": 0, "text": "25", "nullWidth": null},
      "extra": true
    },
    "production": {"order": "name", "widths": {"name": 120.5}},
    "broll": {"order": ["name"], "widths": [120]},
    "empty": {"order": [null], "widths": {"name": 0}},
    "array": [],
    "scalar": true,
    "nullEntry": null
  }`;
  assert.deepEqual(prefs.appDataImport({ tableColumnLayouts }, settingsAppData()), ["tableColumnLayouts"]);
  assert.deepEqual(JSON.parse(storage.getItem(TABLE_COLUMN_LAYOUTS_KEY) ?? ""), {
    gear: { order: ["notes", "name"], widths: { name: 1, notes: TABLE_COLUMN_WIDTH_MAX } },
    production: { widths: { name: 120.5 } },
    broll: { order: ["name"] }
  });
});

test("app data ignores corrupt or empty table column layout preferences", () => {
  const { prefs, storage } = setup();
  for (const tableColumnLayouts of [null, {}, 42, "{", "null", "[]", "true", "{}", '{"gear":{}}']) {
    assert.deepEqual(prefs.appDataImport({ tableColumnLayouts }, settingsAppData()), []);
    assert.equal(storage.getItem(TABLE_COLUMN_LAYOUTS_KEY), null);
  }
});

test("app data adds missing table layouts without replacing local choices or assigning prototypes", () => {
  const { prefs, storage } = setup();
  storage.setItem(TABLE_COLUMN_LAYOUTS_KEY, '{"gear":{"order":["name"]}}');
  const tableColumnLayouts = '{"gear":{"order":["notes"]},"__proto__":{"widths":{"__proto__":180}}}';
  assert.deepEqual(prefs.appDataImport({ tableColumnLayouts }, settingsAppData()), ["tableColumnLayouts"]);
  const saved = JSON.parse(storage.getItem(TABLE_COLUMN_LAYOUTS_KEY) ?? "");
  assert.deepEqual(saved, {
    gear: { order: ["name"] },
    ["__proto__"]: { widths: { ["__proto__"]: 180 } }
  });
  assert.equal(Object.getPrototypeOf(saved), Object.prototype);
  assert.equal(Object.getPrototypeOf(saved["__proto__"].widths), Object.prototype);
  assert.deepEqual(prefs.appDataImport({ tableColumnLayouts }, settingsAppData()), []);
});

test("old Comments grouping migrates to the sort preference without changing other panels", () => {
  const { prefs, storage } = setup();
  storage.items.set("splitpage-panel-grouping", '{"broll":"by-scene","comments":"recent"}');
  assert.equal(prefs.commentsSort(), "recent");
  assert.equal(storage.items.get("splitpage-comments-sort"), "recent");
  assert.equal(storage.items.get("splitpage-panel-grouping"), '{"broll":"by-scene"}');
  prefs.setCommentsSort("by-scene");
  assert.equal(prefs.commentsSort(), "by-scene");
});

test("a legacy B-roll grouping moves into the per-panel preference without duplicating it", () => {
  const { prefs, storage } = setup();
  storage.items.set("splitpage-broll-view", '{"filter":"shot","group":"location","pageGroup":"person"}');
  assert.equal(prefs.panelGrouping("broll"), "location");
  assert.deepEqual(JSON.parse(storage.items.get("splitpage-broll-view") || ""), { filter: "shot", pageGroup: "person" });
  assert.deepEqual(JSON.parse(storage.items.get("splitpage-panel-grouping") || ""), { broll: "location" });
});

test("B-roll panel grouping accepts prop alongside existing modes and migrates legacy prop grouping", () => {
  const { prefs, storage } = setup();
  prefs.setPanelGrouping("broll", "prop");
  assert.equal(prefs.panelGrouping("broll"), "prop");
  const legacy = setup();
  legacy.storage.items.set("splitpage-broll-view", '{"filter":"all","group":"prop","pageGroup":"prop"}');
  assert.equal(legacy.prefs.panelGrouping("broll"), "prop");
  assert.deepEqual(JSON.parse(legacy.storage.items.get("splitpage-broll-view") || ""), { filter: "all", pageGroup: "prop" });
  assert.deepEqual(JSON.parse(legacy.storage.items.get("splitpage-panel-grouping") || ""), { broll: "prop" });
  assert.equal(storage.items.get("splitpage-panel-grouping"), '{"broll":"prop"}');
});

test("the stored keys keep the 3.x names, and each key maps back to its preference", () => {
  const { prefs } = setup();
  assert.equal(prefs.nameOf("splitpage-autosave"), "autosave");
  assert.equal(prefs.nameOf("splitpage-comment-author"), "commentAuthor");
  assert.equal(prefs.nameOf("splitpage-hide-shot"), "hideShot");
  assert.equal(prefs.nameOf("splitpage-microphone"), "microphone");
  assert.equal(prefs.nameOf("splitpage-onboarding"), "onboarding");
  assert.equal(prefs.nameOf("splitpage-tagging-help-dismissed"), "taggingHelp");
  assert.equal(prefs.nameOf("splitpage-tour-done"), "tourDone");
  assert.equal(prefs.nameOf("splitpage-writer-size"), "writerSize");
  assert.equal(prefs.nameOf("splitpage-clock"), "clock");
  assert.equal(prefs.nameOf("splitpage-collab-server"), null);
  assert.equal(prefs.nameOf("splitpage-default-wpm"), "defaultWpm");
  assert.equal(prefs.nameOf("splitpage-desktop-notice-dismissed"), "desktopNotice");
  assert.equal(prefs.nameOf("splitpage-export-directions"), "exportDirections");
  assert.equal(prefs.nameOf("splitpage-person-color"), "personColor");
  assert.equal(prefs.nameOf("splitpage-prompter-flip"), "prompterFlip");
  assert.equal(prefs.nameOf("splitpage-prompter-mirror"), "prompterMirror");
  assert.equal(prefs.nameOf("splitpage-prompter-scene-mode"), "prompterSceneMode");
  assert.equal(prefs.nameOf("splitpage-rundown-min"), "rundownMin");
  assert.equal(prefs.nameOf("splitpage-script-scale"), "scriptScale");
  assert.equal(prefs.nameOf("splitpage-tag-icons"), "tagIcons");
  assert.equal(prefs.nameOf("splitpage-theme"), "theme");
  assert.equal(prefs.nameOf("splitpage-video-thumbs"), "videoThumbs");
  assert.equal(prefs.nameOf("splitpage-comments-sort"), "commentsSort");
  assert.equal(prefs.nameOf("splitpage-comments-filter"), "commentFilter");
  assert.equal(prefs.nameOf("splitpage-comments-hide-resolved"), null);
});

test("the clock and the theme read as system unless a known mode is stored, and choosing system removes the key", () => {
  const { prefs, storage, announced } = setup();
  assert.equal(prefs.clock(), "system");
  assert.equal(prefs.theme(), "system");
  storage.items.set("splitpage-clock", "13");
  storage.items.set("splitpage-theme", "blue");
  assert.equal(prefs.clock(), "system");
  assert.equal(prefs.theme(), "system");
  prefs.setClock("24");
  prefs.setTheme("dark");
  assert.equal(prefs.clock(), "24");
  assert.equal(prefs.theme(), "dark");
  assert.equal(storage.items.get("splitpage-clock"), "24");
  assert.equal(storage.items.get("splitpage-theme"), "dark");
  prefs.setClock("system");
  prefs.setTheme("system");
  assert.equal(storage.items.has("splitpage-clock"), false);
  assert.equal(storage.items.has("splitpage-theme"), false);
  assert.deepEqual(announced, [
    { key: "splitpage-clock", value: "24" },
    { key: "splitpage-theme", value: "dark" },
    { key: "splitpage-clock", value: null },
    { key: "splitpage-theme", value: null }
  ]);
});

test("my colour reads only a palette colour, upper-cased, and setting none removes it", () => {
  const { prefs, storage, announced } = setup();
  assert.equal(prefs.myColor(), "");
  storage.items.set("splitpage-person-color", "#80bdfb");
  assert.equal(prefs.myColor(), "#80BDFB");
  storage.items.set("splitpage-person-color", "#000000");
  assert.equal(prefs.myColor(), "");
  prefs.setMyColor("#F9B64F");
  assert.equal(storage.items.get("splitpage-person-color"), "#F9B64F");
  prefs.setMyColor(null);
  assert.equal(storage.items.has("splitpage-person-color"), false);
  assert.deepEqual(announced, [
    { key: "splitpage-person-color", value: "#F9B64F" },
    { key: "splitpage-person-color", value: null }
  ]);
});

test("the default reading speed is 150 unless 60 to 400 is stored, and 150 is stored as no value", () => {
  const { prefs, storage, announced } = setup();
  assert.equal(prefs.defaultWpm(), 150);
  storage.items.set("splitpage-default-wpm", "59");
  assert.equal(prefs.defaultWpm(), 150);
  storage.items.set("splitpage-default-wpm", "401");
  assert.equal(prefs.defaultWpm(), 150);
  storage.items.set("splitpage-default-wpm", "180wpm");
  assert.equal(prefs.defaultWpm(), 180);
  prefs.setDefaultWpm(220);
  assert.equal(storage.items.get("splitpage-default-wpm"), "220");
  prefs.setDefaultWpm(150);
  assert.equal(storage.items.has("splitpage-default-wpm"), false);
  assert.deepEqual(announced, [
    { key: "splitpage-default-wpm", value: "220" },
    { key: "splitpage-default-wpm", value: null }
  ]);
});

test("each switch keeps its stored form: rundown 1 or 0, tag icons 1 or none, video thumbnails none or 0, export directions none or 0", () => {
  const { prefs, storage, announced } = setup();
  assert.deepEqual([prefs.rundownMin(), prefs.tagIcons(), prefs.videoThumbs(), prefs.exportDirections()], [true, false, true, true]);
  prefs.setRundownMin(true);
  prefs.setTagIcons(true);
  prefs.setVideoThumbs(false);
  prefs.setExportDirections(false);
  assert.deepEqual([prefs.rundownMin(), prefs.tagIcons(), prefs.videoThumbs(), prefs.exportDirections()], [true, true, false, false]);
  assert.deepEqual([...storage.items], [
    ["splitpage-rundown-min", "1"],
    ["splitpage-tag-icons", "1"],
    ["splitpage-video-thumbs", "0"],
    ["splitpage-export-directions", "0"]
  ]);
  prefs.setRundownMin(false);
  assert.equal(prefs.rundownMin(), false);
  prefs.setTagIcons(false);
  prefs.setVideoThumbs(true);
  prefs.setExportDirections(true);
  assert.deepEqual([...storage.items], [["splitpage-rundown-min", "0"]]);
  assert.deepEqual(announced.map((c) => c.value), ["1", "1", "0", "0", "0", null, null, null]);
});

test("Present remembers the selected reading colour and only accepts readable presets", () => {
  const { prefs, storage, announced } = setup();
  assert.equal(prefs.prompterColor(), "white");
  assert.equal(prefs.nameOf("splitpage-prompter-color"), "prompterColor");
  for (const name of ["yellow", "mint", "blue", "white"]) {
    prefs.setPrompterColor(name);
    assert.equal(prefs.prompterColor(), name);
    assert.equal(prefs.appDataExport(settingsAppData()).prompterColor, name === "white" ? null : name);
  }
  prefs.setPrompterColor("mint");
  prefs.setPrompterColor("black");
  assert.equal(prefs.prompterColor(), "mint");
  assert.deepEqual(announced.at(-1), { key: "splitpage-prompter-color", value: "mint" });
  storage.items.set("splitpage-prompter-color", "#111111");
  assert.equal(prefs.prompterColor(), "white");
  storage.items.delete("splitpage-prompter-color");
  assert.deepEqual(prefs.appDataImport({ prompterColor: "black" }, settingsAppData()), []);
  assert.deepEqual(prefs.appDataImport({ prompterColor: "yellow" }, settingsAppData()), ["prompterColor"]);
  assert.equal(prefs.prompterColor(), "yellow");
});

test("the prompter's three switches read on only for 1 and store 1 or 0", () => {
  const { prefs, storage, announced } = setup();
  assert.equal(prefs.prompterFlag("prompterMirror"), false);
  prefs.setPrompterFlag("prompterMirror", true);
  prefs.setPrompterFlag("prompterFlip", false);
  prefs.setPrompterFlag("prompterSceneMode", true);
  assert.deepEqual([prefs.prompterFlag("prompterMirror"), prefs.prompterFlag("prompterFlip"), prefs.prompterFlag("prompterSceneMode")], [true, false, true]);
  assert.deepEqual(announced, [
    { key: "splitpage-prompter-mirror", value: "1" },
    { key: "splitpage-prompter-flip", value: "0" },
    { key: "splitpage-prompter-scene-mode", value: "1" }
  ]);
  storage.items.set("splitpage-prompter-mirror", "true");
  assert.equal(prefs.prompterFlag("prompterMirror"), false);
});

test("the prompter's underlines read on unless 0 is stored", () => {
  const { prefs, storage, announced } = setup();
  assert.equal(prefs.prompterFlag("prompterUnderlines"), true);
  assert.equal(prefs.nameOf("splitpage-prompter-underlines"), "prompterUnderlines");
  prefs.setPrompterFlag("prompterUnderlines", false);
  assert.equal(prefs.prompterFlag("prompterUnderlines"), false);
  assert.deepEqual(announced, [{ key: "splitpage-prompter-underlines", value: "0" }]);
  storage.items.set("splitpage-prompter-underlines", "no");
  assert.equal(prefs.prompterFlag("prompterUnderlines"), true);
});

test("the script zoom reads 1 unless a value in range is stored, rounds writes and removes the default", () => {
  const { prefs, storage, announced } = setup();
  assert.equal(prefs.scriptScale(), 1);
  storage.items.set("splitpage-script-scale", "2.5");
  assert.equal(prefs.scriptScale(), 1);
  storage.items.set("splitpage-script-scale", "0.7");
  assert.equal(prefs.scriptScale(), 0.7);
  prefs.setScriptScale(1.304);
  assert.equal(storage.items.get("splitpage-script-scale"), "1.3");
  prefs.setScriptScale(1);
  assert.equal(storage.items.get("splitpage-script-scale"), "1");
  prefs.clearScriptScale();
  assert.equal(storage.items.has("splitpage-script-scale"), false);
  assert.deepEqual(announced, [
    { key: "splitpage-script-scale", value: "1.3" },
    { key: "splitpage-script-scale", value: "1" },
    { key: "splitpage-script-scale", value: null }
  ]);
});

test("the desktop notice is shown again by removing its key", () => {
  const { prefs, storage, announced } = setup();
  assert.equal(prefs.desktopNoticeDismissed(), false);
  storage.items.set("splitpage-desktop-notice-dismissed", "0");
  assert.equal(prefs.desktopNoticeDismissed(), false);
  prefs.dismissDesktopNotice();
  assert.equal(prefs.desktopNoticeDismissed(), true);
  assert.equal(storage.items.get("splitpage-desktop-notice-dismissed"), "1");
  prefs.resetDesktopNotice();
  assert.equal(prefs.desktopNoticeDismissed(), false);
  assert.equal(storage.items.has("splitpage-desktop-notice-dismissed"), false);
  assert.deepEqual(announced, [
    { key: "splitpage-desktop-notice-dismissed", value: "1" },
    { key: "splitpage-desktop-notice-dismissed", value: null }
  ]);
});

test("the chosen microphone is one stored id, system default when empty, announced on every change", () => {
  const { prefs, storage, announced } = setup();
  assert.equal(prefs.microphone(), "");
  prefs.setMicrophone("abc123");
  assert.equal(prefs.microphone(), "abc123");
  assert.equal(storage.items.get("splitpage-microphone"), "abc123");
  prefs.setMicrophone("");
  assert.equal(prefs.microphone(), "");
  assert.equal(storage.items.has("splitpage-microphone"), false);
  storage.items.set("splitpage-microphone", "x".repeat(513));
  assert.equal(prefs.microphone(), "", "a stored id longer than any device id is read as the system default");
  prefs.setMicrophone("y".repeat(513));
  assert.equal(storage.items.has("splitpage-microphone"), false);
  assert.deepEqual(announced.slice(0, 2), [
    { key: "splitpage-microphone", value: "abc123" },
    { key: "splitpage-microphone", value: null }
  ]);
});

test("the chosen microphone stays on this device: Export app data neither carries nor restores it", () => {
  const source = setup();
  source.prefs.setMicrophone("abc123");
  assert.equal("microphone" in source.prefs.appDataExport(settingsAppData()), false);
  const target = setup();
  target.prefs.appDataImport({ microphone: "abc123" }, settingsAppData());
  assert.equal(target.prefs.microphone(), "");
});

test("the settings carried by Export app data keep their names, keys, order and checks", () => {
  assert.deepEqual(settingsAppData().map((p) => [p.name, p.key]), [
    ["theme", "splitpage-theme"],
    ["clock", "splitpage-clock"],
    ["personColor", "splitpage-person-color"],
    ["defaultWpm", "splitpage-default-wpm"],
    ["hideShot", "splitpage-hide-shot"],
    ["prompterMirror", "splitpage-prompter-mirror"],
    ["prompterFlip", "splitpage-prompter-flip"],
    ["prompterSceneMode", "splitpage-prompter-scene-mode"],
    ["prompterUnderlines", "splitpage-prompter-underlines"],
    ["prompterColor", "splitpage-prompter-color"],
    ["rundownMin", "splitpage-rundown-min"],
    ["videoThumbs", "splitpage-video-thumbs"],
    ["tagIcons", "splitpage-tag-icons"],
    ["compactBeats", "splitpage-compact-beats"],
    ["scriptScale", "splitpage-script-scale"],
    ["tableColumnLayouts", TABLE_COLUMN_LAYOUTS_KEY],
    ["workspaceViews", "splitpage-workspace-views"]
  ]);
  const valid = (name: string, value: string): boolean => settingsAppData().filter((p) => p.name === name)[0]?.valid(value) ?? false;
  assert.deepEqual(["system", "light", "dark", "dim"].map((v) => valid("theme", v)), [true, true, true, false]);
  assert.deepEqual(["system", "12", "24", "13"].map((v) => valid("clock", v)), [true, true, true, false]);
  assert.deepEqual(["#80bdfb", "#000000"].map((v) => valid("personColor", v)), [true, false]);
  assert.deepEqual(["60", "400", "59", "401", "150.5", "0150"].map((v) => valid("defaultWpm", v)), [true, true, false, false, false, false]);
  assert.deepEqual(["0", "1", "yes"].map((v) => valid("rundownMin", v)), [true, true, false]);
  assert.deepEqual(["0.7", "2", "1.125", "0.6", "1.1234", "2.1"].map((v) => valid("scriptScale", v)), [true, true, true, false, false, false]);
});

test("the usual ending is kept until it is turned off, and travels with app data", () => {
  const source = setup(), target = setup();
  assert.equal(source.prefs.usualEnding(), null);
  source.prefs.setUsualEnding("Bye\nfor now");
  assert.equal(source.prefs.usualEnding(), "Bye\nfor now");
  assert.deepEqual(target.prefs.appDataImport({ usualEnding: "Bye\nfor now" }, []), ["usualEnding"]);
  assert.equal(target.prefs.usualEnding(), "Bye\nfor now");
  target.prefs.setUsualEnding(null);
  assert.equal(target.prefs.usualEnding(), null);
  assert.deepEqual(target.prefs.appDataImport({ usualEnding: "x".repeat(5001) }, []), []);
  const faces = String.fromCodePoint(0x1f600).repeat(3000);
  assert.deepEqual(target.prefs.appDataImport({ usualEnding: faces }, []), ["usualEnding"]);
  assert.equal(target.prefs.usualEnding(), faces);
});

test("rundown and zoom still export and import their stored forms silently, excluding desktop notice dismissal", () => {
  const source = setup();
  source.prefs.setRundownMin(true);
  source.prefs.setScriptScale(1.25);
  source.prefs.dismissDesktopNotice();
  const exported = source.prefs.appDataExport(settingsAppData());
  assert.equal(exported["rundownMin"], "1");
  assert.equal(exported["scriptScale"], "1.25");
  assert.equal(Object.hasOwn(exported, "desktopNotice"), false);
  const target = setup();
  assert.deepEqual(target.prefs.appDataImport(exported, settingsAppData()), ["rundownMin", "scriptScale"]);
  assert.equal(target.prefs.rundownMin(), true);
  assert.equal(target.prefs.scriptScale(), 1.25);
  assert.equal(target.prefs.desktopNoticeDismissed(), false);
  assert.deepEqual(target.announced, []);
  source.prefs.clearScriptScale();
  assert.equal(source.prefs.appDataExport(settingsAppData())["scriptScale"], null);
});

test("compact beats are off until switched on, announce each change and travel with the app data", () => {
  const { prefs, storage, announced } = setup();
  assert.equal(prefs.nameOf("splitpage-compact-beats"), "compactBeats");
  assert.equal(prefs.compactBeats(), false);
  prefs.setCompactBeats(true);
  assert.equal(prefs.compactBeats(), true);
  assert.equal(prefs.appDataExport(settingsAppData())["compactBeats"], "1");
  const target = setup();
  assert.deepEqual(target.prefs.appDataImport({ compactBeats: "1" }, settingsAppData()), ["compactBeats"]);
  assert.equal(target.prefs.compactBeats(), true);
  assert.deepEqual(setup().prefs.appDataImport({ compactBeats: "yes" }, settingsAppData()), []);
  prefs.setCompactBeats(false);
  assert.equal(prefs.compactBeats(), false);
  assert.equal(storage.getItem("splitpage-compact-beats"), null);
  assert.deepEqual(announced, [
    { key: "splitpage-compact-beats", value: "1" },
    { key: "splitpage-compact-beats", value: null }
  ]);
});

test("desktop notice and zoom writes still announce when storage is unavailable", () => {
  const announced: PreferenceChange[] = [];
  const prefs = createPreferences({ storage: () => null, announce: (change) => { announced.push(change); } });
  assert.equal(prefs.desktopNoticeDismissed(), false);
  prefs.dismissDesktopNotice();
  prefs.resetDesktopNotice();
  prefs.setScriptScale(1.25);
  prefs.clearScriptScale();
  assert.deepEqual(announced, [
    { key: "splitpage-desktop-notice-dismissed", value: "1" },
    { key: "splitpage-desktop-notice-dismissed", value: null },
    { key: "splitpage-script-scale", value: "1.25" },
    { key: "splitpage-script-scale", value: null }
  ]);
});

test("autosave is on until it is switched off, and switching announces the change", () => {
  const { prefs, storage, announced } = setup();
  assert.equal(prefs.autosave(), true);
  prefs.setAutosave(false);
  assert.equal(storage.items.get("splitpage-autosave"), "0");
  assert.equal(prefs.autosave(), false);
  prefs.setAutosave(true);
  assert.equal(storage.items.get("splitpage-autosave"), "1");
  assert.deepEqual(announced, [
    { key: "splitpage-autosave", value: "0" },
    { key: "splitpage-autosave", value: "1" }
  ]);
});

test("the comment author reads as empty when none is stored; setting and remembering a new name both announce it", () => {
  const { prefs, storage, announced } = setup();
  assert.equal(prefs.commentAuthor(), "");
  prefs.rememberCommentAuthor("Ann");
  assert.equal(prefs.commentAuthor(), "Ann");
  assert.deepEqual(announced, [{ key: "splitpage-comment-author", value: "Ann" }]);
  prefs.setCommentAuthor("Bo");
  assert.equal(storage.items.get("splitpage-comment-author"), "Bo");
  assert.deepEqual(announced, [
    { key: "splitpage-comment-author", value: "Ann" },
    { key: "splitpage-comment-author", value: "Bo" }
  ]);
});

test("remembering the name already stored announces nothing", () => {
  const { prefs, announced } = setup();
  prefs.setCommentAuthor("Ann");
  announced.length = 0;
  prefs.rememberCommentAuthor("Ann");
  assert.deepEqual(announced, []);
  assert.equal(prefs.commentAuthor(), "Ann");
});

test("hide-shot is off until set and announces each change", () => {
  const { prefs, announced } = setup();
  assert.equal(prefs.hideShot(), false);
  prefs.setHideShot(true);
  assert.equal(prefs.hideShot(), true);
  prefs.setHideShot(false);
  assert.equal(prefs.hideShot(), false);
  assert.deepEqual(announced.map((a) => a.value), ["1", "0"]);
});

test("the tagging help is shown with 0 and dismissed with 1 without announcing, and announcing it again passes the stored value on", () => {
  const { prefs, storage, announced } = setup();
  prefs.announceTaggingHelp();
  assert.deepEqual(announced, [{ key: "splitpage-tagging-help-dismissed", value: null }]);
  prefs.taggingHelpShown();
  assert.equal(storage.items.get("splitpage-tagging-help-dismissed"), "0");
  prefs.taggingHelpDismissed();
  assert.equal(storage.items.get("splitpage-tagging-help-dismissed"), "1");
  assert.equal(announced.length, 1);
  prefs.announceTaggingHelp();
  assert.deepEqual(announced[1], { key: "splitpage-tagging-help-dismissed", value: "1" });
});

test("the tour is marked done silently and resetting it removes the key and announces", () => {
  const { prefs, storage, announced } = setup();
  prefs.tourFinished();
  assert.equal(storage.items.get("splitpage-tour-done"), "1");
  assert.deepEqual(announced, []);
  prefs.resetTour();
  assert.equal(storage.items.has("splitpage-tour-done"), false);
  assert.deepEqual(announced, [{ key: "splitpage-tour-done", value: null }]);
});

test("the onboarding record is stored as JSON, reads back only as an object, and the prompter's skip never overwrites one", () => {
  const { prefs, storage } = setup();
  assert.equal(prefs.onboarding(), null);
  prefs.skipOnboardingForPrompter();
  assert.deepEqual(prefs.onboarding(), { v: 1, done: true, skipped: true, at: "prompter-launch" });
  prefs.recordOnboarding(false, "2026-10-22T00:00:00.000Z");
  assert.deepEqual(prefs.onboarding(), { v: 1, done: true, skipped: false, at: "2026-10-22T00:00:00.000Z" });
  prefs.skipOnboardingForPrompter();
  assert.equal(prefs.onboarding()?.["skipped"], false);
  storage.items.set("splitpage-onboarding", "42");
  assert.equal(prefs.onboarding(), null);
  storage.items.set("splitpage-onboarding", "{broken");
  assert.equal(prefs.onboarding(), null);
});

test("the writer size reads as none when absent or not a number, is clamped to the range, and setting announces", () => {
  const { prefs, storage, announced } = setup();
  assert.equal(prefs.writerSize(), null);
  storage.items.set("splitpage-writer-size", "abc");
  assert.equal(prefs.writerSize(), null);
  storage.items.set("splitpage-writer-size", "5");
  assert.equal(prefs.writerSize(), 16);
  storage.items.set("splitpage-writer-size", "99");
  assert.equal(prefs.writerSize(), 34);
  prefs.setWriterSize(22);
  assert.equal(prefs.writerSize(), 22);
  assert.deepEqual(announced, [{ key: "splitpage-writer-size", value: "22" }]);
});

test("storage that is missing or throws reads as defaults and a write that fails still announces", () => {
  const announced: PreferenceChange[] = [];
  const fail = function (): never { throw new Error("storage is off"); };
  const broken: KeyValueStorage = { getItem: fail, setItem: fail, removeItem: fail };
  for (const storage of [() => broken, () => null]) {
    const prefs = createPreferences({ storage: storage, announce: (change) => { announced.push(change); } });
    assert.equal(prefs.autosave(), true);
    assert.equal(prefs.commentAuthor(), "");
    assert.equal(prefs.writerSize(), null);
    assert.equal(prefs.onboarding(), null);
    prefs.setAutosave(false);
    prefs.taggingHelpDismissed();
    prefs.skipOnboardingForPrompter();
  }
  assert.equal(announced.length, 2);
});

test("a listener that throws does not stop the write", () => {
  const storage = memoryStorage();
  const prefs = createPreferences({ storage: () => storage, announce: () => { throw new Error("listener"); } });
  prefs.setAutosave(false);
  assert.equal(storage.items.get("splitpage-autosave"), "0");
});

const EXTRA: readonly AppDataPref[] = [{ name: "theme", key: "splitpage-theme", valid: (v) => v === "dark" }];

test("comments sort defaults to position, accepts recent and announces normalized writes", () => {
  const { prefs, storage, announced } = setup();
  assert.equal(prefs.commentsSort(), "position");
  storage.items.set("splitpage-comments-sort", "unknown");
  assert.equal(prefs.commentsSort(), "position");
  prefs.setCommentsSort("recent");
  assert.equal(prefs.commentsSort(), "recent");
  prefs.setCommentsSort("unknown");
  assert.equal(prefs.commentsSort(), "position");
  prefs.setCommentsSort("position");
  assert.deepEqual(announced, [
    { key: "splitpage-comments-sort", value: "recent" },
    { key: "splitpage-comments-sort", value: "position" },
    { key: "splitpage-comments-sort", value: "position" }
  ]);
});

test("comment filter keeps its JSON form, defaults and private legacy fallback", () => {
  const { prefs, storage, announced } = setup();
  assert.deepEqual(prefs.commentFilter(), { mode: "open", assignee: "" });
  storage.items.set("splitpage-comments-hide-resolved", "false");
  assert.deepEqual(prefs.commentFilter(), { mode: "all", assignee: "" });
  storage.items.set("splitpage-comments-hide-resolved", "true");
  assert.deepEqual(prefs.commentFilter(), { mode: "open", assignee: "" });
  for (const mode of ["open", "resolved", "all"]) {
    prefs.setCommentFilter({ mode, assignee: "Ada" });
    assert.deepEqual(prefs.commentFilter(), { mode, assignee: "Ada" });
  }
  assert.deepEqual(announced, ["open", "resolved", "all"].map((mode) => ({
    key: "splitpage-comments-filter", value: JSON.stringify({ mode, assignee: "Ada" })
  })));
  assert.equal(storage.items.get("splitpage-comments-filter"), '{"mode":"all","assignee":"Ada"}');
  storage.items.set("splitpage-comments-hide-resolved", "false");
  for (const raw of ['{"mode":"unknown","assignee":42}', '{broken']) {
    storage.items.set("splitpage-comments-filter", raw);
    assert.deepEqual(prefs.commentFilter(), { mode: "open", assignee: "" });
  }
  for (const raw of ["", "null", "42"]) {
    storage.items.set("splitpage-comments-filter", raw);
    assert.deepEqual(prefs.commentFilter(), { mode: "all", assignee: "" });
  }
  const count = announced.length;
  assert.equal(prefs.commentFilter().mode, "all");
  assert.equal(announced.length, count);
});

test("comments preferences reread changes shared with another owner without announcing reads", () => {
  const { prefs, storage, announced } = setup();
  const other = createPreferences({ storage: () => storage, announce: () => {} });
  other.setCommentsSort("recent");
  other.setCommentFilter({ mode: "resolved", assignee: "Bo" });
  assert.equal(prefs.commentsSort(), "recent");
  assert.deepEqual(prefs.commentFilter(), { mode: "resolved", assignee: "Bo" });
  storage.items.delete("splitpage-comments-sort");
  storage.items.delete("splitpage-comments-filter");
  assert.equal(prefs.commentsSort(), "position");
  assert.deepEqual(prefs.commentFilter(), { mode: "open", assignee: "" });
  assert.deepEqual(announced, []);
});

test("comments writes still announce when storage is unavailable", () => {
  for (const storage of [() => null, () => { throw new Error("storage"); }]) {
    const announced: PreferenceChange[] = [];
    const prefs = createPreferences({ storage, announce: (change) => { announced.push(change); } });
    assert.equal(prefs.commentsSort(), "position");
    assert.deepEqual(prefs.commentFilter(), { mode: "open", assignee: "" });
    prefs.setCommentsSort("recent");
    prefs.setCommentFilter({ mode: "all", assignee: "" });
    assert.deepEqual(announced, [
      { key: "splitpage-comments-sort", value: "recent" },
      { key: "splitpage-comments-filter", value: '{"mode":"all","assignee":""}' }
    ]);
  }
});

test("app data owns comments sort validation, announces imports and preserves the export bytes", () => {
  const { prefs, storage, announced } = setup();
  assert.equal(JSON.stringify(prefs.appDataExport(settingsAppData())), '{"onboarding":null,"tourDone":null,"commentAuthor":null,"writerSize":null,"usualEnding":null,"taggingHelpDismissed":null,"autosave":null,"commentsSort":null,"panelGrouping":null,"theme":null,"clock":null,"personColor":null,"defaultWpm":null,"hideShot":null,"prompterMirror":null,"prompterFlip":null,"prompterSceneMode":null,"prompterUnderlines":null,"prompterColor":null,"rundownMin":null,"videoThumbs":null,"tagIcons":null,"compactBeats":null,"scriptScale":null,"tableColumnLayouts":null,"workspaceViews":null}');
  for (const commentsSort of ["unknown", "Recent", "", 1, null]) {
    assert.deepEqual(prefs.appDataImport({ commentsSort }, []), []);
  }
  for (const commentsSort of ["recent", "position", "by-scene"]) {
    storage.items.delete("splitpage-comments-sort");
    assert.deepEqual(prefs.appDataImport({ commentsSort }, []), ["commentsSort"]);
    assert.equal(prefs.commentsSort(), commentsSort);
    assert.deepEqual(prefs.appDataImport({ commentsSort: "recent" }, []), []);
  }
  prefs.setCommentFilter({ mode: "all", assignee: "Ada" });
  const exported = prefs.appDataExport(settingsAppData());
  const target = setup();
  assert.deepEqual(target.prefs.appDataImport(exported, settingsAppData()), ["commentsSort"]);
  assert.equal(JSON.stringify(target.prefs.appDataExport(settingsAppData())), JSON.stringify(exported));
  assert.equal(Object.hasOwn(exported, "commentFilter"), false);
  assert.equal(announced.length, 4);
  assert.deepEqual(target.announced, [{ key: "splitpage-comments-sort", value: "by-scene" }]);
});

test("exporting the app data lists every owned preference by name, with the onboarding record parsed and absent values as none", () => {
  const { prefs, storage } = setup();
  storage.items.set("splitpage-theme", "dark");
  storage.items.set("splitpage-writer-size", "20");
  prefs.recordOnboarding(true, "t");
  assert.deepEqual(prefs.appDataExport(EXTRA), {
    onboarding: { v: 1, done: true, skipped: true, at: "t" },
    tourDone: null,
    commentAuthor: null,
    writerSize: "20",
    usualEnding: null,
    taggingHelpDismissed: null,
    autosave: null,
    commentsSort: null,
    panelGrouping: null,
    theme: "dark"
  });
});

test("importing app data writes only valid values for keys that are not set yet, silently, and names what it wrote", () => {
  const { prefs, storage, announced } = setup();
  storage.items.set("splitpage-autosave", "0");
  const written = prefs.appDataImport({
    tourDone: "1",
    commentAuthor: "   ",
    writerSize: "40",
    taggingHelpDismissed: "1",
    autosave: "1",
    theme: "dark",
    unknown: "x"
  }, EXTRA);
  assert.deepEqual(written, ["tourDone", "taggingHelpDismissed", "theme"]);
  assert.equal(storage.items.get("splitpage-autosave"), "0", "a value already set stays");
  assert.equal(storage.items.has("splitpage-comment-author"), false, "a blank name is refused");
  assert.equal(storage.items.has("splitpage-writer-size"), false, "a size out of range is refused");
  assert.deepEqual(announced, []);
});

test("importing app data ignores a value that is not text and input that is not an object", () => {
  const { prefs, storage } = setup();
  assert.deepEqual(prefs.appDataImport(null, []), []);
  assert.deepEqual(prefs.appDataImport([1], []), []);
  assert.deepEqual(prefs.appDataImport({ tourDone: 1 }, []), []);
  assert.equal(storage.items.size, 0);
});

test("importing the onboarding record fills a missing one, keeps the local values over incoming ones, and caps what it takes", () => {
  const { prefs, storage } = setup();
  assert.deepEqual(prefs.appDataImport({ onboarding: { done: true, skipped: false, at: "x".repeat(300), junk: [1], ["__proto__"]: 1 } }, []), ["onboarding"]);
  const first = prefs.onboarding() as Record<string, unknown>;
  assert.equal(first["done"], true);
  assert.equal((first["at"] as string).length, 200);
  assert.equal("junk" in first, false);
  storage.items.set("splitpage-onboarding", JSON.stringify({ done: false, v: 1 }));
  assert.deepEqual(prefs.appDataImport({ onboarding: { done: true, skipped: true } }, []), ["onboarding"], "a key the local record lacks is added");
  assert.deepEqual(prefs.onboarding(), { skipped: true, done: false, v: 1 });
  assert.deepEqual(prefs.appDataImport({ onboarding: { done: true } }, []), [], "nothing new to add");
  storage.items.set("splitpage-onboarding", "[1]");
  assert.deepEqual(prefs.appDataImport({ onboarding: { done: true } }, []), [], "a local record that is not an object is left alone");
  assert.equal(storage.items.get("splitpage-onboarding"), "[1]");
});
