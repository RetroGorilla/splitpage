import type { EffectPorts, Notice, NoticeChoice, NoticeKind } from "../../application/effects/ports.ts";
import { imagesLeftOutText } from "../../application/export/diagnostics.ts";

type PageEffectPorts = EffectPorts<Element> & { readonly showAdvisory?: (message: string) => void };

let started: PageEffectPorts | null = null;
let stopped = false;

function running(): EffectPorts<Element> {
  if (!started) throw new Error("The notice, menu-item and clipboard ports are not started yet");
  return started;
}

export function startEffects(ports: PageEffectPorts): () => void {
  if (started) throw new Error("The notice, menu-item and clipboard ports are already started; stop them first");
  started = ports;
  stopped = false;
  return function () {
    if (started !== ports) return;
    dismissSaveAdvice();
    started = null;
    stopped = true;
  };
}

export function effectsStarted(): boolean {
  return started !== null;
}

const NO_NOTICE: Notice = Object.freeze({ isConnected: false, dismiss: () => {}, removeEventListener: () => {} });

export function showToast(message: string, kind?: NoticeKind, sticky?: boolean): Notice {
  return running().notices.show(message, kind, sticky);
}

// why: these notices wait for Version history to answer, and the app may have stopped in the meantime
export function showLateToast(message: string, kind?: NoticeKind, sticky?: boolean): Notice {
  return stopped && !started ? NO_NOTICE : showToast(message, kind, sticky);
}

const saveAdvice = new Set<Notice>();

export function showSaveAdvice(message: string, kind?: NoticeKind, sticky?: boolean): Notice {
  const notice = showToast(message, kind, sticky);
  if (sticky) saveAdvice.add(notice);
  return notice;
}

export function dismissSaveAdvice(): void {
  for (const notice of saveAdvice) notice.dismiss();
  saveAdvice.clear();
}

export function showAdvisory(message: string): void {
  started?.showAdvisory?.(message);
}

export function warnImagesLeftOut(count: number, name: string): void {
  if (!count) return;
  showToast(imagesLeftOutText(count, name), "warn");
}

export function showActionToast(message: string, kind: NoticeKind | undefined, label: string, onAction: () => void, sticky?: boolean, also?: NoticeChoice): Notice {
  return running().notices.showAction(message, kind, label, onAction, sticky, also);
}

export function setMenuItemLabel(item: Element | null | undefined, text: string): void {
  if (stopped && !started) return;
  running().menuItems.setLabel(item, text);
}

export function setMenuItemReason(item: Element | null | undefined, reason: string): void {
  if (stopped && !started) return;
  running().menuItems.setReason(item, reason);
}

export function copyShareText(text: string): Promise<boolean> {
  return running().clipboard.copyText(text);
}
