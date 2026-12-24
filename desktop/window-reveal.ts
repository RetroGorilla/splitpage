"use strict";

import type { BrowserWindow, WebContents } from "electron";

const FALLBACK_MS = 1500;
const CAPTURE_AGAIN_MS = 16;
const SMALLEST = { x: 0, y: 0, width: 1, height: 1 };

type RevealReason = "content" | "fallback" | "failed" | "dialog" | "asked";

interface Held {
  maximize: boolean;
  quiet: boolean;
  shellReady: boolean;
  painted: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  awake: Set<WebContents>;
  leftBehind: () => void;
  hurried: boolean;
}

function createWindowReveal({ focused, hidden, throttle }: {
  focused: () => BrowserWindow | null;
  hidden: boolean;
  throttle: boolean;
}) {
  const held = new Map<BrowserWindow, Held>();
  const shown: { window: number; reason: RevealReason }[] = [];
  let hurried = false;

  function forget(win: BrowserWindow): Held | undefined {
    const entry = held.get(win);
    if (!entry) return undefined;
    held.delete(win);
    clearTimeout(entry.timer);
    return entry;
  }

  // why: a window that turns up after another of its launch must not take the keys from the person typing in that one
  function show(win: BrowserWindow, { maximize, quiet, leftBehind }: Held): void {
    if (hidden) return;
    const front = quiet ? focused() : null;
    // why: a window that was never in front gets no blur to say it is not
    if (quiet) leftBehind();
    if (maximize) win.maximize();
    if (!quiet) {
      win.show();
      return;
    }
    win.showInactive();
    // why: Windows gives a window the focus as it maximizes it, so the one in front takes it straight back
    front?.moveTop();
    front?.focus();
  }

  function now(win: BrowserWindow, reason: RevealReason): void {
    const entry = forget(win);
    if (!entry || win.isDestroyed()) return;
    if (!entry.quiet) for (const other of held.values()) other.quiet = true;
    shown.push({ window: win.id, reason });
    show(win, entry);
    for (const contents of entry.awake) {
      if (throttle && !contents.isDestroyed()) contents.setBackgroundThrottling(true);
    }
  }

  // why: the person asked for this one, so no other that still waits takes the focus from it, whichever is drawn first
  function prefer(win: BrowserWindow): boolean {
    for (const [other, entry] of held) entry.quiet = other !== win;
    return held.has(win);
  }

  function hold(win: BrowserWindow, maximize: boolean, leftBehind: () => void): void {
    const entry: Held = { maximize, quiet: false, shellReady: false, painted: false, timer: undefined, awake: new Set(), leftBehind, hurried };
    held.set(win, entry);
    win.once("closed", () => { forget(win); });
    win.once("ready-to-show", () => {
      if (held.get(win) !== entry) return;
      entry.shellReady = true;
      if (entry.hurried) now(win, "asked");
      else if (entry.painted) now(win, "content");
      else entry.timer = setTimeout(() => now(win, "fallback"), FALLBACK_MS);
    });
  }

  const capture = (contents: WebContents) => contents.capturePage(SMALLEST, { stayHidden: true });

  // why: a hidden page draws only when captured, and has a surface only once throttling is lifted after it has loaded
  function wake(entry: Held, contents: WebContents): boolean {
    if (entry.awake.has(contents)) return false;
    entry.awake.add(contents);
    contents.setBackgroundThrottling(false);
    return true;
  }

  // why: the first captures of a new page fail until it has a surface, and the fallback timer ends the trying
  function draw(win: BrowserWindow, entry: Held, contents: WebContents, painted: () => void): void {
    if (held.get(win) !== entry || contents.isDestroyed()) return;
    capture(contents).then(painted, () => { setTimeout(() => draw(win, entry, contents, painted), CAPTURE_AGAIN_MS); });
  }

  // why: getting the surface while the script still loads keeps those retries from delaying the words
  function warm(win: BrowserWindow, contents: WebContents): void {
    const entry = held.get(win);
    if (entry && wake(entry, contents)) draw(win, entry, contents, () => {});
  }

  function contentReady(win: BrowserWindow, contents: WebContents): void {
    const entry = held.get(win);
    if (!entry) return;
    wake(entry, contents);
    draw(win, entry, contents, () => {
      if (held.get(win) !== entry) return;
      entry.painted = true;
      if (entry.shellReady) now(win, "content");
    });
  }

  function all(reason: RevealReason): void {
    for (const win of [...held.keys()]) now(win, reason);
  }

  // why: a second start during launch comes before the windows exist, and they must not wait for their pages either
  function hurry(on = true): void {
    hurried = on;
  }

  return { hold, prefer, warm, contentReady, now, all, hurry, waiting: (win: BrowserWindow) => held.has(win), shown: () => shown.slice() };
}

export type { createWindowReveal };

module.exports = { createWindowReveal };
