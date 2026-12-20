import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

const shellCaptures = [];
const root = document.documentElement;
const outerHTML = Object.getOwnPropertyDescriptor(window.Element.prototype, "outerHTML").get;
Object.defineProperty(root, "outerHTML", {
  configurable: true,
  get() {
    shellCaptures.push({
      program: document.getElementById("app-logic").textContent.length,
      seed: document.getElementById("state-data").textContent.length
    });
    return outerHTML.call(root);
  }
});
try {
  await bootApp();
} finally {
  delete root.outerHTML;
}
after(closeApp);

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { standaloneHtmlFor } = await import("../adapters/page/standalone-html.ts");
const { captureExportDocument } = await import("../bootstrap/wiring/export-capture.ts");
const { parseProjectFileState } = await import("../adapters/formats/project-file.ts");
const { loadInitialState } = await import("../bootstrap/startup/document-entry.ts");
const { loadTestDocument } = await import("./_document.mjs");
const { confirmSavedNow } = await import("../bootstrap/wiring/save-owners.ts");

function exported(title) {
  loadTestDocument(migrateRows({
    docId: "d" + "7".repeat(32), title, titleOrigin: "user",
    rows: [{ id: "r1", status: "todo", visualText: "Wide", audioText: "<b>Spoken</b> line" }]
  }));
  confirmSavedNow();
  return standaloneHtmlFor(captureExportDocument(), { title: title + " SplitShare", description: "A script" });
}

function scripts(html) {
  const doc = new window.DOMParser().parseFromString(html, "text/html");
  return { doc, list: [...doc.querySelectorAll("script")].map(s => [s.id, s.type, s.getAttribute("src"), s.parentElement.tagName]) };
}

test("the captured shell omits both script bodies and publishing restores the executable program", () => {
  const program = document.getElementById("app-logic").textContent;
  const seed = document.getElementById("state-data").textContent;
  const { doc } = scripts(exported("New document data"));
  assert.deepEqual(shellCaptures, [{ program: 0, seed: 0 }]);
  assert.ok(program.length > 0);
  assert.equal(doc.getElementById("app-logic").textContent, program);
  assert.equal(doc.querySelector('meta[http-equiv="Content-Security-Policy"]').content,
    document.querySelector('meta[http-equiv="Content-Security-Policy"]').content);
  assert.equal(JSON.parse(doc.getElementById("state-data").textContent).title, "New document data");
  assert.equal(document.getElementById("state-data").textContent, seed);
});

for (const title of ["a <!--<script b", "Understanding <!--<script> tags -->", "Close </script><script>x()</script>"]) {
  test(`#1897: a SplitShare export titled ${JSON.stringify(title)} keeps one data script and every app script, and reopens with its title`, async () => {
    const plain = scripts(exported("Plain title"));
    const html = exported(title);
    const parsed = scripts(html);
    assert.deepEqual(parsed.list, plain.list);
    assert.equal(parsed.doc.querySelectorAll("#state-data").length, 1);
    assert.equal(JSON.parse(parsed.doc.getElementById("state-data").textContent).title, title);
    const opened = await parseProjectFileState(new File([html], "export.html", { lastModified: 1 }));
    assert.equal(opened.kind, "html");
    assert.equal(opened.state.title, title);
  });
}

test("a SplitShare export carries no packaging", () => {
  loadTestDocument(migrateRows({
    docId: "d" + "7".repeat(32), title: "Packaged", titleOrigin: "user",
    rows: [{ id: "r1", status: "todo", visualText: "Wide", audioText: "Spoken line" }],
    packaging: { thumbnails: [{ id: "k1", imageRef: { sha256: "c".repeat(64), width: 8, height: 8, mime: "image/png" }, name: "Red" }],
      titles: [{ id: "t1", text: "A packaged title" }], pairs: [{ id: "p1", thumb: "k1", title: "t1" }] }
  }));
  confirmSavedNow();
  const html = standaloneHtmlFor(captureExportDocument(), { title: "Packaged SplitShare", description: "A script" });
  const data = JSON.parse(new window.DOMParser().parseFromString(html, "text/html").getElementById("state-data").textContent);
  assert.equal("packaging" in data, false);
  assert.equal(html.includes("A packaged title"), false);
  assert.equal(html.includes("c".repeat(64)), false);
});

test("opening a standalone app reports links dropped at the file ceiling", async () => {
  const state = document.getElementById("state-data");
  const before = state.textContent;
  const links = Array.from({ length: 201 }, (_, i) => ({ href: "https://example.test/" + i }));
  try {
    state.textContent = JSON.stringify({
      schema: 5, rev: 1, title: "Gallery file", docId: "d" + "7".repeat(32),
      rows: [{ id: "r1", audioText: "Spoken line", imageLinks: [...links, null] }]
    });
    const doc = await loadInitialState(false);
    assert.deepEqual(doc.rows[0].imageLinks, links.slice(0, 200));
    assert.match(document.getElementById("toast-host").textContent, /Beat A\.1 kept 200 of 201 links on a gallery item\./);
  } finally {
    state.textContent = before;
  }
});
