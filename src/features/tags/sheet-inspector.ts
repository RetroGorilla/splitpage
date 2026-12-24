import { escapeHtml } from "../../core/document/text-policy.ts";
import type { PresentedProductionEntry } from "../../core/production/index.ts";
import { TAG_STATUSES, tagStatus } from "../../core/production/looks.ts";
import { personById } from "../../core/production/records.ts";
import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import { cssAttr } from "../common/dom.ts";
import { createRefusedNames } from "./refused-names.ts";
import { boxName, holdBox, onScreen, returnBox, sameWords, touched, keepTypedFrom, typedFrom } from "../common/open-boxes.ts";
import type { TextBox } from "../common/open-boxes.ts";
import { tagStatusLampHtml } from "../common/tag-status.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";
import type { WorkspaceScope } from "../common/workspace-scope.ts";
import { beatPreviewHtml } from "./beat-preview.ts";
import type { TagSheetPorts } from "./ports.ts";
import { POST_CATEGORIES, isUrlPath, openSheetPath, pathCellHtml, sheetEntries, sheetIconHtml } from "./sheet-table.ts";

export interface TagSheetNavigation {
  readonly rerender: () => void;
  readonly reopen: (key: string) => void;
  readonly close: () => void;
  readonly scope: () => WorkspaceScope | null;
}

export interface TagSheetInspector {
  readonly inspectItem: (host: HTMLElement, key: string) => void;
  readonly refresh: (host: HTMLElement, key: string) => void;
  readonly record: (key: string) => string | null;
  readonly keyFor: (id: string) => string | null;
  readonly removed: () => void;
  readonly closed: () => void;
  readonly boxes: OpenBoxGroup;
  readonly dispose: () => void;
}

const URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/gi;
const MENTION_LIMIT = 12;

let nextInspectorId = 0;

export function notesUrls(notes: string): string[] {
  return [...new Set(notes.match(URL_PATTERN) ?? [])];
}

function shortUrl(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
}

function urlListHtml(notes: string): string {
  const urls = notesUrls(notes);
  if (!urls.length) return "";
  return urls.map(url => '<button type="button" class="url-link" data-act="open-url" data-url="' + escapeHtml(url) + '" title="' +
    escapeHtml("Open " + url) + '">' + sheetIconHtml("i-link") + '<span>' + escapeHtml(shortUrl(url)) + '</span></button>').join("");
}

function isTextField(el: Element | null): el is TextBox {
  return !!el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT");
}

function unmergedHtml(doc: Parameters<typeof personById>[0], item: PresentedProductionEntry): string {
  const current: Record<string, string> = { notes: item.notes, owner: item.owner, path: item.path ?? "", status: item.status };
  return (item.unmergedEdits ?? []).filter(({ field, value }) => current[field] !== value).map(({ field, value }) => {
    const label = field === "notes" ? "Notes" : field === "owner" ? "Owner" : field === "path" ? "File path / link" : "Status";
    const text = field === "owner" ? personById(doc, value)?.name ?? value : field === "status" ? tagStatus(value)?.label ?? value : value;
    return '<div class="notice-box is-warn" role="group" aria-label="Unmerged edit"><div><strong>Unmerged edit</strong> · ' +
      escapeHtml(label) + ': “' + escapeHtml(text) + '”</div><div class="notice-acts">' +
      '<button type="button" class="btn-outline is-small" data-act="theirs" data-field="' + escapeHtml(field) + '" data-value="' +
      escapeHtml(value) + '">Use this</button></div></div>';
  }).join("");
}

function syncNoteCells(root: HTMLElement | null, key: string, notes: string): void {
  if (!root) return;
  for (const cell of root.ownerDocument.querySelectorAll<HTMLElement>('[data-note-cell="' + cssAttr(key) + '"]')) cell.textContent = notes;
  const list = root.querySelector(".url-list");
  if (list) list.innerHTML = urlListHtml(notes);
}

