import { sniffImageMime } from "../../../shared/blob-policy.ts";
import { concatBytes } from "./bytes.ts";
import { crc32 } from "./zip.ts";

// why: browsers draw a cut-off picture without an error, and their strict decoders also refuse whole pictures that only
// lack an end marker, so this reads the data itself; docs/architecture/print-layout.md#damaged-pictures has the answers
export function pictureDamaged(bytes: Uint8Array): boolean {
  const mime = sniffImageMime(bytes);
  if (mime === "image/png") return pngDataMissing(bytes);
  return mime === "image/jpeg" && jpegDataMissing(bytes);
}

const byteAt = (bytes: Uint8Array, at: number): number => bytes[at] ?? 0;
const be16 = (bytes: Uint8Array, at: number): number => byteAt(bytes, at) << 8 | byteAt(bytes, at + 1);
const be32 = (bytes: Uint8Array, at: number): number => be16(bytes, at) * 0x10000 + be16(bytes, at + 2);

const PNG_CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const PNG_IDAT = 0x49444154, PNG_IEND = 0x49454e44;
const PNG_PASSES = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;

function pngDataMissing(bytes: Uint8Array): boolean {
  const size = pngDataSize(bytes);
  if (!size) return false;
  const parts: Uint8Array[] = [];
  for (let at = 8; at + 8 <= bytes.length;) {
    const length = be32(bytes, at), type = be32(bytes, at + 4), end = at + 8 + length;
    if (type === PNG_IEND) break;
    if (type === PNG_IDAT) {
      parts.push(bytes.subarray(at + 8, end));
      // why: browsers draw the chunk with the first wrong checksum and nothing after it
      if (end + 4 <= bytes.length && crc32(bytes.subarray(at + 4, end)) !== be32(bytes, end)) break;
    }
    at = end + 4;
  }
  return !inflatesTo(concatBytes(parts), size);
}

function pngDataSize(bytes: Uint8Array): number {
  const width = be32(bytes, 16), height = be32(bytes, 20);
  const pixelBits = byteAt(bytes, 24) * (PNG_CHANNELS[byteAt(bytes, 25)] ?? 0);
  if (!pixelBits) return 0;
  let size = 0;
  for (const [x, y, dx, dy] of byteAt(bytes, 28) ? PNG_PASSES : [[0, 0, 1, 1]] as const) {
    const columns = Math.ceil((width - x) / dx), rows = Math.ceil((height - y) / dy);
    if (columns > 0 && rows > 0) size += rows * (1 + Math.ceil(columns * pixelBits / 8));
  }
  return size;
}

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073,
  4097, 6145, 8193, 12289, 16385, 24577];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface InflateCodes {
  readonly table: Uint16Array;
  readonly mask: number;
}

function inflateCodes(lengths: ArrayLike<number>): InflateCodes {
  let longest = 1;
  const next = new Uint16Array(17);
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const length = lengths[symbol] ?? 0;
    if (length) next[length + 1] = (next[length + 1] ?? 0) + 1;
    if (length > longest) longest = length;
  }
  for (let length = 1, code = 0; length <= 15; length++) next[length] = code = (code + (next[length] ?? 0)) << 1;
  const table = new Uint16Array(1 << longest);
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const length = lengths[symbol] ?? 0;
    if (!length) continue;
    let code = next[length] ?? 0, reversed = 0;
    next[length] = code + 1;
    for (let bit = 0; bit < length; bit++, code >>= 1) reversed = reversed << 1 | code & 1;
    for (let at = reversed; at < table.length; at += 1 << length) table[at] = symbol << 4 | length;
  }
  return { table, mask: table.length - 1 };
}

