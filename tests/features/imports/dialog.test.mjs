import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { JSDOM } from "jsdom";
import { mountImportDialog } from "../../../src/features/imports/imports.ts";
import { mountGdoc, mountImports } from "../../../src/features/imports/mount.ts";
import { parseImportRows, detectTwoColumnFormat } from "../../../src/adapters/formats/import-text.ts";
import { createEditorSelection } from "../../../src/application/editing/selection.ts";
import { heldTimers } from "../view-harness.ts";

function harness(storageDisabled = false, docx) {
  const realm = new JSDOM(readFileSync(new URL("../../../src/page.html", import.meta.url), "utf8"), { url: "https://splitpage.test/" }).window;
  if (storageDisabled) Object.defineProperty(realm, "localStorage", { get() { throw new Error("storage disabled"); } });
  const calls = [];
  const doc = { rows: [{ id: "existing", audioText: "Original" }] };
  let owned = true, allowed = true, reject = false;
  let pending;
  let textReader = (file) => file.text();
  let docxReader = () => new Promise((resolve) => { pending = resolve; });
  let csvCalls = 0;
  const ports = {
    document: { read: (select) => select(doc) },
    edits: {
      allowed: () => allowed,
      stamps: { clock: { nowIso: () => "2026-10-26T12:00:00.000Z" }, editor: { name: () => "Adam" } },
      run: (command) => {
        calls.push(command.name);
        if (reject) return { kind: "rejected", reason: "refused" };
        const plan = command.plan(doc);
        plan.apply(doc);
        return { kind: "applied", generation: 1, changes: plan.changes };
      }
    },
    ownership: { capture: () => ({}), stillOwns: () => owned },
    history: { keep: (label) => calls.push(label) },
    text: { sanitizeHtml: (html) => html },
    notices: { show: (message) => calls.push(message) },
    formats: {
      text: (file) => textReader(file),
      parse: parseImportRows, detect: detectTwoColumnFormat,
      normalize: (rows) => rows.map((row, i) => ({ ...row, id: "new" + i })),
      csv: () => { csvCalls++; return [{ id: "csv", audioText: "CSV" }]; },
      docx: (file) => docxReader(file),
      anchorBroll: () => 0,
      declineBroll: () => calls.push("decline")
    },
    desktop: { running: () => true, openExternal: (url) => calls.push(url) },
    noteEdit: () => calls.push("noteEdit"),
    stampRow: (row) => { row.updatedBy = "Adam"; calls.push("stamp"); },
    mode: { touched: () => false, reset: () => {} },
    selection: createEditorSelection({ epoch: () => 0, order: () => [], keys: () => [] })
  };
  if (docx) ports.formats.docx = docx;
  const controls = mountImportDialog(ports, realm);
  const el = (id) => realm.document.getElementById(id);
  const listeners = () => mountImports({
    window: realm,
    ports: {
      finishMarkdownRowChoice: () => {},
      closeImportModal: controls.closeImportModal,
      confirmImport: controls.confirmImport,
      clearPendingFileRows: controls.clearPendingFileRows,
      maybeAutoDetectTwoColumn: controls.maybeAutoDetectTwoColumn,
      updateImportPreview: controls.updateImportPreview,
      handleImportFile: (file) => { void controls.importDocumentSource().open({ file }); },
      touchMode: () => {},
      capture: controls.captureImportPreview
    }
  });
  return {
    realm, calls, doc, controls, el, listeners,
    own: (value) => { owned = value; },
    deny: () => { allowed = false; reject = true; },
    decode: (rows) => pending({ rows }),
    onText: (fn) => { textReader = fn; },
    onDocx: (fn) => { docxReader = fn; },
    csvCalls: () => csvCalls
  };
}

test("import dialog mounts without the app and replaces through one command after its snapshot", () => {
  const h = harness();
  try {
    h.controls.openImportModal();
    h.el("import-textarea").value = "First\n\nSecond";
    h.el("import-replace").checked = true;
    h.controls.confirmImport();
    assert.deepEqual(h.doc.rows.map((row) => row.audioText), ["First", "Second"]);
    assert.deepEqual(h.calls.slice(0, 2), ["Before replacing beats on import", "import-replace-rows"]);
    assert.equal(h.el("import-modal").hidden, true);
    assert.equal(h.doc.rows[0].updatedBy, "Adam");
  } finally { h.controls.dispose(); h.realm.close(); }
});

