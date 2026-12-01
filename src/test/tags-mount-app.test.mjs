import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();
const { mountTagsFeature } = await import("../bootstrap/wiring/production.ts");
const { documentTransitions } = await import("../bootstrap/wiring/transition-owners.ts");
const { render } = await import("../features/rows/render.ts");
const { openProductionPanel, saveTagRename } = await import("../features/tags/panels.ts");
const { notices } = await import("../bootstrap/wiring/ports/effects.ts");
const { tagKey } = await import("../core/document/tags.ts");
const { selectedKeys, clearProductionSelection } = await import("../bootstrap/wiring/production-editing-owners.ts");
after(closeApp);

function open() {
  documentTransitions().open({
    from: { raw: {
      schema: 2, docId: "daaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", title: "Tags lifetime",
      rows: [{ id: "r1", status: "todo", visualText: '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Hat" contenteditable="false">Hat</span>', audioText: "One" }],
      productionTags: [{ id: "t_hat", cat: "prop", name: "Hat", owner: "", notes: "", status: "needed" }]
    } },
    reason: "tags-lifetime"
  });
  render();
  clearProductionSelection();
  openProductionPanel();
}

function fire(target, type, props = {}) {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(props)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
  return event;
}

for (const layout of ["beside", "overlay"]) {
  test("Edit tag keeps the script available in the " + layout + " layout", () => {
    open();
    const root = document.getElementById("root");
    if (layout === "beside") root.style.setProperty("--side-panels-beside-script", "1");
    try {
      const panel = document.getElementById("production-panel");
      const tag = document.querySelector("#rows .tag-anchor");
      tag.getClientRects = () => [tag.getBoundingClientRect()];
      assert.equal(panel.hidden, false);
      fire(tag, "mousedown");
      const edit = document.getElementById("tag-edit-action");
      assert.equal(edit.hidden, false);
      assert.equal(panel.hidden, false);
      edit.click();
      assert.equal(tag.getAttribute("contenteditable"), "true");
      assert.equal(panel.hidden, layout === "overlay");
      edit.click();
      assert.equal(tag.getAttribute("contenteditable"), "false");
      assert.equal(panel.hidden, layout === "overlay");
    } finally {
      root.style.removeProperty("--side-panels-beside-script");
    }
  });
}

for (const work of ["card", "touch"]) {
  for (const scenario of ["dispose and reopen", "same-ID replacement", "stale completion after remount", "normal completion"]) {
    test("tags app: " + work + ", " + scenario, async () => {
      open();
      const owner = mountTagsFeature();
      const previousSet = window.setTimeout;
      const previousClear = window.clearTimeout;
      const pending = new Map();
      const held = [];
      const cancelled = [];
      let serial = 1000000;
      window.setTimeout = function (fn, ms, ...args) {
        if (ms !== 30 && ms !== 450) return previousSet(fn, ms, ...args);
        const id = ++serial;
        pending.set(id, { fn, ms });
        held.push(fn);
        return id;
      };
      window.clearTimeout = function (id) {
        if (pending.has(id)) { cancelled.push(id); pending.delete(id); }
        else previousClear(id);
      };
      let replacement;
      try {
        if (work === "card") fire(document.querySelector("#rows .tag-anchor"), "mousedown");
        else fire(document.querySelector("#production-list .tag-entity"), "pointerdown", { pointerType: "touch", clientX: 2, clientY: 3 });
        assert.equal(pending.size, 1);
        assert.equal([...pending.values()][0].ms, work === "card" ? 30 : 450);
        if (scenario === "dispose and reopen" || scenario === "stale completion after remount") {
          owner.dispose();
          assert.equal(pending.size, 0);
          assert.equal(cancelled.length, 1);
          open();
          replacement = mountTagsFeature();
        } else if (scenario === "same-ID replacement") {
          const before = currentDocument();
          open();
          assert.notEqual(currentDocument(), before);
          assert.equal(currentDocument().docId, before.docId);
        }
        let scrolled = 0;
        const card = document.querySelector("#production-list .tag-entity");
        card.scrollIntoView = () => { scrolled++; };
        const jobs = [...pending.values()];
        pending.clear();
        jobs.forEach(({ fn }) => fn());
        if (scenario === "stale completion after remount") held.forEach((fn) => fn());
        await Promise.resolve();
        assert.equal(scrolled, work === "card" && scenario === "normal completion" ? 1 : 0);
        assert.equal(card.classList.contains("flash"), work === "card" && scenario === "normal completion");
        assert.deepEqual(selectedKeys(), work === "touch" && scenario === "normal completion" ? [tagKey("prop", "Hat")] : []);
      } finally {
        owner.dispose();
        replacement?.dispose();
        window.setTimeout = previousSet;
        window.clearTimeout = previousClear;
      }
    });
  }
}

test("renaming a tag onto another merges their notes, and the notice says when the merged notes were shortened", (t) => {
  const show = t.mock.method(notices, "show", () => {});
  const notesOf = (name) => currentDocument().productionTags.find((entry) => entry.name === name)?.notes;
  for (const [mug, cup, merged, notice] of [
    ["Keep aperture < f/4", "Budget > $100", "Budget > $100\nKeep aperture < f/4", ["Renamed to Mug", "ok"]],
    ["a".repeat(1998), "Spare tape", "a".repeat(1998) + "\nS", ["Renamed to Mug — the merged notes were shortened.", "warn"]]
  ]) {
    documentTransitions().open({
      from: { raw: {
        schema: 2, docId: "dbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", title: "Tag merge",
        rows: [{ id: "r1", status: "todo", visualText: "Look", audioText: "One" }],
        productionTags: [{ id: "t_mug", cat: "prop", name: "Mug", notes: mug }, { id: "t_cup", cat: "prop", name: "Cup", notes: cup }]
      } },
      reason: "tag-merge"
    });
    render();
    openProductionPanel();
    show.mock.resetCalls();
    assert.equal(saveTagRename(tagKey("prop", "Cup"), "Mug"), tagKey("prop", "Mug"));
    assert.deepEqual(currentDocument().productionTags.map((entry) => entry.name), ["Mug"]);
    assert.equal(notesOf("Mug"), merged);
    assert.deepEqual(show.mock.calls.map((call) => call.arguments), [notice]);
  }
});
