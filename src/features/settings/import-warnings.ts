import type { AppDataPorts } from "./ports.ts";

type ImportResult = Awaited<ReturnType<AppDataPorts["history"]["importBundle"]>>;

export function appDataPlural(n: number, one: string, many: string) {
  return n + " " + (n === 1 ? one : many);
}

export function warnOfImport(notices: AppDataPorts["notices"], h: ImportResult): string | null {
  let warning: string | null = null;
  function add(text: string) {
    warning = warning ? warning + " " + text : text;
    notices.show(warning, "warn", true);
  }
  if (h.failed || h.code) {
    add(h.code === "quota"
      ? "Import stopped — storage is full. " + appDataPlural(h.failed, "snapshot was", "snapshots were") + " not imported."
      : "Some app data could not be imported: " + appDataPlural(h.failed, "snapshot", "snapshots") + ". Details are in the console.");
  }
  if (h.evicted) {
    add(appDataPlural(h.evicted, "older version was", "older versions were") + " removed from Version history to make room for the import.");
  }
  const badImages = h.blobs.refused.length + h.blobs.failed.length;
  if (badImages) {
    add(appDataPlural(badImages, "image", "images") + " in that file could not be imported" +
      " — the snapshots that use " + (badImages === 1 ? "it" : "them") + " will show a placeholder." +
      " Details are in the console.");
  }
  return warning;
}
