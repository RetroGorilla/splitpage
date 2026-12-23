export function jpegSize(bytes: Uint8Array): { w: number; h: number } {
  let i = 2;
  while (i < bytes.length - 9) {
    if (bytes[i] !== 0xFF) { i++; continue; }
    const marker = bytes[i + 1] ?? 0;
    if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
      return { h: ((bytes[i + 5] ?? 0) << 8) | (bytes[i + 6] ?? 0), w: ((bytes[i + 7] ?? 0) << 8) | (bytes[i + 8] ?? 0) };
    }
    const len = ((bytes[i + 2] ?? 0) << 8) | (bytes[i + 3] ?? 0);
    i += 2 + len;
  }
  return { w: 800, h: 450 };
}

export function safeAspect(dim?: { w: number; h: number } | null) {
  const w = dim && dim.w > 0 ? dim.w : 800;
  const h = dim && dim.h > 0 ? dim.h : 450;
  return { w: w, h: h, ratio: h / w };
}

// why: the page body is 13320 twips; the rest holds the repeated table head and a short row's text under the picture.
const PICTURE_MAX_H = 11000 * 635;

export function beatPictureSize(dim: { w: number; ratio: number }, columnDxa: number): { cx: number; cy: number } {
  const cx = Math.round(Math.min((columnDxa - 200) * 635, dim.w * 9525, PICTURE_MAX_H / dim.ratio));
  return { cx: cx, cy: Math.round(cx * dim.ratio) };
}
