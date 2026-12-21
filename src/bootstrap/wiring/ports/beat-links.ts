import { beatLinkCopier } from "../../../features/collaboration/beat-link.ts";
import { sharedScriptKey } from "../../../../shared/shared-script.ts";
import type { SharedBeatTarget, SharedScriptIdentity } from "../../../../shared/shared-script.ts";
import { clipboard, notices } from "./effects.ts";

let source: ((beat: string) => string | null) | undefined;
let target: ((beat: SharedBeatTarget) => () => void) | undefined;
let elsewhere: ((beat: SharedBeatTarget) => Promise<boolean>) | undefined;
let release: { readonly key: string; readonly run: () => void } | null = null;

export function wireBeatLinks(link: typeof source, open: typeof target, forward: typeof elsewhere): void {
  source = link;
  target = open;
  elsewhere = forward;
  release = null;
}

const copier = () => beatLinkCopier({ link: beat => source?.(beat) ?? null, clipboard, notices });

export const beatLinks = {
  available: (beat: string): boolean => copier().available(beat),
  copy: (beat: string): void => { copier().copy(beat); }
};

export function openSharedBeat(beat: SharedBeatTarget): void {
  const opened = target?.(beat);
  release = opened ? { key: sharedScriptKey(beat), run: opened } : null;
}

export function sharedBeatRelease(script: SharedScriptIdentity): (() => void) | null {
  return release?.key === sharedScriptKey(script) ? release.run : null;
}

export function forwardSharedBeat(beat: SharedBeatTarget): Promise<boolean> {
  return elsewhere?.(beat) ?? Promise.resolve(false);
}
