import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import { cellSelection, setCellSelection } from "../common/cell-selection.ts";
import type { createTagOccurrenceEditor } from "./occurrence-editor.ts";
import { caretInsideTag, editableHost, freshOccurrenceCell } from "./occurrence-dom.ts";
import { ZWSP, ZWSP_RE } from "./plain-tag-text.ts";

type OccurrenceEditor = ReturnType<typeof createTagOccurrenceEditor>;
type Edit = NonNullable<ReturnType<OccurrenceEditor["current"]>>;

function unsaved(edit: Edit | null): boolean {
  if (!edit?.draft || edit.draft.live || !edit.tag.textContent?.replace(ZWSP_RE, "").trim()) return false;
  const stored = edit.tag.ownerDocument.createElement("div");
  stored.innerHTML = edit.initial;
  const index = [...edit.cell.querySelectorAll(".tag-anchor")].indexOf(edit.tag);
  return stored.querySelectorAll(".tag-anchor")[index]?.innerHTML !== edit.tag.innerHTML;
}

function write(editor: OccurrenceEditor): void {
  const edit = editor.current();
  if (!edit || editor.composing() || !unsaved(edit)) return;
  const focused = document.activeElement;
  if (focused?.id !== "tag-edit-action" && !editableHost(edit.cell).contains(focused)) return;
  const typed = edit.tag.innerHTML, caret = cellSelection(edit.tag) ?? edit.caret;
  const tags = [...edit.cell.querySelectorAll(".tag-anchor")], index = tags.indexOf(edit.tag);
  editor.finish();
  const found = freshOccurrenceCell(edit.cell)?.querySelectorAll<HTMLElement>(".tag-anchor");
  const tag = found?.length === tags.length ? found[index] : undefined;
  if (!tag) return;
  editor.reopen(tag);
  if (editor.current()?.tag !== tag) return;
  // why: a refused name stays in the tag, and so does a typed space the stored name leaves out
  if (tag.innerHTML !== typed) tag.innerHTML = typed;
  if (caret && tag.textContent !== ZWSP) setCellSelection(tag, caret.from, caret.to);
  else caretInsideTag(tag);
}

export function occurrenceBoxes(editor: () => OccurrenceEditor | null): OpenBoxGroup {
  return {
    open: () => unsaved(editor()?.current() ?? null),
    names: () => {
      const edit = editor()?.current() ?? null;
      return unsaved(edit) ? ["the " + edit?.tag.getAttribute("data-tag-name") + " tag"] : [];
    },
    commit: () => {
      const open = editor();
      if (open) write(open);
    }
  };
}
