import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { TAG_RENAME_REFUSALS } from "../../../../src/core/production/tag-rename.ts";
import { seed, written } from "../native/restore-harness.ts";

after(() => { dom.window.close(); });

const options = { actor: "Ann", sanitize: (v: unknown) => String(v), noticeJournal: true as const };
const LONE_SURROGATE = String.fromCharCode(0xd800);

function ropeScript() {
  return openFormat4LiveSession({ kind: "state", state: upgradeNativeToFormat4(seed({
    rows: [{ id: "R1", audioText: `Hold <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Rope">Rope</span> tight`, visualText: "A" }],
    productionTags: [{ id: "t_rope", cat: "prop", name: "Rope" }]
  })) }, options);
}

function hideInsideTheMention(session: ReturnType<typeof ropeScript>): void {
  for (const text of session.ydoc.getMap<Y.Text>("narration").values()) {
    let at = 0;
    for (const item of text.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
      if (typeof item.insert === "string" && item.insert === "Rope") {
        text.insert(at + 2, LONE_SURROGATE, item.attributes ?? {});
        return;
      }
      at += typeof item.insert === "string" ? item.insert.length : 1;
    }
  }
  assert.fail("the Rope mention was not found");
}

function rename(session: ReturnType<typeof ropeScript>, name: string) {
  const id = session.document().productionTags.find(tag => tag?.name === "Rope")?.id;
  assert.ok(id);
  return session.commands.changeRegistry({ kind: "set", collection: "tags", ids: [id], fields: { name } });
}

test("a rename that a mention holding hidden characters blocks is refused with its own reason, and writes nothing", () => {
  const session = ropeScript();
  try {
    hideInsideTheMention(session);
    const before = Y.encodeStateAsUpdate(session.ydoc);
    assert.deepEqual(rename(session, "Cord"), { kind: "refused", reason: TAG_RENAME_REFUSALS.hidden });
    assert.deepEqual(Y.encodeStateAsUpdate(session.ydoc), before);
  } finally { session.close(); }
});

test("the same rename with no hidden characters is written", () => {
  const session = ropeScript();
  try {
    written(rename(session, "Cord"));
    assert.match(String(session.document().rows[0]?.audioText), /data-tag-name="Cord"[^>]*>Cord</);
  } finally { session.close(); }
});
