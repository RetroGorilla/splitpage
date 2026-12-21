import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import * as f from "../../../../src/adapters/collab/format4/index.ts";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { namedTagId } from "../../../../src/core/text/runs.ts";
import { seed as narration, pair, sync } from "./fixtures.ts";
import { seed, written } from "../native/restore-harness.ts";

after(() => { dom.window.close(); });

const options = { actor: "Ann", sanitize: (v: unknown) => String(v), noticeJournal: true as const };
const APPLICATION = String.fromCharCode(0x1f);
const FOOT_A = "t:t:sound:footstep" + APPLICATION + "a.1", FOOT_B = "t:t:sound:footstep" + APPLICATION + "b.3";
const ECHO_B = "t:t:vfx:echo" + APPLICATION + "b.2";

const tag = (cat: string, name: string, words: string) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${words}</span>`;
const ECHO_TO_SOUND = { id: namedTagId("vfx", "echo"), cat: "sound", name: "echo", words: "Step", start: 10, end: 14, depth: 1 } as const;

function tagKeys(s: f.Format4Session, id: string): string[][] {
  return f.runs(s, id).map(item => Object.keys(item.attributes ?? {}).filter(key => key.startsWith("t:")).sort());
}

function footstepAcrossTheSeam(apart: boolean, glue: string) {
  const [s] = pair(narration(["hear Step ", "Step now"], apart));
  assert(f.formatRange(s, "A", 5, 5, { [FOOT_A]: true }));
  assert(f.formatRange(s, "B", 0, 4, { [FOOT_B]: true, [ECHO_B]: true }));
  const before = [f.runs(s, "A"), f.runs(s, "B")];
  assert(f.joinBeats(s, "A", "B", glue));
  return { s, before };
}

for (const apart of [false, true]) {
  test(`joining beats ${apart ? "in separate strands" : "in one strand"} keeps a tag that runs across the seam as one application, and Undo restores both`, () => {
    const { s, before } = footstepAcrossTheSeam(apart, "");
    assert.deepEqual(tagKeys(s, "A"), [[], [FOOT_A], [FOOT_A, ECHO_B], []]);
    assert.equal(s.undo().kind, "written");
    assert.deepEqual([f.runs(s, "A"), f.runs(s, "B")], before);
    assert.equal(s.redo().kind, "written");
    assert.deepEqual(tagKeys(s, "A"), [[], [FOOT_A], [FOOT_A, ECHO_B], []]);
  });

  test(`joining beats ${apart ? "in separate strands" : "in one strand"} with a separator keeps each side's application`, () => {
    const { s } = footstepAcrossTheSeam(apart, " ");
    assert.deepEqual(tagKeys(s, "A"), [[], [FOOT_A], [], [FOOT_B, ECHO_B], []]);
  });
}

test("a join that continues a tag and a co-writer's untag of the lower half leave every copy the same", () => {
  const [s, peer] = pair(narration(["hear Step ", "Step now"]));
  for (const copy of [s, peer]) {
    assert(f.formatRange(copy, "A", 5, 5, { [FOOT_A]: true }));
    assert(f.formatRange(copy, "B", 0, 4, { [FOOT_B]: true, [ECHO_B]: true }));
  }
  sync(s, peer);
  assert(f.joinBeats(s, "A", "B", ""));
  assert(f.formatRange(peer, "B", 0, 4, { [FOOT_B]: null }));
  assert.deepEqual(sync(s, peer).map(row => row.audioText), ["hear Step Step now"]);
});

test("joining keeps the applications of different tags that meet at the seam", () => {
  const [s] = pair(narration(["hear Step ", "Step now"]));
  const other = "t:t:sound:door" + APPLICATION + "b.3";
  assert(f.formatRange(s, "A", 5, 5, { [FOOT_A]: true }));
  assert(f.formatRange(s, "B", 0, 4, { [other]: true }));
  assert(f.joinBeats(s, "A", "B", ""));
  assert.deepEqual(tagKeys(s, "A"), [[], [FOOT_A], [other], []]);
});

function footstepRows() {
  return upgradeNativeToFormat4(seed({
    rows: [
      { id: "R1", audioText: "hear " + tag("sound", "footstep", "Step "), visualText: "A" },
      { id: "R2", audioText: tag("sound", "footstep", tag("vfx", "echo", "Step")) + " now", visualText: "B" }
    ],
    productionTags: [{ id: "t1", cat: "sound", name: "footstep" }, { id: "t2", cat: "vfx", name: "echo" }]
  }));
}

function unjoinedChange(): string {
  const s = openFormat4LiveSession({ kind: "state", state: upgradeNativeToFormat4(seed({
    rows: [{ id: "R1", audioText: "hear " + tag("sound", "footstep", "Step " + tag("vfx", "echo", "Step")) + " now", visualText: "A" }],
    productionTags: [{ id: "t1", cat: "sound", name: "footstep" }, { id: "t2", cat: "vfx", name: "echo" }]
  })) }, options);
  try {
    written(s.commands.changeTag({ beat: "R1", cell: "narration" }, ECHO_TO_SOUND));
    return String(s.document().rows[0]?.audioText);
  } finally { s.close(); }
}

for (const client of [1, 4, 30, 99999, 0x7ffffff0]) {
  test(`a tag inside a tag that runs across a joined seam changes for writer ${client} with the unjoined nesting, and Undo takes back the change and the join`, () => {
    const s = openFormat4LiveSession({ kind: "state", state: footstepRows() }, options);
    s.ydoc.clientID = client;
    try {
      const rows = s.document().rows.map(row => [row.id, String(row.audioText)]);
      written(s.commands.joinRow("R2", "R1", ""));
      const joined = String(s.document().rows[0]?.audioText);
      written(s.commands.changeTag({ beat: "R1", cell: "narration" }, ECHO_TO_SOUND));
      assert.equal(String(s.document().rows[0]?.audioText), unjoinedChange());
      written(s.commands.undo());
      assert.equal(String(s.document().rows[0]?.audioText), joined);
      written(s.commands.undo());
      assert.deepEqual(s.document().rows.map(row => [row.id, String(row.audioText)]), rows);
    } finally { s.close(); }
  });
}

test("a script joined across a tag and reopened still changes the tag inside it", () => {
  const s = openFormat4LiveSession({ kind: "state", state: footstepRows() }, options);
  let saved: Uint8Array;
  try {
    written(s.commands.joinRow("R2", "R1", ""));
    saved = Y.encodeStateAsUpdate(s.ydoc);
  } finally { s.close(); }
  const reopened = openFormat4LiveSession({ kind: "state", state: saved }, options);
  reopened.ydoc.clientID = 1;
  try {
    written(reopened.commands.changeTag({ beat: "R1", cell: "narration" }, ECHO_TO_SOUND));
    assert.equal(String(reopened.document().rows[0]?.audioText), unjoinedChange());
  } finally { reopened.close(); }
});
