import "../../../src/test/_dom.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { createSharedHistoryPanel } from "../../../src/features/history/shared-panel.ts";
import type { SharedHistoryPreview, SharedHistorySource, SharedHistoryVersion } from "../../../src/features/history/ports.ts";
import { fakeNotices } from "../fakes.ts";

const version: SharedHistoryVersion = { id: "old", at: 1, names: ["Ada"], kind: "legacy", name: null };
const otherVersion: SharedHistoryVersion = { id: "new", at: 2, names: ["Bea"], kind: "legacy", name: null };
const listed = (...cuts: SharedHistoryVersion[]) => ({ cuts, canName: false });
const preview: SharedHistoryPreview = {
  title: "Old version", outline: [], loadPictures: async () => {}, saveCopy: async () => true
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
  document.body.innerHTML = '<section id="history-panel"><div id="history-list"></div></section>';
  const list = document.querySelector<HTMLElement>("#history-list");
  assert.ok(list);
  const noticeFake = fakeNotices();
  const source: SharedHistorySource = {
    online: () => true, list: async () => listed(version), read: async () => preview,
    compare: async () => emptyDiff, putBack: () => false,
    name: async () => {}, closePreview: () => {}, ...fields
  };
  let current = source;
  const panel = createSharedHistoryPanel({
    active: () => true, current: () => current, onChange: () => () => {}
  }, time => time.toISOString(), noticeFake.notices.show, async () => {});
  list.addEventListener("click", event => { panel.click(event); });
  const click = (selector: string) => {
    const button = list.querySelector<HTMLButtonElement>(selector);
    assert.ok(button, selector);
    button.click();
    return button;
  };
  return {
    panel, list, click, notices: noticeFake.shown,
    replace: (fields: Partial<SharedHistorySource>) => { current = { ...source, ...fields }; }
  };
}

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
  const shell = list.parentElement;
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
