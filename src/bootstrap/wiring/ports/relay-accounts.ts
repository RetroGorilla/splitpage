import { createBrowserRelayAccount } from "../../../adapters/collab/native/browser-local-store.ts";
import { desktopPort } from "../../../adapters/desktop/desktop-port.ts";

export function relayAccountsPort() {
  const desktop = desktopPort();
  return desktop ? desktop.relayAccount : createBrowserRelayAccount();
}
