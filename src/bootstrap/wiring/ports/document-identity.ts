import type { DocumentIdentityPorts } from "../../../application/identity/ports.ts";
import { currentHome, documentLocation } from "../location-owner.ts";
import { historyOwner } from "../history.ts";
import { documentReader, stamping } from "./document.ts";
import { showSaveAdvice } from "../effects-owner.ts";
import { presence } from "./desktop-presence.ts";
import { mintDocId, randomHexBytes } from "../../../adapters/identity/ids.ts";

export function documentIdentityPorts(): DocumentIdentityPorts {
  return {
    session: { currentDocument: documentReader.current, stampDocument: stamping.stamp },
    location: { home: currentHome, writtenOut: () => documentLocation().writtenOut(), markWrittenOut: (value) => documentLocation().markWrittenOut(value) },
    history: { copyHistory: (from, to) => historyOwner().copyHistory(from, to), historyDocumentChanged: () => historyOwner().historyDocumentChanged() },
    effects: { show: showSaveAdvice },
    desktop: { running: presence.running },
    ids: { docId: mintDocId, randomHexBytes },
    now: () => Date.now(),
    logger: { error: (error) => { if (window.console) console.error(error); } },
    channel: (name) => typeof BroadcastChannel === "function" ? new BroadcastChannel(name) as unknown as NonNullable<ReturnType<DocumentIdentityPorts["channel"]>> : null
  };
}
