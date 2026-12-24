import { reportFailure, restrictLibraryLogs } from "../../../../collab-server/logging.ts";
import { startRelay } from "../../../../collab-server/relay.ts";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { createDecoder, readVarString, readVarUint } from "lib0/decoding";

const SYNC_UPDATE = 2;
const SYNC_STATUS = 8;

interface DecoderRefusalRule {
  readonly stage: "beforeHandleMessage" | "beforeSync";
  readonly invitationId: string;
  readonly syncType?: number;
  readonly skipEmptyPayload?: boolean;
  readonly detail: string;
}

let release: (() => void) | undefined;
let hold: Promise<void> | undefined;
let holdDocumentLoad = false;
let failNextLoad = false;
let failRestoreApply = false;
let holdDeleteReply = false;
let plainLoad = false;
let streamedPicture: { sha: string; bytes: Buffer } | undefined;
let releaseLoad: (() => void) | undefined;
let heldSyncType: number | undefined;
let heldTraffic: Promise<void> | undefined;
let releaseTraffic: (() => void) | undefined;
let decoderRefusal: DecoderRefusalRule | undefined;
let crashPoint: string | undefined;
let holdAfterCommit = false;
let releaseCommit: (() => void) | undefined;
let writer: DatabaseSync | undefined;
let failedPicturePath: string | null = null;
const remove = fs.rmSync;
fs.rmSync = (path, options) => {
  if (path === failedPicturePath) throw new Error("Picture unlink refused by test fixture.");
  return remove(path, options);
};
syncBuiltinESMExports();
const originalExec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  if (sql === "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL") captureWriter(this);
  if (crashPoint === "trim" && sql === "COMMIT") {
    process.send?.("crash:trim");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
  }
  return originalExec.call(this, sql);
};
function captureWriter(db: DatabaseSync): void {
  writer = db;
}
process.on("message", message => {
  if (typeof message === "object" && message !== null && "failPictureUnlink" in message &&
      (typeof message.failPictureUnlink === "string" || message.failPictureUnlink === null)) {
    failedPicturePath = message.failPictureUnlink;
    process.send?.(failedPicturePath === null ? "picture-unlink-restored" : "picture-unlink-armed");
  }
  if (message === "hold-clock") {
    // why: a second past now empties every rate window, and a slow machine cannot slide the next one
    const held = performance.now() + 1000;
    performance.now = () => held;
    process.send?.("clock-held");
  }
  if (message === "fill-disk" && writer) {
    const pageCount = Number(writer.prepare("PRAGMA page_count").get()?.page_count);
    writer.exec(`PRAGMA max_page_count = ${pageCount}`);
    process.send?.("disk-full");
  }
  if (message === "free-disk") {
    writer?.exec("PRAGMA max_page_count = 4294967294");
    process.send?.("disk-available");
  }
  if (typeof message === "string" && message.startsWith("crash:")) {
    crashPoint = message.slice("crash:".length);
    process.send?.("crash-armed");
  }
  if (message === "hold-after-commit") {
    holdAfterCommit = true;
    process.send?.("commit-armed");
  }
  if (message === "release-commit") {
    releaseCommit?.();
    releaseCommit = undefined;
  }
  if (message === "hold") {
    hold = new Promise<void>(resolve => { release = resolve; });
    process.send?.("armed");
  }
  if (message === "release") {
    release?.();
    hold = undefined;
  }
  if (message === "stop") process.emit("SIGTERM");
  if (message === "hold-delete-reply") {
    holdDeleteReply = true;
    process.send?.("delete-reply-armed");
  }
  if (message === "hold-load" || message === "hold-invitation-load") {
    plainLoad = message === "hold-invitation-load";
    holdDocumentLoad = true;
    process.send?.("load-armed");
  }
  if (message === "release-invitation-load") releaseLoad?.();
  if (typeof message === "object" && message !== null && "streamPicture" in message) {
    const { sha, base64 } = (message as { streamPicture: { sha: string; base64: string } }).streamPicture;
    streamedPicture = { sha, bytes: Buffer.from(base64, "base64") };
    process.send?.("picture-stream-ready");
  }
  if (message === "fail-next-load") {
    failNextLoad = true;
    process.send?.("fail-load-armed");
  }
  if (message === "fail-restore-apply") {
    failRestoreApply = true;
    process.send?.("restore-apply-armed");
  }
  if (typeof message === "object" && message !== null && "holdSyncType" in message && typeof message.holdSyncType === "number") {
    heldSyncType = message.holdSyncType;
    heldTraffic = new Promise<void>(resolve => { releaseTraffic = resolve; });
    process.send?.("traffic-armed");
  }
  if (typeof message === "object" && message !== null && "refuseDecode" in message) {
    const candidate = (message as { refuseDecode?: unknown }).refuseDecode;
    if (
      typeof candidate === "object" && candidate !== null &&
      "stage" in candidate && (candidate.stage === "beforeHandleMessage" || candidate.stage === "beforeSync") &&
      "invitationId" in candidate && typeof candidate.invitationId === "string" &&
      "detail" in candidate && typeof candidate.detail === "string"
    ) {
      const syncType = "syncType" in candidate && typeof candidate.syncType === "number" ? candidate.syncType : undefined;
      const skipEmptyPayload = "skipEmptyPayload" in candidate && candidate.skipEmptyPayload === true;
      decoderRefusal = {
        stage: candidate.stage,
        invitationId: candidate.invitationId,
        detail: candidate.detail,
        ...(syncType === undefined ? {} : { syncType }),
        ...(skipEmptyPayload ? { skipEmptyPayload: true } : {})
      };
      process.send?.("decoder-refusal-armed");
    }
  }
  if (message === "release-traffic") {
    releaseTraffic?.();
    heldTraffic = undefined;
    setImmediate(() => process.send?.("traffic-released"));
  }
});

