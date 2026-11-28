import { once } from "node:events";
import { writeSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { Database } from "@hocuspocus/extension-database";
import { Server } from "@hocuspocus/server";
import type { Connection, Document, Extension } from "@hocuspocus/server";
import { messageYjsSyncStep2, messageYjsUpdate } from "y-protocols/sync";
import { applyUpdate, Doc, encodeStateAsUpdate, snapshot, snapshotContainsUpdate } from "yjs";
import { scriptAccess } from "./access.ts";
import type { InvitationRole } from "./access.ts";
import { appShell, deploymentRequest } from "./app-shell.ts";
import { RelayError, relayConfig } from "./config.ts";
import {
  createRelayLimits,
  HTTP_HEADERS_TIMEOUT_MS,
  HTTP_KEEP_ALIVE_TIMEOUT_MS,
  HTTP_MAX_HEADERS_COUNT,
  HTTP_REQUEST_TIMEOUT_MS,
  MAX_PENDING_DOCUMENTS,
  MAX_UNAUTHENTICATED_QUEUE_BYTES,
  MAX_UNAUTHENTICATED_QUEUE_MESSAGES,
  MAX_WS_BUFFERED_CHUNKS,
  MAX_WS_FRAGMENTS,
  RETRY_AFTER_SECONDS
} from "./limits.ts";
import { historyCapture } from "./history-capture.ts";
import { historyMaintenance } from "./history-maintenance.ts";
import { historyStorage } from "./history-storage.ts";
import { ownerRequests } from "./owner-http.ts";
import { pictureApi } from "./pictures.ts";
import { statusRequests } from "./status.ts";
import type { StorageFailureRecord } from "./status.ts";
import { claimWriter, DB_NAME, openWriter } from "./storage.ts";
import { readCutInWorker, versionRequests } from "./version-http.ts";
import { versionStorage } from "./version-storage.ts";

const DOCUMENT_BYTES = 15_000_000;
const VERSION_READ_LIMIT = 4;
const STORE_RETRY_MIN_MS = 1000;
const MAX_PAYLOAD = 16_000_000;
const STOP_SIGNALS = ["SIGINT", "SIGQUIT", "SIGTERM"] as const;

function failShutdown(message: string): never {
  writeSync(2, message + "\n");
  process.exit(1);
}

function exceedsMergeLimit(document: Document, update: Uint8Array): boolean {
  const candidate = new Doc({ gc: document.gc, gcFilter: document.gcFilter });
  try {
    applyUpdate(candidate, encodeStateAsUpdate(document));
    applyUpdate(candidate, update);
    return encodeStateAsUpdate(candidate).byteLength > DOCUMENT_BYTES;
  } finally {
    candidate.destroy();
  }
}

export async function startRelay(env: NodeJS.ProcessEnv, address = "0.0.0.0", extensions: Extension[] = []) {
  const {
    directory, deployment, port, origins, debounce, maxDebounce, managementSecret,
    maxConnections, maxConnectionsPerInvitation, maxConnectionsPerGuestInvitation, maxMessagesPerSecond, maxUploadsInFlight,
    history: historyOptions
  } = relayConfig(env);
  const limits = createRelayLimits({
    maxConnections,
    maxConnectionsPerInvitation,
    maxConnectionsPerGuestInvitation,
    maxMessagesPerSecond
  });
  const lock = claimWriter(directory);
  let db: ReturnType<typeof openWriter> | undefined;
  let pictures: ReturnType<typeof pictureApi>;
  let access: ReturnType<typeof scriptAccess>;
  let versions: ReturnType<typeof versionStorage>;
  let archive: ReturnType<typeof historyStorage>;
  let history: ReturnType<typeof historyMaintenance>;
  try {
    db = openWriter(directory);
    access = scriptAccess(db, limits.hasConnectedInvitation);
    pictures = pictureApi(db, directory, access, origins, maxUploadsInFlight);
    versions = versionStorage(db);
    archive = historyStorage(db, historyOptions);
    history = historyMaintenance(archive, versions, directory);
  } catch (error) {
    db?.close();
    lock.close();
    throw error;
  }
  let shutdown: NodeJS.Timeout | undefined;
  let stopping = false;
  let lastStorageFailure: StorageFailureRecord | null = null;
  const unsaved = new Set<Document>();
  const retryMs = Math.max(maxDebounce, STORE_RETRY_MIN_MS);
  let retryTimer: NodeJS.Timeout | undefined;
  let lostOnStop = false;
  function stopHistory(): void {
    stopping = true;
    history.stop();
  }
  function beginShutdown(): void {
    stopHistory();
    if (!flushUnsaved()) failShutdown("Relay shutdown failed. The last edits were not stored.");
    shutdown ??= setTimeout(() => failShutdown("Relay shutdown timed out. Some edits may not have been stored."), 15_000);
  }
  function closeStorage(): void {
    clearTimeout(retryTimer);
    clearTimeout(shutdown);
    for (const signal of STOP_SIGNALS) process.removeListener(signal, beginShutdown);
    history.close();
    db?.close();
    lock.close();
  }
  const load = db.prepare("SELECT state FROM documents WHERE name = ?");
  const size = db.prepare("SELECT length(state) AS bytes FROM documents WHERE name = ?");
  type Admission = { invitationId: string; quotaId: string; role: InvitationRole; reservationId?: string };
  const capture = historyCapture(archive, history.checkpoint);
  function storeFailed(): void {
    lastStorageFailure = { at: new Date().toISOString(), reason: "document-store-failed" };
  }
  function storeUnsaved(document: Document): void {
    try {
      capture.store(document.name, document, encodeStateAsUpdate(document));
    } catch {
      storeFailed();
      return;
    }
    unsaved.delete(document);
    void relay.hocuspocus.unloadDocument(document);
  }
  function scheduleRetry(): void {
    if (stopping || retryTimer || unsaved.size === 0) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      for (const document of [...unsaved]) storeUnsaved(document);
      scheduleRetry();
    }, retryMs);
  }
  function flushUnsaved(): boolean {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    for (const document of [...unsaved]) storeUnsaved(document);
    return unsaved.size === 0;
  }
  const storage = new Database({
    async fetch({ documentName }) {
      try {
        return (load.get(documentName)?.state as Uint8Array | undefined) ?? null;
      } catch (error) {
        lastStorageFailure = { at: new Date().toISOString(), reason: "document-load-failed" };
        throw error;
      }
    },
    async store({ document, documentName, state }) {
      try {
        capture.store(documentName, document, state);
      } catch (error) {
        storeFailed();
        if (shutdown) failShutdown("Relay shutdown failed. The last edits were not stored.");
        unsaved.add(document);
        if (stopping) {
          lostOnStop = true;
          setTimeout(() => { void relay.hocuspocus.unloadDocument(document); }, 0);
        } else scheduleRetry();
        throw error;
      }
      unsaved.delete(document);
    }
  });
  function requireAccess(context: Admission): void {
    const reason = access.refusal(context.invitationId);
    if (reason) throw { code: 4403, reason };
  }

  function closeRemovedAccess(): void {
    for (const document of relay.hocuspocus.documents.values()) {
      for (const connection of document.getConnections()) {
        const context = connection.context as Admission;
        const reason = access.refusal(context.invitationId);
        if (reason) connection.close({ code: 4403, reason });
      }
    }
  }

  function resetGuests(name: string) {
    const issued = access.resetGuests(name);
    if (issued) closeRemovedAccess();
    return issued;
  }

  function revokeInvitation(id: string): boolean {
    if (!access.revoke(id)) return false;
    closeRemovedAccess();
    return true;
  }

  function deleteScript(name: string): boolean {
    if (!access.deleteScript(name)) return false;
    history.reclaimSoon();
    closeRemovedAccess();
    return true;
  }

  function abandonCreation(id: string) {
    const result = access.abandon(id);
    if (result === "deleted") history.reclaimSoon();
    return result;
  }

  const manage = ownerRequests(managementSecret, DOCUMENT_BYTES, {
    findCreation: access.findCreation,
    create: access.create,
    abandonCreation,
    listScripts: access.listScripts,
    issue: access.issue,
    list: access.list,
    authorizeOwner: access.authorizeOwner,
    authenticate: access.authenticate,
    activeLink: access.activeLink,
    hasPassword: access.hasPassword,
    readPassword: access.readPassword,
    exchange: access.exchange,
    async changePassword(name, token, password) {
      const changed = await access.changePassword(name, token, password);
      if (changed) closeRemovedAccess();
      return changed;
    },
    resetGuests,
    revokeInvitation,
    deleteScript
  }, deployment, origins);
  const status = statusRequests(managementSecret, db, directory, {
    totalConnections: () => limits.totalSockets(),
    authenticatedConnections: () => relay.hocuspocus.getConnectionsCount(),
    openDocuments: () => relay.hocuspocus.getDocumentsCount(),
    uploadsInFlight: () => pictures.inFlight(),
    lastStorageFailure: () => lastStorageFailure,
    lastVersionFailure: history.lastFailure
  });
  const databasePath = join(directory, DB_NAME);
  const versionRequest = versionRequests(versions, archive, access, origins, {
    documentBytes: DOCUMENT_BYTES, readLimit: VERSION_READ_LIMIT, stopping: () => stopping,
    readCut: (script, target, signal) => readCutInWorker({ path: databasePath, script, target, payloadLimit: 2 * DOCUMENT_BYTES }, signal)
  });

  const limitsExtension: Extension<Admission> = {
    priority: 200,
    async onConnect({ socketId, requestHeaders }) {
      limits.bindSocket(socketId, requestHeaders.get("sec-websocket-key"));
      if (!limits.allowMessage(socketId)) throw { reason: "rate-limited" };
    }
  };

  const writes = new WeakMap<Document, { connection: Connection; done: Promise<void>; release: () => void }>();
  const relay = new Server<Admission>({
    address, port, debounce, maxDebounce, quiet: true,
    maxUnauthenticatedQueueSize: MAX_UNAUTHENTICATED_QUEUE_BYTES,
    maxUnauthenticatedQueueMessages: MAX_UNAUTHENTICATED_QUEUE_MESSAGES,
    maxPendingDocuments: MAX_PENDING_DOCUMENTS,
    websocketOptions: {
      maxPayload: MAX_PAYLOAD,
      maxFragments: MAX_WS_FRAGMENTS,
      maxBufferedChunks: MAX_WS_BUFFERED_CHUNKS,
      perMessageDeflate: false,
      verifyClient(
        { origin, req }: { origin: string | undefined; req: IncomingMessage },
        done: (verified: boolean, code?: number, message?: string, headers?: Record<string, string>) => void
      ) {
        if (!origins.has(origin ?? "")) {
          done(false, 401);
          return;
        }
        const keyHeader = req.headers["sec-websocket-key"];
        const websocketKey = typeof keyHeader === "string" ? keyHeader : undefined;
        if (!limits.tryAdmitSocket(req.socket, websocketKey)) {
          done(false, 503, "too-many-connections", { "Retry-After": RETRY_AFTER_SECONDS });
          return;
        }
        done(true);
      }
    },
    extensions: [limitsExtension, ...extensions, ...(env.SPLITPAGE_APP_DIR ? [appShell(env.SPLITPAGE_APP_DIR, deployment)] : []), storage],
    async onRequest({ request, response }) {
      // why: the stock server treats a falsy rejection as an HTTP response handled by the hook
      if (deploymentRequest(request, response, deployment, origins) || status(request, response) || await manage(request, response) ||
          await pictures.handle(request, response) || await versionRequest(request, response)) throw null;
    },
    async onAuthenticate({ token, instance, documentName, connectionConfig, requestParameters }) {
      if (requestParameters.getAll("wire").join(",") !== "1" || requestParameters.getAll("schema").join(",") !== "1") {
        throw { reason: "unsupported-version" };
      }
      const { id: invitationId, parentLinkId, role } = access.authenticate(documentName, token);
      const quotaId = parentLinkId ?? invitationId;
      if (!limits.hasInvitationCapacity(quotaId, role)) throw { reason: "too-many-connections" };
      const loading = instance.loadingDocuments.get(documentName);
      const live = instance.documents.get(documentName) ?? (loading ? await loading : undefined);
      if (loading) access.authenticate(documentName, token);
      const bytes = live ? encodeStateAsUpdate(live).byteLength : Number(size.get(documentName)?.bytes ?? 0);
      connectionConfig.readOnly = bytes >= DOCUMENT_BYTES;
      return { invitationId, quotaId, role };
    },
    async connected({ context, connection }) {
      const reason = access.refusal(context.invitationId);
      if (reason) {
        connection.close({ code: 4403, reason });
        return;
      }
      const reservationId = limits.tryAdmitInvitation(context.quotaId, context.role, context.invitationId);
      if (!reservationId) {
        connection.close({ code: 4429, reason: "too-many-connections" });
        return;
      }
      context.reservationId = reservationId;
      connection.onClose(() => {
        limits.releaseInvitation(reservationId);
      });
    },
    async onDisconnect({ context }) {
      if (context?.reservationId) limits.releaseInvitation(context.reservationId);
    },
    async afterLoadDocument({ document }) {
      capture.attach(document);
    },
    async beforeUnloadDocument({ document }) {
      if (!stopping && unsaved.has(document)) throw { reason: "unsaved-changes" };
    },
    async beforeHandleMessage({ context, socketId }) {
      requireAccess(context);
      if (!limits.allowMessage(socketId)) {
        throw { code: 4429, reason: "rate-limited" };
      }
    },
    async beforeHandleAwareness({ context }) {
      if (context) requireAccess(context);
    },
    async beforeSync({ connection, context, document, type, payload }) {
      const returning = type === messageYjsSyncStep2 && !(payload.length === 2 && payload[0] === 0 && payload[1] === 0);
      if (!returning && (type !== messageYjsUpdate || connection.readOnly)) return;
      // why: the stock receiver awaits this hook before applying, so a second writer could otherwise race the check
      let active = writes.get(document);
      while (active) {
        await active.done;
        active = writes.get(document);
      }
      requireAccess(context);
      let release!: () => void;
      const done = new Promise<void>(resolve => { release = resolve; });
      writes.set(document, { connection, done, release });
      capture.returning(connection, returning);
      if (!returning || snapshotContainsUpdate(snapshot(document), payload)) return;
      if (connection.readOnly || exceedsMergeLimit(document, payload)) {
        connection.readOnly = true;
        connection.sendStateless("merge-too-large");
      }
    },
    async afterHandleMessage({ document, connection }) {
      capture.returning(connection, false);
      const active = writes.get(document);
      if (active?.connection !== connection) return;
      writes.delete(document);
      active.release();
    },
    async onDestroy() {
      stopHistory();
      await pictures.close();
      closeStorage();
    }
  });
  relay.httpServer.headersTimeout = HTTP_HEADERS_TIMEOUT_MS;
  relay.httpServer.keepAliveTimeout = HTTP_KEEP_ALIVE_TIMEOUT_MS;
  relay.httpServer.requestTimeout = HTTP_REQUEST_TIMEOUT_MS;
  relay.httpServer.maxHeadersCount = HTTP_MAX_HEADERS_COUNT;
  const listening = new AbortController();
  try {
    for (const signal of STOP_SIGNALS) process.prependListener(signal, beginShutdown);
    await Promise.race([
      relay.listen(),
      once(relay.httpServer, "error", { signal: listening.signal }).then(() => { throw new Error(); })
    ]);
    const destroy = relay.destroy.bind(relay);
    return Object.assign(relay, {
      async destroy() {
        stopHistory();
        if (!flushUnsaved()) lostOnStop = true;
        for (const document of unsaved) void relay.hocuspocus.unloadDocument(document);
        await destroy();
        if (lostOnStop) throw new RelayError("Relay stopped without storing the last edits.");
      },
      registerScript: access.register,
      issueInvitation: access.issue,
      resetGuests,
      abandonCreation,
      revokeInvitation,
      deleteScript
    });
  } catch {
    closeStorage();
    throw new RelayError("Relay could not listen on the configured port.");
  } finally {
    listening.abort();
  }
}
