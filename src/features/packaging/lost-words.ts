import { touched } from "../common/open-boxes.ts";
import type { TextBox } from "../common/open-boxes.ts";
import { createTypedDrafts, typedOrphansHtml } from "../common/typed-drafts.ts";
import type { TypedDraft } from "../common/typed-drafts.ts";
import { element } from "./parts.ts";
import type { PackagingPorts } from "./ports.ts";

const TITLE = "pk-title-text";
const NAME = "pk-tile-name";
const NOTE = "pk-tile-note";
const PUBLISH_TEXT = "pub-field";
const PUBLISH_TIME = "pub-time";
const BOXES = [TITLE, NAME, NOTE, PUBLISH_TEXT, PUBLISH_TIME];

const LABELS: Readonly<Record<string, string>> = {
  [TITLE]: "Removed title: unsaved text", [NAME]: "Removed thumbnail: unsaved name", [NOTE]: "Removed thumbnail: unsaved notes",
  [PUBLISH_TEXT]: "No longer in the script: unsaved text", [PUBLISH_TIME]: "No longer in the script: unsaved time"
};
const NOTICES: Readonly<Record<string, string>> = {
  [TITLE]: "The title was removed, so your new words were not saved.",
  [NAME]: "The thumbnail was removed, so its new name was not saved.",
  [NOTE]: "The thumbnail was removed, so its note was not saved.",
  [PUBLISH_TEXT]: "That row's source was removed from the script, so your new words were not saved.",
  [PUBLISH_TIME]: "That scene was removed from the script, so its new time was not saved."
};

export function createLostWords(document: Document, ports: Pick<PackagingPorts, "notices">,
  exists: (id: string) => boolean, boxes: () => Iterable<TextBox>) {
  const root = element(document, "div", "pk-lost");
  const drafts = createTypedDrafts(BOXES, function (draft) { ports.notices.show(NOTICES[draft.box] ?? "", "warn"); });
  let rescued = 0;

  function draw(): void {
    root.innerHTML = typedOrphansHtml(drafts.orphans(), function (draft: TypedDraft) { return LABELS[draft.box] ?? ""; });
    root.hidden = !root.firstChild;
  }

  root.addEventListener("click", function (event) {
    const button = (event.target as Element).closest('[data-action="typed-unsaved-dismiss"]');
    if (!button) return;
    drafts.drop(button.getAttribute("data-box") ?? "", button.getAttribute("data-record") ?? "");
    draw();
  });
  draw();

  return {
    root,
    rescue: function (): void {
      for (const box of boxes()) {
        const id = box.closest<HTMLElement>("[data-id]")?.dataset.id;
        const kind = BOXES.find(function (name) { return box.classList.contains(name); });
        if (!id || !kind || exists(id) || !touched(box) || !box.value.trim()) continue;
        // why: an item can come back and go again, and each time its own words have to stay
        drafts.submit(kind, id + " " + ++rescued, box.value, function () { return "gone"; });
        box.value = box.defaultValue;
        draw();
      }
    },
    clear: function (): void { drafts.clear(); draw(); }
  };
}
