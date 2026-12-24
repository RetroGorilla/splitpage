import type { DatabaseSync } from "node:sqlite";
import * as Y from "yjs";

const PICTURE_HASH = /[0-9a-f]{64}/g;
const GALLERY = "gallery/";
const RECORD_ROOTS = ["narration", "visuals", "headings", "comments", "people", "tags", "shots", "packaging"] as const;

function isRemoved(record: unknown): boolean {
  return !(record instanceof Y.Map) || record.get("removed") === true;
}

function addPictures(value: unknown, found: Set<string>): void {
  if (typeof value === "string") {
    for (const [sha] of value.matchAll(PICTURE_HASH)) found.add(sha);
  } else if (value instanceof Y.Text) {
    for (const { insert } of value.toDelta() as { insert: unknown }[]) {
      if (typeof insert !== "string") addPictures(insert, found);
    }
  } else if (value instanceof Y.Map) {
    if (!isRemoved(value)) for (const item of value.values()) addPictures(item, found);
  } else if (value instanceof Y.Array) {
    for (const item of value) addPictures(item, found);
  } else if (value && typeof value === "object" && !(value instanceof Uint8Array) && !(value instanceof Y.AbstractType)) {
    for (const item of Object.values(value) as unknown[]) addPictures(item, found);
  }
}

// why: a hash counts wherever it stands, so a new place for pictures is counted without a list to keep up to date
function usedPictures(doc: Y.Doc): ReadonlySet<string> | null {
  if (doc.getMap("meta").get("format") !== 4) return null;
  const found = new Set<string>();
  for (const name of RECORD_ROOTS) {
    for (const value of doc.getMap(name).values()) addPictures(value, found);
  }
  const comments = doc.getMap("comments");
  for (const reply of doc.getMap("replies").values()) {
    if (reply instanceof Y.Map && !isRemoved(comments.get(String(reply.get("commentId"))))) addPictures(reply, found);
  }
  const fields = doc.getMap("fields");
  for (const [key, value] of fields) {
    // why: removing a gallery picture deletes only its owner, which keeps the rest for Undo
    if (key.startsWith(GALLERY) && !fields.has(key.slice(0, key.lastIndexOf("/")) + "/owner")) continue;
    addPictures(value, found);
  }
  return found;
}

export function storedUsedPictures(state: Uint8Array): ReadonlySet<string> | null {
  const doc = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(doc, state);
    return usedPictures(doc);
  } finally { doc.destroy(); }
}

export function scriptPictures(db: DatabaseSync, openDocument: (script: string) => Y.Doc | undefined) {
  const generation = db.prepare("SELECT version_generation FROM documents WHERE name = ?");
  const load = db.prepare("SELECT state FROM documents WHERE name = ?");
  const watched = new WeakSet<Y.Doc>();
  const current = new WeakMap<Y.Doc, ReadonlySet<string> | null>();
  let stored: { script: string; generation: number; used: ReadonlySet<string> | null } | undefined;

  function inOpenDocument(doc: Y.Doc): ReadonlySet<string> | null {
    const known = current.get(doc);
    if (known !== undefined) return known;
    if (!watched.has(doc)) {
      watched.add(doc);
      doc.on("update", () => { current.delete(doc); });
    }
    const used = usedPictures(doc);
    current.set(doc, used);
    return used;
  }

  function inStoredDocument(script: string): ReadonlySet<string> | null {
    const saved = generation.get(script);
    if (!saved) return null;
    const at = Number(saved.version_generation);
    if (stored?.script === script && stored.generation === at) return stored.used;
    const used = storedUsedPictures(load.get(script)?.state as Uint8Array);
    stored = { script, generation: at, used };
    return used;
  }

  return (script: string): ReadonlySet<string> | null => {
    const open = openDocument(script);
    return open ? inOpenDocument(open) : inStoredDocument(script);
  };
}
