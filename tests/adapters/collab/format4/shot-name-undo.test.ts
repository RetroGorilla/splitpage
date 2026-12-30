import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import type { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { seed, written } from "../native/restore-harness.ts";
import { openLive } from "./fixtures.ts";

after(() => { dom.window.close(); });

type Session = ReturnType<typeof openFormat4LiveSession>;

const KEY = '<span class="broll-key" data-broll-id="bs1" contenteditable="false">B-roll:</span> ';
const DETAILS = { status: "shot", notes: "Keep it low", owner: "p1", location: "Dock", audioRef: "One", reshoot: true };

function race(run: (left: Session, right: Session, settle: () => void) => void): void {
  const state = upgradeNativeToFormat4(seed({
    rows: [{ id: "A", audioText: "one", visualText: KEY + "harbour" }], people: [{ id: "p1", name: "Ann" }],
    productionTags: [{ id: "t_rope", cat: "prop", name: "Rope" }],
    brollShots: [{ id: "bs1", name: "harbour", origin: "script", ...DETAILS, props: [{ id: "t_rope", name: "Rope" }] }]
  }));
  for (const [one, two] of [[2000, 3000], [3000, 2000]] as const) {
    const left = openLive(state, one), right = openLive(state, two);
    try {
      run(left, right, () => {
        const a = left.encodeState(), b = right.encodeState();
        Y.applyUpdate(left.ydoc, b, "peer");
        Y.applyUpdate(right.ydoc, a, "peer");
        assert.deepEqual(right.document(), left.document(), "copies agree");
        const late = openLive(left.encodeState(), 77);
        try { assert.deepEqual(late.document(), left.document(), "a later join agrees"); } finally { late.close(); }
      });
    } finally { left.close(); right.close(); }
  }
}

const rename = (session: Session, previous: string, name: string) =>
  written(session.commands.changeRegistry({ kind: "renameScriptShot", id: "bs1", rowId: "A", previous, name }));

function keepsDetails(session: Session): string {
  const { brollShots, rows } = session.document(), shot = brollShots[0];
  const line = String(rows[0]?.visualText).replace(/<[^>]*>/g, "").replace("B-roll:", "").trim();
  assert.ok(shot?.name && line && brollShots.length === 1);
  const { id, status, notes, owner, location, audioRef, reshoot, props } = shot;
  assert.deepEqual({ id, status, notes, owner, location, audioRef, reshoot, props }, { id: "bs1", ...DETAILS, props: [{ id: "t_rope", name: "Rope" }] });
  return line;
}

for (const first of ["left", "right"] as const) {
  test(`a shot renamed by two people at once keeps its details when ${first} presses Undo first, then the other`, () => {
    race((left, right, settle) => {
      rename(left, "harbour", "pier");
      rename(right, "harbour", "lighthouse");
      settle();
      keepsDetails(left);
      const [one, two] = first === "left" ? [left, right] : [right, left];
      written(one.commands.undo());
      settle();
      keepsDetails(left);
      written(two.commands.undo());
      settle();
      rename(left, keepsDetails(left), "quay");
      written(right.commands.changeRegistry({ kind: "set", collection: "shots", ids: ["bs1"], fields: { location: "Pier" } }));
      settle();
      assert.deepEqual(left.document().brollShots.map(shot => [shot.name, shot.notes, shot.location]), [["quay", DETAILS.notes, "Pier"]]);
    });
  });
}
