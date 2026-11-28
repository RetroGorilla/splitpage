import { isTransactionOrigin } from "@hocuspocus/server";
import type { Connection, Document } from "@hocuspocus/server";
import type { ReceivedPacket } from "./history-format.ts";
import type { historyStorage } from "./history-storage.ts";
import { PRESENCE_FIELD, presenceName } from "../shared/collaboration-presence.ts";

function originLabel(document: Document, connection: Connection): string {
  for (const client of document.getClients(connection)) {
    if (typeof client !== "number") continue;
    const profile: unknown = document.awareness.getStates().get(client)?.[PRESENCE_FIELD];
    const name = profile && typeof profile === "object" && "name" in profile ? presenceName(profile.name) : "";
    if (name) return name;
  }
  return "";
}

export function historyCapture(
  history: Pick<ReturnType<typeof historyStorage>, "append">,
  onCheckpointDue: (script: string, through: number, state: Uint8Array) => void
) {
  const queues = new WeakMap<Document, ReceivedPacket[]>();
  const returning = new WeakSet<Connection>();

  return {
    attach(document: Document): void {
      const queue: ReceivedPacket[] = [];
      queues.set(document, queue);
      document.on("update", (update: Uint8Array, origin: unknown) => {
        const at = Math.max(Date.now(), queue.at(-1)?.at ?? 0);
        const connection = isTransactionOrigin(origin) && origin.source === "connection" ? origin.connection : undefined;
        if (!connection) {
          queue.push({ update, at, actor: "", label: "", kind: "relay" });
          return;
        }
        const actor = (connection.context as { invitationId?: unknown } | undefined)?.invitationId;
        queue.push({
          update, at, actor: typeof actor === "string" ? actor : "", label: originLabel(document, connection),
          kind: returning.has(connection) ? "reconnect" : "edit"
        });
      });
    },
    returning(connection: Connection, active: boolean): void {
      if (active) returning.add(connection);
      else returning.delete(connection);
    },
    store(script: string, document: Document, state: Uint8Array): void {
      const queue = queues.get(document) ?? [];
      const taken = queue.length;
      // why: the Database extension encoded `state` in this same turn, so this prefix is exactly what `state` contains
      const result = history.append(script, state, queue.slice(0, taken), Date.now());
      queue.splice(0, taken);
      if (result.checkpoint) onCheckpointDue(script, result.seq, state);
    }
  };
}