restrictLibraryLogs();
try {
  const relay = await startRelay(process.env, "127.0.0.1", [{
    priority: 101,
    async onRequest({ request, response }) {
      if (holdDeleteReply && request.method === "DELETE" && /^\/api\/scripts\/[^/]+$/.test(request.url ?? "")) {
        holdDeleteReply = false;
        response.end = () => {
          process.send?.({ kind: "held-delete-reply", status: response.statusCode });
          return response;
        };
      }
      const picture = streamedPicture;
      if (picture && request.method === "GET" && request.url?.endsWith("/pictures/" + picture.sha)) {
        streamedPicture = undefined;
        response.writeHead(200, { "Content-Type": "image/gif", "Content-Length": picture.bytes.length });
        response.flushHeaders();
        let offset = 0;
        const timer = setInterval(() => {
          const chunk = picture.bytes.subarray(offset, offset + 15);
          offset += chunk.length;
          if (offset === picture.bytes.length) {
            clearInterval(timer);
            response.end(chunk);
          } else response.write(chunk);
        }, 6_000);
        response.once("close", () => clearInterval(timer));
        process.send?.("picture-stream-started");
        throw null;
      }
    },
    async onAuthenticate() {
      if (process.env.SPLITPAGE_TEST_REPORT_AUTH) process.send?.("authentication-attempted");
      if (releaseLoad && !plainLoad) setImmediate(releaseLoad);
    },
    async beforeHandleMessage({ context }) {
      const invitationId = (context as { invitationId?: string } | undefined)?.invitationId;
      if (decoderRefusal?.stage !== "beforeHandleMessage" || invitationId !== decoderRefusal.invitationId) return;
      const rule = decoderRefusal;
      decoderRefusal = undefined;
      process.send?.("decoder-refused:beforeHandleMessage");
      throw new RangeError(`Unexpected end of array (${rule.detail})`);
    },
    async onLoadDocument({ document }) {
      if (process.env.SPLITPAGE_TEST_FAIL_HISTORY_NOTIFICATION) {
        const broadcast = document.broadcastStateless.bind(document);
        document.broadcastStateless = (payload, filter) => {
          if (payload === "history-version:stored") {
            process.send?.("history-notification-thrown");
            throw new Error("injected history notification failure");
          }
          broadcast(payload, filter);
        };
      }
      document.on("beforeTransaction", ({ origin }) => {
        if (failRestoreApply && origin?.source === "local" && origin.skipStoreHooks) {
          throw new Error("injected restore apply failure");
        }
      });
      if (failNextLoad) {
        failNextLoad = false;
        process.send?.("load-failed");
        throw new Error("injected load failure");
      }
      if (!holdDocumentLoad) return;
      holdDocumentLoad = false;
      if (!plainLoad) document.getMap("fixture").set("data", new Uint8Array(15_000_000));
      await new Promise<void>(resolve => {
        releaseLoad = resolve;
        process.send?.("loading");
      });
      releaseLoad = undefined;
    },
    async beforeSync({ type }) {
      if (type === SYNC_UPDATE && releaseCommit) process.send?.("queued-behind-commit");
      if (type === SYNC_UPDATE && crashPoint === "before-commit") {
        process.send?.("crash:before-commit");
        await new Promise<void>(() => {});
      }
      if (type !== heldSyncType || !heldTraffic) return;
      process.send?.("edit-queued");
      await heldTraffic;
    },
    async beforeHandleAwareness({ states }) {
      if (!heldTraffic || !Array.from(states.values()).some((state: Record<string, unknown>) => state.reviewPresence === "queued")) return;
      process.send?.("presence-queued");
      await heldTraffic;
    },
    async onStoreDocument({ documentName }) {
      process.send?.("store-started");
      process.send?.(`store-started:${documentName}`);
      await hold;
    },
    async afterStoreDocument({ documentName }) {
      process.send?.("stored");
      process.send?.(`stored:${documentName}`);
    },
    async afterUnloadDocument({ documentName }) {
      process.send?.(`unloaded:${documentName}`);
    }
  }]);
  // why: push after startRelay so this test hook runs after relay.ts acquires its per-document write lock
  relay.hocuspocus.configuration.extensions.push({
    async beforeSync({ connection, context, type, payload }) {
      if (type === SYNC_UPDATE && holdAfterCommit) {
        holdAfterCommit = false;
        await new Promise<void>(resolve => {
          releaseCommit = resolve;
          process.send?.("commit-held");
        });
      }
      if (type === SYNC_UPDATE && crashPoint === "after-commit") {
        process.send?.("crash:after-commit");
        await new Promise<void>(() => {});
      }
      if (type === SYNC_UPDATE && crashPoint === "before-ack") {
        const send = connection.send.bind(connection);
        connection.send = message => {
          const reply = createDecoder(message);
          readVarString(reply);
          if (readVarUint(reply) !== SYNC_STATUS) return send(message);
          connection.send = send;
          if (connection.document.getText("crash").toString() === "recover me") process.send?.("crash:before-ack");
        };
      }
      const invitationId = (context as { invitationId?: string } | undefined)?.invitationId;
      if (decoderRefusal?.stage !== "beforeSync" || invitationId !== decoderRefusal.invitationId) return;
      if (decoderRefusal.syncType !== undefined && type !== decoderRefusal.syncType) return;
      if (decoderRefusal.skipEmptyPayload && payload.length === 2 && payload[0] === 0 && payload[1] === 0) return;
      const rule = decoderRefusal;
      decoderRefusal = undefined;
      process.send?.(`decoder-refused:beforeSync:${type}`);
      throw new RangeError(`Unexpected end of array (${rule.detail})`);
    }
  });
  process.on("message", message => {
    if (message === "force-store") {
      void (async () => {
        const direct = await relay.hocuspocus.openDirectConnection("test-script");
        const gc = direct.document?.gc;
        await direct.disconnect();
        process.send?.(`forced-store:${gc}`);
      })();
    }
    if (message === "close-sockets") {
      for (const document of relay.hocuspocus.documents.values()) {
        for (const connection of document.getConnections()) connection.webSocket.close(1012, "Test restart");
      }
      process.send?.("sockets-closed");
    }
    if (typeof message === "string" && message.startsWith("revoke:")) {
      relay.revokeInvitation(message.slice("revoke:".length));
      process.send?.("revoked");
    }
    if (typeof message === "string" && message.startsWith("provision:")) {
      const name = message.slice("provision:".length);
      relay.registerScript(name, "active");
      process.send?.({ name, ...relay.issueInvitation(name, "test invitation", "owner") });
    }
    if (typeof message === "string" && message.startsWith("delete:")) {
      relay.deleteScript(message.slice("delete:".length));
      process.send?.("deleted");
    }
  });
  process.on("SIGTERM", () => process.send?.("stopping"));
  process.send?.(relay.address.port);
} catch (error) {
  reportFailure(error, "Relay startup failed.");
  process.disconnect();
}
