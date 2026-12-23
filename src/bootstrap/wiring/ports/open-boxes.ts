import { finishRuledTagEdit } from "../plain-tags.ts";
import type { OpenBoxNames } from "../../../application/editing/open-boxes.ts";
import { openBoxes } from "../save-owners.ts";

export const openBoxNames: OpenBoxNames = () => openBoxes.names();

export function writeOpenBoxes(): boolean {
  finishRuledTagEdit();
  openBoxes.commit();
  return !openBoxes.open();
}