function syncPath(root: HTMLElement | null, key: string, path: string): void {
  if (!root) return;
  for (const cell of root.ownerDocument.querySelectorAll<HTMLElement>('[data-path-cell="' + cssAttr(key) + '"]')) cell.innerHTML = pathCellHtml(path);
  const open = root.querySelector<HTMLButtonElement>('[data-act="open-path"]');
  if (!open) return;
  const url = isUrlPath(path);
  open.disabled = !path.trim();
  open.title = url ? "Open link in browser" : "Open in File Explorer / Finder";
  open.innerHTML = sheetIconHtml(url ? "i-link" : "i-folder") + "Open";
}

// why: the browser drops a box's own undo with the box, so the one being typed in stays while its text is stored
function keepTypedBox(root: HTMLElement, next: DocumentFragment): [Element, Element] | null {
  const box = root.ownerDocument.activeElement;
  if (!isTextField(box) || !root.contains(box)) return null;
  const name = box.getAttribute("data-field");
  if (name !== "notes" && name !== "path") return null;
  const fresh = next.querySelector<TextBox>('[data-field="' + name + '"]');
  if (!fresh || fresh.getAttribute("data-key") !== box.getAttribute("data-key")) return null;
  if (!touched(box) && !sameWords(box.value, fresh.value)) return null;
  const stays = box.closest(".fld"), drawn = fresh.closest(".fld");
  if (!stays || !drawn) return null;
  box.defaultValue = fresh.defaultValue;
  box.removeAttribute("data-unsaved");
  return [drawn, stays];
}

function replaceBody(root: HTMLElement, html: string): void {
  const next = root.ownerDocument.createElement("template");
  next.innerHTML = html;
  const kept = new Map<Element, Element>();
  const menu = 'select[data-field="owner"]';
  const owner = root.querySelector(menu), nextOwner = next.content.querySelector(menu);
  if (owner?.parentElement && nextOwner?.parentElement && owner.outerHTML === nextOwner.outerHTML) {
    kept.set(nextOwner.parentElement, owner.parentElement);
  }
  const typed = keepTypedBox(root, next.content);
  if (typed) kept.set(...typed);
  const body = root.querySelector(".insp-body"), fresh = next.content.querySelector(".insp-body");
  if (!body || !fresh || !kept.size) {
    root.replaceChildren(next.content);
    return;
  }
  const staying = new Set(kept.values());
  for (const child of [...body.children]) if (!staying.has(child)) child.remove();
  let before = body.firstElementChild;
  for (const child of [...fresh.children]) {
    const old = kept.get(child);
    if (old) before = old.nextElementSibling;
    else body.insertBefore(child, before);
  }
}

