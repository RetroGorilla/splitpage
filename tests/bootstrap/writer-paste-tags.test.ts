import { after, test } from "node:test";
import assert from "node:assert/strict";
import { bootApp, closeApp } from "../../src/test/_app-boot.mjs";

type Win = Window & typeof globalThis & { __splitpageNoRemote?: boolean };
const win = window as Win;
win.Element.prototype.scrollBy = function () {};
win.Element.prototype.scrollIntoView = function () {};
win.__splitpageNoRemote = true;
await bootApp();

const { migrateRows } = await import("../../src/bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../../src/bootstrap/wiring/export-capture.ts");
const { currentDocument } = await import("../../src/bootstrap/wiring/session-owner.ts");
const { buildSplitpageFile } = await import("../../src/adapters/formats/project-file.ts");
const { undoOwner } = await import("../../src/bootstrap/wiring/undo.ts");
const { openDocument } = await import("../../src/bootstrap/wiring/transition-owners.ts");
const { writerControls } = await import("../../src/bootstrap/wiring/writer.ts");

after(closeApp);

const TAG = (cat: string, name: string, words?: string): string =>
  `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${words ?? name}</span>`;
const MUG = { id: "t_bluemug", cat: "prop", name: "blue mug", owner: "", notes: "", status: "needed" };

function controls(): NonNullable<ReturnType<typeof writerControls>> {
  const control = writerControls();
  assert.ok(control, "the Writer is wired");
  return control;
}
type Flow = NonNullable<ReturnType<ReturnType<typeof controls>["writerFlowControl"]>>;
function closeWriter(): void {
  if (controls().writerFlowControl()) controls().closeWriter();
}

let opened = 0;
async function openWriter(): Promise<Flow> {
  closeWriter();
  const doc = { schema: 2, paragraphsDecided: true, title: "Writer paste", productionTags: [MUG],
    rows: [{ id: "r1", visualText: "Shot", audioText: "Hello there", status: "todo" }] };
  const file = new File([buildSplitpageFile(exportDocumentOf(migrateRows(doc)))], "writer-paste-" + (++opened) + ".splitpage", { lastModified: opened });
  await openDocument({ kind: "file", file: file, handle: null, options: { skipSnapshot: true } });
  controls().openWriter();
  undoOwner().flush();
  const flow = controls().writerFlowControl();
  assert.ok(flow, "the Writer is open");
  return flow;
}

function paste(target: Element, values: Record<string, string>): void {
  const event = new win.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { types: Object.keys(values), files: [], getData: (t: string) => values[t] ?? "" } });
  target.dispatchEvent(event);
}

test("the Writer's Visual box writes a pasted mention as its item's name", { timeout: 20000 }, async (t) => {
  t.after(closeWriter);
  const flow = await openWriter();
  flow.openVisual("r1");
  const cell = document.querySelector(".wr-flow-visual-text") as HTMLElement;
  cell.focus();
  const range = document.createRange();
  range.selectNodeContents(cell);
  range.collapse(false);
  win.getSelection()?.removeAllRanges();
  win.getSelection()?.addRange(range);
  paste(cell, { "text/html": " " + TAG("prop", "blue mug", "cup"), "text/plain": " cup" });
  (document.querySelector(".wr-flow-visual-close") as HTMLElement).click();
  undoOwner().flush();
  assert.equal(currentDocument()?.rows[0]?.visualText, "Shot " + TAG("prop", "blue mug"));
});

test("a whole beat pasted in the Writer has its mentions written as their items' names", { timeout: 20000 }, async (t) => {
  t.after(closeWriter);
  const flow = await openWriter();
  document.getElementById("writer-doc")?.focus();
  flow.place({ anchor: { kind: "beat", rowId: "r1", offset: 0 }, head: { kind: "beat", rowId: "r1", offset: 0 } });
  document.dispatchEvent(new win.Event("selectionchange"));
  const beats = { format: "splitpage-scenes", version: 1, productionTags: [MUG],
    rows: [{ id: "x1", visualText: "", audioText: "Fill the " + TAG("prop", "blue mug", "cup"), status: "todo" }] };
  const wire = { format: "splitpage-flow", version: 1, text: "Fill the cup", beats: beats, wholeIds: ["x1"], headers: [] };
  paste(document.getElementById("writer-doc") as HTMLElement, { "application/x-splitpage-flow": JSON.stringify(wire), "text/plain": "Fill the cup" });
  undoOwner().flush();
  assert.deepEqual(currentDocument()?.rows.map((r) => r.audioText), ["Fill the " + TAG("prop", "blue mug"), "Hello there"]);
});
