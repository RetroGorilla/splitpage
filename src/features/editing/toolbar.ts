import { closestTarget } from "../common/dom.ts";
import { popoverClick, popoverKeydown } from "../common/popover-routes.ts";

export type FormatCommand = "bold" | "italic" | "underline";

export interface EditorToolbarPorts {
  readonly command: (button: Element) => void;
  readonly confirmLink: (wrap: Element | null) => void;
  readonly cancelLink: (wrap: Element | null) => void;
  readonly format: (cell: Element, command: FormatCommand) => void;
}

export interface EditorToolbarMount {
  readonly window: Window;
  readonly ports: EditorToolbarPorts;
}

export interface EditorToolbarRoutes {
  readonly click: (e: MouseEvent) => boolean;
  readonly keydown: (e: KeyboardEvent) => boolean;
  readonly formatKey: (e: KeyboardEvent, cell: Element) => boolean;
  readonly dispose: () => void;
}

type Realm = Window & typeof globalThis;

const FORMAT_KEYS: Readonly<Record<string, FormatCommand>> = { b: "bold", i: "italic", u: "underline" };

function formatCommandOf(key: string): FormatCommand | null {
  const k = key.toLowerCase();
  return Object.prototype.hasOwnProperty.call(FORMAT_KEYS, k) ? FORMAT_KEYS[k] ?? null : null;
}

export function mountEditorToolbar(mount: EditorToolbarMount): EditorToolbarRoutes {
  const ports = mount.ports;
  const link = { confirm: ports.confirmLink, cancel: ports.cancelLink };
  const realm = mount.window as Realm;
  let open = true;

  return {
    click(e: MouseEvent): boolean {
      if (!open) return false;
      const button = closestTarget(realm, e, ".mini-toolbar button[data-cmd]");
      if (button) { ports.command(button); return true; }
      return popoverClick(realm, e, "link", link);
    },
    keydown(e: KeyboardEvent): boolean {
      return open && popoverKeydown(realm, e, "link", link);
    },
    formatKey(e: KeyboardEvent, cell: Element): boolean {
      if (!open) return false;
      if (!(e.ctrlKey || e.metaKey)) return false;
      const command = formatCommandOf(String(e.key || ""));
      if (!command) return false;
      e.preventDefault();
      ports.format(cell, command);
      return true;
    },
    dispose(): void {
      open = false;
    }
  };
}
