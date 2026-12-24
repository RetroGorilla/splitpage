import type { OpeningProtection } from "../../application/transitions/ports.ts";

export interface DesktopDraftPorts<Draft> {
  readonly taker: (() => PromiseLike<Draft>) | null;
  readonly protect: () => OpeningProtection;
  readonly applyDraft: (draft: Draft | null, protection: OpeningProtection) => unknown;
}

export interface DesktopDraft {
  readonly resume: (current: () => boolean) => PromiseLike<unknown> | undefined;
}

export function takeDesktopDraft<Draft>(ports: DesktopDraftPorts<Draft>): DesktopDraft {
  const taker = ports.taker;
  if (!taker) return { resume: () => undefined };
  const taken: Promise<Draft | null> = Promise.resolve().then(() => taker()).catch(() => null);
  return {
    resume: (current) => {
      const protection = ports.protect();
      return taken.then((draft) => {
        if (!current()) return undefined;
        return ports.applyDraft(draft, protection);
      });
    }
  };
}
