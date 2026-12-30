import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import type { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { isTagPlaceName, isTagRepeatName, registryKey } from "../../../../src/core/document/tags.ts";
import { withoutSpentPlaces } from "../../../../src/core/production/places.ts";
import { namedTagId, tagNameOf, tagStack } from "../../../../src/core/text/runs.ts";
import { cells } from "../native/helpers.ts";
import { seed, written } from "../native/restore-harness.ts";
import { openLive } from "./fixtures.ts";

after(() => { dom.window.close(); });

type Session = ReturnType<typeof openFormat4LiveSession>;

const OLD = "Zoom in";
const VISUAL = { beat: "B", cell: "visual" } as const;
const label = (cat: string, name: string, words: string) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${words}</span>`;

function source(status: string, visualText: string): Uint8Array {
  return upgradeNativeToFormat4(seed({
    rows: [{ id: "A", audioText: "one", visualText: `see ${label("vfx", OLD, "zoom in fast")} now` }, { id: "B", audioText: "two", visualText }],
    people: [{ id: "p1", name: "Ann" }],
    productionTags: [{ id: "t_zoom", cat: "vfx", name: OLD, status, owner: "p1", notes: "keep", path: "fx/zoom.mov" }, { id: "t_lamp", cat: "gear", name: "Lamp" }]
  }));
}

const COMMANDS: readonly [name: string, html: string, run: (session: Session) => { readonly kind: string }][] = [
  ["tagging selected words", "cut to black", session => {
    const receipt = session.captureTagRanges([{ row: "B", cell: "visual", from: 7, to: 12 }], () => true);
    assert.ok(receipt);
    return session.commands.tagRanges(receipt, "vfx", OLD, { by: "Ann", at: "2026-12-18T10:00:00.000Z" });
  }],
  ["labelling words", "cut to black", session => {
    const found = session.commands.anchorText(VISUAL, 7, 12);
    assert.ok(found.kind === "anchored");
    return session.commands.labelVisual(found.range, { cat: "vfx", name: OLD, words: "black" });
  }],
  ["completing a typed tag", "cut to ~Zoo", session => session.commands.completeTypedTag("B", "visual", 7, 11, { cat: "vfx", name: OLD, words: "~Zoo" })],
  ["changing another tag", "cut to " + label("gear", "Lamp", "Lamp"), session =>
    session.commands.changeTag(VISUAL, { id: namedTagId("gear", "Lamp"), cat: "vfx", name: OLD, words: "Lamp", start: 7, end: 11, depth: 0 })]
];

function effects(session: Session, beat: string): string[] {
  const html = String(session.document().rows.find(row => row.id === beat)?.visualText);
  return [...new Set(cells(html).flatMap(run => tagStack(run.marks)))].flatMap(id => {
    const tag = tagNameOf(id);
    return tag?.cat === "vfx" ? [tag.name] : [];
  });
}

const items = (session: Session) => session.document().productionTags.filter(tag => tag?.cat === "vfx");

function pair(state: Uint8Array, run: (writer: Session, peer: Session, deliver: () => void) => void): void {
  const writer = openLive(state, 4), peer = openLive(state, 9);
  try {
    run(writer, peer, () => {
      Y.applyUpdate(peer.ydoc, writer.encodeState(), "peer");
      Y.applyUpdate(writer.ydoc, peer.encodeState(), "peer");
      assert.deepEqual(peer.document(), writer.document(), "copies agree");
    });
  } finally { writer.close(); peer.close(); }
}

for (const [name, html, run] of COMMANDS) {
  test(`${name} with an effect under way gives the new words their own Needed item, which leaves the lists and returns with them`, () => {
    pair(source("have", html), (writer, peer, deliver) => {
      const before = writer.document();
      assert.equal(run(writer).kind, "written");
      deliver();
      const [made, ...rest] = effects(peer, "B");
      assert.ok(made && isTagPlaceName(made) && !rest.length, "one effect of its own");
      const own = items(peer).find(tag => tag?.name === made);
      assert.deepEqual([own?.status, own?.owner, own?.notes, own?.path], ["needed", "p1", "keep", "fx/zoom.mov"]);
      assert.deepEqual(effects(peer, "A"), [OLD]);
      assert.equal(items(peer).find(tag => tag?.name === OLD)?.status, "have");
      const after = peer.document();
      written(writer.commands.undo());
      deliver();
      assert.deepEqual(peer.document().productionTags.filter(tag => tag?.name !== made), before.productionTags);
      assert.deepEqual(items(peer).find(tag => tag?.name === made), own, "a co-writer may be writing on the item, so it stays");
      const listed = items(peer).flatMap(tag => tag ? [{ ...tag, key: registryKey(tag.cat, tag.name), mentions: tag.name === OLD ? [{}] : [] }] : []);
      assert.deepEqual(withoutSpentPlaces(listed).map(tag => tag.name), [OLD], "the lists read as before");
      assert.deepEqual(effects(peer, "B"), []);
      written(writer.commands.redo());
      deliver();
      assert.deepEqual(peer.document().productionTags, after.productionTags);
      assert.deepEqual(effects(peer, "B"), [made]);
    });
  });

  test(`${name} with an effect nobody has started gives the new words their own item too`, () => {
    pair(source("needed", html), (writer, peer, deliver) => {
      assert.equal(run(writer).kind, "written");
      deliver();
      const [made, ...rest] = effects(peer, "B");
      assert.ok(made && isTagRepeatName(made) && !rest.length, "one effect of its own");
      assert.deepEqual(items(peer).map(tag => [tag?.name, tag?.status, tag?.notes, tag?.path]).sort(), [[OLD, "needed", "keep", "fx/zoom.mov"], [made, "needed", "keep", "fx/zoom.mov"]].sort());
    });
  });
}