export function createTagSheetInspector(ports: TagSheetPorts, nav: TagSheetNavigation, entries = () => sheetEntries(ports),
  namedInScript: (item: PresentedProductionEntry) => boolean = () => false): TagSheetInspector {
  const uid = "tag-insp-" + ++nextInspectorId;
  let root: HTMLElement | null = null;
  let lifetime: ReturnType<typeof createViewLifetime> | null = null;
  let renaming: string | null = null;
  let armed: string | null = null;
  let shownBeat: string | null = null;
  let drawing = false;
  let submitting = false;
  const refused = createRefusedNames(ports, entries);
  const unsent = new Map<string, { readonly over: string; readonly from: string; readonly text: string }>();
  let shown = "";
  let drawn = "";

  function find(key: string): PresentedProductionEntry | null {
    return entries().find(item => item.key === key) ?? null;
  }

  function currentKey(): string {
    return root?.dataset["key"] ?? "";
  }

  function beatIds(item: PresentedProductionEntry): string[] {
    const ids = [...new Set([...item.mentions].sort((a, b) => a.rowIndex - b.rowIndex).map(mention => mention.rowId))];
    const scope = nav.scope();
    const inScope = scope ? ids.filter(id => scope.rowIds.has(id)) : ids;
    return inScope.length ? inScope : ids;
  }

  function beatHtml(item: PresentedProductionEntry): string {
    const ids = beatIds(item);
    const at = Math.max(0, ids.indexOf(shownBeat ?? ""));
    const row = ports.document.current()?.rows.find(candidate => candidate.id === ids[at]);
    return row ? beatPreviewHtml(ports.text, { row, label: ports.document.numbering().beats[row.id]?.full ?? "", at, total: ids.length }) : "";
  }

  function stepBeat(key: string, by: number): void {
    const item = find(key);
    if (!item) return;
    const ids = beatIds(item);
    shownBeat = ids[(Math.max(0, ids.indexOf(shownBeat ?? "")) + by + ids.length) % ids.length] ?? null;
    draw();
  }

  function bodyHtml(item: PresentedProductionEntry): string {
    const doc = ports.document.current();
    const k = escapeHtml(item.key);
    const st = tagStatus(item.status) ?? TAG_STATUSES[0];
    const post = POST_CATEGORIES.includes(item.cat.id);
    const path = item.path ?? "";
    const hasPath = !!path.trim();
    const url = isUrlPath(path);
    const people = doc?.people ?? [];
    const beats = ports.document.numbering().beats;
    const rows = new Map<string, { rowId: string; rowIndex: number; fields: Set<string> }>();
    for (const mention of item.mentions) {
      const row = rows.get(mention.rowId) ?? { rowId: mention.rowId, rowIndex: mention.rowIndex, fields: new Set<string>() };
      row.fields.add(mention.field === "visualText" ? "Visual" : "Audio");
      rows.set(mention.rowId, row);
    }
    const mentions = [...rows.values()].sort((a, b) => a.rowIndex - b.rowIndex);
    const scriptNamed = namedInScript(item);
    const untagged = scriptNamed ? 0 : ports.writers.untagged(item.key);
    const isArmed = armed === item.key;
    return '<div class="insp-body">' +
      '<div class="insp-title-block"><div class="insp-cat-line"><span class="tag-cat-dot" data-tag-cat="' + escapeHtml(item.cat.id) +
        '" style="--dot:' + escapeHtml(item.cat.color) + '" aria-hidden="true"></span><span>' + escapeHtml(item.cat.label) + '</span></div>' +
        (renaming === item.key
          ? '<form class="insp-rename" data-form="rename"><input type="text" class="sheet-rename-input ev-field" data-field="rename" maxlength="80" aria-label="Item name" value="' +
            escapeHtml(item.name) + '"><button type="submit" class="btn-outline is-small">Save</button>' +
            '<button type="button" class="tag-quiet-btn" data-act="rename-cancel">Cancel</button></form>'
          : '<h3 class="insp-title">' + escapeHtml(item.name) + '</h3>') +
      '</div>' +
      unmergedHtml(doc, item) +
      beatHtml(item) +
      '<div class="fld"><span class="fld-lbl" id="' + uid + '-status">Status</span><div class="st-seg" role="group" aria-labelledby="' + uid + '-status">' +
        TAG_STATUSES.map(s => '<button type="button" data-act="status" data-status="' + escapeHtml(s.id) + '" aria-pressed="' +
          (s.id === st?.id) + '">' + tagStatusLampHtml(s.id) + escapeHtml(s.label) + '</button>').join("") +
      '</div></div>' +
      '<div class="fld"><label class="fld-lbl" for="' + uid + '-owner">Owner</label>' +
        '<select id="' + uid + '-owner" class="ui-select" data-field="owner"><option value=""' + (item.owner ? "" : " selected") + '>Unassigned</option>' +
        people.map(p => '<option value="' + escapeHtml(p.id) + '"' + (p.id === item.owner ? " selected" : "") + '>' + escapeHtml(p.name) + '</option>').join("") +
        '</select></div>' +
      (post || hasPath
        ? '<div class="fld"><label class="fld-lbl" for="' + uid + '-path">File path / link</label><div class="path-row">' +
            '<input type="text" class="sheet-path-input path-in ev-field" id="' + uid + '-path" data-field="path" data-key="' + k +
              '" placeholder="e.g. edit/gfx/title-card.mogrt or https://…" value="' + escapeHtml(path) + '">' +
            '<button type="button" class="btn-outline is-small" data-act="open-path" title="' +
              (url ? "Open link in browser" : "Open in File Explorer / Finder") + '"' + (hasPath ? "" : " disabled") + '>' +
              sheetIconHtml(url ? "i-link" : "i-folder") + 'Open</button>' +
            (ports.files.canPick() ? '<button type="button" class="btn-outline is-small" data-act="browse">Browse…</button>' : "") +
          '</div></div>'
        : "") +
      '<div class="fld"><label class="fld-lbl" for="' + uid + '-notes">' + (post ? "Edit notes &amp; links" : "Notes &amp; links") + '</label>' +
        '<textarea class="sheet-notes-input ev-field" id="' + uid + '-notes" data-field="notes" data-key="' + k + '" rows="3" maxlength="2000" placeholder="Add notes, timing cues, or paste a link…">\n' +
          escapeHtml(item.notes) + '</textarea>' +
        '<div class="url-list">' + urlListHtml(item.notes) + '</div></div>' +
      '<div class="fld"><span class="fld-lbl">Mentions in script (' + mentions.length + ')</span>' +
        (mentions.length
          ? '<div class="mentions-list">' + mentions.slice(0, MENTION_LIMIT).map(row => {
              const num = beats[row.rowId]?.full ?? "";
              return '<button type="button" class="mention-btn" data-act="jump" data-row="' + escapeHtml(row.rowId) + '" title="' +
                escapeHtml("Go to beat " + num) + '"><span class="mention-id">' + escapeHtml(num) + '</span><span class="mention-ctx">' +
                escapeHtml([...row.fields].join(" and ")) + '</span></button>';
            }).join("") +
            (mentions.length > MENTION_LIMIT ? '<div class="mention-more">+ ' + (mentions.length - MENTION_LIMIT) + ' more beats</div>' : "") + '</div>'
          : '<div class="mention-none">Not tagged in script.</div>') +
      '</div>' +
      (untagged > 0
        ? '<div class="notice-box"><span>' + untagged + ' untagged mention' + (untagged === 1 ? "" : "s") + ' in script</span>' +
          '<button type="button" class="btn-outline is-small" data-act="tag-all">Tag all ' + untagged + '</button></div>'
        : "") +
      '<div class="insp-foot">' + (scriptNamed ? "" : '<button type="button" class="tag-quiet-btn" data-act="rename">Rename</button>') +
        '<button type="button" class="btn-outline is-small danger' + (isArmed ? " armed" : "") + '" data-act="remove">' +
          (isArmed ? "Confirm remove" : item.orphaned ? "Delete from list" : "Remove label") + '</button></div>' +
    '</div>';
  }

  function fillDrafts(item: PresentedProductionEntry): void {
    if (!root) return;
    for (const field of ["notes", "path"] as const) {
      const box = fieldBox(field);
      const words = box ? ports.writers.draft(field, item.key, box) : null;
      if (!box || words === null) continue;
      box.value = words;
      box.setAttribute("data-unsaved", "true");
    }
  }

  function draw(): void {
    if (!root) return;
    const key = currentKey();
    const item = find(key);
    const doc = root.ownerDocument;
    const active = doc.activeElement && root.contains(doc.activeElement) ? doc.activeElement : null;
    const kept = active ? {
      field: active.getAttribute("data-field"), act: active.getAttribute("data-act"), status: active.getAttribute("data-status")
    } : null;
    const boxes = [...root.querySelectorAll("[data-field]")].filter(isTextField).filter(box => box === active || touched(box))
      .map(box => ({ field: box.getAttribute("data-field"), held: holdBox(box) }));
    if (!item) {
      drawn = "";
      root.innerHTML = '<div class="insp-body"><p class="insp-empty">This item is no longer in the list.</p></div>';
      return;
    }
    shown = item.id || item.key;
    const html = bodyHtml(item);
    if (html === drawn) return;
    drawn = html;
    drawing = true;
    replaceBody(root, html);
    drawing = false;
    fillDrafts(item);
    for (const { field, held } of boxes) returnBox(fieldBox(field), held);
    if (!kept || boxes.some(box => box.held.focused)) return;
    const selector = kept.field ? '[data-field="' + cssAttr(kept.field) + '"]'
      : kept.act ? '[data-act="' + cssAttr(kept.act) + '"]' + (kept.status ? '[data-status="' + cssAttr(kept.status) + '"]' : "") : null;
    const again = selector ? root.querySelector<HTMLElement>(selector) : null;
    if (again !== active) again?.focus({ preventScroll: true });
  }

  function fieldBox(field: string | null): TextBox | null {
    return root?.querySelector<TextBox>('input[data-field="' + cssAttr(field) + '"], textarea[data-field="' + cssAttr(field) + '"]') ?? null;
  }

  function changed(): void {
    draw();
    nav.rerender();
  }

  function applyTheirs(key: string, field: string, value: string): void {
    const box = fieldBox(field);
    if (box) box.value = value;
    if (field === "notes") ports.writers.setNotes(key, value, true, (box as HTMLTextAreaElement | null) ?? undefined);
    else if (field === "path") ports.writers.setPath(key, value, true, (box as HTMLInputElement | null) ?? undefined);
    else if (field === "owner") ports.writers.setOwner(key, value);
    else if (field === "status") ports.writers.setStatus(key, value);
    changed();
  }

  function onClick(event: Event): void {
    if (!root) return;
    const button = (event.target as Element).closest<HTMLElement>("[data-act]");
    if (!button || !root.contains(button)) return;
    const key = currentKey();
    const act = button.dataset["act"];
    if (act !== "remove" && armed !== null) armed = null;
    switch (act) {
      case "status": ports.writers.setStatus(key, button.dataset["status"] ?? null); changed(); return;
      case "open-path": openSheetPath(ports, root.querySelector<HTMLInputElement>('[data-field="path"]')?.value ?? ""); return;
      case "browse": browse(key); return;
      case "open-url": ports.links.open(button.dataset["url"] ?? ""); return;
      case "beat-prev": stepBeat(key, -1); return;
      case "beat-next": stepBeat(key, 1); return;
      case "jump": ports.beats.reveal(button.dataset["row"] ?? ""); return;
      case "tag-all": ports.writers.tagAll(key); changed(); return;
      case "theirs": applyTheirs(key, button.dataset["field"] ?? "", button.dataset["value"] ?? ""); return;
      case "rename":
        renaming = key;
        draw();
        root.querySelector<HTMLInputElement>('[data-field="rename"]')?.select();
        root.querySelector<HTMLInputElement>('[data-field="rename"]')?.focus();
        return;
      case "rename-cancel": giveUp(find(key)); renaming = null; draw(); return;
      case "remove": remove(key); return;
      default: return;
    }
  }

  function remove(key: string): void {
    if (armed !== key) {
      armed = key;
      draw();
      root?.querySelector<HTMLElement>('[data-act="remove"]')?.focus();
      return;
    }
    armed = null;
    const item = find(key);
    if (!item) return;
    giveUp(item);
    // why: the writer's own delete is what takes the item away, so it is not reported as gone
    submitting = true;
    try {
      if (item.orphaned) ports.writers.deleteFromList(key);
      else ports.writers.removeLabel(key);
    } finally { submitting = false; }
    nav.close();
    nav.rerender();
  }

  function browse(key: string): void {
    const owner = root;
    void ports.files.pick().then(path => {
      if (path === null || root !== owner || currentKey() !== key) return;
      const box = root?.querySelector<HTMLInputElement>('[data-field="path"]');
      ports.writers.setPath(key, path, true, box ?? undefined);
      if (box) box.value = path;
      syncPath(root, key, path);
      changed();
    }, () => {});
  }

  function onInput(event: Event): void {
    const box = event.target as Element;
    if (!isTextField(box)) return;
    const key = currentKey();
    const field = box.getAttribute("data-field");
    if (field === "notes") { ports.writers.setNotes(key, box.value, false, box as HTMLTextAreaElement); syncNoteCells(root, key, box.value); }
    else if (field === "path") { ports.writers.setPath(key, box.value, false, box as HTMLInputElement); syncPath(root, key, box.value); }
    else if (field === "rename") reviseName(find(key), box);
  }

  function reviseName(item: PresentedProductionEntry | null, box: TextBox): void {
    refused.revise(item, box.value, box.defaultValue);
    if (!item) return;
    if (box.value === box.defaultValue) unsent.delete(item.id || item.key);
    else unsent.set(item.id || item.key, { over: box.defaultValue, from: typedFrom(box), text: box.value });
  }

  function giveUp(item: PresentedProductionEntry | null): void {
    refused.drop(item);
    if (item) unsent.delete(item.id || item.key);
  }

  function onFocusOut(event: Event): void {
    const box = event.target as Element;
    if (drawing || !isTextField(box)) return;
    const key = currentKey();
    const item = find(key);
    if (!item) return;
    const field = box.getAttribute("data-field");
    const typed = touched(box);
    if (field === "notes" && typed && box.value !== item.notes) ports.writers.setNotes(key, box.value, true, box as HTMLTextAreaElement);
    else if (field === "path" && typed && box.value !== (item.path ?? "")) ports.writers.setPath(key, box.value, true, box as HTMLInputElement);
    // why: a redraw takes the box out and puts it back while its writer goes on typing, so nobody has left it
    if (field === "notes" || field === "path") ports.saves.dueNow();
  }

  function onChange(event: Event): void {
    const select = event.target as Element;
    if (select.tagName !== "SELECT" || select.getAttribute("data-field") !== "owner") return;
    ports.writers.setOwner(currentKey(), (select as HTMLSelectElement).value);
    changed();
    // why: a refused owner leaves the drawing as it was, so the menu is put back to what it was drawn with
    for (const option of (select as HTMLSelectElement).options) option.selected = option.defaultSelected;
  }

  function onSubmit(event: Event): void {
    const form = event.target as HTMLFormElement;
    if (form.getAttribute("data-form") !== "rename") return;
    event.preventDefault();
    const key = currentKey();
    const box = form.querySelector<HTMLInputElement>('[data-field="rename"]');
    const value = box?.value ?? "";
    const since = box ? typedFrom(box) : refused.from(find(key));
    // why: a merge takes this item away while it is being renamed, which is what was asked and loses nothing
    giveUp(find(key));
    submitting = true;
    let next: string | null;
    try { next = ports.writers.rename(key, value, true, since); } finally { submitting = false; }
    renaming = null;
    if (next && next !== key) {
      nav.reopen(next);
      return;
    }
    changed();
  }

  function openRename(): TextBox | null {
    const box = fieldBox("rename");
    return box && onScreen(box) && touched(box) ? box : null;
  }

  function saveRename(): void {
    const box = openRename(), item = find(currentKey()), panel = root;
    refused.writeAll(box ? currentKey() : null);
    if (!box || !item) return;
    const held = holdBox(box);
    if (!held.text.trim()) { box.value = box.defaultValue; giveUp(item); return; }
    unsent.delete(item.id || item.key);
    refused.write(item, held.text, next => {
      if (!panel || root !== panel) return;
      renaming = next;
      panel.dataset["key"] = next;
      if (next === item.key) changed(); else nav.reopen(next);
      returnBox(fieldBox("rename"), held, true);
    }, held.from);
  }

  const boxes: OpenBoxGroup = {
    open: () => openRename() !== null || refused.items().length > 0,
    names: () => [openRename() && find(currentKey()), ...refused.items(openRename() ? currentKey() : null)].flatMap(item => item ? [boxName("the new name for", item.name, "the item side panel")] : []),
    commit: saveRename
  };

  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape" || (event.target as Element).getAttribute("data-field") !== "rename") return;
    event.preventDefault();
    event.stopPropagation();
    giveUp(find(currentKey()));
    renaming = null;
    draw();
    root?.querySelector<HTMLElement>('[data-act="rename"]')?.focus();
  }

  function release(): void {
    lifetime?.dispose();
    lifetime = null;
    root = null;
    drawn = "";
  }

  function reset(): void {
    release();
    shown = "";
    shownBeat = null;
    renaming = null;
    armed = null;
  }

  function forget(): void {
    reset();
    refused.clear();
    unsent.clear();
  }

  const stopReplaced = ports.document.onReplaced(forget);

  function inspect(host: HTMLElement, key: string): void {
    release();
    const win = host.ownerDocument.defaultView;
    if (!win) return;
    const item = find(key), waiting = item && unsent.get(item.id || item.key);
    // why: words typed over a name the item no longer has would undo that change if saved
    const left = refused.text(item) ?? (waiting && waiting.over === item.name ? waiting.text : null);
    if (renaming !== key || left !== null) renaming = left === null ? null : key;
    if (armed !== key) armed = null;
    shownBeat = null;
    const next = host.ownerDocument.createElement("div");
    next.className = "tag-insp";
    next.dataset["key"] = key;
    host.replaceChildren(next);
    root = next;
    lifetime = createViewLifetime(win, () => true);
    lifetime.listen(next, "click", onClick);
    lifetime.listen(next, "input", onInput);
    lifetime.listen(next, "focusout", onFocusOut);
    lifetime.listen(next, "change", onChange);
    lifetime.listen(next, "submit", onSubmit);
    lifetime.listen(next, "keydown", onKeydown);
    draw();
    const box = left === null ? null : fieldBox("rename");
    if (box && left !== null) {
      box.value = left;
      keepTypedFrom(box, refused.from(item) ?? waiting?.from ?? box.defaultValue);
    }
  }

  function refresh(host: HTMLElement, key: string): void {
    if (!root || !host.contains(root)) { inspect(host, key); return; }
    if (currentKey() !== key) {
      if (renaming === currentKey()) renaming = key;
      armed = null;
      root.dataset["key"] = key;
    }
    draw();
  }

  return Object.freeze({
    inspectItem: inspect,
    refresh,
    record: (key: string) => {
      const item = find(key);
      return item && !namedInScript(item) ? item.id : null;
    },
    keyFor: (id: string) => {
      const current = ports.mergedTagId?.(id) ?? id;
      const matches = entries().filter(item => item.id === current && !namedInScript(item));
      return matches.length === 1 ? matches[0]?.key ?? null : null;
    },
    removed: () => {
      const told = refused.removed(shown);
      const words = [...root?.querySelectorAll("[data-field]") ?? []].filter(isTextField).filter(touched)
        .filter(box => !told || box.getAttribute("data-field") !== "rename")
        .map(box => box.value).filter(value => value.trim()).join("\n");
      // why: detaching the inspector can blur its fields after another item has taken this key
      reset();
      if (!submitting && (words || !told)) ports.removedInspector?.(words);
    },
    closed: () => { giveUp(find(currentKey())); },
    boxes,
    dispose: () => { stopReplaced(); forget(); }
  });
}
