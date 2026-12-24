import { revealInside, topFitting, visibleView } from "../common/visible-view.ts";
import { fileConflictTarget, onFileConflictChoice } from "../common/dialog-focus.ts";
import { TAG_CATEGORIES, tagCategory } from "../../core/production/looks.ts";
import { codePointPrefix, escapeHtml } from "../../core/document/text-policy.ts";
import { normalizeTagName, registryKey } from "../../core/document/tags.ts";
import type { TagCategoryId } from "../../core/document/tags.ts";
import { rankTagSuggestions, tagPickOutcome } from "../../core/production/tag-field.ts";
import type { RankedTagSuggestion, TagPickOutcome } from "../../core/production/tag-field.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";
import { tagCategoryMarkHtml } from "./category-mark.ts";

export interface TagFieldItem {
  readonly cat: TagCategoryId;
  readonly name: string;
  readonly mentions: number;
}

export interface TagFieldPick {
  readonly cat: TagCategoryId;
  readonly name: string;
}

export interface TagFieldMemory {
  lastCat: TagCategoryId;
  readonly recent: Map<string, number>;
}

export interface TagFieldRequest {
  readonly words: string;
  readonly others: number;
  readonly anchor: () => DOMRect | null;
  readonly wordsFor?: (name: string) => string;
  readonly current?: TagFieldPick | null;
  readonly refuses?: (pick: TagFieldPick) => string | null;
}

export interface TagFieldPorts {
  readonly items: () => readonly TagFieldItem[];
  readonly apply: (pick: TagFieldPick, all: boolean) => boolean;
  readonly close: (restore: boolean) => void;
  readonly memory: TagFieldMemory;
  readonly clock: () => number;
}

export interface TagFieldHandle {
  readonly element: HTMLElement;
  readonly close: (restore: boolean) => void;
  readonly refresh: () => void;
}

type ShownItem = TagFieldItem & { readonly recent: number };
type FieldRow =
  | { readonly kind: "item"; readonly ranked: RankedTagSuggestion<ShownItem>; readonly outcome: TagPickOutcome; readonly blocked: string | null }
  | { readonly kind: "new"; readonly cat: TagCategoryId; readonly blocked: string | null };

const LIMIT = 6;
const NAME_MAX = 80;
const TITLE_MAX = 40;

export function createTagFieldMemory(): TagFieldMemory {
  return { lastCat: "prop", recent: new Map() };
}

function quote(text: string): string {
  return "“" + escapeHtml(text) + "”";
}

