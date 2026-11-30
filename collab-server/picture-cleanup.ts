import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isSha256Hex } from "../shared/blob-policy.ts";
import { RelayError } from "./config.ts";

export function* orphanPicturePaths(
  pictures: string, isReferenced: (sha: string) => boolean, includeUploadFiles = false
): Iterable<string> {
  for (const entry of readdirSync(pictures, { withFileTypes: true })) {
    if (entry.isFile() && (
      (includeUploadFiles && /^upload-\d+$/.test(entry.name)) ||
      (isSha256Hex(entry.name) && !isReferenced(entry.name))
    )) {
      yield join(pictures, entry.name);
    }
  }
}

export function removePictureFiles(paths: Iterable<string>): void {
  let failed = false;
  for (const path of paths) {
    try {
      rmSync(path, { force: true });
    } catch {
      failed = true;
    }
  }
  if (failed) throw new RelayError("Some unreferenced picture files could not be removed.");
}
