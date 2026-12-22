import test from "node:test";
import assert from "node:assert/strict";
import { continuesSharedTypingWord } from "../../../../src/application/editing/undo/shared-undo.ts";

test("a word begun after a space starts a new undo step; the space, and letters inside a word, stay in the step", () => {
  const cases = [[false, "o", true], [false, " ", true], [true, " ", true], [true, "t", false], [true, "", true], [true, " t", false]] as const;
  for (const [endsInSpace, typed, continues] of cases) assert.equal(continuesSharedTypingWord(endsInSpace, typed), continues, JSON.stringify([endsInSpace, typed]));
});
