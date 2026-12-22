import { test } from "node:test";
import assert from "node:assert/strict";
import { createRichText } from "../../../src/adapters/richtext/richtext.ts";
import { createImageIngestion } from "../../../src/core/document/media.ts";
import { deepFreeze } from "../../../src/core/document/freeze.ts";
import { backspaceAt, beatPos, deleteForwardAt } from "../../../src/core/flow/flow.ts";
import type { FlowDoc, FlowEdit, FlowOutcome, FlowPorts } from "../../../src/core/flow/flow.ts";
import { wholeTags } from "../../../src/core/text/edits.ts";
import { jsdomParser } from "../../adapters/richtext/jsdom.mjs";
import { countingIds } from "../migrate-ports.ts";

const rich = createRichText({ DOMParser: jsdomParser(), images: createImageIngestion(() => null), ids: countingIds() });
const cells = rich.createCellReader(deepFreeze, { media: true });
const ports: FlowPorts = { cells, newId: () => "new", hasVisual: beat => !!beat.visualText };
const tag = (name: string) => `<span class="tag-anchor" data-tag-cat="prop" data-tag-name="${name}" contenteditable="false">${name}</span>`;
const script = (...texts: string[]): FlowDoc => ({ rows: texts.map((audioText, index) => ({ id: "r" + (index + 1), audioText, visualText: "" })), comments: [] });

function edited(outcome: FlowOutcome): FlowEdit {
  assert.ok(outcome && "rows" in outcome, "expected an edit, got " + JSON.stringify(outcome));
  return outcome;
}

test("Backspace at the start of a beat removes the whole tag that ends the beat before it", () => {
  const edit = edited(backspaceAt(script("Hold the " + tag("red mug"), "Then go."), beatPos("r2", 0), ports, { tick: "delete" }));
  assert.deepEqual(edit.rows.map(row => row.audioText), ["Hold the ", "Then go."]);
  assert.deepEqual(edit.selection.head, beatPos("r1", 9));
});

test("Delete at the end of a beat removes the whole tag that starts the next beat", () => {
  const edit = edited(deleteForwardAt(script("Hold.", tag("red mug") + " here"), beatPos("r1", 5), ports));
  assert.deepEqual(edit.rows.map(row => row.audioText), ["Hold.", " here"]);
  assert.deepEqual(edit.selection.head, beatPos("r1", 5));
});

test("a range widens only over the tags its ends would cut, and a tag beside another stays", () => {
  const cell = cells("a " + tag("red mug") + tag("cup") + " b");
  assert.deepEqual(wholeTags(cell, 8, 9), { from: 2, to: 9 });
  assert.deepEqual(wholeTags(cell, 9, 10), { from: 9, to: 12 });
  assert.deepEqual(wholeTags(cell, 1, 3), { from: 1, to: 9 });
  assert.deepEqual(wholeTags(cell, 0, 2), { from: 0, to: 2 });
  assert.deepEqual(wholeTags(cell, 12, 13), { from: 12, to: 13 });
});
