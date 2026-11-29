import { reportFailure, restrictLibraryLogs } from "../../../../collab-server/logging.ts";
import { startRelay } from "../../../../collab-server/relay.ts";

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
process.on("message", message => {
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
    async beforeSync({ context, type, payload }) {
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
