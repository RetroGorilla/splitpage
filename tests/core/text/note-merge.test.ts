import test from "node:test";
import assert from "node:assert/strict";
import { mergeNote } from "../../../src/core/text/note-merge.ts";

const merged = (base: string, mine: string, theirs: string) => mergeNote(base, mine, theirs).text;

test("a box nobody typed in takes the stored note, and a note nobody else saved stays as typed", () => {
  assert.equal(merged("Blue", "Blue", "Green"), "Green");
  assert.equal(merged("Blue", "Mine  \n\n\n", "Blue"), "Mine  \n\n\n");
  assert.deepEqual(mergeNote("Blue", "Blue", "Green").theirsKept, []);
});

test("the same words typed by both are there once", () => {
  assert.equal(merged("", "Same", "Same"), "Same");
  assert.equal(merged("Blue", "Blue\nSame", "Blue\nSame\nMore"), "Blue\nSame\nMore");
});

test("from an empty note both are kept, mine first", () => {
  const out = mergeNote("", "Mine", "Theirs");
  assert.equal(out.text, "Mine\n\nTheirs");
  assert.deepEqual(out.theirsKept, ["Theirs"]);
});

test("a line both rewrote is there in both versions, once each", () => {
  const out = mergeNote("Top\nBlue\nEnd", "Top\nMine\nEnd", "Top\nTheirs\nEnd");
  assert.equal(out.text, "Top\nMine\n\nTheirs\nEnd");
  assert.deepEqual(out.theirsKept, ["Theirs"]);
});

test("changes to different paragraphs are both applied and nothing is called kept twice", () => {
  const out = mergeNote("One\n\nTwo", "One!\n\nTwo", "One\n\nTwo?");
  assert.equal(out.text, "One!\n\nTwo?");
  assert.deepEqual(out.theirsKept, []);
});

test("an emptied box and a deleted paragraph stay deleted unless the other changed that paragraph", () => {
  assert.equal(merged("Blue", "", "Blue\n\nTheirs"), "Theirs");
  assert.equal(merged("One\n\nTwo", "Two", "One\n\nTwo\n\nThree"), "Two\n\nThree");
  assert.equal(merged("One\n\nTwo", "One\n\nTwo\n\nThree", "Two"), "Two\n\nThree");
  assert.equal(merged("One\n\nTwo", "Two", "One changed\n\nTwo"), "One changed\n\nTwo");
});

test("CRLF in the stored note is not a change", () => {
  assert.equal(merged("One\r\nTwo", "One\nTwo!", "One\r\nTwo"), "One\nTwo!");
  assert.equal(merged("One\r\nTwo", "One\nTwo!", "Zero\r\nOne\r\nTwo"), "Zero\nOne\nTwo!");
});

test("the cursor stays at the same letter of my paragraph when theirs is put in before it", () => {
  const out = mergeNote("", "My words", "Early");
  assert.equal(out.text, "My words\n\nEarly");
  assert.equal(out.place(3), 3);
  const after = mergeNote("Mine", "Mine now", "Theirs\n\nMine");
  assert.equal(after.text, "Theirs\n\nMine now");
  assert.equal(after.text.slice(after.place(5)), "now");
  const fresh = mergeNote("Mine", "Mine too\n", "Theirs\n\nMine");
  assert.equal(fresh.text, "Theirs\n\nMine too\n");
  assert.equal(fresh.place(9), fresh.text.length);
});

test("several rounds of both typing keep each writer's current paragraph once", () => {
  let stored = "";
  function writer() {
    let box = "", base = "";
    return {
      type(before: string, after: string): void { box = before ? box.replace(before, after) : box ? box + "\n\n" + after : after; },
      save(): string {
        box = merged(base, box, stored);
        base = stored = box;
        return stored;
      }
    };
  }
  const a = writer(), b = writer();
  a.type("", "Al");
  assert.equal(a.save(), "Al");
  b.type("", "Bo");
  assert.equal(b.save(), "Bo\n\nAl");
  a.type("Al", "Alpha");
  assert.equal(a.save(), "Bo\n\nAlpha");
  b.type("Bo", "Bob");
  assert.equal(b.save(), "Bob\n\nAlpha");
  a.type("Alpha", "Alpha one");
  assert.equal(a.save(), "Bob\n\nAlpha one");
  b.type("Bob", "Bob two");
  assert.equal(b.save(), "Bob two\n\nAlpha one");
  a.type("Alpha one", "Alpha one more");
  assert.equal(a.save(), "Bob two\n\nAlpha one more");
  b.type("Bob two", "Bob two three");
  assert.equal(b.save(), "Bob two three\n\nAlpha one more");
  a.type("more", "more end");
  assert.equal(a.save(), "Bob two three\n\nAlpha one more end");
});
