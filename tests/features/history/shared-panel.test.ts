import "../../../src/test/_dom.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { createSharedHistoryPanel } from "../../../src/features/history/shared-panel.ts";
import type { SharedHistoryPreview, SharedHistorySource, SharedHistoryVersion } from "../../../src/features/history/ports.ts";
import { wordsLeftNotice } from "../../../src/application/editing/open-boxes.ts";
import type { SharedHistoryOtherChange } from "../../../src/application/collaboration/history-changes.ts";
import { fakeNotices } from "../fakes.ts";

const version: SharedHistoryVersion = { id: "old", at: 1, names: ["Ada"], kind: "legacy", name: null };
const otherVersion: SharedHistoryVersion = { id: "new", at: 2, names: ["Bea"], kind: "legacy", name: null };
const listed = (...cuts: SharedHistoryVersion[]) => ({ cuts, canName: false, canRestore: false, restoreSupported: false });
const preview: SharedHistoryPreview = {
  title: "Old version", outline: [], loadPictures: async () => {}, missingPictures: () => 0, saveCopy: async () => true
};
const emptyDiff = {
  diff: { hasChanges: false, title: { changed: false, text: "Old version" }, entries: [] },
  loadPictures: async () => {}
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function setup(fields: Partial<SharedHistorySource> = {}) {
  document.body.innerHTML = '<section id="shared-restore-banner" hidden><button id="shared-restore-before">Before restore</button>' +
    '<button id="shared-restore-dismiss">Dismiss</button></section><section id="history-panel"><div class="history-scroll"><div id="history-list"></div></div></section>';
  const list = document.querySelector<HTMLElement>("#history-list");
  assert.ok(list);
  const noticeFake = fakeNotices();
  const source: SharedHistorySource = {
    online: () => true, list: async () => listed(version), read: async () => preview,
    compare: async () => emptyDiff, putBack: () => false,
    name: async () => {}, restore: async () => "noop", closePreview: () => {}, ...fields
  };
  let current = source;
  let before: number | null = null;
  let changed: (() => void) | undefined;
  let versionStored: (() => void) | undefined;
  let boxesSent = async () => true;
  function noteRestore(sequence: number | null) {
    before = sequence;
    changed?.();
  }
  const panel = createSharedHistoryPanel({
    sendOpenBoxes: () => boxesSent(),
    openBoxNames: () => ["the length of beat 1"],
    active: () => true, current: () => current, onChange: listener => { changed = listener; return () => { changed = undefined; }; },
    restoredSequence: () => before, dismissRestore: () => noteRestore(null),
    onVersionStored: listener => { versionStored = listener; return () => { versionStored = undefined; }; }
  }, time => time.toISOString(), noticeFake.notices.show, async () => {}, () => "Ada", sequence => { void panel.render(sequence); });
  list.addEventListener("click", event => { panel.click(event); });
  const click = (selector: string) => {
    const button = list.querySelector<HTMLButtonElement>(selector);
    assert.ok(button, selector);
    button.click();
    return button;
  };
  return {
    sendBoxesWith: (send: typeof boxesSent) => { boxesSent = send; },
    panel, list, click, noteRestore, versionStored: () => versionStored?.(), notices: noticeFake.shown,
    replace: (fields: Partial<SharedHistorySource>) => { current = { ...source, ...fields }; }
  };
}

test("version notifications cannot overtake View Before Restore", async t => {
  const held = deferred<ReturnType<typeof listed>>();
  const signals: AbortSignal[] = [];
  const backup: SharedHistoryVersion = {
    ...version, id: "3", sequence: 3,
    beforeRestore: { prominent: true, targetSequence: 2, targetName: null, restoredBy: "Ada" }
  };
  const h = setup({ list: signal => { signals.push(signal); return held.promise; } });
  t.after(h.panel.dispose);
  h.noteRestore(3);
  document.getElementById("shared-restore-before")?.click();
  h.versionStored();
  h.versionStored();
  assert.equal(signals.length, 1);
  assert.equal(signals[0]?.aborted, false);
  held.resolve(listed(backup));
  await settle();
  assert.ok(h.list.querySelector(".shared-history-preview"));
});

test("a background list failure keeps the old list and a focused open group is left alone", async t => {
  const cuts = [otherVersion, version, { ...version, id: "earlier", at: 0 }];
  const held = deferred<ReturnType<typeof listed>>();
  let calls = 0;
  const next = { ...otherVersion, id: "next", at: 3 };
  const h = setup({ list: () => {
    calls++;
    if (calls === 2) return held.promise;
    return Promise.resolve(calls === 1 ? listed(...cuts) : listed(next, ...cuts));
  } });
  t.after(h.panel.dispose);
  await h.panel.render();
  const before = h.list.innerHTML;
  h.versionStored();
  assert.equal(h.list.innerHTML, before);
  held.reject(new Error("offline read"));
  await settle();
  assert.equal(h.list.innerHTML, before);
  const group = h.list.querySelector("details");
  assert.ok(group);
  group.open = true;
  const control = group.querySelector("summary");
  control?.focus();
  h.versionStored();
  await settle();
  assert.equal(calls, 2);
  assert.equal(group.open, true);
  assert.equal(document.activeElement, control);
  await h.panel.render();
  assert.ok(h.list.querySelector('[data-shared-version="next"]'));
});

test("waiting notifications fold into one silent list refresh and keep the scroll position", async t => {
  const foreground = deferred<ReturnType<typeof listed>>();
  const background = deferred<ReturnType<typeof listed>>();
  let calls = 0;
  const h = setup({ list: () => ++calls === 1 ? foreground.promise : background.promise });
  t.after(h.panel.dispose);
  const opening = h.panel.render();
  h.versionStored();
  h.versionStored();
  assert.equal(calls, 1);
  foreground.resolve(listed(version));
  await opening;
  assert.equal(calls, 2);
  assert.ok(h.list.querySelector('[data-shared-version="old"]'));
  const scroller = h.list.parentElement;
  assert.ok(scroller);
  scroller.scrollTop = 40;
  background.resolve(listed(otherVersion, version));
  await settle();
  assert.equal(calls, 2);
  assert.ok(h.list.querySelector('[data-shared-version="new"]'));
  assert.equal(scroller.scrollTop, 40);
});

test("a default-open named group refreshes until the reader closes it", async t => {
  const named = { ...version, name: "Older draft" };
  const newest = { ...otherVersion, at: Date.now() };
  const next = { ...newest, id: "next" };
  let calls = 0;
  const h = setup({ list: async () => ++calls === 1 ? listed(newest, named) : listed(next, newest, named) });
  t.after(h.panel.dispose);
  await h.panel.render();
  assert.ok(h.list.querySelector("details[open]"));
  h.versionStored();
  await settle();
  assert.ok(h.list.querySelector('[data-shared-version="next"]'));
  const group = h.list.querySelector("details[open]");
  assert.ok(group instanceof window.HTMLDetailsElement);
  group.open = false;
  h.versionStored();
  await settle();
  assert.equal(calls, 2);
  assert.equal(group.open, false);
});

test("a failed relay list explains how to retry and can be reopened", async t => {
  let fail = true;
  const { panel, list } = setup({
    async list() {
      if (fail) throw new Error("relay list failure");
      return listed(version);
    }
  });
  t.after(panel.dispose);
  await panel.render();
  assert.match(list.querySelector('[role="status"]')?.textContent ?? "", /Could not load versions.*reopen Version history/);
  assert.equal(list.querySelector("[data-shared-version]"), null);
  fail = false;
  await panel.render();
  assert.ok(list.querySelector('[data-shared-version="old"]'));
});

test("a failed version open focuses Back to versions and returns to the list", async t => {
  const { panel, list, click } = setup({ read: async () => { throw new Error("relay read failure"); } });
  t.after(panel.dispose);
  await panel.render();
  click('[data-shared-version="old"]');
  await settle();
  assert.match(list.querySelector('[role="status"]')?.textContent ?? "", /Could not open this version/);
  const back = list.querySelector<HTMLButtonElement>('[data-shared-history="back"]');
  assert.equal(back?.textContent, "Back to versions");
  assert.equal(document.activeElement, back);
  click('[data-shared-history="back"]');
  await settle();
  assert.ok(list.querySelector('[data-shared-version="old"]'));
  assert.equal(list.querySelector('[role="status"]'), null);
});

test("shared history restores focus to the chosen version and to the panel trigger", async t => {
  const { panel, list, click } = setup({ list: async () => listed(otherVersion, version) });
  t.after(panel.dispose);
  const shell = list.closest<HTMLElement>("#history-panel");
  assert.ok(shell);
  shell.insertAdjacentHTML("afterbegin", '<h2 id="history-panel-title">Version history</h2><button id="history-close">Close</button>');
  const trigger = document.createElement("button");
  document.body.prepend(trigger);
  trigger.focus();
  panel.focusOnOpen(trigger, () => { shell.hidden = true; panel.close(); });
  assert.equal(shell.getAttribute("role"), "dialog");
  assert.equal(shell.hasAttribute("aria-modal"), false);
  assert.equal(document.activeElement?.id, "history-close");
  const view = document.defaultView;
  assert.ok(view);
  const key = (key: string, shiftKey = false) => document.activeElement?.dispatchEvent(
    new view.KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
  await panel.render();
  assert.equal(key("Tab", true), true);
  list.querySelector<HTMLElement>('[data-shared-version="new"]')?.focus();
  assert.equal(key("Tab"), true);
  click('[data-shared-version="new"]');
  await settle();
  assert.equal(document.activeElement?.textContent, preview.title);
  list.querySelector<HTMLElement>('[data-shared-history="back"]')?.focus();
  click('[data-shared-history="back"]');
  await settle();
  assert.equal(document.activeElement?.getAttribute("data-shared-version"), otherVersion.id);
  key("Escape");
  assert.equal(shell.hidden, true);
  assert.equal(document.activeElement, trigger);
});

test("a late version list cannot replace the versions for a different script", async t => {
  const held = deferred<Awaited<ReturnType<SharedHistorySource["list"]>>>();
  const { panel, list, replace } = setup({ list: () => held.promise });
  t.after(panel.dispose);
  const rendering = panel.render();
  replace({ list: async () => listed(otherVersion) });
  await panel.render();
  held.resolve(listed(version));
  await rendering;
  assert.ok(list.querySelector('[data-shared-version="new"]'));
  assert.equal(list.querySelector('[data-shared-version="old"]'), null);
});

for (const result of ["success", "failure"]) {
  test("a late version open " + result + " cannot repaint after the script changes", async t => {
    const held = deferred<SharedHistoryPreview>();
    const { panel, list, click, replace } = setup({ read: () => held.promise });
    t.after(panel.dispose);
    await panel.render();
    click('[data-shared-version="old"]');
    assert.equal(list.querySelector('[role="status"]')?.textContent, "Opening version…");
    replace({ list: async () => listed(otherVersion) });
    if (result === "success") held.resolve(preview); else held.reject(new Error("late relay read failure"));
    await settle();
    assert.equal(list.querySelector('[role="status"]')?.textContent, "Opening version…");
    assert.equal(list.querySelector(".shared-history-preview"), null);
    assert.equal(list.querySelector('[data-shared-history="back"]'), null);
    await panel.render();
    assert.ok(list.querySelector('[data-shared-version="new"]'));
  });
}

test("a named cut remains visible among folded cuts and the named filter hides unnamed cuts", async t => {
  const cuts: SharedHistoryVersion[] = [
    { ...otherVersion, sequence: 3, kind: "store", name: "Review draft" },
    { ...version, sequence: 2, kind: "reconnect", at: 2, name: null },
    { ...version, id: "earlier", sequence: 1, kind: "store", name: null }
  ];
  const { panel, list, click } = setup({ list: async () => listed(...cuts) });
  t.after(panel.dispose);
  await panel.render();
  assert.match(list.querySelector('[data-shared-version="new"]')?.textContent ?? "", /Review draft/);
  assert.match(list.querySelector('[data-shared-version="old"]')?.textContent ?? "", /Synced after reconnect/);
  const folded = list.querySelector('[data-shared-version="earlier"]')?.closest("details");
  assert.ok(folded && !folded.open);
  click('[data-shared-history="named"]');
  assert.deepEqual(Array.from(list.querySelectorAll("[data-shared-version]"), button =>
    button.getAttribute("data-shared-version")), ["new"]);
});

test("a named cut stays visible within a single calendar group", async t => {
  const cuts: SharedHistoryVersion[] = [
    { ...otherVersion, id: "latest", at: 4 },
    { ...version, id: "after", at: 3 },
    { ...version, id: "named", at: 2, name: "Review draft" },
    { ...version, id: "before", at: 1 }
  ];
  const { panel, list } = setup({ list: async () => listed(...cuts) });
  t.after(panel.dispose);
  await panel.render();
  const summaries = Array.from(list.querySelectorAll("summary"), summary => summary.textContent);
  assert.equal(summaries.length, new Set(summaries).size);
  const named = list.querySelector('[data-shared-version="named"]');
  assert.ok(named);
  assert.equal(named.closest("details:not([open])"), null);
});

test("Show changes compares a selected version with the previous one and toggles back", async t => {
  const cuts: SharedHistoryVersion[] = [
    { id: "2", sequence: 2, at: 2000, names: ["Ada", "Bea"], kind: "store", name: null },
    { id: "1", sequence: 1, at: 1000, names: ["Ada"], kind: "store", name: null }
  ];
  const calls: string[] = [];
  const { panel, list, click } = setup({
    list: async () => listed(...cuts),
    read: async () => ({
      ...preview,
      title: "Draft",
      outline: [
        {
          beat: {
            id: "B", row: "B", narration: [{ text: "brXavo", marks: {} }], visual: [{ text: "b", marks: {} }],
            fields: {}, joined: null, placement: { scene: null, left: null, right: null, sceneOrder: ["B"] }
          }
        }
      ]
    }),
    compare: async (selected, previous) => {
      calls.push(selected.id + "<-" + previous.id);
      return {
        diff: {
          hasChanges: true,
          title: { changed: false, text: "Draft" },
          entries: [
            {
              kind: "beat", id: "B", status: "changed", moved: true, imageRef: null,
              visual: { runs: [{ text: "b", marks: {} }], formattingChanged: false, changed: false },
              narration: {
                runs: [{ text: "brXavo", marks: {} }],
                parts: [{ kind: "same", text: "br" }, { kind: "added", text: "X" }, { kind: "removed", text: "z" }, { kind: "same", text: "avo" }],
                formattingChanged: false, changed: true
              },
              pictureChanged: false, formattingChanged: false
            },
            {
              kind: "beat", id: "F", status: "changed", moved: false, imageRef: null,
              visual: { runs: [], formattingChanged: false, changed: false },
              narration: {
                runs: [{ text: "b", marks: {} }, { text: "ra", marks: { b: true } }, { text: "vo", marks: {} }],
                formattingChanged: true, changed: true
              },
              pictureChanged: false, formattingChanged: true
            },
            {
              kind: "beat", id: "R", status: "removed", moved: false, imageRef: null,
              visual: { runs: [{ text: "old v", marks: {} }], formattingChanged: false, changed: false },
              narration: { runs: [{ text: "gone", marks: {} }], formattingChanged: false, changed: false },
              pictureChanged: false, formattingChanged: false
            }
          ]
        },
        loadPictures: async () => {}
      };
    }
  });
  t.after(panel.dispose);
  await panel.render();
  click('[data-shared-version="2"]');
  await settle();
  const toggle = list.querySelector<HTMLButtonElement>('[data-shared-history="changes"]');
  assert.ok(toggle);
  assert.equal(toggle.getAttribute("aria-pressed"), "false");
  click('[data-shared-history="changes"]');
  await settle();
  assert.deepEqual(calls, ["2<-1"]);
  assert.equal(list.querySelector('[data-shared-history="changes"]')?.getAttribute("aria-pressed"), "true");
  assert.equal(list.querySelector("ins.diff-add")?.textContent, "X");
  assert.equal(list.querySelector("del.diff-del")?.textContent, "z");
  assert.match(list.querySelector(".shared-history-compare-meta")?.textContent ?? "", /Ada · Bea/);
  assert.match(list.querySelector('article[data-change="changed"][data-moved="true"]')?.textContent ?? "", /Moved/);
  assert.match(list.querySelector('article[data-format-changed="true"]')?.textContent ?? "", /Formatting changed/);
  assert.equal(list.querySelector('article[data-format-changed="true"] strong')?.textContent, "ra");
  assert.match(list.querySelector('article[data-change="removed"]')?.textContent ?? "", /Removed/);
  assert.equal(list.querySelector('article[data-change="removed"] [data-shared-history="put-back"]'), null);
  click('[data-shared-history="changes"]');
  assert.equal(list.querySelector('[data-shared-history="changes"]')?.getAttribute("aria-pressed"), "false");
  assert.equal(list.querySelector("ins.diff-add"), null);
  click('[data-shared-history="changes"]');
  assert.deepEqual(calls, ["2<-1"]);
  assert.equal(list.querySelector("ins.diff-add")?.textContent, "X");

  click('[data-shared-history="back"]');
  await settle();
  click('[data-shared-version="1"]');
  await settle();
  assert.equal(list.querySelector('[data-shared-history="changes"]'), null);
});

test("Show changes reports no changes and recovers when comparison fails or is superseded", async t => {
  const cuts: SharedHistoryVersion[] = [
    { id: "2", sequence: 2, at: 2000, names: [], kind: "store", name: null },
    { id: "1", sequence: 1, at: 1000, names: [], kind: "store", name: null }
  ];
  let mode: "empty" | "fail" | "hold" = "empty";
  const held = deferred<Awaited<ReturnType<SharedHistorySource["compare"]>>>();
  const { panel, list, click, notices } = setup({
    list: async () => listed(...cuts),
    compare: async () => {
      if (mode === "fail") throw new Error("compare failed");
      if (mode === "hold") return held.promise;
      return emptyDiff;
    }
  });
  t.after(panel.dispose);
  await panel.render();
  click('[data-shared-version="2"]');
  await settle();
  click('[data-shared-history="changes"]');
  await settle();
  assert.match(list.querySelector(".shared-history-compare-meta")?.textContent ?? "", /No changes since/);

  mode = "fail";
  click('[data-shared-history="back"]');
  await settle();
  click('[data-shared-version="2"]');
  await settle();
  click('[data-shared-history="changes"]');
  await settle();
  assert.ok(list.querySelector(".shared-history-preview"));
  assert.equal(list.querySelector('[data-shared-history="changes"]')?.getAttribute("aria-pressed"), "false");
  assert.match(notices.at(-1)?.message ?? "", /Could not compare these versions/);

  mode = "hold";
  click('[data-shared-history="changes"]');
  assert.equal(list.querySelector(".shared-history-compare-meta")?.textContent, "Comparing versions…");
  click('[data-shared-history="back"]');
  await settle();
  held.resolve(emptyDiff);
  await settle();
  assert.equal(list.querySelector(".shared-history-preview"), null);
  assert.ok(list.querySelector('[data-shared-version="2"]'));
});

test("Show changes names the other parts of the script that changed", async t => {
  const cuts: SharedHistoryVersion[] = [
    { id: "2", sequence: 2, at: 2000, names: ["Ada"], kind: "store", name: null },
    { id: "1", sequence: 1, at: 1000, names: [], kind: "store", name: "Draft" }
  ];
  const before = "Draft (" + new Date(1000).toISOString() + ")";
  for (const [otherChanges, renamed, expected] of [
    [["production"], false, "The words are the same as in " + before + ", but Production items changed · Edited by Ada"],
    [["production", "shots"], false, "The words are the same as in " + before + ", but Production items and B-roll shots changed · Edited by Ada"],
    [["statuses", "target", "comments"], false,
      "The words are the same as in " + before + ", but beat statuses, the target length and comments changed · Edited by Ada"],
    [["packaging"], true, "Changes since " + before + " · Edited by Ada · Also changed: Packaging"],
    [[], true, "Changes since " + before + " · Edited by Ada"]
  ] satisfies [SharedHistoryOtherChange[], boolean, string][]) {
    const { panel, list, click } = setup({
      list: async () => listed(...cuts),
      compare: async () => ({ ...emptyDiff, diff: { ...emptyDiff.diff, hasChanges: true, otherChanges, title: { changed: renamed, text: "Old version" } } })
    });
    t.after(panel.dispose);
    await panel.render();
    click('[data-shared-version="2"]');
    await settle();
    click('[data-shared-history="changes"]');
    await settle();
    assert.equal(list.querySelector(".shared-history-compare-meta")?.textContent, expected);
  }
});

test("Save a copy survives comparison toggles, blocks double delivery across comparison re-renders, and cancels on leave", async t => {
  const cuts: SharedHistoryVersion[] = [
    { id: "2", sequence: 2, at: 2000, names: ["Ada"], kind: "store", name: null },
    { id: "1", sequence: 1, at: 1000, names: ["Ada"], kind: "store", name: null }
  ];
  let saveCalls = 0;
  let lastSaveSignal: AbortSignal | undefined;
  let lastCompareSignal: AbortSignal | undefined;
  let holdSave = deferred<boolean>();
  let holdCompare = deferred<Awaited<ReturnType<SharedHistorySource["compare"]>>>();
  const { panel, list, click } = setup({
    list: async () => listed(...cuts),
    read: async version => ({
      title: "Cut " + version.id,
      outline: [{ beat: { id: "A", row: "A", placement: { scene: null, left: null, right: null, sceneOrder: [] }, joined: null, visual: [], narration: [{ text: "hello", marks: {} }], fields: {} } }],
      loadPictures: async () => {},
      missingPictures: () => 0,
      saveCopy: async signal => {
        saveCalls++;
        lastSaveSignal = signal;
        return holdSave.promise;
      }
    }),
    compare: async (_version, _previous, signal) => {
      lastCompareSignal = signal;
      return holdCompare.promise;
    }
  });
  t.after(panel.dispose);
  await panel.render();
  click('[data-shared-version="2"]');
  await settle();

  click('[data-shared-history="save"]');
  assert.equal(saveCalls, 1);
  assert.equal(lastSaveSignal?.aborted, false);
  click('[data-shared-history="changes"]');
  assert.equal(lastSaveSignal?.aborted, false);
  holdCompare.resolve(emptyDiff);
  await settle();
  assert.equal(lastSaveSignal?.aborted, false);
  assert.equal(list.querySelector('[data-shared-history="save"]')?.getAttribute("aria-disabled"), "true");
  click('[data-shared-history="save"]');
  assert.equal(saveCalls, 1);
  holdSave.resolve(true);
  await settle();
  assert.equal(list.querySelector('[data-shared-history="save"]')?.getAttribute("aria-disabled"), null);

  click('[data-shared-history="back"]');
  await settle();
  click('[data-shared-version="2"]');
  await settle();
  holdSave = deferred<boolean>();
  holdCompare = deferred<Awaited<ReturnType<SharedHistorySource["compare"]>>>();
  click('[data-shared-history="changes"]');
  const saveButton = list.querySelector<HTMLButtonElement>('[data-shared-history="save"]');
  assert.ok(saveButton);
  saveButton.focus();
  click('[data-shared-history="save"]');
  assert.equal(saveCalls, 2);
  holdCompare.resolve(emptyDiff);
  await settle();
  assert.equal(document.activeElement, list.querySelector('[data-shared-history="save"]'));
  assert.equal(list.querySelector('[data-shared-history="save"]')?.getAttribute("aria-disabled"), "true");
  click('[data-shared-history="save"]');
  assert.equal(saveCalls, 2);
  holdSave.resolve(true);
  await settle();

  click('[data-shared-history="back"]');
  await settle();
  click('[data-shared-version="2"]');
  await settle();
  holdSave = deferred<boolean>();
  holdCompare = deferred<Awaited<ReturnType<SharedHistorySource["compare"]>>>();
  click('[data-shared-history="save"]');
  click('[data-shared-history="changes"]');
  assert.equal(lastSaveSignal?.aborted, false);
  assert.equal(lastCompareSignal?.aborted, false);
  click('[data-shared-history="back"]');
  assert.equal(lastSaveSignal?.aborted, true);
  assert.equal(lastCompareSignal?.aborted, true);
});

test("Show changes renders mixed rich content, removed headings, mover-only badges, and unfiltered predecessors", async t => {
  const sha = "a".repeat(64);
  const now = new Date(2026, 4, 15, 16, 0).getTime();
  const cuts: SharedHistoryVersion[] = [
    { id: "4", sequence: 4, at: now, names: ["Ada"], kind: "store", name: "Draft 2" },
    { id: "3", sequence: 3, at: now - 5 * 60_000, names: ["Bea"], kind: "store", name: null },
    { id: "2", sequence: 2, at: now - 50 * 60_000, names: ["Ada"], kind: "store", name: "Draft 1" },
    { id: "1", sequence: 1, at: now - 90 * 60_000, names: ["Bea"], kind: "store", name: null }
  ];
  const calls: string[] = [];
  const { panel, list, click } = setup({
    list: async () => listed(...cuts),
    compare: async (version, previous) => {
      calls.push(version.id + "<-" + previous.id);
      return {
        diff: {
          hasChanges: true,
          title: { changed: false, text: "Cut " + version.id },
          tags: { t_mug: { cat: "prop", name: "Red mug" } },
          entries: [
            { kind: "heading", id: "H1", name: "Old Scene", status: "removed", moved: false },
            {
              kind: "beat", id: "B", status: "unchanged", moved: false, imageRef: null,
              visual: { runs: [{ text: "b", marks: {} }], formattingChanged: false, changed: false },
              narration: { runs: [{ text: "bravo", marks: {} }], formattingChanged: false, changed: false },
              pictureChanged: false, formattingChanged: false
            },
            {
              kind: "beat", id: "A", status: "changed", moved: true, imageRef: null,
              visual: {
                runs: [],
                richParts: [
                  {
                    kind: "same",
                    runs: [
                      { atom: "image", ref: { sha256: sha, mime: "image/png" }, text: "", marks: {} },
                      { atom: "video", href: "https://example.com/clip", host: "example.com", text: "", marks: {} },
                      { text: "Bold", marks: { b: true } },
                      { text: "Link", marks: { href: "https://example.com/doc" } },
                      { text: "Mug", marks: { tag: "t_mug" } }
                    ]
                  },
                  { kind: "added", runs: [{ text: " X", marks: {} }] }
                ],
                formattingChanged: false, changed: true
              },
              narration: {
                runs: [{ text: "alpha moved", marks: {} }],
                parts: [{ kind: "same", text: "alpha" }, { kind: "added", text: " moved" }],
                formattingChanged: false, changed: true
              },
              pictureChanged: false, formattingChanged: false
            }
          ]
        },
        loadPictures: async () => {}
      };
    }
  });
  t.after(panel.dispose);
  await panel.render();
  click('[data-shared-history="named"]');
  click('[data-shared-version="4"]');
  await settle();
  click('[data-shared-history="changes"]');
  await settle();
  assert.deepEqual(calls, ["4<-3"]);
  const removedHeading = list.querySelector('h4[data-change="removed"]');
  assert.ok(removedHeading);
  assert.match(removedHeading.textContent ?? "", /Old Scene.*Removed/);
  const articles = list.querySelectorAll("article");
  assert.equal(articles[0]?.getAttribute("data-moved"), null);
  assert.equal(articles[0]?.querySelector('[data-change="moved"]'), null);
  assert.equal(articles[1]?.getAttribute("data-moved"), "true");
  assert.equal(articles[1]?.querySelector('[data-change="moved"]')?.textContent, "Moved");
  assert.equal(articles[1]?.querySelector("img.comment-img")?.getAttribute("data-blob"), sha);
  assert.equal(articles[1]?.querySelector("a.video-embed-card")?.getAttribute("href"), "https://example.com/clip");
  assert.equal(articles[1]?.querySelector("strong")?.textContent, "Bold");
  assert.equal(articles[1]?.querySelector('a[href="https://example.com/doc"]')?.textContent, "Link");
  assert.equal(articles[1]?.querySelector('span.tag-anchor[data-tag-name="Red mug"]')?.textContent, "Mug");
  assert.equal(articles[1]?.querySelector("ins.diff-add")?.textContent, " X");

  click('[data-shared-history="back"]');
  await settle();
  click('[data-shared-history="named"]');
  click('[data-shared-version="2"]');
  await settle();
  click('[data-shared-history="changes"]');
  await settle();
  assert.deepEqual(calls, ["4<-3", "2<-1"]);
});

test("keyboard focus stays on the equivalent surviving inline link across comparison load and handles multiple and removed links", async t => {
  const cuts: SharedHistoryVersion[] = [
    { id: "2", sequence: 2, at: 2000, names: ["Ada"], kind: "store", name: null },
    { id: "1", sequence: 1, at: 1000, names: ["Ada"], kind: "store", name: null }
  ];
  const held = deferred<Awaited<ReturnType<SharedHistorySource["compare"]>>>();
  const { panel, list, click } = setup({
    list: async () => listed(...cuts),
    read: async () => ({
      ...preview,
      title: "Links",
      outline: [{
        beat: {
          id: "A", row: "A", placement: { scene: null, left: null, right: null, sceneOrder: ["A"] }, joined: null,
          visual: [
            { text: "One", marks: { href: "https://example.com/same" } },
            { text: " ", marks: {} },
            { text: "Two", marks: { href: "https://example.com/same" } },
            { text: "!", marks: {} }
          ],
          narration: [{ text: "Keep", marks: { href: "https://example.com/keep" } }],
          fields: {}
        }
      }]
    }),
    compare: async () => held.promise
  });
  t.after(panel.dispose);
  await panel.render();
  click('[data-shared-version="2"]');
  await settle();

  click('[data-shared-history="changes"]');
  const secondLink = list.querySelectorAll<HTMLAnchorElement>('a[href="https://example.com/same"]')[1];
  assert.ok(secondLink);
  secondLink.focus();
  assert.equal(document.activeElement, secondLink);

  held.resolve({
    diff: {
      hasChanges: true,
      title: { changed: false, text: "Links" },
      entries: [{
        kind: "beat", id: "A", status: "changed", moved: false, imageRef: null,
        visual: {
          runs: [],
          richParts: [
            { kind: "removed", runs: [{ text: "Old", marks: { href: "https://example.com/gone" } }] },
            {
              kind: "same",
              runs: [
                { text: "One", marks: { href: "https://example.com/same" } },
                { text: " ", marks: {} },
                { text: "Two", marks: { href: "https://example.com/same" } }
              ]
            },
            { kind: "added", runs: [{ text: "!", marks: {} }] }
          ],
          formattingChanged: false, changed: true
        },
        narration: {
          runs: [{ text: "Keep", marks: { href: "https://example.com/keep" } }],
          formattingChanged: false, changed: false
        },
        pictureChanged: false, formattingChanged: false
      }]
    },
    loadPictures: async () => {}
  });
  await settle();

  const resolvedLinks = list.querySelectorAll<HTMLAnchorElement>('a[href="https://example.com/same"]');
  assert.equal(resolvedLinks.length, 2);
  assert.equal(document.activeElement, resolvedLinks[1]);

  const removedLink = list.querySelector<HTMLAnchorElement>('del a[href="https://example.com/gone"]');
  assert.ok(removedLink);
  removedLink.focus();
  click('[data-shared-history="changes"]');
  assert.equal(list.querySelector('a[href="https://example.com/gone"]'), null);
  assert.ok(list.contains(document.activeElement));
  assert.notEqual(document.activeElement, document.body);
});

test("rich before and after views label both cuts and restore focus only to selected content", async t => {
  const href = "https://example.com/same";
  const selected = [{ text: "After link", marks: { href } }];
  const { panel, list, click } = setup({
    list: async () => listed(otherVersion, version),
    read: async () => ({ ...preview, outline: [{ beat: {
      id: "A", row: "A", placement: { scene: null, left: null, right: null, sceneOrder: ["A"] }, joined: null,
      visual: selected, narration: [], fields: {}
    } }] }),
    compare: async () => ({
      diff: { ...emptyDiff.diff, hasChanges: true, entries: [{
        kind: "beat", id: "A", status: "changed", moved: false, imageRef: null,
        visual: { beforeRuns: [{ text: "Before link", marks: { href } }], runs: selected, changed: true, formattingChanged: false },
        narration: { runs: [], changed: false, formattingChanged: false },
        pictureChanged: false, formattingChanged: false
      }] },
      loadPictures: async () => {}
    })
  });
  t.after(panel.dispose);
  await panel.render();
  click('[data-shared-version="new"]');
  await settle();
  click('[data-shared-history="changes"]');
  list.querySelector<HTMLAnchorElement>("article a")?.focus();
  await settle();
  assert.deepEqual(Array.from(list.querySelectorAll("article strong"), label => label.textContent), ["Before", "After"]);
  const [before, after] = list.querySelectorAll<HTMLAnchorElement>("article a");
  assert.ok(before && after);
  assert.equal(before.textContent, "Before link");
  assert.equal(after.textContent, "After link");
  assert.equal(document.activeElement, after);
  before.focus();
  click('[data-shared-history="changes"]');
  assert.equal(document.activeElement, list.querySelector('[data-shared-history="changes"]'));
});

test("focus follows the second same-URL link when comparison splits both links into fragments", async t => {
  const held = deferred<Awaited<ReturnType<SharedHistorySource["compare"]>>>();
  const href = "https://example.com/same";
  const linked = (text: string) => ({ text, marks: { href } });
  const space = { text: " ", marks: {} };
  const visual = [linked("AlphaX"), space, linked("BetaY")];
  const { panel, list, click } = setup({
    list: async () => listed(otherVersion, version),
    read: async () => ({
      ...preview,
      outline: [{ beat: {
        id: "A", row: "A", placement: { scene: null, left: null, right: null, sceneOrder: ["A"] }, joined: null,
        visual, narration: [], fields: {}
      } }]
    }),
    compare: () => held.promise
  });
  t.after(panel.dispose);
  await panel.render();
  click('[data-shared-version="new"]');
  await settle();
  click('[data-shared-history="changes"]');
  const links = () => Array.from(list.querySelectorAll<HTMLAnchorElement>('a[href="' + href + '"]'));
  const secondLink = links()[1];
  assert.equal(secondLink?.textContent, "BetaY");
  secondLink?.focus();
  assert.equal(document.activeElement, secondLink);

  held.resolve({
    diff: {
      ...emptyDiff.diff, hasChanges: true,
      entries: [{
        kind: "beat", id: "A", status: "changed", moved: false, imageRef: null,
        visual: {
          runs: visual, formattingChanged: false, changed: true,
          richParts: [
            { kind: "same", runs: [linked("Alpha")] },
            { kind: "removed", runs: [{ text: "old text", marks: {} }] },
            { kind: "added", runs: [linked("X")] },
            { kind: "same", runs: [space, linked("Beta")] },
            { kind: "added", runs: [linked("Y")] }
          ]
        },
        narration: { runs: [], formattingChanged: false, changed: false },
        pictureChanged: false, formattingChanged: false
      }]
    },
    loadPictures: async () => {}
  });
  await settle();
  const fragments = links();
  assert.deepEqual(fragments.map(link => link.textContent), ["Alpha", "X", "Beta", "Y"]);
  assert.equal(document.activeElement?.textContent, "Beta");

  fragments[3]?.focus();
  click('[data-shared-history="changes"]');
  assert.equal(document.activeElement?.textContent, "BetaY");
});

test("comparison preserves Put this beat back for a joined member while omitting truly absent beats", async t => {
  const cuts: SharedHistoryVersion[] = [
    { id: "2", sequence: 2, at: 2000, names: ["Ada"], kind: "store", name: null },
    { id: "1", sequence: 1, at: 1000, names: ["Ada"], kind: "store", name: null }
  ];
  const putBackIds: string[] = [];
  const { panel, list, click } = setup({
    list: async () => listed(...cuts),
    putBack: beat => { putBackIds.push(beat.id); return true; },
    read: async () => ({
      ...preview,
      title: "Joined",
      outline: [
        {
          beat: {
            id: "A", row: "A", placement: { scene: null, left: null, right: "B", sceneOrder: ["A", "B"] }, joined: null,
            visual: [{ text: "a", marks: {} }], narration: [{ text: "alpha", marks: {} }], fields: {}
          }
        },
        {
          beat: {
            id: "B", row: "A", placement: { scene: null, left: "A", right: null, sceneOrder: ["A", "B"] },
            joined: { into: "A", glue: " " },
            visual: [{ text: "b", marks: {} }], narration: [{ text: "bravo", marks: {} }], fields: {}
          }
        }
      ]
    }),
    compare: async () => ({
      diff: {
        hasChanges: true,
        title: { changed: false, text: "Joined" },
        entries: [
          {
            kind: "beat", id: "A", status: "changed", moved: false, imageRef: null,
            visual: { runs: [{ text: "a\nb", marks: {} }], formattingChanged: false, changed: true },
            narration: {
              runs: [{ text: "alpha bravo", marks: {} }],
              parts: [{ kind: "same", text: "alpha" }, { kind: "added", text: " bravo" }],
              formattingChanged: false, changed: true
            },
            pictureChanged: false, formattingChanged: false
          },
          {
            kind: "beat", id: "B", status: "removed", moved: false, imageRef: null,
            visual: { runs: [{ text: "b", marks: {} }], formattingChanged: false, changed: false },
            narration: { runs: [{ text: "bravo", marks: {} }], formattingChanged: false, changed: false },
            pictureChanged: false, formattingChanged: false
          },
          {
            kind: "beat", id: "R", status: "removed", moved: false, imageRef: null,
            visual: { runs: [{ text: "r", marks: {} }], formattingChanged: false, changed: false },
            narration: { runs: [{ text: "removed", marks: {} }], formattingChanged: false, changed: false },
            pictureChanged: false, formattingChanged: false
          }
        ]
      },
      loadPictures: async () => {}
    })
  });
  t.after(panel.dispose);
  await panel.render();
  click('[data-shared-version="2"]');
  await settle();
  click('[data-shared-history="changes"]');
  await settle();

  const articles = Array.from(list.querySelectorAll("article"));
  assert.equal(articles.length, 3);
  const putBackA = articles[0]?.querySelector<HTMLButtonElement>('[data-shared-history="put-back"]');
  const putBackB = articles[1]?.querySelector<HTMLButtonElement>('[data-shared-history="put-back"]');
  const putBackR = articles[2]?.querySelector<HTMLButtonElement>('[data-shared-history="put-back"]');
  assert.ok(putBackA);
  assert.ok(putBackB);
  assert.equal(putBackR, null);
  assert.equal(putBackA.textContent, "Put this beat back");
  assert.equal(putBackB.textContent, "Put this beat back");
  putBackB.click();
  putBackA.click();
  assert.deepEqual(putBackIds, ["B", "A"]);
});

test("comparison identifies each restore target when both cuts show one joined row", async t => {
  const putBackIds: string[] = [];
  const { panel, list, click } = setup({
    list: async () => listed(otherVersion, version),
    putBack: beat => { putBackIds.push(beat.id); return true; },
    read: async () => ({
      ...preview,
      outline: [
        { beat: {
          id: "A", row: "A", placement: { scene: null, left: null, right: "B", sceneOrder: ["A", "B"] }, joined: null,
          visual: [], narration: [{ text: "alpha", marks: {} }], fields: {}
        } },
        { beat: {
          id: "B", row: "A", placement: { scene: null, left: "A", right: null, sceneOrder: ["A", "B"] },
          joined: { into: "A", glue: " " }, visual: [], narration: [{ text: "bravo", marks: {} }], fields: {}
        } }
      ]
    }),
    compare: async () => ({
      diff: {
        ...emptyDiff.diff, hasChanges: true,
        entries: [{
          kind: "beat", id: "A", status: "changed", moved: false, imageRef: null,
          visual: { runs: [], formattingChanged: false, changed: false },
          narration: { runs: [{ text: "alpha bravo", marks: {} }], formattingChanged: false, changed: true },
          pictureChanged: false, formattingChanged: false
        }]
      },
      loadPictures: async () => {}
    })
  });
  t.after(panel.dispose);
  await panel.render();
  click('[data-shared-version="new"]');
  await settle();
  click('[data-shared-history="changes"]');
  await settle();

  assert.equal(list.querySelectorAll("article").length, 1);
  const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>('article [data-shared-history="put-back"]'));
  const labels = ["Put beat 1 of 2 back", "Put beat 2 of 2 back"];
  assert.deepEqual(buttons.map(button => button.textContent), labels);
  assert.deepEqual(buttons.map(button => button.getAttribute("aria-label") ?? button.textContent), labels);
  buttons.forEach(button => button.click());
  assert.deepEqual(putBackIds, ["A", "B"]);
});

const restoreCut: SharedHistoryVersion = {
  id: "1", sequence: 1, at: 1, names: ["Ada"], kind: "store", name: "First draft"
};
const beforeCut: SharedHistoryVersion = {
  id: "2", sequence: 2, at: 2, names: ["Bea"], kind: "store", name: null,
  beforeRestore: { prominent: true, targetSequence: 1, targetName: "First draft", restoredBy: "Ada" }
};

test("Format 4 retains Save a copy for pre-upgrade versions and offers Restore only within the current generation", async () => {
  for (const beforeUpgrade of [true, false]) {
    const { panel, list, click } = setup({
      list: async () => ({ cuts: [restoreCut], canName: true, canRestore: true, restoreSupported: true }),
      read: async () => ({ ...preview, beforeUpgrade })
    });
    await panel.render();
    click('[data-shared-version="1"]');
    await settle();
    assert.ok(list.querySelector('[data-shared-history="save"]'));
    const restore = list.querySelector<HTMLButtonElement>('[data-shared-history="restore"]');
    if (beforeUpgrade) {
      assert.equal(restore, null);
      assert.match(list.textContent ?? "", /predates the script upgrade.*Use Save a copy/);
    } else {
      assert.equal(restore?.disabled, false);
      assert.doesNotMatch(list.textContent ?? "", /predates the script upgrade/);
    }
    panel.dispose();
  }
});

test("shared restore is withheld on an incompatible relay and disabled for guests, even guests who may name", async () => {
  const variant = [
    { supported: false, owner: true, naming: true },
    { supported: true, owner: false, naming: false },
    { supported: true, owner: false, naming: true }
  ];
  for (const { supported, owner, naming } of variant) {
    const { panel, list, click } = setup({
      list: async () => ({ cuts: [restoreCut], canName: naming, canRestore: owner, restoreSupported: supported })
    });
    await panel.render();
    assert.equal(!!list.querySelector('[data-shared-history="name"]'), naming);
    click('[data-shared-version="1"]');
    await settle();
    const button = list.querySelector<HTMLButtonElement>('[data-shared-history="restore"]');
    if (supported) {
      assert.ok(button?.disabled);
      assert.match(list.textContent ?? "", /You don’t have permission to restore for everyone/);
    } else assert.equal(button, null);
    panel.dispose();
  }
});

test("only confirmation dispatches once, acknowledges the selected cut and reports no-op and refusal reasons", async () => {
  for (const [outcome, message] of [
    ["noop", "The shared script already matches this version."],
    ["too-large", "This restore is too large to send to the relay. You can still put back individual beats."],
    ["contended", "Someone is still typing. Ask them to pause and try again."],
    ["restore-limit", "This shared script has reached its restore limit. You can still save the version as a separate copy."],
    ["forbidden", "You don’t have permission to restore for everyone."]
  ] as const) {
    const response = deferred<typeof outcome>();
    const requests: [number, string][] = [];
    const { panel, click, notices } = setup({
      list: async () => ({ cuts: [restoreCut], canName: true, canRestore: true, restoreSupported: true }),
      read: async () => ({ ...preview, missingPictures: () => 2 }),
      restore(sequence, editorName) {
        requests.push([sequence, editorName]);
        return response.promise;
      }
    });
    await panel.render();
    click('[data-shared-version="1"]');
    await settle();

    const trigger = click('[data-shared-history="restore"]');
    const cancel = document.querySelector<HTMLButtonElement>("[data-restore-cancel]");
    assert.equal(document.activeElement, cancel);
    const dialog = cancel?.closest('[role="dialog"]');
    assert.match(dialog?.textContent ?? "", /First draft.*Before restore.*Undo and Redo.*2 pictures are unavailable/);
    cancel?.click();
    assert.equal(document.activeElement, trigger);
    assert.deepEqual(requests, []);

    trigger.click();
    const confirm = document.querySelector<HTMLButtonElement>("[data-restore-confirm]");
    assert.ok(confirm);
    confirm.click();
    confirm.click();
    await settle();
    assert.deepEqual(requests, [[1, "Ada"]]);
    response.resolve(outcome);
    await settle();
    assert.equal(document.querySelector("[data-restore-confirm]"), null);
    assert.equal(notices.at(-1)?.message, message);
    assert.equal(document.getElementById("shared-restore-banner")?.hidden, true);
    panel.dispose();
  }
});

test("a restore for everyone waits until the words in open boxes are sent, and stops when they cannot be written", async t => {
  let restores = 0;
  const { panel, click, notices, sendBoxesWith } = setup({
    list: async () => ({ cuts: [restoreCut], canName: true, canRestore: true, restoreSupported: true }),
    restore: async () => { restores++; return "restored"; }
  });
  t.after(panel.dispose);
  await panel.render();
  click('[data-shared-version="1"]');
  await settle();
  const confirm = () => {
    click('[data-shared-history="restore"]');
    document.querySelector<HTMLButtonElement>("[data-restore-confirm]")?.click();
  };
  sendBoxesWith(async () => false);
  confirm();
  await settle();
  assert.equal(restores, 0);
  assert.equal(document.querySelector("[data-restore-confirm]"), null);
  assert.equal(notices.at(-1)?.message, wordsLeftNotice(["the length of beat 1"]));
  let sent: (answer: boolean) => void = () => {};
  sendBoxesWith(() => new Promise<boolean>(resolve => { sent = resolve; }));
  confirm();
  await settle();
  assert.equal(restores, 0);
  sent(true);
  await settle();
  assert.equal(restores, 1);
});

for (const scenario of ["unchanged", "unrelated", "same display name", "no account identity", "matching"] as const) {
  test(`checking an unknown restore identifies only new matching history (${scenario})`, async t => {
    let lists = 0;
    let restores = 0;
    const later = {
      ...beforeCut, id: "4", sequence: 4, at: 4,
      beforeRestore: { ...beforeCut.beforeRestore, prominent: true, restoredBy: "Ada",
        targetName: null, targetSequence: scenario === "unrelated" ? 3 : 1,
        ...(scenario !== "no account identity" && { restoredByYou: scenario !== "same display name" }) }
    };
    const { panel, click, list, notices } = setup({
      list: async () => ({
        cuts: ++lists > 1 && scenario !== "unchanged" ? [later, beforeCut, restoreCut] : [beforeCut, restoreCut],
        canName: true, canRestore: true, restoreSupported: true
      }),
      restore: async () => {
        restores++;
        return { kind: "unknown", targetSequence: 1, latestBeforeSequence: 2 };
      }
    });
    t.after(panel.dispose);
    await panel.render();
    click('[data-shared-version="1"]');
    await settle();
    click('[data-shared-history="restore"]');
    document.querySelector<HTMLButtonElement>("[data-restore-confirm]")?.click();
    await settle();
    assert.match(notices.at(-1)?.message ?? "", /Could not confirm.*Check Version history/);
    assert.ok(list.querySelector<HTMLButtonElement>('[data-shared-history="restore"]')?.disabled);
    click('[data-shared-history="check-restore"]');
    await settle();
    assert.equal(lists, 2);
    assert.equal(restores, 1);
    const status = list.querySelector('[role="status"]');
    assert.match(status?.textContent ?? "", /still unconfirmed/);
    if (scenario === "matching") {
      assert.match(status?.textContent ?? "", /Found a new matching Before restore entry/);
      const marker = list.querySelector('[aria-label="Recent restore backups"] [data-shared-version="4"]');
      assert.match(marker?.textContent ?? "", /Before restore.*Ada restored/);
      assert.equal(document.activeElement, marker);
    } else {
      const message = scenario === "no account identity"
        ? /Splitpage can’t tell who made the newest matching restore/
        : /No new matching Before restore entry/;
      assert.match(status?.textContent ?? "", message);
      assert.equal(document.activeElement, status);
    }
  });
}

test("the sticky reset notice opens the exact backup after the source reports application", async t => {
  const otherMarker = { ...beforeCut, id: "3", sequence: 3, at: 3 };
  const opened: string[] = [];
  const { panel, noteRestore, list } = setup({
    list: async () => ({ cuts: [otherMarker, beforeCut, restoreCut], canName: false, canRestore: false, restoreSupported: true }),
    read: async cut => { opened.push(cut.id); return preview; }
  });
  t.after(panel.dispose);
  const banner = document.getElementById("shared-restore-banner");
  assert.equal(banner?.hidden, true);
  noteRestore(2);
  assert.equal(banner?.hidden, false);
  document.getElementById("shared-restore-before")?.click();
  await settle();
  assert.deepEqual(opened, ["2"]);
  assert.match(list.textContent ?? "", /Before restore/);
  assert.equal(banner?.hidden, false);
  document.getElementById("shared-restore-dismiss")?.click();
  assert.equal(banner?.hidden, true);
});
