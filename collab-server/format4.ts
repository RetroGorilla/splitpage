import * as Y from "yjs";
import { joinGeneration } from "../shared/collaboration-schema.ts";
import { RELAY_MAX_PAYLOAD_BYTES } from "../shared/collaboration-transfer.ts";
import { historyStorage } from "./history-storage.ts";
import { claimWriter, openWriter, storedDatabaseVersion, STORAGE_VERSION } from "./storage.ts";
import { updateJournal } from "./update-journal.ts";

export function upgradeRelayScript(directory: string, script: string, convert: (source: Uint8Array) => Uint8Array) {
  using lock = claimWriter(directory);
  if (!lock.isTransaction || storedDatabaseVersion(directory) !== STORAGE_VERSION) throw new Error("Expected a current relay database");
  using db = openWriter(directory);
  const journal = updateJournal(db), history = historyStorage(db, journal);
  if (!db.prepare("SELECT 1 FROM scripts WHERE name=? AND status='active'").get(script)) throw new Error("Inactive script");
  const head = journal.replay(script, history.load(script), (...args) => history.store(script, ...args));
  if (!head || journal.quarantined(script)) throw new Error("Missing or quarantined script");
  const source = new Y.Doc({ gc: false }), next = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(source, head);
    const meta = source.getMap("meta"), format = meta.get("format");
    if (format === 4) {
      const generation = joinGeneration(meta.get("generation"));
      if (!generation) throw new Error("Missing generation");
      return { kind: "current", generation } as const;
    }
    if (format !== 1 && format !== 2 && format !== 3 || !Y.snapshotContainsUpdate(Y.snapshot(source), head)) {
      throw new Error("Invalid source");
    }
    const state = convert(Uint8Array.from(head));
    if (state.length > RELAY_MAX_PAYLOAD_BYTES) throw new Error("Converted script exceeds relay limit");
    Y.applyUpdate(next, state);
    const converted = next.getMap("meta"), generation = joinGeneration(converted.get("generation"));
    const baseline = converted.get("sourceBaseline");
    if (converted.get("format") !== 4 || !generation || !joinGeneration(converted.get("conversionId")) ||
        converted.get("sourceFormat") !== format || converted.get("docId") !== meta.get("docId") ||
        !(baseline instanceof Uint8Array) || Buffer.compare(head, baseline) || !Y.snapshotContainsUpdate(Y.snapshot(next), state)) {
      throw new Error("Invalid converted script");
    }
    history.store(script, next, state, undefined, false, 0);
    return { kind: "upgraded", generation } as const;
  } finally {
    source.destroy();
    next.destroy();
  }
}
