import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { createCollaborationState } from "../../../src/application/collaboration/state.ts";
import type { OfflineSavedBeat } from "../../../src/application/collaboration/offline-clashes.ts";
import { NO_CHANGES } from "../../../src/application/session/change-set.ts";
import { deriveDocumentNumbering } from "../../../src/core/document/numbering.ts";
import { createOfflineReview } from "../../../src/features/collaboration/offline-review.ts";

test("a refused put-back can be retried and restoring cannot be repeated by a stale button", () => {
  const page = readFileSync(new URL("../../../src/page.html", import.meta.url), "utf8");
  usingWindow(page, (window, document) => {
    const owner = createCollaborationState();
    const saved: OfflineSavedBeat = {
      id: "beat", row: "beat", narration: [{ text: "Saved", marks: {} }], visual: [],
      fields: {}, joined: null, placement: { scene: null, left: null, right: null, sceneOrder: ["beat"] }
    };
    const dialog = document.getElementById("offline-review");
    assert.ok(dialog);
    let attempts = 0;
    const view = createOfflineReview(window, {
      collaboration: owner,
      document: { onChange: () => () => {}, numbering: () => deriveDocumentNumbering({ rows: [] }) },
      readBeat: () => null,
      readWords: () => assert.fail("No words were lost"),
      sanitize: String,
      revealBeat: () => assert.fail("The beat was removed"),
      putBack: entry => owner.restoreOfflineClash(entry, () => {
        attempts++;
        assert.equal(owner.restoreOfflineClash(entry, () => assert.fail("Already restoring")), false);
        return attempts === 2;
      })
    });
    try {
      owner.enter();
      owner.setOfflineClashes([{ id: saved.id, mine: saved }]);
      document.getElementById("collab-offline-review")?.click();
      const restore = dialog.querySelector<HTMLButtonElement>(".offline-review-restore");
      assert.ok(restore);
      const trigger = document.getElementById("collab-offline-review");
      const close = document.getElementById("offline-review-close");
      assert.equal(document.activeElement, close);
      assert.equal(trigger?.getAttribute("aria-expanded"), "true");
      const view = document.defaultView;
      assert.ok(view);
      const key = (key: string, shiftKey = false) => document.activeElement?.dispatchEvent(
        new view.KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
      key("Tab", true);
      assert.equal(document.activeElement, restore);
      key("Tab");
      assert.equal(document.activeElement, close);
      let escaped = false;
      const otherEscape = () => { escaped = true; };
      window.addEventListener("keydown", otherEscape, { capture: true, once: true });
      key("Escape");
      window.removeEventListener("keydown", otherEscape, true);
      assert.equal(escaped, false);
      assert.equal(dialog.hidden, true);
      assert.equal(document.activeElement, trigger);
      assert.equal(trigger?.getAttribute("aria-expanded"), "false");
      trigger?.click();
      const newRestore = dialog.querySelector<HTMLButtonElement>(".offline-review-restore");
      assert.ok(newRestore);
      newRestore.click();
      assert.equal(newRestore.disabled, false);
      assert.match(document.getElementById("offline-review-feedback")?.textContent ?? "", /Could not put the beat back/);
      newRestore.click();
      assert.equal(dialog.querySelector<HTMLButtonElement>(".offline-review-restore")?.disabled, true);
      newRestore.click();
      assert.equal(attempts, 2);
      assert.equal(owner.snapshot().offlineClashes[0]?.restored, true);
      const summary = document.getElementById("collab-offline-summary");
      assert.equal(summary?.textContent, "All changes reviewed");
      owner.setOfflineClashes([{ id: saved.id, mine: structuredClone(saved) }]);
      assert.equal(owner.snapshot().offlineClashes[0]?.restored, true);
      assert.equal(dialog.querySelector<HTMLButtonElement>(".offline-review-restore")?.disabled, true);
      assert.equal(summary?.textContent, "All changes reviewed");
      owner.setOfflineClashes([{ id: saved.id, mine: { ...saved, narration: [{ text: "Later edit", marks: {} }] } }]);
      assert.equal(owner.snapshot().offlineClashes[0]?.restored, false);
      assert.equal(dialog.querySelector<HTMLButtonElement>(".offline-review-restore")?.disabled, false);
      assert.equal(summary?.textContent, "1 beat to review");
      owner.dismissOfflineClashes();
      assert.equal(dialog.hidden, true);
      assert.equal(document.getElementById("collab-offline-banner")?.hidden, true);
    } finally { view.dispose(); }
  });
});

test("lost words are listed to copy, and the row goes when they are back in the script", () => {
  const page = readFileSync(new URL("../../../src/page.html", import.meta.url), "utf8");
  usingWindow(page, (window, document) => {
    const owner = createCollaborationState(), live = new Map<string, string>();
    let changed = () => {};
    const view = createOfflineReview(window, {
      collaboration: owner,
      document: { onChange: listener => { changed = () => { listener({ kind: "remote", epoch: 1, generation: 1, changes: NO_CHANGES }); }; return () => {}; }, numbering: () => deriveDocumentNumbering({ rows: [] }) },
      readBeat: () => null,
      readWords: id => live.get(id) ?? null,
      sanitize: html => html.replace(/<script>.*<\/script>/, ""),
      revealBeat: () => assert.fail("Nothing to show"),
      putBack: () => assert.fail("Words are only copied")
    });
    const banner = document.getElementById("collab-offline-banner"), dialog = document.getElementById("offline-review");
    const summary = () => document.getElementById("collab-offline-summary")?.textContent;
    const cards = () => [...document.querySelectorAll("#offline-review .merge-entry")].map(card =>
      [card.querySelector(".offline-review-beat"), ...card.querySelectorAll(".merge-side-body")].map(part => part?.textContent));
    const gone = "Removed while you were offline";
    try {
      owner.enter();
      const note = { id: "note", mine: null, words: { id: "note", record: "item", field: "notes", text: "<b>two\nlines" } } as const;
      owner.setOfflineClashes([
        note,
        { id: "comment", mine: null, words: { id: "comment", record: "comment", field: "body", text: "<b>Bold</b> words<script>x</script>" } }
      ]);
      assert.equal(summary(), "2 changes to review");
      document.getElementById("collab-offline-review")?.click();
      assert.deepEqual(cards(), [["Removed item", "Notes<b>two\nlines", gone], ["Removed comment", "Bold words", gone]]);
      assert.equal(dialog?.querySelector(".offline-review-restore"), null);
      assert.ok([...document.querySelectorAll<HTMLElement>("#offline-review .jump-link")].every(jump => jump.hidden));

      live.set("note", "older words");
      changed();
      assert.deepEqual(cards()[0], ["Changed item", "Notes<b>two\nlines", "Notesolder words"]);
      live.set("note", "<b>two\nlines");
      changed();
      assert.deepEqual(cards(), [["Removed comment", "Bold words", gone]]);
      assert.equal(summary(), "1 change to review");
      live.set("note", "edited after it came back");
      changed();
      assert.equal(cards().length, 1);
      live.delete("note");
      changed();
      assert.deepEqual(cards(), [["Removed comment", "Bold words", gone]]);
      assert.equal(summary(), "1 change to review");
      owner.setOfflineClashes([note]);
      assert.equal(cards().length, 2);
      live.set("note", "<b>two\nlines").set("comment", "<b>Bold</b> words<script>x</script>");
      changed();
      assert.equal(banner?.hidden, true);
      assert.equal(dialog?.hidden, true);

      live.clear();
      owner.dismissOfflineClashes(true);
      const removed = { ...note, restore: true } as const;
      owner.noteRestore(1, [removed]);
      document.getElementById("collab-offline-review")?.click();
      assert.equal(document.getElementById("collab-offline-title")?.textContent, "A restore removed words you typed");
      assert.deepEqual(cards(), [["Removed item", "Notes<b>two\nlines", "Removed by a restore"]]);
      assert.equal(dialog?.querySelector(".merge-side-head")?.textContent, "Your copy");
      assert.equal(dialog?.querySelector(".offline-review-restore"), null);
      owner.setOfflineClashes([note]);
      assert.equal(cards().length, 1);
      owner.dismissOfflineClashes(true);
      owner.setOfflineClashes([note]);
      assert.equal(banner?.hidden, true);
      owner.noteRestore(2, [removed]);
      assert.equal(summary(), "1 change to review");
      live.set("note", "<b>two\nlines");
      changed();
      assert.equal(banner?.hidden, true);
    } finally { view.dispose(); }
  });
});

function usingWindow(page: string, run: (window: Window, document: Document) => void): void {
  const window = jsdomWindow() as unknown as Window;
  window.document.documentElement.innerHTML = page;
  try { run(window, window.document); }
  finally { window.close(); }
}
