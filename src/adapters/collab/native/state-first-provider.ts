import { HocuspocusProvider, MessageType } from "@hocuspocus/provider";
import type { HocuspocusProviderConfiguration } from "@hocuspocus/provider";
import { createDecoder, readVarInt, readVarString, readVarUint, readVarUint8Array } from "lib0/decoding";
import * as Y from "yjs";
import { createEncoder, Encoder, length, toUint8Array, writeVarString } from "lib0/encoding";
import { messageYjsSyncStep1, messageYjsSyncStep2, messageYjsUpdate } from "y-protocols/sync";
import { readHistoryRestoreSignal } from "../../../../shared/collaboration-restore.ts";
import { RELAY_FRAME_WINDOW_MS } from "../../../../shared/collaboration-transfer.ts";

export interface StateFirstConfirmationHooks {
  readonly onReset: () => void;
  readonly onSyncReplySent: () => void;
  readonly onConnectedUpdateSent: () => void;
  readonly onLocalUpdate: () => void;
  readonly onSyncStatus: (applied: boolean) => void;
  readonly onSynced?: () => void;
  readonly onPeerUpdate?: () => void;
  readonly onDocumentClosed?: () => void;
  readonly onReadOnlyComparison?: (relayLacksContent: boolean) => void;
}

// why: ours is the reply a writer would send, theirs the relay's own reply, which lists every deletion it holds
function relayLacks(ours: Uint8Array, theirs: Uint8Array): boolean {
  const local = Y.decodeUpdate(ours);
  if (local.structs.length) return true;
  const known = Y.decodeUpdate(theirs).ds.clients;
  for (const [client, deleted] of local.ds.clients) {
    const ranges = known.get(client) ?? [];
    let next = 0, coveredUntil = 0;
    for (const mine of deleted) {
      // why: Yjs orders deletions by clock, and one wider relay range may cover several local deletions.
      let range = ranges[next];
      while (range && range.clock <= mine.clock) {
        coveredUntil = Math.max(coveredUntil, range.clock + range.len);
        range = ranges[++next];
      }
      if (coveredUntil < mine.clock + mine.len) return true;
    }
  }
  return false;
}

function syncPayload(bytes: Uint8Array): Uint8Array {
  const decoder = createDecoder(bytes);
  readVarString(decoder);
  readVarUint(decoder);
  readVarUint(decoder);
  return readVarUint8Array(decoder);
}

type FrameHeader =
  | { readonly type: MessageType.Sync; readonly sync: number }
  | { readonly type: MessageType.SyncStatus; readonly applied: boolean }
  | { readonly type: MessageType.CLOSE }
  | { readonly type: MessageType.Stateless; readonly restore: ReturnType<typeof readHistoryRestoreSignal> };

function relayFrameHeader(data: ArrayBuffer): FrameHeader | undefined {
  const decoder = createDecoder(new Uint8Array(data));
  readVarString(decoder);
  const type = readVarUint(decoder);
  if (type === MessageType.Sync) return { type, sync: readVarUint(decoder) };
  if (type === MessageType.SyncStatus) return { type, applied: readVarInt(decoder) === 1 };
  if (type === MessageType.CLOSE) return { type };
  if (type === MessageType.Stateless) return { type, restore: readHistoryRestoreSignal(readVarString(decoder)) };
}

function encoderHead(encoder: Encoder): Uint8Array {
  if (encoder.bufs.length === 0) return encoder.cbuf.subarray(0, encoder.cpos);
  const first = encoder.bufs[0];
  if (first && first.length >= 512) return first;
  return toUint8Array(encoder);
}

function outgoingSyncType(encoder: Encoder): number | undefined {
  const decoder = createDecoder(encoderHead(encoder));
  readVarString(decoder);
  if (readVarUint(decoder) === MessageType.Sync) return readVarUint(decoder);
}

export class StateFirstProvider extends HocuspocusProvider {
  private sentState = false;
  private awaitingFirstReply = true;
  private duringReply: Uint8Array[] | null = null;
  private unsentReply: Uint8Array | undefined;
  private heldSync: MessageEvent[] | null = null;
  private restoreDownload: { frames: MessageEvent[]; hasReply: boolean } | undefined;
  private afterPeerUpdate: (() => void) | undefined;
  private readonly onFirstReply: () => void;
  private readonly onStateRequest: () => void;
  private readonly checkPeerDelivery: () => boolean;
  private readonly confirmations: StateFirstConfirmationHooks | undefined;
  private readonly readOnly: boolean;

  constructor(
    configuration: HocuspocusProviderConfiguration,
    onFirstReply: () => void,
    onStateRequest: () => void,
    checkPeerDelivery: () => boolean,
    confirmations?: StateFirstConfirmationHooks,
    readOnly = false
  ) {
    super(configuration);
    this.onFirstReply = onFirstReply;
    this.onStateRequest = onStateRequest;
    this.checkPeerDelivery = checkPeerDelivery;
    this.confirmations = confirmations;
    this.readOnly = readOnly;
  }

  override attach() {
    // why: one relay frame can carry a whole script, and a browser socket reports nothing until the frame completes
    this.configuration.websocketProvider.setConfiguration({ messageReconnectTimeout: RELAY_FRAME_WINDOW_MS });
    super.attach();
  }

  override async onOpen(event: Event) {
    this.confirmations?.onReset();
    this.sentState = false;
    this.heldSync = [];
    this.restoreDownload = undefined;
    this.afterPeerUpdate = undefined;
    await super.onOpen(event);
  }

