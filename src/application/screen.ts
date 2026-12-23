import type { Availability } from "./actions.ts";

export type Overlay = "dialog" | "launcher" | "tour" | "newtab" | "prompter" | "writer" | "shotlist";

export type Blocker = "loading" | Overlay;

export type ScreenState = Readonly<Record<Blocker, boolean>>;

const IN_FRONT_FIRST: readonly Blocker[] = Object.freeze(["loading", "dialog", "launcher", "tour", "newtab", "prompter", "writer", "shotlist"]);

export const EVERY_OVERLAY: readonly Overlay[] = Object.freeze(["dialog", "launcher", "tour", "newtab", "prompter", "writer", "shotlist"]);

export const OPENS_A_DIALOG: readonly Overlay[] = Object.freeze(["dialog", "tour"]);

export const COVERS_THE_SCRIPT: readonly Overlay[] = Object.freeze(["dialog", "launcher", "tour", "newtab", "prompter"]);

const REASONS: Readonly<Record<Blocker, string>> = Object.freeze({
  loading: "Still loading…",
  prompter: "Close Present first",
  writer: "Close the writer first",
  shotlist: "Close the shot list first",
  dialog: "Close the open dialog first",
  launcher: "Close the open dialog first",
  tour: "Finish or skip the tour first",
  newtab: "Close the New Tab page first"
});

export function everyOverlayBut(...own: readonly Overlay[]): readonly Overlay[] {
  return EVERY_OVERLAY.filter((o) => !own.includes(o));
}

export function inFront(blockers: readonly Blocker[], screen: ScreenState): Blocker | undefined {
  return IN_FRONT_FIRST.find((b) => screen[b] && blockers.includes(b));
}

const NEARER_THAN_A_SIDE_PANEL: readonly Blocker[] = Object.freeze(["loading", "dialog", "launcher", "tour", "newtab", "prompter", "shotlist"]);

export interface SidePanelEscape {
  readonly screen: ScreenState;
  readonly used: boolean;
  readonly composing: boolean;
  readonly nearerOpen: boolean;
}

export function escapeClosesSidePanel(press: SidePanelEscape): boolean {
  return !press.used && !press.composing && !press.nearerOpen && inFront(NEARER_THAN_A_SIDE_PANEL, press.screen) === undefined;
}

export function refusedBy(blocker: Blocker, reason: string): boolean {
  return reason === REASONS[blocker];
}

export function firstRefusal(screen: Availability, own: Availability): Availability {
  return screen.enabled ? own : screen;
}

export function availableUnless(blockers: readonly Blocker[], screen: ScreenState, checked?: boolean): Availability {
  const hit = inFront(blockers, screen);
  const base: Availability = hit ? { enabled: false, reason: REASONS[hit] } : { enabled: true };
  return checked === undefined ? base : { ...base, checked };
}
