import { finishRuledTagEdit } from "../plain-tags.ts";
import type { OpenBoxNames } from "../../../application/editing/open-boxes.ts";
import { openBoxes } from "../save-owners.ts";

export const openBoxNames: OpenBoxNames = () => openBoxes.names();

export function writeOpenBoxes(): boolean {
  openBoxes.commit();
  if (openBoxes.open()) return false;
  // why: Save leaves Edit tag open, and the caller is about to replace the script under it
  finishRuledTagEdit();
  return true;
}
