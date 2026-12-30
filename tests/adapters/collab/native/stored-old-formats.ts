import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import * as Y from "yjs";
import "../../../../src/test/_dom.mjs";
import { openNativeScript } from "../../../../src/adapters/collab/native/script.ts";

export const storedFixture = (name: string): unknown => JSON.parse(brotliDecompressSync(readFileSync(
  new URL("../../../../src/test/fixtures/" + name + ".json.br", import.meta.url))).toString("utf8"));
export const storedBytes = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "base64"));

const copies = storedFixture("old-format-copies") as Record<string, string>;

export function storedCopy(name: string): Uint8Array {
  const state = copies[name];
  assert.ok(state, name);
  return storedBytes(state);
}

export function storedStates() {
  return (storedFixture("old-format-states") as { name: string; state: string; reads: unknown }[])
    .map(item => ({ ...item, state: storedBytes(item.state) }));
}

export function readOldScript(state: Uint8Array): unknown {
  const doc = new Y.Doc({ gc: false }), script = openNativeScript(doc);
  try {
    Y.applyUpdate(doc, state);
    const { reader } = script, document = reader.document(), pictures = reader.pictureReferences();
    return JSON.parse(JSON.stringify({
      document,
      outline: reader.outline(),
      rows: reader.rows(),
      unplaced: reader.unplaced(),
      problems: reader.problems(),
      tagGroups: document.productionTags.map(tag => tag?.id && reader.tagGroup(tag.id)),
      shotAlternatives: [...reader.shotAlternatives() ?? []],
      claims: [...reader.brollClaims()],
      pictures: { required: [...pictures.required].sort(), tracked: [...pictures.tracked].sort() },
      beats: document.rows.map(row => row.id && {
        members: reader.rowMembers(row.id), narration: reader.projectedSeams(row.id, false), visual: reader.projectedSeams(row.id, true),
        notice: reader.noticeBeat(row.id)
      })
    })) as unknown;
  } finally { doc.destroy(); }
}
