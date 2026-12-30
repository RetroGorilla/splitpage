import type { LocalFilesOwnerPorts } from "./local-files-ports.ts";
import type { OpeningProtection } from "./ports.ts";

export function createOpeningChecks({ notices, saves }: Pick<LocalFilesOwnerPorts, "notices" | "saves">) {
  function reloadUnchanged(protection: OpeningProtection): boolean {
    const refusal = protection();
    if (refusal === "edited") notices.show("The file was not reloaded because the script changed while it was being read. Your edits are still here.", "warn");
    return refusal === null;
  }
  function reopenUnchanged(name: string, protection: OpeningProtection): boolean {
    const refusal = protection();
    if (refusal === "edited" || refusal && saves.unsaved())
      notices.show(name + " was not opened again — the script on screen changed while it was being read. Your edits are still here.", "warn");
    return refusal === null;
  }
  function mayLand(name: string, chosen: OpeningProtection): boolean {
    if (!chosen.endsLaterSession?.()) return true;
    notices.show(name + " was not opened.", "warn");
    return false;
  }
  return { reloadUnchanged, reopenUnchanged, mayLand };
}
