import { desktopPort } from "../../../adapters/desktop/desktop-port.ts";
import type { GalleryOverlayPorts } from "../../../features/gallery/ports.ts";
import { sharedSession } from "../session-owner.ts";

let mediaIdentity: string | null = null;

export function setSharedMediaIdentity(identity: string | null): void {
  mediaIdentity = identity;
}

export const sharedMediaIdentity = (): string | null => mediaIdentity;

export const sharedMediaCaption = {
  active: sharedSession,
  desktop: () => typeof desktopPort()?.sharedMedia === "function"
};

export const sharedMedia: GalleryOverlayPorts["sharedMedia"] = {
  active: sharedSession,
  request() {
    const identity = mediaIdentity;
    const send = desktopPort()?.sharedMedia;
    return identity && send ? (operation, links) => send(identity, operation, links) : null;
  }
};
