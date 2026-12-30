import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { createFormat4Session } from "../../../../src/adapters/collab/format4/session.ts";
import type { NativeSessionSource } from "../../../../src/adapters/collab/native/editing-session.ts";
import type { DocumentShape } from "../../../../src/core/document/validated.ts";
import { COLLABORATION_SCHEMA } from "../../../../shared/collaboration-schema.ts";
import { cells } from "./helpers.ts";

const HIGHEST_CLIENT_ID = 0xffffffff;
const generation = randomUUID();

export const RELAY_QUERY = `wire=1&schema=${COLLABORATION_SCHEMA}&gallery=4&generation=${generation}`;

// why: a Format 4 client cannot connect without the script's generation. Sharing the one update that sets it lets a
// test open a copy that holds nothing else, so everything it later shows came from the relay.
const start = (() => {
  const { doc, roots } = createFormat4Session(null, HIGHEST_CLIENT_ID);
  try {
    roots.meta.set("generation", generation);
    return Y.encodeStateAsUpdate(doc);
  } finally { doc.destroy(); }
})();

export const EMPTY_COPY = { kind: "state", state: start } satisfies NativeSessionSource;

export function sharedSeed(document: DocumentShape): Uint8Array {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, start);
    Y.applyUpdate(doc, documentToFormat4(document, cells));
    return Y.encodeStateAsUpdate(doc);
  } finally { doc.destroy(); }
}
