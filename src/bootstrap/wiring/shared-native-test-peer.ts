import { applyNativePeerUpdate } from "../../adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../../adapters/collab/native/session.ts";
import { sanitizeHtml, scriptCellOf } from "../richtext.ts";
import type { NativeFieldTarget } from "../../adapters/collab/native/record-commands.ts";
import type { NativeRegistryChange } from "../../adapters/collab/native/registry-commands.ts";
import type { NativeMarkChange } from "../../adapters/collab/native/format-commands.ts";
import type { NativeTextTarget } from "../../adapters/collab/native/text-commands.ts";
import type { NativeMoveBlock } from "../../adapters/collab/native/move-commands.ts";
import type { NativePackagingChange } from "../../adapters/collab/native/packaging.ts";
import type { DocumentSetting } from "../../application/commands/document-settings.ts";

type Packet = { to: "app" | "peer"; bytes: Uint8Array };
type ReplayOrder = "forward" | "reverse" | "duplicate";

export function createNativeTestPeer(app: ReturnType<typeof openNativeSession>, {
  peer = openNativeSession({ kind: "state", state: app.encodeState() }, { actor: "Peer", sanitize: sanitizeHtml }),
  applyUpdate = applyNativePeerUpdate
} = {}) {
  let paused = false;
  let capturing = false;
  let reader: ReturnType<typeof openNativeSession> | null = null;
  let stopReaderUpdates: (() => void) | undefined;
  const readerPackets: Uint8Array[] = [];
  const packets: Packet[] = [];
  const replica = (source: "app" | "peer") => source === "app" ? app : peer;
  const openReader = (source: "app" | "peer") =>
    openNativeSession({ kind: "state", state: replica(source).encodeState() }, { actor: "Reader", sanitize: sanitizeHtml });
  const capture = (to: Packet["to"]) => (bytes: Uint8Array) => {
    if (capturing) packets.push({ to, bytes });
  };
  const stopAppUpdates = app.subscribeLocalUpdates(capture("peer"));
  const stopPeerUpdates = peer.subscribeLocalUpdates(capture("app"));
  const stop = app.subscribe(event => {
    if (event.kind === "changed" && !paused) applyUpdate(peer, app.encodeState());
  });
  function forward<Result extends { readonly kind: string }>(result: Result): Result {
    if (result.kind === "written" && !paused) applyUpdate(app, peer.encodeState());
    return result;
  }
  function edit(target: typeof peer, beat: string, from: number, to: number, text?: string, field: "audioText" | "visualText" = "audioText") {
    if (!app.acceptsPeerUpdate()) return { kind: "refused", reason: "closed" } as const;
    const anchored = target.commands.anchorText({ beat, cell: field === "visualText" ? "visual" : "narration" }, from, to);
    if (anchored.kind !== "anchored") return anchored;
    return text === undefined ? target.commands.deleteText(anchored.range) : target.commands.typeText(anchored.range, text, {});
  }
  function drain(order: ReplayOrder, to?: Packet["to"]) {
    const queued = packets.splice(0);
    const selected = queued.filter(packet => !to || packet.to === to);
    if (to) packets.push(...queued.filter(packet => packet.to !== to));
    const replay = order === "reverse" ? selected.reverse()
      : order === "duplicate" ? selected.flatMap(packet => [packet, packet]) : selected;
    const applied = [];
    for (const { to, bytes } of replay) {
      if (applyUpdate(to === "app" ? app : peer, bytes)) {
        applied.push({ to, bytes: Array.from(bytes) });
      }
    }
    return applied;
  }
  return {
    read: peer.document,
    latestLocalUndo: app.latestUndoEntry,
    offlineNotice: () => app.offlineNotice("returning"),
    seedReader: () => {
      if (!reader) {
        reader = openReader("app");
        stopReaderUpdates = reader.subscribeLocalUpdates(bytes => readerPackets.push(bytes));
      }
      return reader.document();
    },
    readLateReader: () => reader?.document() ?? null,
    typeReader: (beat: string, offset: number, text: string, field?: "audioText" | "visualText") =>
      reader && edit(reader, beat, offset, offset, text, field),
    undoReader: () => reader?.commands.undo(),
    queuedReaderUpdates: () => readerPackets.map(bytes => Array.from(bytes)),
    deliverReaderUpdates: () => {
      const wasPaused = paused;
      paused = true;
      try {
        const applied = [];
        for (const bytes of readerPackets.splice(0)) {
          for (const to of ["app", "peer"] as const) {
            if (applyUpdate(replica(to), bytes)) applied.push({ to, bytes: Array.from(bytes) });
          }
        }
        return applied;
      } finally {
        paused = wasPaused;
      }
    },
    deliverToReader: (source: "app" | "peer") =>
      reader !== null && applyUpdate(reader, replica(source).encodeState()),
    snapshot: () => app.encodeState(),
    freshSnapshot: (source: "app" | "peer") => {
      const fresh = openReader(source);
      try {
        return fresh.document();
      } finally {
        fresh.close();
      }
    },
    hold: (mode?: "updates") => {
      paused = true;
      capturing = mode === "updates";
      packets.length = 0;
    },
    queuedUpdates: () => packets.map(({ to, bytes }) => ({ to, bytes: Array.from(bytes) })),
    drain,
    release: (order: ReplayOrder) => {
      capturing = false;
      try {
        return drain(order);
      } finally {
        paused = false;
      }
    },
    deliver: () => {
      capturing = false;
      packets.length = 0;
      paused = false;
      const bytes = app.encodeState();
      applyUpdate(app, peer.encodeState());
      applyUpdate(peer, bytes);
    },
    replaceHtml: (target: NativeTextTarget, from: number, to: number, html: string) => {
      const at = peer.commands.anchorText(target, from, to);
      return at.kind === "anchored" ? forward(peer.commands.replaceText(at.range, scriptCellOf(html))) : at;
    },
    field: (target: NativeFieldTarget, value: unknown) => forward(peer.commands.setField(target, value)),
    registry: (change: NativeRegistryChange) => forward(peer.commands.changeRegistry(change)),
    setting: (setting: DocumentSetting) => forward(peer.commands.setMeta(setting)),
    assignComment: (id: string, name: string) => forward(peer.commands.setCommentAssignee(id, name)),
    packaging: (change: NativePackagingChange) => forward(peer.commands.changePackaging(change)),
    format: (target: NativeTextTarget, from: number, to: number, change: NativeMarkChange) => {
      const anchored = peer.commands.anchorText(target, from, to);
      return anchored.kind === "anchored" ? forward(peer.commands.formatText(anchored.range, change)) : anchored;
    },
    join: (lower: string, upper: string, glue = " ") => forward(peer.commands.joinRow(lower, upper, glue)),
    unjoin: (lower: string) => forward(peer.commands.unjoinRow(lower)),
    split: (beat: string, offset: number) => {
      const at = peer.commands.anchorText({ beat, cell: "narration" }, offset);
      return at.kind === "anchored" ? forward(peer.commands.splitRow(at.range)) : at;
    },
    createFirstBeat: (narration = "") => forward(peer.commands.createFirstBeat(narration)),
    removeBeat: (id: string) => forward(peer.commands.removeRows([id])),
    closeBroll: (id: string) => forward(peer.commands.closeBroll(id)),
    replaceAll: (...args: Parameters<typeof peer.commands.replaceAll>) => forward(peer.commands.replaceAll(...args)),
    undoPeer: () => forward(peer.commands.undo()),
    redoPeer: () => forward(peer.commands.redo()),
    titleType: (offset: number, text: string) => {
      const at = peer.commands.anchorText({ beat: "", cell: "title" }, offset);
      return at.kind === "anchored" ? forward(peer.commands.typeTitle(at.range, text)) : at;
    },
    titleDelete: (from: number, to: number) => {
      const at = peer.commands.anchorText({ beat: "", cell: "title" }, from, to);
      return at.kind === "anchored" ? forward(peer.commands.deleteTitle(at.range)) : at;
    },
    titleReplace: (from: number, to: number, text: string) => {
      const at = peer.commands.anchorText({ beat: "", cell: "title" }, from, to);
      return at.kind === "anchored" ? forward(peer.commands.replaceTitle(at.range, text)) : at;
    },
    renameHeading: (id: string, name: string, length: number) => {
      const at = peer.commands.anchorText({ beat: id, cell: "name" }, 0, length);
      return at.kind === "anchored" ? forward(peer.commands.renameHeading(at.range, name)) : at;
    },
    moveBeat: (id: string, drop: NativeMoveBlock | null) => forward(peer.commands.moveBlocks([{ kind: "beat", id }], drop)),
    removeComment: (id: string) => forward(peer.commands.removeComment({ comment: id })),
    resolveComment: (id: string) => forward(peer.commands.resolveComment({ comment: id }, { by: "Peer", at: "2026-12-23T10:00:00.000Z" })),
    reopenComment: (id: string) => forward(peer.commands.reopenComment({ comment: id })),
    step: (direction: "undo" | "redo") => app.commands[direction](),
    type: (beat: string, offset: number, text: string, field?: "audioText" | "visualText") => forward(edit(peer, beat, offset, offset, text, field)),
    delete: (beat: string, from: number, to: number, field?: "audioText" | "visualText") => forward(edit(peer, beat, from, to, undefined, field)),
    dispose: () => {
      stop();
      stopAppUpdates();
      stopPeerUpdates();
      packets.length = 0;
      stopReaderUpdates?.();
      stopReaderUpdates = undefined;
      readerPackets.length = 0;
      reader?.close();
      reader = null;
      peer.close();
    }
  };
}
