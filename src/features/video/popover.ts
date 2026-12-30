import { popoverClick, popoverKeydown } from "../common/popover-routes.ts";
import type { PopoverAnswers } from "../common/popover-routes.ts";

interface VideoPopoverMount {
  readonly window: Window;
  readonly ports: PopoverAnswers;
}

export interface VideoPopoverRoutes {
  readonly click: (e: MouseEvent) => boolean;
  readonly keydown: (e: KeyboardEvent) => boolean;
  readonly dispose: () => void;
}

type Realm = Window & typeof globalThis;

export function mountVideoPopover(mount: VideoPopoverMount): VideoPopoverRoutes {
  const realm = mount.window as Realm;
  let open = true;

  return {
    click(e: MouseEvent): boolean {
      return open && popoverClick(realm, e, "video", mount.ports);
    },
    keydown(e: KeyboardEvent): boolean {
      return open && popoverKeydown(realm, e, "video", mount.ports);
    },
    dispose(): void {
      open = false;
    }
  };
}
