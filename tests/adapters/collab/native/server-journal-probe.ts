import { COLLABORATION_SCHEMA } from "../../../../shared/collaboration-schema.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { TestContext } from "node:test";
import { readAuthMessage, writeAuthentication } from "@hocuspocus/common";
import { MessageType } from "@hocuspocus/provider";
import { createDecoder, readVarString, readVarUint, readVarUint8Array } from "lib0/decoding";
import { createEncoder, toUint8Array, writeVarString, writeVarUint, writeVarUint8Array } from "lib0/encoding";
import { WebSocket } from "ws";
import { messageYjsSyncStep1, messageYjsSyncStep2, messageYjsUpdate } from "y-protocols/sync";
import * as Y from "yjs";
import { COLLABORATION_ROLES_QUERY } from "../../../../shared/collaboration-roles.ts";
import { DURABILITY_BARRIER, DURABLE_ACK } from "../../../../shared/collaboration-durability.ts";
import { RelaySignals } from "./relay-harness.ts";
import { NAME, ORIGIN } from "./server-harness.ts";

export async function journalProbe(t: TestContext, port: number, token: string, script = NAME) {
  const doc = new Y.Doc({ gc: false });
  const signals = new RelaySignals(t.signal);
  const socket = new WebSocket(`ws://127.0.0.1:${port}?wire=1&schema=${COLLABORATION_SCHEMA}&${COLLABORATION_ROLES_QUERY}=1`, { origin: ORIGIN });
  t.after(() => { socket.terminate(); doc.destroy(); });
  const statuses: boolean[] = [];
  const stateless: string[] = [];
  let authenticated = false;
  let loaded = 0;
  let closed: number | string | undefined;
  socket.on("close", code => { closed = code; signals.notify(); });
  socket.on("message", (message: Buffer) => {
    const frame = createDecoder(message);
    assert.equal(readVarString(frame), script);
    switch (readVarUint(frame)) {
      case MessageType.Auth:
        readAuthMessage(frame, () => {}, () => {}, () => { authenticated = true; });
        break;
      case MessageType.Sync: {
        const type = readVarUint(frame);
        if (type === messageYjsUpdate || type === messageYjsSyncStep2) Y.applyUpdate(doc, readVarUint8Array(frame));
        if (type === messageYjsSyncStep2) loaded++;
        break;
      }
      case MessageType.SyncStatus:
        statuses.push(readVarUint(frame) === 1);
        break;
      case MessageType.Stateless:
        stateless.push(readVarString(frame));
        break;
      case MessageType.CLOSE:
        closed = readVarString(frame);
        break;
    }
    signals.notify();
  });
  function send(type: MessageType, write: (frame: ReturnType<typeof createEncoder>) => void) {
    const frame = createEncoder();
    writeVarString(frame, script);
    writeVarUint(frame, type);
    write(frame);
    socket.send(toUint8Array(frame));
  }
  function sync(type: number, update: Uint8Array) {
    send(MessageType.Sync, frame => { writeVarUint(frame, type); writeVarUint8Array(frame, update); });
  }
  async function load() {
    const previous = loaded;
    sync(messageYjsSyncStep1, Y.encodeStateVector(doc));
    await signals.until(() => loaded > previous || undefined);
  }
  await once(socket, "open", { signal: t.signal });
  send(MessageType.Auth, frame => writeAuthentication(frame, token));
  await signals.until(() => authenticated || undefined);
  await load();
  return {
    doc, statuses, stateless, load,
    close: () => socket.terminate(),
    closed: () => signals.until(() => closed),
    until: signals.until.bind(signals),
    update: (bytes: Uint8Array, type: number = messageYjsUpdate) => sync(type, bytes),
    barrier(requestId: string, update?: Uint8Array) {
      const payload = JSON.stringify({ kind: DURABILITY_BARRIER, requestId, ...(update && { update: Buffer.from(update).toString("base64") }) });
      send(MessageType.Stateless, frame => writeVarString(frame, payload));
    },
    confirmed: (requestId: string) => stateless.includes(JSON.stringify({ kind: DURABLE_ACK, requestId }))
  };
}
