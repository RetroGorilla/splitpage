import { TITLE_MAX } from "../../core/document/packaging.ts";
import type { PackagingTitle } from "../../core/document/packaging.ts";
import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import { boxName, openBoxGroup, showStored, touched } from "../common/open-boxes.ts";
import type { TextBox } from "../common/open-boxes.ts";
import { replacing } from "../common/same-box.ts";
import { element, icon, iconButton, keepFieldFocus, reconcile, targetIndex } from "./parts.ts";
import type { PackagingContext } from "./parts.ts";

export interface PackagingTitles {
  readonly root: HTMLElement;
  readonly render: () => void;
  readonly boxes: OpenBoxGroup;
  readonly clear: () => void;
  readonly dispose: () => void;
}

const LONG_TITLE = 70;

function length(text: string): number {
  return Array.from(text).length;
}

export function createPackagingTitles(ctx: PackagingContext): PackagingTitles {
  const document = ctx.document;
  const window = ctx.ports.window;
  const root = element(document, "section", "pk-titles-section");
  root.setAttribute("aria-label", "Titles");

  const head = element(document, "div", "pk-head");
  const titleCount = element(document, "span", "pk-count");
  head.append(element(document, "h2", "", "Titles"), titleCount);
  const hint = element(document, "p", "pk-hint",
    "Click one to try it in the preview, drag to reorder, or drop it onto a thumbnail.");
  const titleAdd = element(document, "div", "pk-title-add");
  const titleInput = element(document, "input", "pk-title-input");
  titleInput.type = "text";
  titleInput.maxLength = TITLE_MAX;
  titleInput.placeholder = "Write a title and press Enter";
  titleInput.setAttribute("aria-label", "New title");
  titleInput.dataset.input = "new-title";
  const titleAddButton = element(document, "button", "btn pk-title-add-btn");
  titleAddButton.type = "button";
  titleAddButton.append(icon(document, "i-plus"), document.createTextNode("Add"));
  titleAdd.append(titleInput, titleAddButton);
  const titleList = element(document, "ul", "pk-title-list");
  root.append(head, hint, titleAdd, titleList);

  let listed: unknown = null;

  function titleOf(id: string | null): PackagingTitle | null {
    return ctx.packaging()?.titles.find(function (t) { return t.id === id; }) ?? null;
  }

  function charsOf(row: Element, text: string): void {
    const chars = row.querySelector(".pk-chars");
    if (!chars) return;
    const n = length(text);
    chars.textContent = String(n);
    chars.classList.toggle("is-long", n > LONG_TITLE);
    chars.setAttribute("title", n > LONG_TITLE ? "Long titles get cut off in feeds" : "Characters, out of " + TITLE_MAX);
  }

  function makeTitleRow(title: PackagingTitle): HTMLElement {
    const row = element(document, "li", "pk-title");
    row.dataset.id = title.id;
    row.draggable = true;
    const text = element(document, "textarea", "pk-title-text");
    text.rows = 1;
    text.maxLength = TITLE_MAX;
    text.dataset.input = "title";
    text.spellcheck = true;
    row.append(icon(document, "i-grip", "pk-icon pk-grip"), element(document, "span", "pk-title-num"), text,
      element(document, "span", "pk-chars"), iconButton(document, "remove", "i-trash", "", "pk-icon-btn is-danger"));
    return row;
  }

  function fillTitleRow(row: HTMLElement, title: PackagingTitle, index: number, selected: boolean): void {
    const n = String(index + 1);
    row.classList.toggle("is-selected", selected);
    const number = row.querySelector(".pk-title-num");
    if (number) number.textContent = n;
    const text = row.querySelector<HTMLTextAreaElement>(".pk-title-text");
    if (text) { showStored(text, title.text); text.setAttribute("aria-label", "Title " + n); }
    const remove = row.querySelector('[data-act="remove"]');
    remove?.setAttribute("aria-label", "Remove title " + n);
    remove?.setAttribute("title", "Remove title " + n);
    charsOf(row, text?.value ?? title.text);
  }

  function render(): void {
    const packaging = ctx.packaging();
    const title = titleOf(ctx.selected().title);
    if (listed === packaging && listed) {
      titleList.querySelectorAll<HTMLElement>(".pk-title").forEach(function (row) {
        row.classList.toggle("is-selected", !!title && row.dataset.id === title.id);
      });
      return;
    }
    listed = packaging;
    const titleItems = packaging ? packaging.titles : [];
    titleCount.textContent = titleItems.length ? String(titleItems.length) : "";
    keepFieldFocus(titleList, function () {
      reconcile(titleList, titleItems, makeTitleRow, function (row, t, i) { fillTitleRow(row, t, i, !!title && t.id === title.id); });
    });
  }

  function addTitle(): void {
    const text = titleInput.value.trim();
    if (!text) return;
    if (!ctx.ports.writers.addTitle(text)) return;
    titleInput.value = "";
    const list = ctx.packaging()?.titles ?? [];
    const added = list[list.length - 1];
    if (added) ctx.select({ title: added.id });
  }

  function restoreTitle(field: TextBox, stored: PackagingTitle): void {
    field.value = stored.text;
    const row = field.closest(".pk-title");
    if (row) charsOf(row, stored.text);
  }

  function commitTitle(field: TextBox): void {
    if (!touched(field)) return;
    const id = field.closest<HTMLElement>(".pk-title")?.dataset.id ?? null;
    const stored = titleOf(id);
    if (!stored || !id) return;
    const text = field.value.trim();
    if (!text) {
      restoreTitle(field, stored);
      return;
    }
    if (text !== stored.text) {
      const told = replacing(field, ctx.ports.collaboration.snapshot().active ? stored.text : null, ctx.ports.notices, text);
      if (!ctx.ports.writers.editTitle(id, text)) return;
      told();
    }
    field.defaultValue = field.value;
  }

  const boxes = openBoxGroup<TextBox>(
    { boxes: () => [titleInput], adds: true, name: () => boxName("the new title", "", "Packaging"), commit: addTitle },
    { boxes: () => titleList.querySelectorAll<TextBox>(".pk-title-text"),
      name: box => boxName("the title", titleOf(box.closest<HTMLElement>(".pk-title")?.dataset.id ?? null)?.text, "Packaging"), commit: commitTitle }
  );

  function onClick(event: MouseEvent): void {
    const target = event.target instanceof window.Element ? event.target : null;
    if (!target) return;
    if (target.closest(".pk-title-add-btn")) { addTitle(); return; }
    const titleRowEl = target.closest<HTMLElement>(".pk-title");
    if (!titleRowEl?.dataset.id) return;
    if (target.closest('[data-act="remove"]')) ctx.ports.writers.removeTitle(titleRowEl.dataset.id);
    else if (!target.closest(".pk-title-text")) ctx.select({ title: titleRowEl.dataset.id });
  }

  function onFocusIn(event: FocusEvent): void {
    const id = event.target instanceof window.Element && event.target.matches(".pk-title-text") ? event.target.closest<HTMLElement>(".pk-title")?.dataset.id : undefined;
    if (id && id !== ctx.selected().title) ctx.select({ title: id });
  }

  function onInput(event: Event): void {
    const field = event.target instanceof window.HTMLTextAreaElement && event.target.matches(".pk-title-text") ? event.target : null;
    const row = field?.closest(".pk-title");
    if (field && row) charsOf(row, field.value);
  }

  function onFocusOut(event: FocusEvent): void {
    if (event.target instanceof window.HTMLTextAreaElement && event.target.matches(".pk-title-text")) commitTitle(event.target);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    const target = event.target;
    if (target === titleInput && event.key === "Enter") {
      event.preventDefault();
      addTitle();
      return;
    }
    if (!(target instanceof window.HTMLTextAreaElement) || !target.matches(".pk-title-text")) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      commitTitle(target);
      const active = document.activeElement;
      if (active instanceof window.HTMLElement && active.matches(".pk-title-text")) active.blur();
    } else if (event.key === "Escape") {
      const stored = titleOf(target.closest<HTMLElement>(".pk-title")?.dataset.id ?? null);
      if (stored) restoreTitle(target, stored);
      target.blur();
    }
  }

  function onDragStart(event: DragEvent): void {
    const target = event.target instanceof window.Element ? event.target : null;
    if (!target || target.matches(".pk-title-text")) return;
    const row = target.closest<HTMLElement>(".pk-title");
    if (!row?.dataset.id) return;
    ctx.setDrag({ kind: "title", id: row.dataset.id });
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", "title");
    }
    row.classList.add("is-dragging");
  }

  function clearDropTargets(): void {
    titleList.querySelectorAll(".is-drop-target").forEach(function (el) { el.classList.remove("is-drop-target"); });
  }

  function clearMarks(): void {
    titleList.querySelectorAll(".is-drop-target, .is-dragging").forEach(function (el) { el.classList.remove("is-drop-target", "is-dragging"); });
  }

  function onDragOver(event: DragEvent): void {
    const drag = ctx.drag();
    if (!drag || drag.kind !== "title") return;
    event.preventDefault();
    const over = event.target instanceof window.Element ? event.target.closest<HTMLElement>(".pk-title") : null;
    clearDropTargets();
    if (over && over.dataset.id !== drag.id) over.classList.add("is-drop-target");
  }

  function onDragLeave(event: DragEvent): void {
    const to = event.relatedTarget;
    if (!(to instanceof window.Node) || !titleList.contains(to)) clearDropTargets();
  }

  function onDrop(event: DragEvent): void {
    const drag = ctx.drag();
    if (!drag || drag.kind !== "title") return;
    event.preventDefault();
    event.stopPropagation();
    ctx.setDrag(null);
    clearMarks();
    const over = event.target instanceof window.Element ? event.target.closest<HTMLElement>(".pk-title") : null;
    const ids = (ctx.packaging()?.titles ?? []).map(function (t) { return t.id; });
    const to = targetIndex(ids, drag.id, over?.dataset.id ?? null);
    if (to >= 0) ctx.ports.writers.moveTitle(drag.id, to);
  }

  function onDragEnd(): void {
    ctx.setDrag(null);
    clearMarks();
  }

  const listeners: [EventTarget, string, EventListener][] = [
    [root, "click", onClick as EventListener],
    [root, "focusin", onFocusIn as EventListener],
    [root, "input", onInput],
    [root, "focusout", onFocusOut as EventListener],
    [root, "keydown", onKeyDown as EventListener],
    [titleList, "dragstart", onDragStart as EventListener],
    [titleList, "dragover", onDragOver as EventListener],
    [titleList, "dragleave", onDragLeave as EventListener],
    [titleList, "drop", onDrop as EventListener],
    [titleList, "dragend", onDragEnd]
  ];
  listeners.forEach(function ([target, type, listener]) { target.addEventListener(type, listener); });

  return {
    root,
    render,
    boxes,
    clear: function () { for (const box of root.querySelectorAll<TextBox>("input, textarea")) box.value = box.defaultValue; },
    dispose: function () {
      listeners.forEach(function ([target, type, listener]) { target.removeEventListener(type, listener); });
      root.remove();
    }
  };
}
