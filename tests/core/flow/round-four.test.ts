import { test } from "node:test";
import assert from "node:assert/strict";
import { standaloneFlowCommand } from "../../../src/application/commands/flow.ts";
import { beatPos, caretAt, headingPos, insertBeats, joinWithPrevious, renameHeading, replaceRange } from "../../../src/core/flow/flow.ts";
import type { FlowEdit, FlowOutcome } from "../../../src/core/flow/flow.ts";
import { rowSlots } from "../../../src/core/document/gallery.ts";
import { slotPoster } from "../../../src/features/common/gallery.ts";
import { harness, runConfined } from "../../application/session-fakes.ts";
import { createFlowLoadRuntime } from "./load.ts";

const stamps = { clock: { nowIso: () => "2026-11-04T12:00:00Z" }, editor: { name: () => "Editor" } };
const image = { sha256: "a".repeat(64), width: 1, height: 1, mime: "image/png" };
const href = "https://example.com/video";
function edited(out: FlowOutcome): FlowEdit {
  assert.ok(out && "rows" in out, JSON.stringify(out));
  return out;
}

test("R4-1: a whitespace-only heading rename is a no-op before further input", () => {
  const rt = createFlowLoadRuntime();
  const h = harness(undefined, { entry: rt.load });
  h.session.adopt({ rows: [{ id: "p", audioText: "Previous" }, { id: "a", audioText: "Body" }], sections: [{ id: "s", name: "Title", firstSceneId: "a" }] });
  const before = JSON.stringify(h.session.held());
  for (const name of ["", "   ", "\t\n", "\u00a0", " ".repeat(201), "\u0007"]) {
    assert.equal(renameHeading(h.session.held() as NonNullable<ReturnType<typeof h.session.held>>, "s", name, name.length), null);
    assert.equal(runConfined(h.session, standaloneFlowCommand("blank-heading", doc => renameHeading(doc, "s", name, name.length), stamps)).kind, "noop");
    assert.equal(JSON.stringify(h.session.held()), before);
  }
  const typed = edited(renameHeading(h.session.held() as NonNullable<ReturnType<typeof h.session.held>>, "s", "<b></b>", 7));
  assert.equal((typed.sections as { name: string }[] | undefined)?.[0]?.name, "<b></b>");
  assert.equal(JSON.stringify(h.session.held()), before);
  assert.equal(h.session.generation(), 0);
  const result = runConfined(h.session, standaloneFlowCommand("type-after-refused-rename", doc => replaceRange(doc, caretAt(headingPos("s", 5)), [{ text: "X", marks: {} }], rt.ports), stamps));
  assert.equal(result.kind, "applied");
  assert.equal((h.session.held()?.["sections"] as { name: string }[])[0]?.name, "TitleX");
  assert.equal(h.session.held()?.rows[1]?.paragraphStart, undefined);
  h.session.dispose();
});

test("R4-2: a picture holding a link and the video of that link, showing the same picture, stay two items", () => {
  const rt = createFlowLoadRuntime();
  const doc = rt.load({ rows: [{ id: "a", imageRef: image, imageLinks: [{ href }] }, { id: "b", imageRef: image, imageLinks: [{ href, poster: true }] }] });
  const out = edited(joinWithPrevious(doc, "b", rt.ports));
  const slots = rowSlots(out.rows[0]);
  assert.equal(slots.length, 2);
  assert.deepEqual(slots[0]?.links, [{ href }]);
  assert.equal(slotPoster(slots[0] as typeof slots[number]), null);
  assert.equal(slotPoster(slots[1] as typeof slots[number])?.href, href);
  assert.doesNotMatch(out.notice ?? "", /Kept one poster|Left out.*link|Combined duplicate/);
});

test("R4 audit: supplied statuses and beat lengths use their stored policies before reload", () => {
  const rt = createFlowLoadRuntime();
  const cases = [{ status: "invalid", lengthSeconds: -1, expectedStatus: "todo", expectedLength: undefined },
    { status: "ready", lengthSeconds: 1.4, expectedStatus: "ready", expectedLength: 1 },
    { status: 0, lengthSeconds: "3", expectedStatus: "todo", expectedLength: undefined }];
  for (const item of cases) {
    const h = harness(undefined, { entry: rt.load });
    h.session.adopt({ rows: [{ id: "a", audioText: "Body" }] });
    try {
      const supplied = [{ id: "x", audioText: "New", status: item.status, lengthSeconds: item.lengthSeconds }];
      assert.equal(runConfined(h.session, standaloneFlowCommand("row-policy-audit", doc => insertBeats(doc, beatPos("a", 2), supplied, rt.ports), stamps)).kind, "applied");
      const row = h.session.held()?.rows.find(value => value.id === "x");
      assert.equal(row?.status, item.expectedStatus);
      assert.equal(row?.lengthSeconds, item.expectedLength);
      assert.deepEqual(rt.load(h.session.held()), h.session.held());
    } finally { h.session.dispose(); }
  }
});
