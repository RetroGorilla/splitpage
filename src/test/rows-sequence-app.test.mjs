import { testOnBothEditors } from "./_m4-solo.mjs";
import { assertEveryEdit, open, sequence } from "./_rows-sequence.mjs";

testOnBothEditors("the table matches a fresh one through 330 random edits, undos and redos", async t => {
  const done = new Set();
  for (const seed of [0x2571, 0x1f3b, 0x7a05]) {
    open();
    await sequence(t, seed, null, done);
  }
  assertEveryEdit(done, false);
});
