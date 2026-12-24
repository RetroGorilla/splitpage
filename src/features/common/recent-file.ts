import type { NoticePort } from "../../application/effects/ports.ts";
import type { LocalFileData } from "../../application/files/local-file-access.ts";
import type { RecentFileData, RecentFiles } from "../../application/files/recent-files.ts";
import type { DocumentOpeningActivity } from "../../application/transitions/ports.ts";
import type { DocumentOpening } from "../../application/transitions/sources.ts";

interface RecentOpenPorts {
  readonly recents: Pick<RecentFiles, "routeOpen" | "read" | "openFailed">;
  readonly recentHandle: (entry: RecentFileData) => { readonly getFile: () => Promise<LocalFileData> };
  readonly opening: DocumentOpening;
  readonly openingActivity: Pick<DocumentOpeningActivity, "protect">;
  readonly notices: Pick<NoticePort, "show">;
}

export async function openRecentInTab({ recents, recentHandle, opening, openingActivity, notices }: RecentOpenPorts, fileId: string, shared: boolean, current: () => boolean, refresh?: () => void) {
  const protection = openingActivity.protect();
  try {
    const route = await recents.routeOpen({ kind: shared ? "shared" : "file", fileId });
    if (!current()) return;
    if (route?.where !== "this-tab") { refresh?.(); return; }
    const entry = await recents.read(fileId);
    if (!current()) return;
    if (!entry) throw new Error("The recent file is unavailable.");
    const handle = recentHandle(entry);
    const read = async () => {
      const file = await handle.getFile();
      return current() ? file : null;
    };
    if (await opening.open({ kind: "file", read, handle, protection }) === false && current()) recents.openFailed();
  } catch {
    if (!current()) return;
    recents.openFailed();
    const missing = "That file isn't there any more — it may have been moved or deleted.";
    notices.show(shared ? "Could not reopen this shared script. Check that its local copy is still on this device." :
      missing + (refresh ? " Use × to take it off this list." : ""), "warn");
    refresh?.();
  }
}
