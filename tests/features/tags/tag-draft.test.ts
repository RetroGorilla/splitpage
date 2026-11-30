import test from "node:test";
import assert from "node:assert/strict";
import { createTagDraft } from "../../../src/features/tags/tag-draft.ts";

const registry = { productionTags: [{ id: "tag", cat: "prop", name: "Red mug" }] };

test("a draft can reset its dismissal on a text change or keep it for the dismissed text", () => {
  for (const resetDismissalOnChange of [true, false]) {
    const draft = createTagDraft({
      candidates: () => registry,
      resetDismissalOnChange,
      onEnd: () => {}
    });
    const opened = draft.start({ cat: "prop" });
    assert.equal(draft.update(opened, "Red")?.name, "Red mug");
    draft.dismiss(opened, "Red");
    assert.equal(draft.update(opened, "Red"), null);
    assert.equal(draft.update(opened, null), null);
    assert.equal(draft.update(opened, "Red"), null);
    assert.equal(draft.update(opened, "Re")?.name, "Red mug");
    assert.equal(draft.update(opened, "Red")?.name ?? null, resetDismissalOnChange ? "Red mug" : null);
    draft.end();
    assert.equal(draft.current(), null);
    assert.equal(draft.update(draft.start({ cat: "prop" }), "Red")?.name, "Red mug");
  }
});

test("acceptance refreshes a stale suggestion and ends a valid draft before committing", () => {
  const events: string[] = [];
  const draft = createTagDraft({
    candidates: () => registry,
    resetDismissalOnChange: false,
    onEnd: (_, reason) => { events.push(reason); }
  });
  const opened = draft.start({ cat: "prop" });
  const shown = draft.update(opened, "Red");
  const acceptance = {
    typed: "Red",
    fallbackName: "Red",
    shown,
    refreshStale: () => { events.push("refresh"); },
    commit: (name: string, completion: string | null) => { events.push(name, completion ?? ""); }
  };
  draft.accept(opened, { ...acceptance, readRegistry: () => ({ productionTags: [] }) });
  assert.equal(draft.current(), opened);
  assert.deepEqual(events, ["refresh"]);
  draft.accept(opened, { ...acceptance, readRegistry: () => registry });
  assert.equal(draft.current(), null);
  assert.deepEqual(events, ["refresh", "accept", "Red mug", "Red mug"]);
});
