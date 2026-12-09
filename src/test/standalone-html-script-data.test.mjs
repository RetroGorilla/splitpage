import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

await bootApp();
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