  override send(...args: Parameters<HocuspocusProvider["send"]>) {
    const encoder: unknown = args[1]?.encoder;
    const syncReply = encoder instanceof Encoder && outgoingSyncType(encoder) === messageYjsSyncStep2;
    const update = args[1]?.update instanceof Uint8Array;
    // why: a retained viewer copy may hold edits from a previous credential.
    if (this.readOnly && (syncReply || update)) {
      if (syncReply) this.unsentReply = syncPayload(toUint8Array(encoder));
      return;
    }
    // why: a queued sync frame would bypass attribution when the websocket drains its queue on another connection.
    if ((syncReply || update) && (!this.isAttached || !this.socketOpen())) {
      this.confirmations?.onLocalUpdate();
      return;
    }
    if (this.duringReply && syncReply) {
      const address = createEncoder();
      writeVarString(address, this.effectiveName);
      // why: an empty reply adds two type bytes, a length byte and the two-byte empty Yjs update
      if (length(encoder) > length(address) + 5) this.heldSync = [];
    }
    if (syncReply) this.confirmations?.onSyncReplySent();
    if (update) this.confirmations?.onConnectedUpdateSent();
    super.send(...args);
  }

  socketOpen(): boolean {
    return this.configuration.websocketProvider.webSocket?.readyState === WebSocket.OPEN;
  }

  override documentUpdateHandler(update: Uint8Array, origin: unknown) {
    if (origin === this || this.readOnly) return;
    this.confirmations?.onLocalUpdate();
    if (this.sentState && this.socketOpen()) {
      super.documentUpdateHandler(update, origin);
    } else {
      this.duringReply?.push(update);
      if (!this.hasUnsyncedChanges) this.incrementUnsyncedChanges();
    }
  }

  override onMessage(event: MessageEvent) {
    if (this.heldSync) {
      const decoder = createDecoder(new Uint8Array(event.data as ArrayBuffer));
      readVarString(decoder);
      const type = readVarUint(decoder);
      if ((type === MessageType.Sync && (this.sentState || readVarUint(decoder) !== messageYjsSyncStep1)) ||
          (type === MessageType.Stateless && readHistoryRestoreSignal(readVarString(decoder)))) {
        this.heldSync.push(event);
        return;
      }
      if (this.sentState && type === MessageType.SyncStatus) {
        const applied = readVarInt(decoder) === 1;
        const held = this.heldSync;
        this.heldSync = null;
        super.onMessage(event);
        this.confirmations?.onSyncStatus(applied);
        for (const frame of held) this.onMessage(frame);
        return;
      }
    }
    const download = this.restoreDownload;
    const inspect = !this.sentState || this.awaitingFirstReply || this.confirmations !== undefined ||
      this.afterPeerUpdate !== undefined || download !== undefined;
    const frame = inspect ? relayFrameHeader(event.data as ArrayBuffer) : undefined;
    const sync = frame?.type === MessageType.Sync ? frame.sync : undefined;
    if (download && sync !== undefined && sync !== messageYjsSyncStep1) {
      download.frames.push(event);
      if (sync === messageYjsSyncStep2) download.hasReply = true;
      return;
    }
    if (download && frame?.type === MessageType.Stateless && frame.restore?.kind === "sync") {
      // why: catch-up and the Undo reset must publish together, even if their WebSocket frames arrive separately.
      this.restoreDownload = undefined;
      if (!download.hasReply) return;
      for (const update of download.frames) this.onMessage(update);
    }
    if (!this.sentState && sync === messageYjsSyncStep1) {
      const earlyFrames = this.heldSync ?? [];
      this.heldSync = null;
      this.onStateRequest();
      const duringReply: Uint8Array[] = [];
      this.duringReply = duringReply;
      try { super.onMessage(event); } finally { this.duringReply = null; }
      this.sentState = true;
      for (const frame of earlyFrames) this.onMessage(frame);
      for (const update of duringReply) this.documentUpdateHandler(update, null);
    } else {
      super.onMessage(event);
      if (frame?.type === MessageType.SyncStatus) this.confirmations?.onSyncStatus(frame.applied);
      if (frame?.type === MessageType.CLOSE) this.confirmations?.onDocumentClosed?.();
    }
    const delivered = this.checkPeerDelivery();
    if (sync === messageYjsUpdate && delivered) this.confirmations?.onPeerUpdate?.();
    if (sync === messageYjsUpdate && delivered && this.afterPeerUpdate) {
      const complete = this.afterPeerUpdate;
      this.afterPeerUpdate = undefined;
      complete();
    }
    if (sync === messageYjsSyncStep2 && delivered) {
      if (this.unsentReply) {
        const theirs = syncPayload(new Uint8Array(event.data as ArrayBuffer));
        this.confirmations?.onReadOnlyComparison?.(relayLacks(this.unsentReply, theirs));
        this.unsentReply = undefined;
      }
      if (this.awaitingFirstReply) {
        this.awaitingFirstReply = false;
        this.onFirstReply();
      }
      this.confirmations?.onSynced?.();
    }
  }

  afterNextPeerUpdate(callback: () => void): void {
    this.afterPeerUpdate = callback;
  }

  awaitRestoreDownload(): void {
    this.restoreDownload = { frames: [], hasReply: false };
  }

  override onClose() {
    this.confirmations?.onReset();
    this.sentState = false;
    this.heldSync = null;
    this.restoreDownload = undefined;
    this.afterPeerUpdate = undefined;
    super.onClose();
  }

  override destroy() {
    this.confirmations?.onReset();
    this.sentState = false;
    this.heldSync = null;
    this.restoreDownload = undefined;
    this.afterPeerUpdate = undefined;
    super.destroy();
  }
}
