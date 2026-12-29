import type { NoticePort } from "../../application/effects/ports.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import { sameScript, type OperationContext, type Operations } from "../../application/session/operation.ts";
import { rowSlots } from "../../core/document/gallery.ts";
import { closestTarget, idOf } from "../common/dom.ts";

export interface MediaRoutePorts {
  readonly document: Pick<DocumentReader, "current">;
  readonly ownership: Operations;
  readonly notices: Pick<NoticePort, "show">;
  readonly choose: () => void;
  readonly addPicture: (rowId: string, file: File, slot: number | undefined) => void;
  readonly attachFile: (rowId: string, file: File) => void;
  readonly removePicture: (rowId: string, slot: number) => void;
  readonly removeLink: (rowId: string, slot: number, key: string) => void;
  readonly openLink: (rowId: string, slot: number, key: string) => void;
}

interface MediaRoutesMount {
  readonly window: Window;
  readonly fileInput: HTMLInputElement;
  readonly ports: MediaRoutePorts;
}

export interface MediaRoutes {
  readonly pickerClick: (e: MouseEvent) => boolean;
  readonly linkClick: (e: MouseEvent) => boolean;
  readonly pick: (rowId: string) => void;
  readonly dispose: () => void;
}

type Realm = Window & typeof globalThis;

interface Replacement {
  readonly owner: OperationContext;
  readonly slot: number;
  readonly picture: string | undefined;
}

const PICKER = '[data-action="image-add"], [data-action="image-add-more"], [data-action="image-replace"]';

export function mountMediaRoutes(mount: MediaRoutesMount): MediaRoutes {
  const ports = mount.ports;
  const realm = mount.window as Realm;
  const input = mount.fileInput;
  let pending: { rowId: string; replacement?: Replacement } | null = null;
  let open = true;

  function slotOf(el: Element): number {
    return Number(el.getAttribute("data-slot")) || 0;
  }

  function pictureAt(rowId: string, slot: number): string | undefined {
    const row = ports.document.current()?.rows.find(row => row.id === rowId);
    return JSON.stringify(rowSlots(row)[slot]);
  }

  function onChange(): void {
    const file = input.files?.[0];
    const target = pending;
    pending = null;
    input.value = "";
    if (!file || !target?.rowId) return;
    const { rowId, replacement } = target;
    if (replacement) {
      if (!sameScript(ports.ownership, replacement.owner)) {
        ports.notices.show("The script changed while you were choosing a picture. Nothing was replaced.", "warn");
        return;
      }
      if (!replacement.picture || pictureAt(rowId, replacement.slot) !== replacement.picture) {
        ports.notices.show("The gallery changed while you were choosing a picture. Nothing was replaced.", "warn");
        return;
      }
    }
    if (replacement || String(file.type || "").startsWith("image/")) ports.addPicture(rowId, file, replacement?.slot);
    else ports.attachFile(rowId, file);
  }

  input.addEventListener("change", onChange);

  return {
    pickerClick(e: MouseEvent): boolean {
      if (!open) return false;
      const add = closestTarget(realm, e, PICKER);
      if (add) {
        const rowId = idOf(add);
        pending = { rowId };
        if (add.getAttribute("data-action") === "image-replace") {
          const slot = slotOf(add);
          pending.replacement = { owner: ports.ownership.capture(), slot, picture: pictureAt(rowId, slot) };
        }
        input.accept = pending.replacement ? "image/*" : "";
        ports.choose();
        return true;
      }
      const remove = closestTarget(realm, e, '[data-action="image-remove"]');
      if (remove) { ports.removePicture(idOf(remove), slotOf(remove)); return true; }
      return false;
    },
    linkClick(e: MouseEvent): boolean {
      if (!open) return false;
      const off = closestTarget(realm, e, '[data-action="gallery-link-remove"]');
      if (off) { ports.removeLink(idOf(off), slotOf(off), off.getAttribute("data-key") || ""); return true; }
      const link = closestTarget(realm, e, '[data-action="gallery-link"]');
      if (link) {
        e.preventDefault();
        ports.openLink(idOf(link), slotOf(link), link.getAttribute("data-key") || "");
        return true;
      }
      return false;
    },
    pick(rowId: string): void {
      if (!open) return;
      pending = { rowId };
      input.accept = "";
      ports.choose();
    },
    dispose(): void {
      if (!open) return;
      open = false;
      pending = null;
      input.removeEventListener("change", onChange);
    }
  };
}
