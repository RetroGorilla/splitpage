export type HistoryPacketKind = "edit" | "reconnect" | "relay";

export interface ReceivedPacket {
  readonly update: Uint8Array;
  readonly at: number;
  readonly actor: string;
  readonly label: string;
  readonly kind: HistoryPacketKind;
}

export interface PacketRun {
  readonly firstSeq: number;
  readonly lastSeq: number;
  readonly firstAt: number;
  readonly lastAt: number;
  readonly actor: string;
  readonly label: string;
  readonly kind: HistoryPacketKind;
}

export const BLOCK_FORMAT = 1;
const KINDS: readonly HistoryPacketKind[] = ["edit", "reconnect", "relay"];
const TIME_BYTES = 6;
const MAX_ACTORS = 0xffff;
const HEADER_BYTES = 1 + 4 + TIME_BYTES + 2;
const FRAME_BYTES = TIME_BYTES + 2 + 1 + 4;

export function packetGroups(packets: readonly ReceivedPacket[], limit: number): ReceivedPacket[][] {
  const groups: ReceivedPacket[][] = [];
  let group: ReceivedPacket[] = [];
  let bytes = HEADER_BYTES;
  for (const packet of packets) {
    const size = FRAME_BYTES + packet.update.length + 4 + Buffer.byteLength(packet.actor) + Buffer.byteLength(packet.label);
    if (group.length > 0 && bytes + size > limit) {
      groups.push(group);
      group = [];
      bytes = HEADER_BYTES;
    }
    group.push(packet);
    bytes += size;
  }
  if (group.length > 0) groups.push(group);
  return groups;
}

function actorId(packet: ReceivedPacket): string {
  return JSON.stringify([packet.actor, packet.label]);
}

export function encodePackets(packets: readonly ReceivedPacket[]): Buffer {
  const first = packets[0];
  if (!first) throw new RangeError("A history block needs at least one packet.");
  const actors = new Map<string, number>();
  const table: Buffer[] = [];
  for (const packet of packets) {
    const id = actorId(packet);
    if (actors.has(id)) continue;
    if (actors.size === MAX_ACTORS) throw new RangeError("Too many actors in one history block.");
    actors.set(id, actors.size);
    const key = Buffer.from(packet.actor), label = Buffer.from(packet.label);
    const entry = Buffer.alloc(4 + key.length + label.length);
    entry.writeUInt16BE(key.length, 0);
    key.copy(entry, 2);
    entry.writeUInt16BE(label.length, 2 + key.length);
    label.copy(entry, 4 + key.length);
    table.push(entry);
  }
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt8(BLOCK_FORMAT, 0);
  header.writeUInt32BE(packets.length, 1);
  header.writeUIntBE(first.at, 5, TIME_BYTES);
  header.writeUInt16BE(actors.size, 5 + TIME_BYTES);
  const parts: Uint8Array[] = [header, ...table];
  for (const packet of packets) {
    if (packet.at < first.at) throw new RangeError("History packets must be in receipt order.");
    const frame = Buffer.alloc(FRAME_BYTES);
    frame.writeUIntBE(packet.at - first.at, 0, TIME_BYTES);
    frame.writeUInt16BE(actors.get(actorId(packet)) ?? 0, TIME_BYTES);
    frame.writeUInt8(KINDS.indexOf(packet.kind), TIME_BYTES + 2);
    frame.writeUInt32BE(packet.update.length, TIME_BYTES + 3);
    parts.push(frame, packet.update);
  }
  return Buffer.concat(parts);
}

export function decodePackets(raw: Uint8Array, expectedCount: number): ReceivedPacket[] {
  const bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  let offset = 0;
  function take(length: number): Buffer {
    if (length < 0 || offset + length > bytes.length) throw new RangeError("History block is truncated.");
    const slice = bytes.subarray(offset, offset + length);
    offset += length;
    return slice;
  }
  if (take(1).readUInt8(0) !== BLOCK_FORMAT) throw new RangeError("History block has an unknown format.");
  const count = take(4).readUInt32BE(0);
  if (count !== expectedCount || count === 0) throw new RangeError("History block has the wrong packet count.");
  const firstAt = take(TIME_BYTES).readUIntBE(0, TIME_BYTES);
  const actorCount = take(2).readUInt16BE(0);
  const actors: { actor: string; label: string }[] = [];
  for (let index = 0; index < actorCount; index++) {
    const actor = take(take(2).readUInt16BE(0)).toString("utf8");
    const label = take(take(2).readUInt16BE(0)).toString("utf8");
    actors.push({ actor, label });
  }
  const packets: ReceivedPacket[] = [];
  for (let index = 0; index < count; index++) {
    const at = firstAt + take(TIME_BYTES).readUIntBE(0, TIME_BYTES);
    const who = actors[take(2).readUInt16BE(0)];
    const kind = KINDS[take(1).readUInt8(0)];
    if (!who || !kind) throw new RangeError("History packet has an unknown actor or kind.");
    const view = take(take(4).readUInt32BE(0));
    packets.push({ update: new Uint8Array(view.buffer, view.byteOffset, view.byteLength), at, kind, ...who });
  }
  if (offset !== bytes.length) throw new RangeError("History block has trailing bytes.");
  return packets;
}

export function packetRuns(packets: readonly ReceivedPacket[], firstSeq: number): PacketRun[] {
  const runs: PacketRun[] = [];
  packets.forEach((packet, index) => {
    const seq = firstSeq + index;
    const last = runs.at(-1);
    if (last && last.actor === packet.actor && last.label === packet.label && last.kind === packet.kind) {
      runs[runs.length - 1] = { ...last, lastSeq: seq, lastAt: packet.at };
    } else {
      runs.push({ firstSeq: seq, lastSeq: seq, firstAt: packet.at, lastAt: packet.at, actor: packet.actor, label: packet.label, kind: packet.kind });
    }
  });
  return runs;
}
