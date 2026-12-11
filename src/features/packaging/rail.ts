import { TITLE_MAX } from "../../core/document/packaging.ts";
import type { PackagingPair, PackagingTitle } from "../../core/document/packaging.ts";
import { formatDuration } from "../../core/production/timing.ts";
import { element, icon, iconButton, keepFieldFocus, pairLabel, reconcile, targetIndex } from "./parts.ts";
import type { PackagingContext } from "./parts.ts";

export interface PackagingRail {
  readonly root: HTMLElement;
  readonly render: () => void;
  readonly dispose: () => void;
}

const LONG_TITLE = 70;

function length(text: string): number {
  return Array.from(text).length;
}

function pick<T>(list: readonly T[], not: T | null): T | null {
  const choices = list.length > 1 ? list.filter(function (item) { return item !== not; }) : list;
  return choices.length ? choices[Math.floor(Math.random() * choices.length)] as T : null;
}

export function createPackagingRail(ctx: PackagingContext): PackagingRail {
  const document = ctx.document;
  const window = ctx.ports.window;
  const root = element(document, "aside", "pk-rail");
  root.setAttribute("aria-label", "Pairing");

  const stage = element(document, "section", "pk-stage");
  const stageHead = element(document, "div", "pk-head");
  const feedToggle = element(document, "div", "pk-feed-toggle");
  feedToggle.setAttribute("role", "group");
  feedToggle.setAttribute("aria-label", "Feed background");
  ["dark", "light"].forEach(function (theme) {
    const b = element(document, "button", "", theme === "dark" ? "Dark" : "Light");
    b.type = "button";
    b.dataset.feed = theme;
    feedToggle.append(b);
  });
  stageHead.append(element(document, "h2", "", "Preview"), element(document, "span", "pk-spacer"), feedToggle);
  const feed = element(document, "div", "pk-feed");
  const big = element(document, "div", "pk-card-big");
  const bigFrame = element(document, "div", "pk-card-frame");
  const bigImg = element(document, "img");
  bigImg.alt = "";
  const bigDur = element(document, "span", "pk-dur");
  bigFrame.append(bigImg, bigDur);
  const bigMeta = element(document, "div", "pk-card-meta");
  const avatar = element(document, "span", "pk-avatar", "Y");
  avatar.setAttribute("aria-hidden", "true");
  const bigText = element(document, "div");
  const bigTitle = element(document, "p", "pk-card-title");
  bigText.append(bigTitle, element(document, "div", "pk-card-channel", "Your channel"));
  bigMeta.append(avatar, bigText);
  big.append(bigFrame, bigMeta);
  const small = element(document, "div", "pk-card-small");
  const smallFrame = element(document, "div", "pk-card-frame");
  const smallImg = element(document, "img");
  smallImg.alt = "";
  const smallDur = element(document, "span", "pk-dur");
  smallFrame.append(smallImg, smallDur);
  const smallText = element(document, "div");
  const smallTitle = element(document, "p", "pk-card-title");
  smallText.append(smallTitle, element(document, "div", "pk-card-channel", "Your channel"));
  small.append(smallFrame, smallText);
  feed.append(big, small);
  const stageActions = element(document, "div", "pk-stage-actions");
  const keep = element(document, "button", "btn btn-accent pk-keep");
  keep.type = "button";
  const shuffle = element(document, "button", "btn pk-shuffle");
  shuffle.type = "button";
  shuffle.append(icon(document, "i-shuffle"), document.createTextNode("Shuffle"));
  shuffle.title = "Try another thumbnail and title";
  stageActions.append(keep, shuffle);
  stage.append(stageHead, feed, stageActions);

  const titles = element(document, "section", "pk-titles-section");
  const titlesHead = element(document, "div", "pk-head");
  const titleCount = element(document, "span", "pk-count");
  titlesHead.append(element(document, "h2", "", "Titles"), titleCount);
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
  titles.append(titlesHead, titleAdd, titleList);

  const pairs = element(document, "section", "pk-pairs-section");
  const pairsHead = element(document, "div", "pk-head");
  const pairCount = element(document, "span", "pk-count");
  pairsHead.append(element(document, "h2", "", "Kept pairs"), pairCount);
  const pairList = element(document, "ul", "pk-pairs");
  pairs.append(pairsHead, pairList);
  root.append(stage, titles, pairs);

  let theme = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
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
    if (text) { text.value = title.text; text.setAttribute("aria-label", "Title " + n); }
    const remove = row.querySelector('[data-act="remove"]');
    remove?.setAttribute("aria-label", "Remove title " + n);
    remove?.setAttribute("title", "Remove title " + n);
    charsOf(row, title.text);
  }

  function makePairRow(pair: PackagingPair): HTMLElement {
    const row = element(document, "li", "pk-pair");
    row.dataset.id = pair.id;
    const load = element(document, "button", "pk-pair-load");
    load.type = "button";
    load.title = "Show this pair in the preview";
    load.append(element(document, "span", "pk-pair-id"), element(document, "span", "pk-pair-title"));
    row.append(load, iconButton(document, "remove", "i-close", ""));
    return row;
  }

  function fillPairRow(row: HTMLElement, label: string, text: string): void {
    const id = row.querySelector(".pk-pair-id"), title = row.querySelector(".pk-pair-title");
    if (id) id.textContent = label;
    if (title) title.textContent = text;
    const remove = row.querySelector('[data-act="remove"]');
    remove?.setAttribute("aria-label", "Remove pair " + label);
    remove?.setAttribute("title", "Remove pair " + label);
  }

  const noPairs = element(document, "li", "pk-empty", "Keep a pair you like to compare it later.");

  function render(): void {
    const packaging = ctx.packaging();
    const chosen = ctx.selected();
    const thumbs = packaging ? packaging.thumbnails : [];
    const thumbIndex = thumbs.findIndex(function (t) { return t.id === chosen.thumb; });
    const thumb = thumbIndex >= 0 ? thumbs[thumbIndex] : undefined;
    const title = titleOf(chosen.title);
    feed.dataset.feed = theme;
    feedToggle.querySelectorAll<HTMLButtonElement>("[data-feed]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.dataset.feed === theme ? "true" : "false");
    });
    const url = thumb ? ctx.ports.pictures.urlFor(thumb.imageRef.sha256) : null;
    [bigImg, smallImg].forEach(function (img) {
      if (url) img.src = url;
      else img.removeAttribute("src");
      img.hidden = !url;
    });
    const duration = formatDuration(ctx.ports.readSeconds());
    bigDur.textContent = duration;
    smallDur.textContent = duration;
    [bigTitle, smallTitle].forEach(function (p) {
      p.textContent = title ? title.text : "Pick a title";
      p.classList.toggle("is-empty", !title);
    });
    const kept = !!(packaging && thumb && title && packaging.pairs.some(function (p) { return p.thumb === thumb.id && p.title === title.id; }));
    const keepText = kept ? "Already kept" : "Keep this pair";
    if (keep.textContent !== keepText) keep.replaceChildren(icon(document, kept ? "i-check" : "i-plus"), document.createTextNode(keepText));
    keep.disabled = kept || !thumb || !title;
    shuffle.disabled = !packaging || (thumbs.length < 2 && packaging.titles.length < 2);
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
    const pairItems = packaging ? packaging.pairs : [];
    pairCount.textContent = pairItems.length ? String(pairItems.length) : "";
    reconcile(pairList, pairItems, makePairRow, function (row, p) {
      fillPairRow(row, packaging ? pairLabel(packaging, p.thumb, p.title) : "", titleOf(p.title)?.text ?? "");
    }, pairItems.length ? [] : [noPairs]);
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

  function commitTitle(field: HTMLTextAreaElement): void {
    const id = field.closest<HTMLElement>(".pk-title")?.dataset.id ?? null;
    const stored = titleOf(id);
    if (!stored || !id) return;
    const text = field.value.trim();
    if (!text) {
      field.value = stored.text;
      const row = field.closest(".pk-title");
      if (row) charsOf(row, stored.text);
      return;
    }
    if (text !== stored.text) ctx.ports.writers.editTitle(id, text);
  }

  function onClick(event: MouseEvent): void {
    const target = event.target instanceof window.Element ? event.target : null;
    if (!target) return;
    const themeButton = target.closest<HTMLElement>("[data-feed]");
    if (themeButton && feedToggle.contains(themeButton)) {
      theme = themeButton.dataset.feed === "dark" ? "dark" : "light";
      render();
      return;
    }
    if (target.closest(".pk-keep")) {
      const chosen = ctx.selected();
      if (chosen.thumb && chosen.title) ctx.ports.writers.addPair(chosen.thumb, chosen.title);
      return;
    }
    if (target.closest(".pk-shuffle")) {
      const packaging = ctx.packaging();
      if (!packaging) return;
      const chosen = ctx.selected();
      const thumb = pick(packaging.thumbnails.map(function (t) { return t.id; }), chosen.thumb);
      const title = pick(packaging.titles.map(function (t) { return t.id; }), chosen.title);
      ctx.select({ thumb, title });
      return;
    }
    if (target.closest(".pk-title-add-btn")) { addTitle(); return; }
    const titleRowEl = target.closest<HTMLElement>(".pk-title");
    if (titleRowEl?.dataset.id) {
      if (target.closest('[data-act="remove"]')) ctx.ports.writers.removeTitle(titleRowEl.dataset.id);
      else if (!target.closest(".pk-title-text")) ctx.select({ title: titleRowEl.dataset.id });
      return;
    }
    const pair = target.closest<HTMLElement>(".pk-pair");
    const kept = pair?.dataset.id ? ctx.packaging()?.pairs.find(function (p) { return p.id === pair.dataset.id; }) : undefined;
    if (!kept) return;
    if (target.closest('[data-act="remove"]')) ctx.ports.writers.removePair(kept.id);
    else ctx.select({ thumb: kept.thumb, title: kept.title });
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
      if (stored) target.value = stored.text;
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

  function clearMarks(): void {
    titleList.querySelectorAll(".is-drop-target, .is-dragging").forEach(function (el) { el.classList.remove("is-drop-target", "is-dragging"); });
  }

  function onDragOver(event: DragEvent): void {
    const drag = ctx.drag();
    if (!drag || drag.kind !== "title") return;
    event.preventDefault();
    const over = event.target instanceof window.Element ? event.target.closest<HTMLElement>(".pk-title") : null;
    titleList.querySelectorAll(".is-drop-target").forEach(function (el) { el.classList.remove("is-drop-target"); });
    if (over && over.dataset.id !== drag.id) over.classList.add("is-drop-target");
  }

  function onDrop(event: DragEvent): void {
    const drag = ctx.drag();
    if (!drag || drag.kind !== "title") return;
    event.preventDefault();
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
    [titleList, "drop", onDrop as EventListener],
    [titleList, "dragend", onDragEnd]
  ];
  listeners.forEach(function ([target, type, listener]) { target.addEventListener(type, listener); });

  return {
    root,
    render,
    dispose: function () {
      listeners.forEach(function ([target, type, listener]) { target.removeEventListener(type, listener); });
      root.remove();
    }
  };
}