test("closing the paste dialog gives the keyboard back to what opened it", () => {
  const h = harness();
  try {
    const opener = h.el("btn-file");
    opener.focus();
    h.controls.openImportModal();
    assert.equal(h.realm.document.activeElement, h.el("import-textarea"));
    h.controls.closeImportModal();
    assert.equal(h.el("import-modal").hidden, true);
    assert.equal(h.realm.document.activeElement, opener);
  } finally { h.controls.dispose(); h.realm.close(); }
});

test("stale ownership refuses confirmation before history and edits", () => {
  const h = harness();
  try {
    h.controls.openImportModal();
    h.el("import-textarea").value = "New";
    h.own(false);
    h.controls.confirmImport();
    assert.deepEqual(h.doc.rows.map((row) => row.audioText), ["Original"]);
    assert.equal(h.calls.length, 1);
    assert.match(h.calls[0], /script changed/);
  } finally { h.controls.dispose(); h.realm.close(); }
});

test("a refused import neither snapshots nor changes rows", () => {
  const h = harness();
  try {
    h.controls.openImportModal();
    h.el("import-textarea").value = "New";
    h.el("import-replace").checked = true;
    h.deny();
    h.controls.confirmImport();
    assert.deepEqual(h.doc.rows.map((row) => row.audioText), ["Original"]);
    assert.deepEqual(h.calls, ["import-replace-rows"]);
  } finally { h.controls.dispose(); h.realm.close(); }
});

test("new-document import stamps before adoption and notes the edit afterwards", () => {
  const h = harness();
  try {
    let adopted;
    h.controls.openImportModal({ intoNewDocument: (rows, scan) => { h.calls.push("adopt"); adopted = { rows }; scan(adopted); } });
    h.el("import-textarea").value = "New";
    h.controls.confirmImport();
    assert.equal(adopted.rows[0].updatedBy, "Adam");
    assert.deepEqual(h.calls.slice(0, 3), ["stamp", "adopt", "noteEdit"]);
    assert.equal(h.doc.rows[0].audioText, "Original");
  } finally { h.controls.dispose(); h.realm.close(); }
});

test("a decode completing after dispose cannot change a remounted preview", async () => {
  const h = harness();
  let replacement;
  try {
    h.controls.openImportModal();
    const completion = h.controls.importDocumentSource().open({ file: { name: "old.docx" } });
    h.controls.dispose();
    const fresh = harness();
    replacement = fresh;
    fresh.controls.openImportModal();
    fresh.el("import-textarea").value = "Fresh";
    fresh.controls.updateImportPreview();
    h.decode([{ id: "late", audioText: "Late" }]);
    await completion;
    assert.match(fresh.el("import-preview").textContent, /Fresh/);
    assert.equal(fresh.el("import-textarea").value, "Fresh");
    assert.deepEqual(h.doc.rows.map((row) => row.audioText), ["Original"]);
  } finally { h.controls.dispose(); replacement?.controls.dispose(); h.realm.close(); replacement?.realm.close(); }
});

test("Google Docs uses the desktop download URL and closes its dialog", () => {
  const h = harness();
  try {
    h.controls.openGdocModal();
    h.el("gdoc-url-input").value = "https://docs.google.com/document/d/abcdefghijklmno/edit";
    h.controls.confirmGdocImport();
    assert.equal(h.calls[0], "https://docs.google.com/document/d/abcdefghijklmno/export?format=docx");
    assert.equal(h.el("gdoc-modal").hidden, true);
    assert.match(h.calls[1], /Opening the Doc/);
  } finally { h.controls.dispose(); h.realm.close(); }
});

