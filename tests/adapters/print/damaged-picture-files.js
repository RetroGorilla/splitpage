const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

export function joinBytes(...parts) {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

const be32 = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const text = (value) => Uint8Array.from(value, (char) => char.charCodeAt(0));

export function pngChunk(type, data, wrongCrc = false) {
  const body = joinBytes(text(type), data);
  let c = 0xffffffff;
  for (const byte of body) c = CRC[(c ^ byte) & 255] ^ (c >>> 8);
  return joinBytes(be32(data.length), body, be32(((c ^ 0xffffffff) ^ (wrongCrc ? 0x5555 : 0)) >>> 0));
}

function storedZlib(raw) {
  const parts = [[0x78, 0x01]];
  for (let at = 0; at < raw.length; at += 1000) {
    const block = raw.subarray(at, at + 1000), size = block.length;
    parts.push([at + 1000 >= raw.length ? 1 : 0, size & 255, size >> 8, ~size & 255, (~size >> 8) & 255], block);
  }
  let a = 1, b = 0;
  for (const byte of raw) { a = (a + byte) % 65521; b = (b + a) % 65521; }
  return joinBytes(...parts, be32(((b << 16) | a) >>> 0));
}

const PASSES = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export function pngParts(width, height, { depth = 8, color = 2, interlaced = false, deflate = storedZlib } = {}) {
  const rows = [];
  for (const [x, y, dx, dy] of interlaced ? PASSES : [[0, 0, 1, 1]]) {
    const w = Math.ceil((width - x) / dx), h = Math.ceil((height - y) / dy);
    if (w <= 0 || h <= 0) continue;
    const size = Math.ceil(w * depth * CHANNELS[color] / 8);
    for (let r = 0; r < h; r++) rows.push(Uint8Array.from({ length: size + 1 }, (_, i) => i ? (i * 29 + r * 53 + (i * r) % 31) & 255 : 0));
  }
  const raw = joinBytes(...rows);
  return {
    signature: Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    header: pngChunk("IHDR", joinBytes(be32(width), be32(height), [depth, color, 0, 0, interlaced ? 1 : 0])),
    palette: color === 3 ? pngChunk("PLTE", Uint8Array.from({ length: 768 }, (_, i) => i & 255).subarray(0, 3 << depth)) : new Uint8Array(0),
    raw, deflate, data: deflate(raw), end: pngChunk("IEND", new Uint8Array(0))
  };
}

export function png(parts, { data = parts.data, pieces = 1, before = [], after = [], end = parts.end, wrongCrc = -1 } = {}) {
  const step = Math.ceil(data.length / pieces), idat = [];
  for (let at = 0; at < data.length; at += step) idat.push(pngChunk("IDAT", data.subarray(at, at + step), wrongCrc === idat.length));
  return joinBytes(parts.signature, parts.header, parts.palette, ...before, ...idat, ...after, end);
}

export function jpeg(width, height, { progressive = false, restart = 0, sampling = 1 } = {}) {
  const segment = (marker, data) => [0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255, ...data];
  const color = sampling > 1;
  const across = Math.ceil(width / (8 * sampling)), down = Math.ceil(height / (8 * sampling));
  const scan = (write) => {
    const out = [];
    let held = 0, count = 0;
    const put = (value, size) => {
      for (let i = size - 1; i >= 0; i--) {
        held = (held << 1) | ((value >> i) & 1);
        if (++count < 8) continue;
        out.push(held);
        if (held === 255) out.push(0);
        held = count = 0;
      }
    };
    const align = () => { while (count) put(1, 1); };
    write(put, align, out);
    align();
    return out;
  };
  const blocks = (withAc) => scan((put, align, out) => {
    let previous = [0, 0, 0];
    const block = (component, level) => {
      const diff = level - previous[component], size = diff ? Math.floor(Math.log2(Math.abs(diff))) + 1 : 0;
      previous[component] = level;
      put(size, 4);
      if (size) put(diff < 0 ? diff + (1 << size) - 1 : diff, size);
      if (withAc) put(0, 1);
    };
    for (let mcu = 0; mcu < across * down; mcu++) {
      if (restart && mcu && mcu % restart === 0) {
        align();
        out.push(0xff, 0xd0 + ((mcu / restart - 1) & 7));
        previous = [0, 0, 0];
      }
      for (let n = 0; n < sampling * sampling; n++) block(0, (((mcu * 4 + n) * 37) % 120) - 60);
      if (color) { block(1, (mcu * 11) % 50); block(2, (mcu * 7) % 50); }
    }
  });
  const components = color ? [[1, sampling * 17], [2, 0x11], [3, 0x11]] : [[1, 0x11]];
  const head = [0xff, 0xd8,
    ...segment(0xdb, [0, ...Array(64).fill(8)]),
    ...segment(progressive ? 0xc2 : 0xc0, [8, height >> 8, height & 255, width >> 8, width & 255, components.length, ...components.flatMap(([id, factors]) => [id, factors, 0])]),
    ...segment(0xc4, [0x00, 0, 0, 0, 12, ...Array(12).fill(0), 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
    ...segment(0xc4, [0x10, 1, 1, ...Array(14).fill(0), 0, 1]),
    ...(restart ? segment(0xdd, [restart >> 8, restart & 255]) : [])];
  const start = (ids, from, to) => segment(0xda, [ids.length, ...ids.flatMap((id) => [id, 0]), from, to, 0]);
  const all = components.map(([id]) => id);
  if (!progressive) return Uint8Array.from([...head, ...start(all, 0, 63), ...blocks(true), 0xff, 0xd9]);
  const luma = Math.ceil(width / 8) * Math.ceil(height / 8);
  return Uint8Array.from([...head, ...start(all, 0, 0), ...blocks(false),
    ...start([1], 1, 63), ...scan((put) => { for (let i = 0; i < luma; i++) put(0, 1); }), 0xff, 0xd9]);
}

const part = (bytes, share) => bytes.slice(0, Math.floor(bytes.length * share));

function garbled(bytes, from, size) {
  const out = bytes.slice();
  out.fill(0xab, from, from + size);
  return out;
}

export function damagedFiles(options = {}) {
  const parts = pngParts(120, 90, options), whole = png(parts), half = parts.data.length >> 1;
  const interlaced = png(pngParts(120, 90, { ...options, interlaced: true }));
  const photo = jpeg(160, 240, { sampling: 2 }), grey = jpeg(160, 240);
  const scanAt = photo.findIndex((byte, at) => byte === 0xff && photo[at + 1] === 0xda);
  return {
    "a PNG cut off halfway": part(whole, 0.5),
    "a PNG cut off near its end": part(whole, 0.95),
    "a PNG cut off right after its header": whole.slice(0, 33),
    "an interlaced PNG cut off": part(interlaced, 0.6),
    "a PNG with garbled data": garbled(whole, whole.length >> 1, 1200),
    "a PNG with garbled data under a right checksum": png(parts, { data: garbled(parts.data, half, 1200) }),
    "a PNG missing its second data chunk": png(parts, { data: parts.data.subarray(0, half) }),
    "a PNG with a wrong checksum on an early data chunk": png(parts, { pieces: 9, wrongCrc: 3 }),
    "a PNG whose data holds too few rows": png({ ...parts, data: parts.deflate(parts.raw.subarray(0, 361 * 70)) }),
    "a JPEG cut off halfway": part(photo, 0.5),
    "a JPEG cut off at four fifths": part(photo, 0.8),
    "a grey JPEG cut off": part(grey, 0.6),
    "a JPEG with restart markers cut off": part(jpeg(160, 240, { restart: 20 }), 0.6),
    "a progressive JPEG cut off in its first pass": part(jpeg(160, 240, { progressive: true }), 0.4),
    "a JPEG cut off before its picture data": photo.slice(0, scanAt)
  };
}

export function irregularFiles(options = {}) {
  const parts = pngParts(120, 90, options), whole = png(parts), none = new Uint8Array(0);
  const wrongSum = parts.data.slice();
  wrongSum[wrongSum.length - 1] ^= 0xff;
  const note = Uint8Array.from("Comment\0hello", (char) => char.charCodeAt(0));
  const photo = jpeg(160, 240, { sampling: 2 }), restarts = jpeg(160, 240, { restart: 20 }), progressive = jpeg(160, 240, { progressive: true });
  const tables = photo.findIndex((byte, at) => byte === 0xff && photo[at + 1] === 0xc4);
  const exif = Uint8Array.of(0xff, 0xe1, 0, 12, 0x45, 0x78, 0x69, 0x66, 0, 0, 1, 2, 3, 4);
  const thumbnail = joinBytes([0xff, 0xe1, 0, 10], [0xff, 0xda, 0, 2, 0xff, 0xd9, 0, 0]);
  return {
    "a PNG": whole,
    "an interlaced PNG": png(pngParts(120, 90, { ...options, interlaced: true })),
    "a tiny interlaced PNG": png(pngParts(1, 1, { ...options, interlaced: true })),
    "a two-colour PNG": png(pngParts(121, 90, { ...options, depth: 1, color: 0 })),
    "a 16-colour palette PNG": png(pngParts(121, 90, { ...options, depth: 4, color: 3 })),
    "a 16-bit PNG with transparency": png(pngParts(60, 45, { ...options, depth: 16, color: 6 })),
    "a PNG in many data chunks": png(parts, { pieces: 9 }),
    "a PNG with bytes after its end": joinBytes(whole, new Uint8Array(50).fill(7)),
    "a PNG with no end chunk": png(parts, { end: none }),
    "a PNG cut off inside its end chunk": whole.slice(0, -6),
    "a PNG cut off in its last data checksum": png(parts, { end: none }).slice(0, -3),
    "a PNG with no data checksum": png(parts, { data: parts.data.subarray(0, -4) }),
    "a PNG with a wrong data checksum": png(parts, { data: wrongSum }),
    "a PNG with a wrong checksum on its only data chunk": png(parts, { wrongCrc: 0 }),
    "a PNG with a wrong checksum on its last data chunk": png(parts, { pieces: 9, wrongCrc: 8 }),
    "a PNG with a wrong checksum on its text": png(parts, { before: [pngChunk("tEXt", note, true)] }),
    "a PNG with unreadable colour metadata": png(parts, { before: [pngChunk("iCCP", note)] }),
    "a PNG cut off in the text after its data": joinBytes(png(parts, { end: none }), pngChunk("tEXt", note).slice(0, 12)),
    "a PNG with spare data": png({ ...parts, data: parts.deflate(joinBytes(parts.raw, new Uint8Array(500))) }),
    "a JPEG": photo,
    "a grey JPEG": jpeg(161, 241),
    "a progressive JPEG": progressive,
    "a JPEG with restart markers": restarts,
    "a JPEG with no end marker": photo.slice(0, -2),
    "a JPEG with half an end marker": photo.slice(0, -1),
    "a JPEG with restart markers and no end marker": restarts.slice(0, -2),
    "a progressive JPEG with no end marker": progressive.slice(0, -2),
    "a one-row JPEG with no end marker": jpeg(80, 8).slice(0, -2),
    "a JPEG with bytes after its end": joinBytes(photo, new Uint8Array(60).fill(7)),
    "a JPEG with zeros in place of its end marker": joinBytes(photo.slice(0, -2), new Uint8Array(60)),
    "a JPEG with fill bytes before its end marker": joinBytes(photo.slice(0, -2), [0xff, 0xff, 0xff, 0xd9]),
    "a JPEG with odd camera metadata": joinBytes(photo.slice(0, 2), exif, photo.slice(2)),
    "a JPEG with a thumbnail and no end marker": joinBytes(photo.slice(0, 2), thumbnail, photo.slice(2, -2)),
    "a JPEG with stray bytes between its segments": joinBytes(photo.slice(0, tables), [0, 0, 0], photo.slice(tables))
  };
}
