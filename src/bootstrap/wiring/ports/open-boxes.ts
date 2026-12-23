import { finishRuledTagEdit } from "../plain-tags.ts";
import { openBoxes } from "../save-owners.ts";

export function writeOpenBoxes(): boolean {
  finishRuledTagEdit();
  openBoxes.commit();
  return !openBoxes.open();
}
