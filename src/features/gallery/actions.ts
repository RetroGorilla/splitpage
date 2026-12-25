import type { ActionDefinition } from "../../application/actions.ts";
import type { VideoFiles } from "../../application/media/video-files.ts";
import type { GalleryControls } from "./ports.ts";

export function galleryActions(current: () => GalleryControls | null): ActionDefinition[] {
  return [{
    id: "annotate-picture",
    label: "Draw on picture",
    group: "Open",
    availability: () => ({ enabled: current() !== null, visible: false }),
    run: (_source, input) => {
      const at = fields("annotate-picture", input, ["rowId"], ["slot"]);
      current()?.openAnnotator(at["rowId"] as string, at["slot"] as number);
    }
  }];
}

type Fields = Readonly<Record<string, unknown>>;

function fields(id: string, input: unknown, strings: readonly string[], numbers: readonly string[]): Fields {
  if (typeof input !== "object" || input === null) throw new TypeError(`${id} needs what to open`);
  const record = input as Fields;
  for (const key of strings) {
    if (typeof record[key] !== "string") throw new TypeError(`${id} needs ${key} as text`);
  }
  for (const key of numbers) {
    if (typeof record[key] !== "number") throw new TypeError(`${id} needs ${key} as a number`);
  }
  return record;
}

export function editorOpenActions(openGalleryLink: VideoFiles["openGallery"]): ActionDefinition[] {
  return [{
    id: "open-picture-link",
    label: "Open picture link",
    group: "Open",
    availability: () => ({ enabled: true, visible: false }),
    run: (_source, input) => {
      const at = fields("open-picture-link", input, ["rowId"], ["slot"]);
      openGalleryLink(at["rowId"] as string, at["slot"] as number, at["key"]);
    }
  }];
}
