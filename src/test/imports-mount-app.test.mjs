import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";

await bootApp();
const { mountImportsFeature } = await import("../bootstrap/wiring/views.ts");
const { documentTransitions, openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { render } = await import("../features/rows/render.ts");
const importControls = (await import("../bootstrap/wiring/imports.ts")).importControls();
const { openImportModal, closeImportModal } = importControls;
const { importMode } = await import("../bootstrap/wiring/ports/preferences.ts");
const { openSoloDocument, testOnBothEditors } = await import("./_m4-solo.mjs");
const { holdSaveToNewFile, SAVES } = await import("./_save-lands.mjs");
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { notices } = await import("../bootstrap/wiring/ports/effects.ts");
after(closeApp);

function open() {
  documentTransitions().open({
    from: { raw: {
      schema: 2, docId: "dcccccccccccccccccccccccccccccccc", title: "Import lifetime",
      rows: [{ id: "r1", status: "todo", visualText: "Scene", audioText: "One" }]
    } }, reason: "import-lifetime"
  });
  render();
  importMode.reset();
  document.querySelector('input[name="import-split"][value="paragraph"]').checked = true;
  document.getElementById("import-preview").textContent = "replacement preview";
}

for (const scenario of ["dispose and reopen", "same-ID replacement", "stale completion after remount", "same-document modal reopen", "normal completion"]) {
  test("imports app: S31 preview timer, " + scenario, async () => {
    open();
    const owner = mountImportsFeature();
    const timers = holdImportTimers();
    const { pending, held, cancelled } = timers;
    let replacement;
    try {
      const textarea = document.getElementById("import-textarea");
      textarea.value = "Visual: Forest\nAudio: Hello";
      textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
      assert.equal(pending.size, 1);
      if (scenario === "dispose and reopen" || scenario === "stale completion after remount") {
        owner.dispose();
        assert.equal(pending.size, 0);
        assert.equal(cancelled.length, 1);
        open();
        replacement = mountImportsFeature();
      } else if (scenario === "same-ID replacement") {
        const prior = currentDocument();
        open();
        assert.notEqual(currentDocument(), prior);
        assert.equal(currentDocument().docId, prior.docId);
      } else if (scenario === "same-document modal reopen") {
        closeImportModal();
        openImportModal();
        document.getElementById("import-preview").textContent = "replacement preview";
      }
      timers.flush();
      if (scenario === "stale completion after remount") held.forEach((run) => run());
      await Promise.resolve();
      const normal = scenario === "normal completion";
      assert.equal(document.querySelector('input[name="import-split"][value="twocolumn"]').checked, normal);
      const preview = document.getElementById("import-preview").textContent;
      if (normal) assert.match(preview, /This will create 1 beat.*Forest.*Hello/);
      else assert.equal(preview, "replacement preview");
      if (replacement) {
        textarea.value = "Fresh text";
        textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
        assert.equal(pending.size, 1);
        timers.flush();
        assert.match(document.getElementById("import-preview").textContent, /Fresh text/);
      }
    } finally {
      owner.dispose();
      replacement?.dispose();
      timers.dispose();
    }
  });
}

function holdImportTimers() {
  const set = window.setTimeout;
  const clear = window.clearTimeout;
  const pending = new Map();
  const held = [];
  const cancelled = [];
  let serial = 2000000;
  window.setTimeout = function (fn, ms, ...args) {
    if (ms !== 150) return set(fn, ms, ...args);
    const id = ++serial;
    const run = () => fn(...args);
    pending.set(id, run);
    held.push(run);
    return id;
  };
  window.clearTimeout = function (id) {
    if (pending.delete(id)) cancelled.push(id);
    else clear(id);
  };
  return {
    pending, held, cancelled,
    flush() {
      const jobs = [...pending.values()];
      pending.clear();
      jobs.forEach((run) => run());
    },
    dispose() {
      window.setTimeout = set;
      window.clearTimeout = clear;
    }
  };
}

function deferredFile(name, text) {
  const ready = Promise.withResolvers();
  const gate = Promise.withResolvers();
  return {
    reached: ready.promise,
    release: () => gate.resolve(),
    file: {
      name,
      size: text.length,
      text: async () => {
        ready.resolve();
        await gate.promise;
        return text;
      }
    }
  };
}

for (const via of ["file-input", "open-document"]) {
  test("imports app: choosing a file invalidates an older preview timer (" + via + ")", async () => {
    open();
    const owner = mountImportsFeature();
    const timers = holdImportTimers();
    try {
      openImportModal();
      const textarea = document.getElementById("import-textarea");
      textarea.value = "Visual: Forest\nAudio: Hello";
      textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
      assert.equal(timers.pending.size, 1);
      const chosen = new window.File(["Plain narration only."], "plain.txt", { type: "text/plain" });
      if (via === "file-input") {
        const input = document.getElementById("import-file-input");
        Object.defineProperty(input, "files", { value: [chosen], configurable: true });
        const preview = Promise.withResolvers();
        const observer = new window.MutationObserver(() => preview.resolve());
        observer.observe(document.getElementById("import-preview"), { childList: true });
        try {
          input.dispatchEvent(new window.Event("change", { bubbles: true }));
          assert.equal(timers.pending.size, 0);
          assert.equal(timers.cancelled.length, 1);
          await preview.promise;
        } finally { observer.disconnect(); }
      } else {
        await openDocument({ kind: "import", file: chosen });
      }
      timers.flush();
      timers.held.forEach((run) => run());
      assert.equal(document.querySelector('input[name="import-split"][value="twocolumn"]').checked, false);
      assert.equal(textarea.value, "Plain narration only.");
      assert.match(document.getElementById("import-preview").textContent, /Plain narration only\./);
    } finally {
      closeImportModal();
      owner.dispose();
      timers.dispose();
    }
  });
}

for (const [kind, what] of SAVES) testOnBothEditors("imports app: the import window still imports when " + what + " lands while it is open", async (t) => {
  openSoloDocument(migrateRows({ title: "Import lifetime", rows: [{ id: "r1", audioText: "One" }] }));
  const said = [];
  t.mock.method(notices, "show", (message) => { said.push(message); });
  const land = await holdSaveToNewFile(t, kind);
  t.after(closeImportModal);
  openImportModal();
  document.getElementById("import-textarea").value = "Imported words";
  await land();
  importControls.confirmImport();
  assert.deepEqual(currentDocument().rows.map((row) => row.audioText), ["One", "Imported words"], "told: " + said.join(" | "));
});

for (const entry of [
  { label: "typing over delayed txt", name: "slow.txt", body: "Visual: Stale\nAudio: From txt", next: "Typed beats" },
  { label: "deleting back to empty over delayed txt", name: "slow.txt", body: "Visual: Stale\nAudio: From txt", next: "" },
  { label: "typing over delayed csv", name: "slow.csv", body: "Visual,Audio\nStale,From csv\n", next: "Typed beats" },
  { label: "deleting back to empty over delayed csv", name: "slow.csv", body: "Visual,Audio\nStale,From csv\n", next: "" }
]) {
  test("imports app: " + entry.label, async () => {
    open();
    const owner = mountImportsFeature();
    const timers = holdImportTimers();
    try {
      openImportModal();
      const textarea = document.getElementById("import-textarea");
      textarea.value = "Initial";
      const slow = deferredFile(entry.name, entry.body);
      const decoding = openDocument({ kind: "import", file: slow.file });
      await slow.reached;
      textarea.value = entry.next;
      textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
      slow.release();
      await decoding;
      timers.flush();
      assert.equal(textarea.value, entry.next);
      assert.equal(document.querySelector('input[name="import-split"][value="twocolumn"]').checked, false);
      if (entry.next) assert.match(document.getElementById("import-preview").textContent, /Typed beats/);
      else assert.equal(document.getElementById("import-preview").textContent, "Paste some text to see a preview.");
      document.getElementById("import-confirm").click();
      if (entry.next) {
        assert.deepEqual(currentDocument().rows.map((row) => row.audioText), ["One", "Typed beats"]);
      } else {
        assert.deepEqual(currentDocument().rows.map((row) => row.audioText), ["One"]);
      }
    } finally {
      closeImportModal();
      owner.dispose();
      timers.dispose();
    }
  });
}
