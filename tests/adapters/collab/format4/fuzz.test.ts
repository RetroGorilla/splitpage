import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import * as f from "../../../../src/adapters/collab/format4/index.ts";
import { beats, seed, pair, sync } from "./fixtures.ts";
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function plain(s: f.Format4Session) {
  return beats(s).map(({ id, audioText, visualText }) => ({ id, audioText, visualText }));
}
function sweep(bytes: Uint8Array, randomSeed: number, turn: boolean) {
  const rand = rng(randomSeed);
  const peers = pair(bytes);
  const typed = new Set<string>(),
    removed = new Set<string>(),
    undone = new Set<string>();
  const typing = new WeakMap<object, string[]>();
  for (const s of peers)
    s.undoManager.on("stack-item-popped", ({ stackItem, type }) => {
      const chars = typing.get(stackItem);
      if (!chars) return;
      const next = (type === "undo" ? s.undoManager.redoStack : s.undoManager.undoStack).at(-1);
      if (next) typing.set(next, chars);
      for (const c of chars)
        if (type === "undo") undone.add(c);
        else undone.delete(c);
    });
  function merge() {
    const all = sync(...peers)
      .map((r) => r.audioText)
      .join("");
    for (const c of [..."abcdefghi", ...typed]) {
      if (!removed.has(c) && !undone.has(c)) assert(all.includes(c), "lost " + c);
      if (turn) assert.equal(all.indexOf(c), all.lastIndexOf(c), "duplicate " + c);
    }
  }
  for (let step = 0; step < 26; step++) {
    const s = rand() < 0.5 ? peers[0] : peers[1];
    const expected = plain(s),
      op = Math.floor(rand() * 8);
    const i = Math.floor(rand() * expected.length),
      r = expected[i];
    assert(r);
    const id = "n" + step + "-",
      text = r.audioText,
      at = Math.floor(rand() * (text.length + 1));
    switch (op) {
      case 0: {
        assert(f.splitBeat(s, r.id, at, id));
        r.audioText = text.slice(0, at);
        expected.splice(i + 1, 0, { id, audioText: text.slice(at), visualText: "" });
        break;
      }
      case 1: {
        const prev = expected[i - 1];
        if (!prev) continue;
        assert(f.joinBeats(s, prev.id, r.id, " "));
        prev.audioText += " " + text;
        prev.visualText = [prev.visualText, r.visualText].filter(Boolean).join("\n");
        expected.splice(i, 1);
        break;
      }
      case 2: {
        if (!text) continue;
        const to = 1 + Math.floor(rand() * text.length),
          from = Math.floor(rand() * to);
        let n = 0;
        assert(f.assignVisual(s, r.id, from, to, id, () => id + ++n));
        if (!from && to === text.length) r.visualText = id;
        else {
          const chosen = { id: id + "1", audioText: text.slice(from, to), visualText: id };
          if (from) {
            r.audioText = text.slice(0, from);
            expected.splice(i + 1, 0, chosen);
            if (to < text.length)
              expected.splice(i + 2, 0, { id: id + "2", audioText: text.slice(to), visualText: "" });
          } else {
            r.audioText = text.slice(to);
            expected.splice(i, 0, chosen);
          }
        }
        break;
      }
      case 3: {
        expected.splice(i, 1);
        const dest = Math.floor(rand() * (expected.length + 1));
        assert.equal(f.moveBlocks(s, [r.id], expected[dest]?.id ?? null), dest !== i);
        expected.splice(dest, 0, r);
        break;
      }
      case 4: {
        const c = String.fromCharCode(0x4e00 + step);
        assert(f.insertText(s, r.id, at, c));
        typed.add(c);
        const item = s.undoManager.undoStack.at(-1);
        assert(item);
        typing.set(item, [...(typing.get(item) ?? []), c]);
        r.audioText = text.slice(0, at) + c + text.slice(at);
        break;
      }
      case 5: {
        const c = text[at];
        if (!c || !typed.has(c)) continue;
        assert(f.deleteText(s, r.id, at, 1));
        removed.add(c);
        r.audioText = text.slice(0, at) + text.slice(at + 1);
        break;
      }
      case 6:
        s.undo();
        break;
      case 7:
        s.redo();
        break;
    }
    if (op < 6) assert.deepEqual(plain(s), expected, "step " + step + " op " + op);
    if (turn || rand() < 0.35) merge();
  }
  merge();
  for (const s of peers) s.doc.destroy();
}
for (const turn of [true, false])
  test(turn ? "turn-taking histories" : "concurrent histories", () => {
    for (const prejoin of [false, true]) {
      const s = f.createFormat4Session(seed(["abc", "def", "ghi", ""]), 1502);
      if (prejoin) assert(f.joinBeats(s, "A", "B", " / "));
      const bytes = Y.encodeStateAsUpdate(s.doc);
      s.doc.destroy();
      for (let n = 2201; n <= 2240; n++) {
        try {
          sweep(bytes, n, turn);
        } catch (error) {
          throw new Error("seed " + n + " prejoin " + prejoin, { cause: error });
        }
      }
    }
  });
