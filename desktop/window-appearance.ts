"use strict";

import type { Display, NativeTheme, Rectangle } from "electron";
import type * as NodePath from "node:path";
import type * as NodeFs from "node:fs";

const path: typeof NodePath = require("node:path");
const fs: typeof NodeFs = require("node:fs");

function createThemeChoice({ filePath }: { filePath: () => string }) {
  function read() {
    try {
      const mode = (JSON.parse(fs.readFileSync(filePath(), "utf8")) as { theme?: unknown }).theme;
      return mode === "light" || mode === "dark" ? mode : "system";
    } catch { return "system"; }
  }

  function write(mode: NativeTheme["themeSource"]) {
    if (read() === mode) return;
    try {
      fs.mkdirSync(path.dirname(filePath()), { recursive: true });
      fs.writeFileSync(filePath(), JSON.stringify({ theme: mode }), "utf8");
    } catch { }
  }

  return { read, write };
}

function backgroundColorFor(dark: boolean) {
  return dark ? "#0F0E0C" : "#F1F0ED";
}

function titleBarOverlayFor(dark: boolean, height: number) {
  return dark
    ? { color: "#0F0E0C", symbolColor: "#ECEBE7", height }
    : { color: "#F1F0ED", symbolColor: "#171613", height };
}

const TITLE_BAR_HALF = 18;
const TITLE_BAR_GRIP = 100;
const USABLE_CONTENT = 100;
const CAPTION_BUTTONS_WIDTH = 140;

function reachableBounds(b: Rectangle | null | undefined, displays: Pick<Display, "workArea">[]) {
  if (!b || typeof b.x !== "number" || !displays.length) return null;
  // why: the caption buttons at the right end of the title bar cannot be dragged, so they do not count as reachable
  const reachable = displays.some(({ workArea: a }) =>
    Math.min(b.x + b.width - CAPTION_BUTTONS_WIDTH, a.x + a.width) - Math.max(b.x, a.x) >= TITLE_BAR_GRIP &&
    b.y >= a.y - TITLE_BAR_HALF && b.y + 2 * TITLE_BAR_HALF + USABLE_CONTENT <= a.y + a.height);
  if (reachable) return b;
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  const distance = (a: Rectangle) => Math.hypot(Math.max(a.x - x, 0, x - a.x - a.width), Math.max(a.y - y, 0, y - a.y - a.height));
  const nearest = displays.map((d) => d.workArea).reduce((best, a) => distance(a) < distance(best) ? a : best);
  return tornOffBounds(b, b, nearest);
}

// why: a fractional display scale reads a window back a pixel off, which saved each start would grow it without end
function boundsToSave(now: Rectangle, seen: Rectangle, saved: Rectangle | null) {
  const same = (key: keyof Rectangle) => Math.abs(now[key] - seen[key]) <= 1;
  if (same("x") && same("y") && same("width") && same("height")) return { saved, seen };
  if (!saved) return { saved: now, seen: now };
  const pick = (kept: Rectangle, key: keyof Rectangle) => same(key) ? kept[key] : now[key];
  // why: a pixel left out here stays in the baseline, so that many small moves add up to one that is saved
  const merged = (kept: Rectangle) => ({ x: pick(kept, "x"), y: pick(kept, "y"), width: pick(kept, "width"), height: pick(kept, "height") });
  return { saved: merged(saved), seen: merged(seen) };
}

function tabArea(content: Pick<Rectangle, "width" | "height">, fullScreen: boolean, stripHeight: number): Rectangle {
  const top = fullScreen ? 0 : stripHeight;
  return { x: 0, y: top, width: content.width, height: Math.max(0, content.height - top) };
}

function tornOffBounds(size: Pick<Rectangle, "width" | "height">, point: Pick<Rectangle, "x" | "y">, area: Rectangle) {
  const width = Math.min(size.width, area.width);
  const height = Math.min(size.height, area.height);
  return {
    x: Math.round(Math.max(area.x, Math.min(point.x, area.x + area.width - width))),
    y: Math.round(Math.max(area.y, Math.min(point.y, area.y + area.height - height))),
    width,
    height
  };
}

export type { createThemeChoice, backgroundColorFor, titleBarOverlayFor, reachableBounds, boundsToSave, tabArea, tornOffBounds };

module.exports = { createThemeChoice, backgroundColorFor, titleBarOverlayFor, reachableBounds, boundsToSave, tabArea, tornOffBounds };
