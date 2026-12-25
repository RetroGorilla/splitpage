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
