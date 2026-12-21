import { beatLinkCopier } from "../../../features/collaboration/beat-link.ts";
import type { SharedBeatTarget } from "../../../../shared/shared-script.ts";
import { clipboard, notices } from "./effects.ts";

let source: ((beat: string) => string | null) | undefined;
let target: ((beat: SharedBeatTarget) => void) | undefined;
let elsewhere: ((beat: SharedBeatTarget) => Promise<boolean>) | undefined;

export function wireBeatLinks(link: typeof source, open: typeof target, forward: typeof elsewhere): void {
  source = link;
  target = open;
  elsewhere = forward;
}

const copier = () => beatLinkCopier({ link: beat => source?.(beat) ?? null, clipboard, notices });

export const beatLinks = {
  available: (beat: string): boolean => copier().available(beat),
  copy: (beat: string): void => { copier().copy(beat); }
};

export function openSharedBeat(beat: SharedBeatTarget): void {
  target?.(beat);
}

export function forwardSharedBeat(beat: SharedBeatTarget): Promise<boolean> {
  return elsewhere?.(beat) ?? Promise.resolve(false);
}