test("every way out of the Google Docs dialog gives the keyboard back to what opened it", () => {
  const h = harness();
  const events = mountGdoc({ window: h.realm, ports: h.controls });
  try {
    const opener = h.el("btn-file");
    const closings = [
      () => h.realm.dispatchEvent(new h.realm.KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      () => h.el("gdoc-close").click(),
      () => h.el("gdoc-cancel").click(),
      () => { h.el("gdoc-url-input").value = "https://docs.google.com/document/d/abcdefghijklmno/edit"; h.controls.confirmGdocImport(); }
    ];
    for (const close of closings) {
      opener.focus();
      h.controls.openGdocModal();
      assert.equal(h.realm.document.activeElement, h.el("gdoc-url-input"));
      close();
      assert.equal(h.el("gdoc-modal").hidden, true);
      assert.equal(h.realm.document.activeElement, opener);
    }
  } finally { events.dispose(); h.controls.dispose(); h.realm.close(); }
});

test("a damaged Word file leaves the user's pasted text available", async () => {
  const h = harness(false, async () => { throw new Error("damaged-zip-entry"); });
  try {
    h.controls.openImportModal();
    h.el("import-textarea").value = "Keep this draft";
    await h.controls.importDocumentSource().open({ file: { name: "damaged.docx" } });
    assert.deepEqual(h.calls, ["This Word file appears damaged. Try another copy."]);
    assert.equal(h.el("import-textarea").value, "Keep this draft");
    assert.equal(h.el("import-modal").hidden, false);
  } finally { h.controls.dispose(); h.realm.close(); }
});

test("unavailable scan-preference storage does not prevent mounting or importing", () => {
  const h = harness(true);
  try {
    h.controls.openImportModal();
    h.el("import-textarea").value = "New";
    h.controls.confirmImport();
    assert.equal(h.doc.rows[1].audioText, "New");
    assert.equal(h.el("import-modal").hidden, true);
  } finally { h.controls.dispose(); h.realm.close(); }
});

for (const kind of ["txt", "csv", "docx"]) {
  test("typing supersedes a delayed " + kind + " file decode", async () => {
    const h = harness();
    const timers = heldTimers(h.realm, 150);
    const events = h.listeners();
    try {
      const deferred = Promise.withResolvers();
      if (kind === "docx") h.onDocx(() => deferred.promise);
      else h.onText(() => deferred.promise);
      h.controls.openImportModal();
      const completion = h.controls.importDocumentSource().open({ file: { name: "older." + kind } });
      const box = h.el("import-textarea");
      box.value = "My newer typed text";
      box.dispatchEvent(new h.realm.Event("input", { bubbles: true }));
      if (kind === "docx") deferred.resolve({ rows: [{ id: "file", audioText: "Older docx" }] });
      else if (kind === "csv") deferred.resolve("Visual,Audio\nWide,Older csv\n");
      else deferred.resolve("Visual: Old\nAudio: Older txt");
      await completion;
      timers.advance();
      assert.equal(box.value, "My newer typed text");
      assert.equal(h.realm.document.querySelector('input[name="import-split"][value="twocolumn"]').checked, false);
      assert.match(h.el("import-preview").textContent, /My newer typed text/);
      if (kind === "csv") assert.equal(h.csvCalls(), 0);
      h.controls.confirmImport();
      assert.deepEqual(h.doc.rows.map((row) => row.audioText), ["Original", "My newer typed text"]);
    } finally {
      events.dispose();
      timers.dispose();
      h.controls.dispose();
      h.realm.close();
    }
  });

  test("deleting back to empty supersedes a delayed " + kind + " file decode", async () => {
    const h = harness();
    const timers = heldTimers(h.realm, 150);
    const events = h.listeners();
    try {
      const deferred = Promise.withResolvers();
      if (kind === "docx") h.onDocx(() => deferred.promise);
      else h.onText(() => deferred.promise);
      h.controls.openImportModal();
      const box = h.el("import-textarea");
      box.value = "Draft";
      const completion = h.controls.importDocumentSource().open({ file: { name: "older." + kind } });
      box.value = "";
      box.dispatchEvent(new h.realm.Event("input", { bubbles: true }));
      if (kind === "docx") deferred.resolve({ rows: [{ id: "file", audioText: "Older docx" }] });
      else if (kind === "csv") deferred.resolve("Visual,Audio\nWide,Older csv\n");
      else deferred.resolve("Visual: Old\nAudio: Older txt");
      await completion;
      timers.advance();
      assert.equal(box.value, "");
      assert.equal(h.el("import-preview").textContent, "Paste some text to see a preview.");
      assert.equal(h.realm.document.querySelector('input[name="import-split"][value="twocolumn"]').checked, false);
      if (kind === "csv") assert.equal(h.csvCalls(), 0);
      h.controls.confirmImport();
      assert.deepEqual(h.doc.rows.map((row) => row.audioText), ["Original"]);
      assert.equal(h.el("import-modal").hidden, false);
    } finally {
      events.dispose();
      timers.dispose();
      h.controls.dispose();
      h.realm.close();
    }
  });

  test("a delayed " + kind + " error after typing or deleting shows no notice", async () => {
    const h = harness();
    const timers = heldTimers(h.realm, 150);
    const events = h.listeners();
    try {
      const deferred = Promise.withResolvers();
      if (kind === "docx") h.onDocx(() => deferred.promise);
      else h.onText(() => deferred.promise);
      h.controls.openImportModal();
      const completion = h.controls.importDocumentSource().open({ file: { name: "broken." + kind } });
      const box = h.el("import-textarea");
      box.value = "";
      box.dispatchEvent(new h.realm.Event("input", { bubbles: true }));
      deferred.reject(new Error("not-a-zip"));
      await completion;
      assert.deepEqual(h.calls, []);
    } finally {
      events.dispose();
      timers.dispose();
      h.controls.dispose();
      h.realm.close();
    }
  });

  test("a delayed " + kind + " decode completing or failing after dispose touches nothing", async () => {
    for (const outcome of ["resolve", "reject"]) {
      const h = harness();
      let replacement;
      try {
        const deferred = Promise.withResolvers();
        if (kind === "docx") h.onDocx(() => deferred.promise);
        else h.onText(() => deferred.promise);
        h.controls.openImportModal();
        const completion = h.controls.importDocumentSource().open({ file: { name: "stale." + kind } });
        h.controls.dispose();
        const fresh = harness();
        replacement = fresh;
        fresh.controls.openImportModal();
        fresh.el("import-textarea").value = "Fresh";
        fresh.controls.updateImportPreview();
        if (outcome === "reject") deferred.reject(new Error("not-a-zip"));
        else if (kind === "docx") deferred.resolve({ rows: [{ id: "late", audioText: "Late" }] });
        else if (kind === "csv") deferred.resolve("Visual,Audio\nLate,Late\n");
        else deferred.resolve("Visual: Late\nAudio: Late");
        await completion;
        assert.match(fresh.el("import-preview").textContent, /Fresh/);
        assert.equal(fresh.el("import-textarea").value, "Fresh");
        assert.deepEqual(h.calls, []);
        assert.deepEqual(fresh.calls, []);
        if (kind === "csv") assert.equal(h.csvCalls(), 0);
      } finally {
        h.controls.dispose();
        replacement?.controls.dispose();
        h.realm.close();
        replacement?.realm.close();
      }
    }
  });
}

for (const fileSpec of [
  { kind: "txt", name: "newer.txt", resolve: (d) => d.resolve("Plain newer text."), expected: /Plain newer text\./ },
  { kind: "csv", name: "newer.csv", resolve: (d) => d.resolve("Visual,Audio\nWide,Hello\n"), expected: /^newer\.csv — this will create 1 beat/ },
  { kind: "docx", name: "newer.docx", resolve: (d) => d.resolve({ rows: [{ id: "f1", audioText: "From docx" }] }), expected: /^newer\.docx — this will create 1 beat/ }
]) {
  for (const timing of ["before-decode", "after-decode"]) {
    test("old preview timer does not override newer " + fileSpec.kind + " file (" + timing + ")", async () => {
      const h = harness();
      const timers = heldTimers(h.realm, 150);
      const events = h.listeners();
      try {
        const deferred = Promise.withResolvers();
        if (fileSpec.kind === "docx") h.onDocx(() => deferred.promise);
        else h.onText(() => deferred.promise);
        h.controls.openImportModal();
        const box = h.el("import-textarea");
        box.value = "Visual: Old\nAudio: Typed";
        box.dispatchEvent(new h.realm.Event("input", { bubbles: true }));
        assert.equal(timers.pending.size, 1);
        const completion = h.controls.importDocumentSource().open({ file: { name: fileSpec.name } });
        if (timing === "before-decode") {
          timers.advance();
          timers.held.forEach((run) => run());
          assert.equal(h.realm.document.querySelector('input[name="import-split"][value="twocolumn"]').checked, false);
        }
        fileSpec.resolve(deferred);
        await completion;
        if (timing === "after-decode") {
          timers.advance();
          timers.held.forEach((run) => run());
        }
        assert.equal(h.realm.document.querySelector('input[name="import-split"][value="twocolumn"]').checked, false);
        assert.match(h.el("import-preview").textContent, fileSpec.expected);
      } finally {
        events.dispose();
        timers.dispose();
        h.controls.dispose();
        h.realm.close();
      }
    });
  }
}