function highlightMatch(name: string, typed: string): string {
  const q = normalizeTagName(typed);
  if (!q) return escapeHtml(name);
  const lower = name.toLowerCase();
  let at = lower.indexOf(q);
  for (let i = 1; i < lower.length; i++) {
    if (/[\s\-']/.test(lower.charAt(i - 1)) && lower.startsWith(q, i)) { at = i; break; }
  }
  if (lower.startsWith(q)) at = 0;
  if (at < 0) return escapeHtml(name);
  return escapeHtml(name.slice(0, at)) + "<b>" + escapeHtml(name.slice(at, at + q.length)) + "</b>" + escapeHtml(name.slice(at + q.length));
}

export function tagListNameHtml(cat: TagCategoryId, name: string, typed: string): string {
  return '<span class="tag-sample" data-tag-cat="' + cat + '">' + highlightMatch(name, typed) + "</span>";
}

export function tagListMentions(mentions: number): string {
  return mentions ? mentions + " in script" : "not in script yet";
}

function blockedAttrs(blocked: string | null): string {
  return blocked === null ? "" : ' aria-disabled="true" title="This ' + escapeHtml(blocked) + '."';
}

export function tagListItemHtml(index: number, on: boolean, cat: TagCategoryId, nameHtml: string, sub: string, blocked: string | null = null): string {
  return '<li class="tag-field-row' + (on ? " is-on" : "") + (blocked !== null ? " is-blocked" : "") + '" role="option" aria-selected="' + on +
    '"' + blockedAttrs(blocked) + ' data-index="' + index + '"><span class="tag-field-name">' + nameHtml + "</span>" +
    '<span class="tag-field-meta"><span class="tag-field-cat">' + tagCategoryMarkHtml(cat) + "</span><span>" + sub + "</span></span></li>";
}

export function tagListNewHtml(index: number, on: boolean, cat: TagCategoryId, typed: string): string {
  const label = "New " + (tagCategory(cat)?.label ?? "") + " “" + typed + "”";
  const name = '<span class="tag-field-plus" aria-hidden="true">+</span>New “<b>' + escapeHtml(typed) + "</b>”";
  return '<li class="tag-field-row tag-field-new' + (on ? " is-on" : "") + '" role="option" aria-selected="' + on +
    '" aria-label="' + escapeHtml(label) + '" data-tag-cat="' + cat + '" data-index="' + index + '"><span class="tag-field-name">' + name +
    '</span><span class="tag-field-meta"><span class="tag-field-cat">' + tagCategoryMarkHtml(cat) + "</span></span></li>";
}

function categoryRowHtml(index: number, on: boolean, cat: TagCategoryId, typed: string, blocked: string | null): string {
  const label = "New " + (tagCategory(cat)?.label ?? "") + " “" + typed + "”";
  return '<li class="tag-field-row tag-field-new tag-field-catrow' + (on ? " is-on" : "") + (blocked !== null ? " is-blocked" : "") +
    '" role="option" aria-selected="' + on + '" aria-label="' + escapeHtml(label) + '"' + blockedAttrs(blocked) + ' data-tag-cat="' + cat +
    '" data-index="' + index + '"><span class="tag-field-plus" aria-hidden="true">+</span><span class="tag-field-cat">' +
    tagCategoryMarkHtml(cat) + "</span></li>";
}

function markChosen(input: HTMLInputElement, part: HTMLElement, selector: string, id: string): void {
  const chosen = part.querySelector<HTMLElement>(selector);
  if (!chosen) { input.removeAttribute("aria-activedescendant"); return; }
  chosen.id = id;
  input.setAttribute("aria-activedescendant", id);
  revealInside(part, chosen);
}

export function openTagField(doc: Document, ports: TagFieldPorts, request: TagFieldRequest): TagFieldHandle | null {
  const win = doc.defaultView;
  if (!win) return null;
  const words = request.words;
  const wordsFor = (name: string): string => request.wordsFor?.(name) ?? words;
  const readItems = (): readonly ShownItem[] => ports.items().map(item => ({ ...item, recent: ports.memory.recent.get(registryKey(item.cat, item.name)) ?? 0 }));
  let items = readItems();
  const current = request.current ?? null;
  const startCat = current?.cat ?? ports.memory.lastCat;
  const state = {
    typed: codePointPrefix(current ? current.name : words, NAME_MAX), touched: false, noGhost: false, hi: -1, ghost: false,
    rows: [] as FieldRow[], cats: current !== null, catAt: Math.max(0, TAG_CATEGORIES.findIndex(c => c.id === current?.cat))
  };
  const root = doc.createElement("div");
  root.className = current ? "tag-field is-change" : "tag-field";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", current ? "Change the tag" : "Tag as");
  const title = words.length > TITLE_MAX ? codePointPrefix(words, TITLE_MAX - 1) + "…" : words;
  root.innerHTML = (current ? "" : '<div class="tag-field-head"><span class="tag-field-title">Tag <b>' + quote(title) + "</b> as</span></div>") +
    '<div class="tag-field-inputwrap"><div class="tag-field-ghost" aria-hidden="true"></div>' +
    '<input class="tag-field-input" type="text" autocomplete="off" spellcheck="false" placeholder="Item name" role="combobox" aria-expanded="true" aria-autocomplete="both" aria-label="Item name"></div>' +
    '<ul class="tag-field-list" role="listbox"></ul><div class="tag-field-cats" role="group" aria-label="Category" hidden></div>' +
    '<div class="tag-field-foot"><label class="tag-field-all" hidden><input type="checkbox"><span></span></label><div class="tag-field-keys"></div></div>';
  const input = root.querySelector(".tag-field-input") as HTMLInputElement;
  const ghostEl = root.querySelector(".tag-field-ghost") as HTMLElement;
  const list = root.querySelector(".tag-field-list") as HTMLElement;
  const catsEl = root.querySelector(".tag-field-cats") as HTMLElement;
  const keysEl = root.querySelector(".tag-field-keys") as HTMLElement;
  const allLabel = root.querySelector(".tag-field-all") as HTMLElement;
  const allBox = allLabel.querySelector("input") as HTMLInputElement;
  list.id = "tag-field-list";
  catsEl.id = "tag-field-cats";
  input.setAttribute("aria-controls", list.id);
  input.value = state.typed;
  allLabel.hidden = request.others < 1;
  (allLabel.querySelector("span") as HTMLElement).textContent = request.others === 1
    ? "Also tag the other “" + words + "” in the script"
    : "Also tag the other " + request.others + " mentions of “" + words + "”";
  doc.body.appendChild(root);

  const life = createViewLifetime(win, () => true);
  life.release(onFileConflictChoice(root, () => { finish(false); }));
  let open = true;

  function isCurrent(cat: TagCategoryId, name: string): boolean {
    return current !== null && current.cat === cat && normalizeTagName(name) === normalizeTagName(current.name);
  }

  function blockOf(pick: TagFieldPick): string | null {
    return isCurrent(pick.cat, pick.name) ? null : request.refuses?.(pick) ?? null;
  }

  function catPick(at: number): TagFieldPick | null {
    const cat = TAG_CATEGORIES[at]?.id;
    const typed = state.typed.trim();
    if (!cat || !typed) return null;
    const known = items.find(item => item.cat === cat && normalizeTagName(item.name) === normalizeTagName(typed));
    return { cat, name: known?.name ?? typed };
  }

  function catBlock(at: number): string | null {
    const pick = catPick(at);
    return pick ? blockOf(pick) : "needs a name";
  }

  function catBlocked(at: number): boolean {
    return catBlock(at) !== null;
  }

  function catsHtml(): string {
    return TAG_CATEGORIES.map((c, i) => {
      const on = i === state.catAt, block = catBlock(i);
      const why = block === null ? "" : ' aria-disabled="true" title="This ' + escapeHtml(block) + '."';
      return '<button type="button" class="tag-field-kind' + (on ? " is-on" : "") + (block !== null ? " is-blocked" : "") + '" data-tag-cat="' + c.id +
        '" aria-pressed="' + on + '"' + why + ' tabindex="-1">' + tagCategoryMarkHtml(c.id) +
        (c.id === current?.cat ? '<span class="tag-field-now">now</span>' : "") + "</button>";
    }).join("");
  }

  function stepCat(back: boolean): void {
    const count = TAG_CATEGORIES.length;
    for (let n = 1; n <= count; n++) {
      const at = (state.catAt + (back ? count - n : n)) % count;
      if (!catBlocked(at)) { state.catAt = at; break; }
    }
    render();
  }

  function newRow(cat: TagCategoryId): FieldRow {
    const name = state.typed.trim();
    return { kind: "new", cat, blocked: blockOf({ cat, name }) };
  }

  function compute(): void {
    const q = normalizeTagName(state.typed);
    const rows: FieldRow[] = rankTagSuggestions(items, state.typed, LIMIT).map(ranked => {
      const outcome = tagPickOutcome(wordsFor(ranked.item.name), ranked.item.cat, ranked.item.name);
      return { kind: "item" as const, ranked, outcome, blocked: blockOf({ cat: ranked.item.cat, name: ranked.item.name }) };
    });
    if (q) TAG_CATEGORIES.forEach(c => { rows.push(newRow(c.id)); });
    state.rows = rows;
    const usable = rows.findIndex(row => row.kind === "item" && row.ranked.group === "same" && !row.blocked);
    const exact = usable !== -1 ? usable : rows.findIndex(row => row.kind === "item" && row.ranked.group === "same");
    const start = rows.findIndex(row => row.kind === "new" && row.cat === startCat);
    state.hi = !q ? -1 : exact !== -1 ? exact : start;
    render();
    if (win && visibleView(win).bottom < win.innerHeight) place();
  }

  function rowHtml(row: FieldRow, index: number): string {
    const on = index === state.hi;
    if (row.kind === "new") return categoryRowHtml(index, on, row.cat, state.typed.trim(), row.blocked);
    const item = row.ranked.item;
    let name = tagListNameHtml(item.cat, item.name, state.typed);
    if (row.outcome === "rewrite") name = '<span class="tag-field-old">' + escapeHtml(wordsFor(item.name)) + '</span><span class="tag-field-arrow">→</span>' + name;
    const sub = isCurrent(item.cat, item.name) ? "this tag now" : row.blocked !== null ? escapeHtml(row.blocked)
      : row.outcome === "free" ? "words stay" : tagListMentions(item.mentions);
    return tagListItemHtml(index, on, item.cat, name, sub, row.blocked);
  }

  function listHtml(): string {
    const heading = '<li class="tag-field-sub" role="presentation">New “<b>' + escapeHtml(state.typed.trim()) + "</b>”</li>";
    return state.rows.map((row, index) => (row.kind === "new" && state.rows[index - 1]?.kind !== "new" ? heading : "") + rowHtml(row, index)).join("");
  }

  function render(): void {
    list.hidden = state.cats || !state.rows.length;
    catsEl.hidden = !state.cats;
    if (state.cats) {
      catsEl.innerHTML = catsHtml();
      ghostEl.innerHTML = "";
      state.ghost = false;
      keysEl.innerHTML = ["<kbd>↑</kbd><kbd>↓</kbd> category", "<kbd>Enter</kbd> change", "<kbd>Esc</kbd> cancel"].map(key => "<span>" + key + "</span>").join("");
      input.setAttribute("aria-controls", catsEl.id);
      markChosen(input, catsEl, ".tag-field-kind.is-on", "tag-field-kind-" + state.catAt);
      return;
    }
    input.setAttribute("aria-controls", list.id);
    list.innerHTML = listHtml();
    const row = state.rows[state.hi];
    const typed = state.typed;
    let ghost = "";
    if (state.touched && !state.noGhost && row?.kind === "item" && typed && row.ranked.item.name.toLowerCase().startsWith(typed.toLowerCase()) &&
      row.ranked.item.name.length > typed.length) {
      ghost = escapeHtml(typed) + "<span>" + escapeHtml(row.ranked.item.name.slice(typed.length)) + "</span>";
    }
    ghostEl.innerHTML = ghost;
    state.ghost = !!ghost;
    keysEl.innerHTML = keyLine(row).map(key => "<span>" + key + "</span>").join("");
    markChosen(input, list, ".is-on", "tag-field-row-" + state.hi);
  }

  function keyLine(row: FieldRow | undefined): string[] {
    const keys = ["<kbd>↑</kbd><kbd>↓</kbd> choose"];
    if (row?.kind === "item") keys.push("<kbd>Tab</kbd> complete");
    keys.push("<kbd>Enter</kbd> tag");
    if (request.others > 0) keys.push("<kbd>Shift</kbd>+<kbd>Enter</kbd> tag all " + (request.others + 1));
    keys.push("<kbd>Esc</kbd> cancel");
    return keys;
  }

  function place(): void {
    const rect = request.anchor();
    if (!rect || !win) return;
    const width = root.offsetWidth;
    const left = Math.max(16, Math.min(rect.left - 10, win.innerWidth - width - 16));
    const top = topFitting(win, root, rect, 8);
    root.style.left = Math.max(0, left) + "px";
    root.style.top = top + "px";
    root.toggleAttribute("data-above", top < rect.top);
    markAbove();
  }

  function markAbove(): void {
    doc.body.classList.toggle("tag-field-above", doc.querySelector("body > .tag-field[data-above]") !== null);
  }

  function finish(restore: boolean): void {
    if (!open) return;
    open = false;
    life.dispose();
    root.remove();
    markAbove();
    ports.close(restore);
  }

  function pickAt(index: number): TagFieldPick | null {
    const row = state.rows[index];
    if (!row || row.blocked !== null) return null;
    if (row.kind === "item") return { cat: row.ranked.item.cat, name: row.ranked.item.name };
    const name = state.typed.trim();
    return name ? { cat: row.cat, name } : null;
  }

  function apply(index: number, all: boolean): void {
    const pick = state.cats ? (catBlocked(index) ? null : catPick(index)) : pickAt(index);
    if (!pick) return;
    if (isCurrent(pick.cat, pick.name)) { finish(true); return; }
    if (!ports.apply(pick, all && request.others > 0)) return;
    ports.memory.lastCat = pick.cat;
    ports.memory.recent.set(registryKey(pick.cat, pick.name), ports.clock());
    finish(false);
  }

  life.listen(input, "input", () => {
    state.typed = input.value;
    state.touched = true;
    state.noGhost = false;
    state.cats = false;
    compute();
  });
  life.listen(input, "keydown", event => {
    if (appShortcutFromTextBox(event)) return;
    event.stopPropagation();
    if (state.cats) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); stepCat(event.key === "ArrowUp"); }
      else if (event.key === "Tab") event.preventDefault();
      else if (event.key === "Enter") { event.preventDefault(); if (!event.isComposing) apply(state.catAt, false); }
      else if (event.key === "Escape") { event.preventDefault(); finish(true); }
      return;
    }
    const count = state.rows.length;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!count) return;
      const down = event.key === "ArrowDown";
      state.hi = ((state.hi < 0 ? (down ? -1 : 0) : state.hi) + (down ? 1 : -1) + count) % count;
      state.noGhost = false;
      render();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const row = state.rows[state.hi];
      if (row?.kind === "item" && !event.shiftKey) {
        state.typed = row.ranked.item.name;
        input.value = state.typed;
        state.touched = true;
        state.noGhost = false;
        compute();
      }
      return;
    }
    if ((event.key === "Backspace" || event.key === "Delete") && state.ghost &&
      input.selectionStart === input.value.length && input.selectionEnd === input.value.length) {
      event.preventDefault();
      state.noGhost = true;
      compute();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.isComposing) return;
      apply(state.hi, event.shiftKey || allBox.checked);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      finish(true);
    }
  });
  life.listen(input, "keyup", event => { event.stopPropagation(); });
  const keepFocus = (event: Event): void => {
    if (!(event.target instanceof win.HTMLInputElement)) event.preventDefault();
  };
  life.listen(root, "pointerdown", keepFocus);
  life.listen(root, "mousedown", keepFocus);
  life.listen(list, "click", event => {
    const row = (event.target as unknown as Element).closest<HTMLElement>(".tag-field-row");
    if (!row) return;
    state.hi = Number(row.getAttribute("data-index"));
    render();
    apply(state.hi, allBox.checked);
  });
  life.listen(catsEl, "click", event => {
    const button = (event.target as unknown as Element).closest<HTMLElement>(".tag-field-kind");
    const at = TAG_CATEGORIES.findIndex(c => c.id === button?.getAttribute("data-tag-cat"));
    if (at === -1 || catBlocked(at)) return;
    state.catAt = at;
    render();
    apply(at, false);
  });
  life.listen(allBox, "change", () => { input.focus({ preventScroll: true }); });
  const outside = (event: Event): void => {
    if (fileConflictTarget(event.target)) return;
    if (event.target instanceof win.Node && root.contains(event.target)) return;
    finish(true);
  };
  life.listen(doc, "pointerdown", outside, true);
  life.listen(doc, "mousedown", outside, true);
  life.listen(win.visualViewport ?? win, "resize", place);
  life.listen(doc, "scroll", event => { if (!root.contains(event.target as Node)) place(); }, { capture: true, passive: true });

  function rowKey(row: FieldRow | undefined): string | null {
    if (!row) return null;
    return row.kind === "item" ? registryKey(row.ranked.item.cat, row.ranked.item.name) : "new " + row.cat;
  }

  function refresh(): void {
    if (!open) return;
    const shown = state.rows[state.hi];
    const key = rowKey(shown);
    items = readItems();
    compute();
    const kept = state.rows.findIndex(row => rowKey(row) === key);
    if (shown && kept !== -1 && kept !== state.hi) {
      state.hi = kept;
      render();
    }
  }

  compute();
  place();
  input.focus({ preventScroll: true });
  input.select();
  return { element: root, close: finish, refresh };
}
import { appShortcutFromTextBox } from "../common/open-boxes.ts";
