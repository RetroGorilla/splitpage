import test from "node:test";
import assert from "node:assert/strict";
import { createTypedDrafts, typedOrphansHtml } from "./typed-drafts.ts";

test("draft presentation never writes, hidden editors retain text, and dismissal ends the draft", () => {
  let writes = 0;
  const drafts = createTypedDrafts(["notes"], () => {});
  drafts.submit("notes", "T1", "Wide", () => { writes++; return "kept"; });
  assert.deepEqual(drafts.hidden(() => false, () => true), [{ box: "notes", record: "T1", text: "Wide" }]);
  assert.equal(writes, 1);
  assert.deepEqual(drafts.hidden(() => true, () => true), []);
  assert.equal(drafts.draft("notes", "T1"), "Wide");
  drafts.dismiss("notes", "T1");
  assert.deepEqual(drafts.held(), []);
});

test("typing back to the drawn value drops the draft before any redraw", () => {
  const drafts = createTypedDrafts(["notes"], () => {});
  drafts.submit("notes", "T1", "Wide", () => "kept");
  drafts.revise("notes", "T1", "Wide shot", "");
  assert.equal(drafts.draft("notes", "T1"), "Wide shot");
  drafts.revise("notes", "T1", "", "");
  assert.deepEqual(drafts.held(), []);
});

test("a draft is refused from the write that was kept until it is written, taken back or dropped", () => {
  const drafts = createTypedDrafts(["name"], () => {});
  const refused = () => drafts.refused("name", "T1");
  drafts.revise("name", "T1", "Mu", "");
  assert.equal(refused(), false, "typed words nobody tried to write are not refused");
  drafts.submit("name", "T1", "Mu", () => "kept");
  drafts.revise("name", "T1", "Mug", "");
  assert.equal(refused(), true);
  for (const end of [
    () => { drafts.submit("name", "T1", "Mug", () => "saved"); }, () => { drafts.revise("name", "T1", "", ""); },
    () => { drafts.drop("name", "T1"); }, () => { drafts.dismiss("name", "T1"); }, () => { drafts.clear(); }
  ]) {
    drafts.submit("name", "T1", "Mug", () => "kept");
    end();
    assert.equal(refused(), false);
  }
});

test("every end or change of a draft is told once, with the words that are now held", () => {
  const told: [string, string, string | null][] = [];
  const drafts = createTypedDrafts(["name"], () => {}, (box, record, text) => { told.push([box, record, text]); });
  const tells = (run: () => void, ...texts: (string | null)[]) => {
    told.length = 0;
    run();
    assert.deepEqual(told, texts.map(text => ["name", "T1", text]));
  };
  tells(() => { drafts.revise("name", "T1", "Mu", ""); }, "Mu");
  tells(() => { drafts.revise("name", "T1", "Mu", ""); });
  tells(() => { drafts.revise("name", "T1", "", ""); }, null);
  tells(() => { drafts.revise("name", "T1", "", ""); });
  tells(() => { drafts.submit("name", "T1", "Mug", () => "kept"); }, "Mug");
  tells(() => { drafts.submit("name", "T1", "Mug", () => "saved"); }, null);
  tells(() => { drafts.submit("name", "T1", "Mug", () => { drafts.revise("name", "T1", "Mu", ""); return "saved"; }); }, null);
  tells(() => { assert.throws(() => drafts.submit("name", "T1", "Mug", () => { throw new Error("no"); })); }, null);
  tells(() => { drafts.drop("name", "T1"); }, null);
  tells(() => { drafts.dismiss("name", "T1"); }, null);
});

test("drafts whose words the script already has end, and the others stay held", () => {
  const ended: string[] = [];
  const drafts = createTypedDrafts(["name", "notes"], () => {}, (box, record, text) => { if (text === null) ended.push(box + " " + record); });
  drafts.revise("name", "T1", "Mug", "");
  drafts.submit("notes", "T1", "Blue", () => "kept");
  drafts.revise("notes", "T2", "Red", "");
  drafts.letGo(({ box, record, text }) => record === "T1" && text === (box === "name" ? "Mug" : "Blue"));
  assert.deepEqual(ended, ["name T1", "notes T1"]);
  assert.deepEqual(drafts.held(), [{ box: "notes", record: "T2", text: "Red" }]);
  assert.equal(drafts.refused("notes", "T1"), false);
});

test("a draft follows its record to a new id, stays refused, and never replaces or loses words typed there", () => {
  const drafts = createTypedDrafts(["notes"], () => {});
  const follow = () => { drafts.follow(id => id === "T1" ? "T2" : id); };
  drafts.submit("notes", "T1", "Wide", () => "kept");
  follow();
  assert.deepEqual(drafts.held(), [{ box: "notes", record: "T2", text: "Wide" }]);
  assert.equal(drafts.refused("notes", "T2"), true);
  drafts.revise("notes", "T1", "Wide", "");
  follow();
  assert.deepEqual([drafts.held().length, drafts.orphans()], [1, []]);
  drafts.revise("notes", "T1", "Close", "");
  follow();
  assert.deepEqual([drafts.draft("notes", "T2"), drafts.orphans()], ["Wide", [{ box: "notes", record: "T1", text: "Close" }]]);
});

test("a removed draft announces once, escapes strip text, and clears with its lifetime", () => {
  const notices: string[] = [];
  const drafts = createTypedDrafts(["notes"], draft => { notices.push(draft.record); });
  drafts.submit("notes", "T1", "</textarea><script>bad</script>", () => "kept");
  const hidden = drafts.hidden(() => false, () => false);
  assert.deepEqual(drafts.hidden(() => false, () => false), hidden);
  assert.deepEqual(notices, ["T1"]);
  assert.match(typedOrphansHtml(hidden, () => "<Mug> notes"), /&lt;Mug&gt; notes/);
  assert.doesNotMatch(typedOrphansHtml(hidden, () => "notes"), /<script>/);
  drafts.clear();
  assert.deepEqual([drafts.held(), drafts.orphans()], [[], []]);
});

for (const [how, text, stored, told] of [
  ["emptied", "  ", "Mug", []], ["typed back to the stored name", "Mug ", "Mug", []], ["of a removed record", "Zed", null, ["Zed"]],
  ["emptied and of a removed record", "", null, []]
] as const) test("a refused name " + how + " no longer counts", () => {
  const gone: string[] = [];
  let name: string | null = "Mug";
  const drafts = createTypedDrafts(["name", "notes"], draft => { gone.push(draft.text); }, undefined, { box: "name", max: 80, stored: id => id === "T1" ? name : "Pan" });
  drafts.submit("name", "T1", "Zed", () => "kept");
  drafts.submit("name", "T2", "Zed", () => "kept");
  drafts.submit("notes", "T1", "", () => "kept");
  assert.equal(drafts.held().length, 3);
  drafts.revise("name", "T1", text, "Mug");
  name = stored;
  assert.equal(drafts.refused("name", "T1"), false);
  assert.deepEqual(drafts.held().map(({ box, record }) => box + " " + record).sort(), ["name T2", "notes T1"], "the other words still wait");
  assert.deepEqual([gone, drafts.orphans().map(draft => draft.text)], [told, told]);
});
