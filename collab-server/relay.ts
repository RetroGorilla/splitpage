import { once } from "node:events";
import { writeSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { Database } from "@hocuspocus/extension-database";
import { IncomingMessage as RelayMessage, Server } from "@hocuspocus/server";
import type { Connection, Document, Extension, LocalTransactionOrigin, WebSocketLike } from "@hocuspocus/server";
import { messageYjsSyncStep1, messageYjsSyncStep2, messageYjsUpdate } from "y-protocols/sync";
import * as Y from "yjs";
import { scriptAccess } from "./access.ts";
import { COLLABORATION_SCHEMA, joinGeneration } from "../shared/collaboration-schema.ts";
import { COLLABORATION_ROLES_QUERY } from "../shared/collaboration-roles.ts";
import type { InvitationRole } from "./access.ts";
import { appShell, deploymentRequest } from "./app-shell.ts";
import { accountRequests } from "./account-http.ts";
import { relayAccounts } from "./accounts.ts";
import { backupRelay } from "./backup.ts";
import { RelayError, relayConfig } from "./config.ts";
import { relayDiagnostics } from "./diagnostics.ts";
import { historyStorage, storeAndNotifyHistory } from "./history-storage.ts";
import type { RestoreActor } from "./history-storage.ts";
import { historyRequests } from "./history-http.ts";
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
import { ownerRequests } from "./owner-http.ts";
import { pictureApi } from "./pictures.ts";
import { purgeDeletedScripts } from "./purge.ts";
import { RequestError } from "./request-body.ts";
import { statusRequests } from "./status.ts";
import type { StorageFailureRecord } from "./status.ts";
import { claimWriter, openWriter, STORAGE_VERSION, storedDatabaseVersion } from "./storage.ts";
import { ownershipTransfers } from "./transfer.ts";
import { containsUpdate, encodeJournalHead, hasPendingUpdates, pendingHeadUpdate, updateJournal } from "./update-journal.ts";
import { versionRequests } from "./version-http.ts";
import { versionStorage } from "./version-storage.ts";
import { PRESENCE_FIELD, presenceName } from "../shared/collaboration-presence.ts";
import { DURABILITY_BARRIER, DURABLE_ACK, DURABLE_ACKS, STORAGE_UNAVAILABLE } from "../shared/collaboration-durability.ts";
import { HISTORY_RESTORE_DOWNLOAD, HISTORY_RESTORE_QUERY, HISTORY_VERSION_STORED, historyRestoreSignal } from "../shared/collaboration-restore.ts";
import { RELAY_MAX_PAYLOAD_BYTES } from "../shared/collaboration-transfer.ts";

const VERSION_READ_LIMIT = 4;
const PURGE_INTERVAL_MS = 86_400_000;
const OVERSIZED_FRAME = "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH";
const STOP_SIGNALS = ["SIGINT", "SIGQUIT", "SIGTERM"] as const;

function failShutdown(message: string): never {
  writeSync(2, message + "\n");
  process.exit(1);
}

function* editorNames(document: Document, connection: Connection) {
  const { displayName } = connection.context as { displayName?: string };
  if (displayName) { yield displayName; return; }
  for (const client of document.getClients(connection)) {
    if (typeof client !== "number") continue;
    const profile: unknown = document.awareness.getStates().get(client)?.[PRESENCE_FIELD];
    const name = profile && typeof profile === "object" && "name" in profile ? presenceName(profile.name) : "";
    if (name) yield name;
  }
}

function barrierRequest(payload: string): { requestId: string; update?: string } | undefined {
  if (payload[0] !== "{") return;
  try {
    const value: unknown = JSON.parse(payload);
    if (!value || typeof value !== "object" || !("kind" in value) || value.kind !== DURABILITY_BARRIER ||
        !("requestId" in value) || typeof value.requestId !== "string" || !value.requestId || value.requestId.length > 128) return;
    if (!("update" in value)) return { requestId: value.requestId };
    if (typeof value.update === "string" && value.update.length > 0) return { requestId: value.requestId, update: value.update };
  } catch {
    return undefined;
  }
}

export async function startRelay(env: NodeJS.ProcessEnv, address = "0.0.0.0", extensions: Extension[] = []) {
  const {
    directory, deployment, port, origins, debounce, maxDebounce, managementSecret,
    maxConnections, maxConnectionsPerInvitation, maxConnectionsPerGuestInvitation, maxMessagesPerSecond, maxUploadsInFlight,
    purgeDeletedAfterDays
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
  let accounts: ReturnType<typeof relayAccounts>;
  let versions: ReturnType<typeof versionStorage>;
  let history: ReturnType<typeof historyStorage>;
  let journal: ReturnType<typeof updateJournal>;
  let purge: ReturnType<typeof purgeDeletedScripts>;
  let transfers: ReturnType<typeof ownershipTransfers>;
  try {
    const previousVersion = storedDatabaseVersion(directory);
    if (previousVersion !== undefined && previousVersion < STORAGE_VERSION) await backupRelay(env);
    db = openWriter(directory, previousVersion);
    access = scriptAccess(db, limits.hasConnectedInvitation);
    transfers = ownershipTransfers(db, access);
    accounts = relayAccounts(db, access, transfers, name => relay.hocuspocus.documents.get(name));
    pictures = pictureApi(db, directory, access, origins, maxUploadsInFlight, name => relay.hocuspocus.documents.get(name));
    versions = versionStorage(db);
    journal = updateJournal(db);
    history = historyStorage(db, journal);
    versions.reclaim();
    purge = purgeDeletedScripts(db, directory);
  } catch (error) {
    db?.close();
    lock.close();
    throw error;
  }
  const scriptFormats = new Map<string, { format: unknown; generation: string | null }>();
  function savedFormat(script: string) {
    const cached = scriptFormats.get(script);
    if (cached) return cached;
    const state = history.load(script);
    if (!state) return { format: undefined, generation: null };
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, state);
      const meta = doc.getMap("meta");
      const format = meta.get("format");
      const saved = { format, generation: joinGeneration(meta.get(format === 4 ? "generation" : "joinGeneration")) };
      if (saved.format !== undefined) scriptFormats.set(script, saved);
      return saved;
    } finally { doc.destroy(); }
  }
  let shutdown: NodeJS.Timeout | undefined;
  let purgeTimer: NodeJS.Timeout | undefined;
  let stopping = false;
  let lastStorageFailure: StorageFailureRecord | null = null;
  const diagnostics = relayDiagnostics();
  function autoPurge(): void {
    if (stopping) return;
    try {
      purge({ olderThanDays: purgeDeletedAfterDays }, false);
    } catch {
      writeSync(2, "Relay could not purge expired deleted scripts. The next scheduled run will retry.\n");
    }
  }
  function beginShutdown(): void {
    stopping = true;
    shutdown ??= setTimeout(() => failShutdown("Relay shutdown timed out. Some edits may not have been stored."), 15_000);
  }
  function closeStorage(): void {
    clearTimeout(shutdown);
    clearInterval(purgeTimer);
    for (const signal of STOP_SIGNALS) process.removeListener(signal, beginShutdown);
    db?.close();
    lock.close();
  }
  type Admission = {
    invitationId: string; quotaId: string; role: InvitationRole; reservationId?: string;
    accountBound?: true;
    displayName?: string;
    snapshotOnly?: boolean;
    restoreSync?: "awaiting" | "reply" | "ready";
  };
  const editingNames = new WeakMap<Document, Set<string>>();
  const reconnecting = new WeakSet<Document>();
  const appliedThrough = new WeakMap<Document, number>();
  const coveredThrough = new WeakMap<Document, number>();
  const pendingHeads = new WeakMap<Document, Uint8Array>();
  const temporaryReadOnly = new WeakSet<Connection>();
  const refusedWrite = new WeakSet<Connection>();
  const storage = new Database({
    async fetch({ documentName }) {
      try {
        return diagnostics.timeLoad(() => journal.replay(documentName, history.load(documentName),
          (document, state, editors, returning, through, quarantine) =>
            history.store(documentName, document, state, editors, returning, through, quarantine)));
      } catch (error) {
        lastStorageFailure = { at: new Date().toISOString(), reason: "document-load-failed" };
        throw error;
      }
    },
    async store({ document, documentName, state }) {
      storeAndNotifyHistory(() => diagnostics.timeStore(() => history.store(documentName, document, state,
          editingNames.get(document), reconnecting.has(document), appliedThrough.get(document) ?? 0,
          undefined, pendingHeads.get(document))), error => {
        lastStorageFailure = { at: new Date().toISOString(), reason: "document-store-failed" };
        if (shutdown) failShutdown("Relay shutdown failed. The last edits were not stored.");
        throw error;
      }, () => document.broadcastStateless(HISTORY_VERSION_STORED));
      editingNames.delete(document);
      reconnecting.delete(document);
    }
  });
  function requireAccess(context: Admission, script: string, action = "connect"): void {
    const reason = access.refusal(context.invitationId, action, script);
    if (reason) throw { code: 4403, reason };
  }

  function closeRemovedAccess(): void {
    access.closeRemovedTransfers();
    for (const document of relay.hocuspocus.documents.values()) {
      for (const connection of document.getConnections()) {
        const context = connection.context as Admission;
        const reason = access.refusal(context.invitationId);
        if (reason) {
          connection.close({ code: 4403, reason });
          if (context.accountBound) connection.webSocket.close(4403, reason);
        }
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
    versions.reclaim();
    closeRemovedAccess();
    return true;
  }

  function abandonCreation(id: string, creatorAccount?: () => string) {
    const result = access.abandon(id, creatorAccount);
    if (result === "deleted") versions.reclaim();
    return result;
  }

  const accountRequest = accountRequests(managementSecret, origins, accounts, closeRemovedAccess);
  const manage = ownerRequests(managementSecret, RELAY_MAX_PAYLOAD_BYTES, {
    findCreation: access.findCreation,
    create: access.create,
    hostingDevice: accounts.hostingDevice,
    abandonCreation,
    listScripts: access.listScripts,
    issue: access.issue,
    list: access.list,
    authorizeOwner: access.authorizeOwner,
    authenticate: access.authenticate,
    activeLink: access.activeLink,
    linkToken: access.linkToken,
    registerLink: access.registerLink,
    joinPolicy: access.joinPolicy,
    joinStatus: access.joinStatus,
    submitJoin: access.submitJoin,
    sharingPeople: access.sharingPeople,
    changeSharing(name, token, change) {
      const changed = access.changeSharing(name, token, change);
      if (changed) closeRemovedAccess();
      return changed;
    },
    hasPassword: access.hasPassword,
    readPassword: access.readPassword,
    exchange: access.exchange,
    async changePassword(name, token, password) {
      const changed = await access.changePassword(name, token, password);
      if (changed) closeRemovedAccess();
      return changed;
    },
    permissions: access.permissions,
    setPermissions: access.setPermissions,
    transferOffer: transfers.outgoing,
    offerTransfer: transfers.create,
    cancelTransfer: transfers.cancel,
    resetGuests,
    revokeInvitation,
    deleteScript,
    purge(selection, dryRun) {
      if (stopping) throw new RequestError(503);
      return purge(selection, dryRun);
    }
  }, deployment, origins);
  const status = statusRequests(managementSecret, db, directory, {
    totalConnections: () => limits.totalSockets(),
    authenticatedConnections: () => relay.hocuspocus.getConnectionsCount(),
    openDocuments: () => relay.hocuspocus.getDocumentsCount(),
    uploadsInFlight: () => pictures.inFlight(),
    lastStorageFailure: () => lastStorageFailure,
    versionBytes: versions.total,
    diagnostics: diagnostics.snapshot,
    maxPayloadBytes: RELAY_MAX_PAYLOAD_BYTES
  });
  const versionRequest = versionRequests(versions, access, origins, {
    readLimit: VERSION_READ_LIMIT, stopping: () => stopping
  });
  const historyRequest = historyRequests(history, versions, access, origins, VERSION_READ_LIMIT, () => stopping, {
    maxPayload: RELAY_MAX_PAYLOAD_BYTES,
    commit: commitRestore
  });

  const limitsExtension: Extension<Admission> = {
    priority: 200,
    async onConnect({ socketId, requestHeaders }) {
      limits.bindSocket(socketId, requestHeaders.get("sec-websocket-key"));
      if (!limits.allowMessage(socketId)) throw { reason: "rate-limited" };
    }
  };

  const writes = new WeakMap<Document, {
    connection: Connection; done: Promise<void>; release: () => void; returning: boolean; seq: number;
  }>();
  async function commitRestore(
    script: string, target: number, expected: Y.Snapshot, update: Uint8Array, authorize: () => RestoreActor
  ) {
    authorize();
    const instance = relay.hocuspocus;
    let document = instance.documents.get(script);
    while (!document) {
      await instance.createDocument(script, new Request("http://127.0.0.1"), crypto.randomUUID(), {
        isAuthenticated: true, readOnly: false
      });
      document = instance.documents.get(script);
    }
    // why: DirectConnection.disconnect schedules a store even when the restore wrote nothing.
    document.addDirectConnection();
    try {
      for (let active = writes.get(document); active; active = writes.get(document)) await active.done;
      const actor = authorize();
      const before = Y.snapshot(document);
      if (!Y.equalSnapshots(before, expected)) return "stale";
      const cut = history.restoreTarget(script, target);
      if (!cut) throw new RequestError(404);
      if (!update.length) return "noop";
      const candidate = new Y.Doc({ gc: false });
      try {
        Y.applyUpdate(candidate, Y.encodeStateAsUpdate(document));
        let after: Y.Snapshot;
        try {
          const { decoder } = new RelayMessage(update);
          Y.readUpdate(decoder, candidate, null);
          if (decoder.pos !== update.length) throw new RequestError(400);
          after = Y.snapshot(candidate);
          if (!Y.snapshotContainsUpdate(after, update)) throw new RequestError(400);
        } catch { throw new RequestError(400); }
        if (Y.equalSnapshots(before, after)) return "noop";
        let beforeSequence: number;
        try {
          beforeSequence = history.commitRestore(script, before, after, encodeJournalHead(candidate, after, pendingHeads.get(document)), {
            targetSequence: target, targetName: cut.name, restoredBy: actor.name,
            ...(actor.accountId !== undefined && { restoredByAccount: actor.accountId })
          }, editingNames.get(document), reconnecting.has(document), appliedThrough.get(document) ?? 0);
        } catch (error) {
          lastStorageFailure = { at: new Date().toISOString(), reason: "document-store-failed" };
          throw error;
        }
        editingNames.delete(document);
        reconnecting.delete(document);
        try {
          // why: isolate the committed restore as the next broadcast update after its signal, even with batching.
          document.flush();
          document.broadcastStateless(historyRestoreSignal("apply", beforeSequence),
            connection => (connection.context as Admission).restoreSync === "ready");
          Y.applyUpdate(document, update, { source: "local", skipStoreHooks: true } satisfies LocalTransactionOrigin);
          document.flush();
        } catch {
          failShutdown("Relay stopped after a restore commit. The committed state will load on restart.");
        }
        return "restored";
      } finally {
        candidate.destroy();
      }
    } finally {
      document.removeDirectConnection();
      await instance.unloadDocument(document);
    }
  }

  const relay = new Server<Admission>({
    address, port, debounce, maxDebounce, quiet: true,
    yDocOptions: { gc: false, gcFilter: () => true },
    maxUnauthenticatedQueueSize: MAX_UNAUTHENTICATED_QUEUE_BYTES,
    maxUnauthenticatedQueueMessages: MAX_UNAUTHENTICATED_QUEUE_MESSAGES,
    maxPendingDocuments: MAX_PENDING_DOCUMENTS,
    websocketOptions: {
      maxPayload: RELAY_MAX_PAYLOAD_BYTES,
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
      if (deploymentRequest(request, response, deployment, origins) || status(request, response) ||
          await accountRequest(request, response) || await manage(request, response) ||
          await pictures.handle(request, response) || await historyRequest(request, response) ||
          await versionRequest(request, response)) throw null;
    },
    async onAuthenticate({ token, instance, documentName, requestParameters, connectionConfig }) {
      if (requestParameters.getAll("wire").join(",") !== "1" || requestParameters.getAll("schema").join(",") !== COLLABORATION_SCHEMA) {
        throw { reason: "unsupported-version" };
      }
      const check = () => {
        const invitation = access.authenticate(documentName, token, false);
        if (invitation.level === "viewer" && requestParameters.getAll(COLLABORATION_ROLES_QUERY).join(",") !== "1") {
          throw { reason: "unsupported-version" };
        }
        return invitation;
      };
      let invitation = check();
      const loading = instance.loadingDocuments.get(documentName);
      if (loading) {
        await loading;
        invitation = check();
      }
      const gallery = requestParameters.getAll("gallery").join(",");
      const { format, generation } = savedFormat(documentName);
      const requested = requestParameters.getAll("joins");
      const generations = requestParameters.getAll("generation");
      if (format === 4) {
        if (!generation || requested.length && gallery !== "3") throw { reason: "unsupported-version" };
        if (!generations.length && (gallery === "1" || gallery === "2" || gallery === "empty" ||
            gallery === "3" && requested.length === 1 && joinGeneration(requested[0]))) throw { reason: "format4-upgrade" };
        if (gallery === "read" ? generations.length : gallery !== "4" || generations.length !== 1 || generations[0] !== generation) {
          throw { reason: "unsupported-version" };
        }
      } else if (generations.length || gallery === "4") throw { reason: "unsupported-version" };
      else if (format === 3) {
        if (!generation || gallery !== "3" && requested.length) throw { reason: "unsupported-version" };
        if (gallery === "1" || gallery === "2" || gallery === "empty") throw { reason: "join-upgrade" };
        if (gallery !== "read" && (gallery !== "3" || requested.length !== 1 || requested[0] !== generation)) {
          throw { reason: "unsupported-version" };
        }
      } else if (gallery === "3" || requested.length || format !== undefined && format !== 1 && format !== 2) {
        throw { reason: "unsupported-version" };
      } else if (format === 2) {
        if (gallery === "1" || gallery === "empty") throw { reason: "gallery-upgrade" };
        if (gallery !== "2" && gallery !== "read") throw { reason: "unsupported-version" };
      } else if (gallery === "2") throw { reason: "unsupported-version" };
      const { id: invitationId, parentLinkId, role, accountBound, displayName } = invitation;
      const quotaId = parentLinkId ?? invitationId;
      if (!limits.hasInvitationCapacity(quotaId, role)) throw { reason: "too-many-connections" };
      connectionConfig.readOnly = !access.can(documentName, invitation, "write");
      access.authenticate(documentName, token);
      const restoreSync = requestParameters.get(HISTORY_RESTORE_QUERY) === "1" ? "awaiting" : undefined;
      return { invitationId, quotaId, role, snapshotOnly: gallery === "read", restoreSync, displayName, ...(accountBound && { accountBound }) };
    },
    async connected({ context, connection, documentName }) {
      const reason = access.refusal(context.invitationId, "connect", documentName);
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
      if (!connection.readOnly && !journal.quarantined(documentName)) connection.sendStateless(DURABLE_ACKS);
    },
    async onDisconnect({ context }) {
      if (context?.reservationId) limits.releaseInvitation(context.reservationId);
    },
    async afterLoadDocument({ document }) {
      const pending = pendingHeadUpdate(document);
      if (pending) pendingHeads.set(document, pending);
    },
    async onChange({ document, connection }) {
      if (!connection) return;
      if (writes.get(document)?.returning) reconnecting.add(document);
      for (const name of editorNames(document, connection)) {
        let names = editingNames.get(document);
        if (!names) editingNames.set(document, names = new Set());
        names.add(name);
      }
    },
    async beforeHandleMessage({ context, socketId, documentName, update }) {
      diagnostics.incoming(update.byteLength);
      requireAccess(context, documentName);
      if (!limits.allowMessage(socketId)) {
        throw { code: 4429, reason: "rate-limited" };
      }
    },
    async beforeHandleAwareness({ context, documentName }) {
      if (context) requireAccess(context, documentName);
    },
    async beforeSync({ connection, context, document, type, payload }) {
      if (type === messageYjsSyncStep1) {
        requireAccess(context, document.name);
        if (context.restoreSync === "awaiting") {
          context.restoreSync = "reply";
          connection.sendStateless(HISTORY_RESTORE_DOWNLOAD);
        }
      }
      const returning = type === messageYjsSyncStep2 && !(payload.length === 2 && payload[0] === 0 && payload[1] === 0);
      if (connection.readOnly || (!returning && type !== messageYjsUpdate)) return;
      if (context.snapshotOnly) throw { code: 4403, reason: "unsupported-version" };
      try {
        Y.decodeUpdate(payload);
      } catch {
        throw { code: 4400, reason: "invalid-update" };
      }
      // why: the stock receiver awaits this hook before applying, so attribution must stay with its update
      let active = writes.get(document);
      while (active) {
        await active.done;
        active = writes.get(document);
      }
      if (connection.readOnly) return;
      const editor = editorNames(document, connection).next().value ?? null;
      requireAccess(context, document.name, "write");
      let seq: number;
      try {
        seq = journal.append(document.name, payload, editor, returning, appliedThrough.get(document) ?? 0);
      } catch {
        lastStorageFailure = { at: new Date().toISOString(), reason: STORAGE_UNAVAILABLE };
        refusedWrite.add(connection);
        temporaryReadOnly.add(connection);
        connection.readOnly = true;
        connection.sendStateless(STORAGE_UNAVAILABLE);
        return;
      }
      let release!: () => void;
      const done = new Promise<void>(resolve => { release = resolve; });
      writes.set(document, { connection, done, release, returning, seq });
    },
    async afterHandleMessage({ document, connection, context }) {
      try {
        const active = writes.get(document);
        if (active?.connection === connection) {
          appliedThrough.set(document, active.seq);
          writes.delete(document);
          active.release();
          if (active.returning) {
            try {
              history.verifyStoredRecovery(document.name, active.seq);
            } catch {
              lastStorageFailure = { at: new Date().toISOString(), reason: "document-store-failed" };
            }
          }
        }
        if (context.restoreSync === "reply") {
          context.restoreSync = "ready";
          connection.sendStateless(historyRestoreSignal("sync", history.latestRestore(document.name)));
        }
      } finally {
        if (temporaryReadOnly.delete(connection)) connection.readOnly = false;
      }
    },
    async onStateless({ connection, document, payload }) {
      const request = barrierRequest(payload);
      if (!request || connection.readOnly || refusedWrite.has(connection)) return;
      const context = connection.context as Admission;
      try {
        for (let active = writes.get(document); active; active = writes.get(document)) await active.done;
        if (!document.hasConnection(connection) || connection.readOnly || refusedWrite.has(connection) ||
            hasPendingUpdates(document)) return;
        if (journal.quarantined(document.name) || access.refusal(context.invitationId, "write", document.name)) return;
        const cut = Y.snapshot(document);
        const through = appliedThrough.get(document) ?? 0;
        // why: an uncovered earlier row can prevent replay of later writes, even from another connection.
        if (!journal.covers(document.name, cut, coveredThrough.get(document) ?? 0, through)) return;
        coveredThrough.set(document, through);
        if (request.update !== undefined) {
          const update = Buffer.from(request.update, "base64");
          if (update.toString("base64") !== request.update || !containsUpdate(cut, update)) return;
        }
        connection.sendStateless(JSON.stringify({ kind: DURABLE_ACK, requestId: request.requestId }));
      } catch {
        // why: Hocuspocus does not await the stateless hook. A failed read must fail closed without rejecting it.
        lastStorageFailure = { at: new Date().toISOString(), reason: STORAGE_UNAVAILABLE };
      }
    },
    async onDestroy() {
      stopping = true;
      await pictures.close();
      closeStorage();
    }
  });
  const hocuspocus = relay.hocuspocus;
  const handleConnection = hocuspocus.handleConnection.bind(hocuspocus);
  // why: only the raw socket reports an oversized frame, which arrives before any document connection exists
  hocuspocus.handleConnection = (incoming, ...rest) => {
    measureSocket(incoming);
    return handleConnection(incoming, ...rest);
  };
  function measureSocket(socket: WebSocketLike): void {
    const send = socket.send.bind(socket);
    socket.send = data => {
      diagnostics.outgoing(typeof data === "string" ? Buffer.byteLength(data) : data instanceof Blob ? data.size : data.byteLength);
      send(data);
    };
    if (!("on" in socket) || typeof socket.on !== "function") return;
    socket.on("error", (error: unknown) => {
      if (error instanceof RangeError && "code" in error && error.code === OVERSIZED_FRAME) diagnostics.refused();
    });
  }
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
    if (purgeDeletedAfterDays > 0) {
      autoPurge();
      purgeTimer = setInterval(autoPurge, PURGE_INTERVAL_MS).unref();
    }
    const destroy = relay.destroy.bind(relay);
    return Object.assign(relay, {
      destroy() {
        stopping = true;
        return destroy();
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
