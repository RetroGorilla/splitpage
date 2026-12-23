import test from "node:test";
import assert from "node:assert/strict";
import { VOICE_MAX_AHEAD, voiceJump } from "./voice-match.ts";

function script(...parts: string[]): string[] {
  return parts.join(" ").split(" ");
}

function filler(from: number, count: number): string {
  return Array.from({ length: count }, (_, i) => "f" + (from + i)).join(" ");
}

test("reading on in order moves the cursor to the last word said, two words being enough nearby", () => {
  const s = script("we open on the studio and say hello to everyone");
  assert.equal(voiceJump({ recent: ["we", "open"], script: s, cursor: -1, inFlow: false, guess: false }), 1);
  assert.equal(voiceJump({ recent: ["the", "studio"], script: s, cursor: 1, inFlow: true, guess: false }), 4);
  assert.equal(voiceJump({ recent: ["studio"], script: s, cursor: 1, inFlow: true, guess: false }), -1, "one word is not enough");
});

test("staying on the word already reached is a match there, not a miss", () => {
  const s = script("we open on the studio");
  assert.equal(voiceJump({ recent: ["on", "the"], script: s, cursor: 3, inFlow: true, guess: false }), 3);
  assert.equal(voiceJump({ recent: ["on", "a"], script: s, cursor: 3, inFlow: true, guess: false }), -1);
});

test("a phrase repeated a few paragraphs down goes to the copy beside the reader", () => {
  const s = script(filler(0, 10), "let me show you", filler(10, 30), "let me show you", filler(40, 10));
  const near = 13;
  const far = 47;
  assert.equal(s[near], "you");
  assert.equal(s[far], "you");
  assert.equal(voiceJump({ recent: ["let", "me", "show", "you"], script: s, cursor: 9, inFlow: true, guess: false }), near);
  assert.equal(voiceJump({ recent: ["let", "me", "show", "you"], script: s, cursor: 9, inFlow: false, guess: false }), near);
});

test("mid-read, a far match needs most of a phrase, so a stray four-word echo of a later section does not pull it away", () => {
  const s = script(filler(0, 20), "this is the part", filler(20, 30));
  const recent = ["this", "is", "the", "part"];
  assert.equal(voiceJump({ recent, script: s, cursor: -1 + 0, inFlow: true, guess: false }), -1);
  assert.equal(voiceJump({ recent, script: s, cursor: 0, inFlow: false, guess: false }), 23, "after a pause the same words do move it");
  assert.equal(voiceJump({ recent: ["f19", ...recent], script: s, cursor: 0, inFlow: true, guess: false }), -1, "five words are still not enough mid-read");
  assert.equal(voiceJump({ recent: ["f18", "f19", ...recent], script: s, cursor: 0, inFlow: true, guess: false }), 23, "six are");
});

test("it never jumps further ahead than the limit, however well the words match", () => {
  const phrase = "a whole new section starts right here now";
  const s = script(filler(0, VOICE_MAX_AHEAD + 10), phrase);
  const recent = phrase.split(" ");
  assert.equal(voiceJump({ recent, script: s, cursor: 0, inFlow: false, guess: false }), -1);
  assert.equal(voiceJump({ recent, script: s, cursor: 20, inFlow: false, guess: false }), s.length - 1);
});

test("going back over a line just read needs three words, and never further back than the limit", () => {
  const s = script("one two three four five six seven eight nine ten");
  assert.equal(voiceJump({ recent: ["two", "three", "four"], script: s, cursor: 7, inFlow: true, guess: false }), 3);
  assert.equal(voiceJump({ recent: ["three", "four"], script: s, cursor: 7, inFlow: true, guess: false }), -1);
  const long = script("start here please", filler(0, 40));
  assert.equal(voiceJump({ recent: ["start", "here", "please", "f0", "f1", "f2"], script: long, cursor: 42, inFlow: false, guess: false }), -1);
});

test("between two equally good matches the nearer one wins, ahead or behind", () => {
  const s = script(filler(0, 5), "go now", filler(5, 10), "go now", filler(15, 30), "go now");
  assert.equal(voiceJump({ recent: ["go", "now"], script: s, cursor: 14, inFlow: true, guess: false }), 18);
});

test("a misheard newest word of a guess does not hold back the words before it", () => {
  const s = script("we open on the studio and say hello to everyone");
  const recent = ["we", "open", "on", "the", "stew"];
  assert.equal(voiceJump({ recent, script: s, cursor: 0, inFlow: true, guess: true }), 3);
  assert.equal(voiceJump({ recent, script: s, cursor: 0, inFlow: true, guess: false }), -1, "a settled phrase is taken as heard");
  assert.equal(voiceJump({ recent: ["on", "the", "stew"], script: s, cursor: 0, inFlow: true, guess: true }), -1, "two words are not enough");
  assert.equal(voiceJump({ recent, script: s, cursor: 3, inFlow: true, guess: true }), -1, "nothing new was heard");
});

test("a guess with a misheard newest word never moves the reader back, nor far ahead", () => {
  const s = script("one two three four five six seven eight", filler(0, 20), "here comes another whole new part");
  assert.equal(voiceJump({ recent: ["two", "three", "four", "fife"], script: s, cursor: 7, inFlow: true, guess: true }), -1);
  assert.equal(voiceJump({ recent: ["here", "comes", "another", "whole", "gnu"], script: s, cursor: 7, inFlow: false, guess: true }), -1);
});

test("a guess that matches as heard moves exactly as a settled phrase does", () => {
  const s = script("we open on the studio and say hello to everyone");
  for (const recent of [["the", "studio"], ["we", "open", "on"], ["say", "hello", "to"]]) {
    const settled = voiceJump({ recent, script: s, cursor: 1, inFlow: true, guess: false });
    assert.notEqual(settled, -1);
    assert.equal(voiceJump({ recent, script: s, cursor: 1, inFlow: true, guess: true }), settled);
  }
});

test("words the reader has already reached are not taken for a later copy of them", () => {
  const s = script("we need to talk about money we need to talk about time we need to talk about people");
  const recent = ["we", "need", "to", "talk", "about", "mud"];
  for (const cursor of [4, 5]) {
    assert.equal(voiceJump({ recent, script: s, cursor, inFlow: true, guess: true }), -1);
  }
  assert.equal(voiceJump({ recent, script: s, cursor: 2, inFlow: true, guess: true }), -1, "with two copies near, it waits");
  const once = script("we need to talk about money", filler(0, 20), "we need to talk about time");
  assert.equal(voiceJump({ recent, script: once, cursor: 2, inFlow: true, guess: true }), 4, "a far copy does not count");
});
