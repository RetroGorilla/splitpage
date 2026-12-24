import test from "node:test";
import assert from "node:assert/strict";
import { mergeNote } from "../../../src/core/merge/note-merge.ts";

const merged = (base: string, mine: string, theirs: string) => mergeNote(base, mine, theirs).text;

test("a box nobody typed in takes the stored note, and a note nobody else saved stays as typed", () => {
  assert.equal(merged("Blue", "Blue", "Green"), "Green");
  assert.equal(merged("Blue", "Mine  \n\n\n", "Blue"), "Mine  \n\n\n");
  assert.deepEqual(mergeNote("Blue", "Blue", "Green").theirsKept, null);
});

test("the same words typed by both are there once", () => {
  assert.equal(merged("", "Same", "Same"), "Same");
  assert.equal(merged("Blue", "Blue\nSame", "Blue\nSame\nMore"), "Blue\nSame\nMore");
});

test("from an empty note both are kept, mine first", () => {
  const out = mergeNote("", "Mine", "Theirs");
  assert.equal(out.text, "Mine\n\nTheirs");
  assert.deepEqual(out.theirsKept, "Theirs");
});

test("a line both rewrote is there in both versions, once each", () => {
  const out = mergeNote("Top\nBlue\nEnd", "Top\nMine\nEnd", "Top\nTheirs\nEnd");
  assert.equal(out.text, "Top\nMine\n\nTheirs\nEnd");
  assert.deepEqual(out.theirsKept, "Theirs");
});

test("changes to different paragraphs are both applied and nothing is called kept twice", () => {
  const out = mergeNote("One\n\nTwo", "One!\n\nTwo", "One\n\nTwo?");
  assert.equal(out.text, "One!\n\nTwo?");
  assert.deepEqual(out.theirsKept, null);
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

test("both adding a line to one note keeps the shared lines once and both new lines", () => {
  const out = mergeNote("Top\nEnd", "Top\nEnd\nMine", "Top\nEnd\nTheirs");
  assert.equal(out.text, "Top\nEnd\nMine\n\nTheirs");
  assert.equal(out.theirsKept, "Theirs");
});

test("both writing the same new line leaves it once with nothing called kept twice", () => {
  const out = mergeNote("Top", "Top\nSame", "Top\nSame");
  assert.equal(out.text, "Top\nSame");
  assert.equal(out.theirsKept, null);
});

test("both rewriting one word of a line keeps both versions of that line", () => {
  assert.equal(merged("Top\nThe blue door\nEnd", "Top\nThe red door\nEnd", "Top\nThe green door\nEnd"),
    "Top\nThe red door\n\nThe green door\nEnd");
});

test("repeated identical lines are not lost or multiplied", () => {
  assert.equal(merged("x\nx", "x\nx\nx", "x\nx"), "x\nx\nx");
  assert.equal(merged("x\nx", "x\nx\nx", "x\nx\ny"), "x\nx\nx\n\ny");
});

test("a line put in after the one being typed leaves the cursor after my own words", () => {
  const out = mergeNote("Wide\nClose", "Wide from \nClose", "Wide\nAsk Sam\nClose");
  assert.equal(out.text, "Wide from \nAsk Sam\nClose");
  assert.equal(out.place("Wide from ".length), "Wide from ".length);
});

test("my trailing space survives a change to another line", () => {
  const out = mergeNote("A\nLast", "A mine \nLast", "A\nLast changed");
  assert.equal(out.text, "A mine \nLast changed");
  assert.equal(out.place("A mine ".length), "A mine ".length);
});

test("lines only added around the note take the other writer's version of it in its place", () => {
  assert.equal(merged("My words", "My words now", "My words\n\nBo"), "My words now\n\nBo");
  assert.equal(merged("Al", "Alpha", "Bo\n\nAl"), "Bo\n\nAlpha");
  assert.equal(merged("One\nTwo", "One!\nTwo\n", "One\nTwo\nThree"), "One!\nTwo\n\nThree");
  assert.equal(merged("Call Sam", "Short\n\nCall Sam", "Call Sam at nine"), "Short\n\nCall Sam at nine");
  assert.equal(mergeNote("Al", "Alpha", "Bo\n\nAl").theirsKept, null);
});