// why: DecompressionStream drops output it has not handed over when the data ends in an error, so a whole picture with
// only a wrong checksum would count as short; counting needs no output, so no window is kept either
function inflatesTo(data: Uint8Array, size: number): boolean {
  if ((byteAt(data, 0) & 15) !== 8 || be16(data, 0) % 31 || byteAt(data, 1) & 32) return false;
  let at = 2, held = 0, count = 0, out = 0;
  const fill = (): void => { while (count < 16 && at < data.length) { held |= byteAt(data, at++) << count; count += 8; } };
  const bits = (need: number): number => {
    fill();
    const value = held & (1 << need) - 1;
    held >>= need;
    count -= need;
    return value;
  };
  const symbol = (codes: InflateCodes): number => {
    fill();
    const entry = codes.table[held & codes.mask] ?? 0;
    held >>= entry & 15;
    count -= entry & 15;
    return entry ? entry >> 4 : -1;
  };
  for (let last = 0; !last && count >= 0;) {
    last = bits(1);
    const kind = bits(2);
    if (kind === 3) return false;
    if (kind === 0) {
      bits(count & 7);
      const length = bits(16);
      if ((length ^ bits(16)) !== 0xffff || count < 0) return false;
      at -= count >> 3;
      held = count = 0;
      out += Math.min(length, data.length - at);
      at += length;
      if (out >= size) return true;
      if (at > data.length) return false;
      continue;
    }
    let literals: InflateCodes, distances: InflateCodes;
    if (kind === 1) {
      literals = inflateCodes(Array.from({ length: 288 }, (_, i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8));
      distances = inflateCodes(Array.from({ length: 30 }, () => 5));
    } else {
      const literalCount = 257 + bits(5), total = literalCount + 1 + bits(5), order = new Uint8Array(19);
      for (let left = 4 + bits(4), i = 0; i < left; i++) order[CODE_LENGTH_ORDER[i] ?? 0] = bits(3);
      const codes = inflateCodes(order), lengths = new Uint8Array(total);
      for (let i = 0; i < total;) {
        const code = symbol(codes);
        if (code < 0 || count < 0) return false;
        if (code < 16) { lengths[i++] = code; continue; }
        const repeat = code === 16 ? 3 + bits(2) : code === 17 ? 3 + bits(3) : 11 + bits(7);
        if (code === 16) lengths.fill(lengths[i - 1] ?? 0, i, i + repeat);
        i += repeat;
      }
      literals = inflateCodes(lengths.subarray(0, literalCount));
      distances = inflateCodes(lengths.subarray(literalCount));
    }
    const run = inflateRun(data, { at, held, count, out }, literals, distances, size);
    if (run.out >= size) return true;
    if (!run.whole) return false;
    ({ at, held, count, out } = run);
  }
  return false;
}

interface InflatePlace {
  readonly at: number;
  readonly held: number;
  readonly count: number;
  readonly out: number;
}

function inflateRun(data: Uint8Array, place: InflatePlace, literals: InflateCodes, distances: InflateCodes, size: number): InflatePlace & { readonly whole: boolean } {
  const { table, mask } = literals, { table: farTable, mask: farMask } = distances, end = data.length;
  let { at, held, count, out } = place, whole = false;
  while (out < size) {
    while (count < 20 && at < end) { held |= (data[at++] as number) << count; count += 8; }
    let entry = table[held & mask] as number;
    held >>= entry & 15;
    count -= entry & 15;
    if (!entry || count < 0) break;
    if (entry < 4096) { out++; continue; }
    const code = entry >> 4;
    if (code === 256) { whole = true; break; }
    const extra = LENGTH_BITS[code - 257] ?? 0, length = (LENGTH_BASE[code - 257] ?? 0) + (held & (1 << extra) - 1);
    held >>= extra;
    count -= extra;
    while (count < 20 && at < end) { held |= (data[at++] as number) << count; count += 8; }
    entry = farTable[held & farMask] as number;
    held >>= entry & 15;
    count -= entry & 15;
    const far = entry >> 4, base = DISTANCE_BASE[far], farExtra = far < 4 ? 0 : (far >> 1) - 1;
    while (count < 20 && at < end) { held |= (data[at++] as number) << count; count += 8; }
    if (!entry || base === undefined || base + (held & (1 << farExtra) - 1) > out) break;
    held >>= farExtra;
    count -= farExtra;
    if (count < 0) break;
    out += length;
  }
  return { at, held, count, out, whole };
}

interface JpegCodes {
  readonly counts: Uint8Array;
  readonly symbols: Uint8Array;
}

interface JpegComponent {
  readonly across: number;
  readonly down: number;
}

interface JpegFrame {
  readonly progressive: boolean;
  readonly width: number;
  readonly height: number;
  readonly components: ReadonlyMap<number, JpegComponent>;
}

const isRestart = (marker: number): boolean => marker >= 0xd0 && marker <= 0xd7;

function jpegDataMissing(bytes: Uint8Array): boolean {
  const codes = new Map<number, JpegCodes>();
  let frame: JpegFrame | null = null, restart = 0;
  for (let at = 2; at < bytes.length;) {
    if (byteAt(bytes, at) !== 0xff) { at++; continue; }
    const marker = byteAt(bytes, at + 1);
    if (marker === 0xff) { at++; continue; }
    if (marker <= 0x01 || marker === 0xd8 || isRestart(marker)) { at += 2; continue; }
    const body = at + 4, end = at + 2 + be16(bytes, at + 2);
    if (marker >= 0xc0 && marker <= 0xc2) frame = jpegFrame(bytes, body, marker === 0xc2);
    else if (marker === 0xc4) readJpegCodes(bytes, body, end, codes);
    else if (marker === 0xdd) restart = be16(bytes, body);
    else if (marker === 0xda) return !scanEnds(bytes, end) && !!frame && scanStopsShort(bytes, body, end, frame, codes, restart);
    at = Math.max(end, body);
  }
  return true;
}

function jpegFrame(bytes: Uint8Array, at: number, progressive: boolean): JpegFrame {
  const components = new Map<number, JpegComponent>();
  for (let n = 0; n < byteAt(bytes, at + 5); n++) {
    const factors = byteAt(bytes, at + 7 + n * 3);
    components.set(byteAt(bytes, at + 6 + n * 3), { across: factors >> 4, down: factors & 15 });
  }
  return { progressive, height: be16(bytes, at + 1), width: be16(bytes, at + 3), components };
}

function readJpegCodes(bytes: Uint8Array, start: number, end: number, codes: Map<number, JpegCodes>): void {
  for (let at = start; at + 17 <= end;) {
    const counts = bytes.subarray(at + 1, at + 17), size = counts.reduce((sum, count) => sum + count, 0);
    codes.set(byteAt(bytes, at), { counts, symbols: bytes.subarray(at + 17, at + 17 + size) });
    at += 17 + size;
  }
}

function scanEnds(bytes: Uint8Array, start: number): boolean {
  for (let at = bytes.indexOf(0xff, start); at !== -1 && at + 1 < bytes.length; at = bytes.indexOf(0xff, at + 1)) {
    const next = byteAt(bytes, at + 1);
    if (next !== 0 && next !== 0xff && !isRestart(next)) return true;
  }
  return false;
}

// why: browsers never draw the last row of blocks of a JPEG with no end marker, so losing part of it changes nothing,
// and a progressive picture already shows whole once its first scan is, so only that scan is read
function scanStopsShort(bytes: Uint8Array, header: number, start: number, frame: JpegFrame, codes: ReadonlyMap<number, JpegCodes>, restart: number): boolean {
  const count = byteAt(bytes, header);
  const widest = Math.max(...Array.from(frame.components.values(), (component) => component.across));
  const tallest = Math.max(...Array.from(frame.components.values(), (component) => component.down));
  const blocks: { readonly dc: JpegCodes; readonly ac: JpegCodes | null }[] = [];
  let across = Math.ceil(frame.width / (8 * widest)), down = Math.ceil(frame.height / (8 * tallest));
  for (let n = 0; n < count; n++) {
    const component = frame.components.get(byteAt(bytes, header + 1 + n * 2)), tables = byteAt(bytes, header + 2 + n * 2);
    const dc = codes.get(tables >> 4), ac = frame.progressive ? null : codes.get(16 | tables & 15);
    if (!component || !dc || ac === undefined) return false;
    if (count === 1) {
      across = Math.ceil(Math.ceil(frame.width * component.across / widest) / 8);
      down = Math.ceil(Math.ceil(frame.height * component.down / tallest) / 8);
    }
    for (let i = count === 1 ? 1 : component.across * component.down; i > 0; i--) blocks.push({ dc, ac });
  }
  const enough = across * (down - 1);
  if (!blocks.length || !(enough > 0) || enough === Infinity) return false;

  let at = start, held = 0, left = 0, ended = false, unreadable = false;
  const bit = (): number => {
    if (!left) {
      if (at >= bytes.length || at + 1 === bytes.length && byteAt(bytes, at) === 0xff) { ended = true; return 0; }
      held = byteAt(bytes, at++);
      if (held === 0xff && byteAt(bytes, at++) !== 0) { unreadable = true; return 0; }
      left = 8;
    }
    return held >> --left & 1;
  };
  const symbol = ({ counts, symbols }: JpegCodes): number => {
    for (let length = 0, code = 0, first = 0, index = 0; length < 16; length++) {
      code |= bit();
      if (ended || unreadable) return 0;
      const size = byteAt(counts, length);
      if (code - size < first) return byteAt(symbols, index + code - first);
      index += size;
      first = first + size << 1;
      code <<= 1;
    }
    unreadable = true;
    return 0;
  };
  const skip = (size: number): void => { for (let i = 0; i < size && !ended && !unreadable; i++) bit(); };

  for (let done = 0; done < enough; done++) {
    if (restart && done && done % restart === 0) {
      left = 0;
      if (at + 2 > bytes.length) return true;
      if (byteAt(bytes, at) !== 0xff || !isRestart(byteAt(bytes, at + 1))) return false;
      at += 2;
    }
    for (const { dc, ac } of blocks) {
      skip(symbol(dc));
      for (let k = 1; ac && k < 64 && !ended && !unreadable; k++) {
        const value = symbol(ac), size = value & 15;
        if (!size && value !== 0xf0) break;
        k += value >> 4;
        skip(size);
      }
      if (unreadable) return false;
      if (ended) return true;
    }
  }
  return false;
}
