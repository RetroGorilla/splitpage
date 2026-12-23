import { startEffects } from "./wiring/effects-owner.ts";
import { createShareClipboard } from "../features/clipboard/share-text.ts";
import { createMenuItemText } from "../features/file-menu/item-text.ts";
import { createToasts } from "../features/notices/toasts.ts";

export function startPageEffects(window: Window): () => void {
  const toasts = createToasts(window);
  return startEffects({
    notices: toasts,
    showAdvisory: toasts.showAdvisory,
    menuItems: createMenuItemText(),
    clipboard: createShareClipboard(window)
  });
}
