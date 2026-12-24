import { isTableColumnLayoutCustom } from "../../application/preferences/table-column-layout.ts";
import type { TableColumnDef, TableColumnLayout } from "../../application/preferences/table-column-layout.ts";
import { escapeHtml, typedText } from "../../core/document/text-policy.ts";
import type { BrollEntry } from "../../core/production/broll.ts";
import { brollGroups } from "../../core/production/broll-view.ts";
import { personById } from "../../core/production/records.ts";
import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import { cssAttr } from "../common/dom.ts";
import { followInPage, removedShotText, SHOT_TEXT_KEPT, wordsOfRemovedShots } from "./follow-shots.ts";
import { renderSheetBulkBar } from "./sheet-bulk-bar.ts";
import { boxName, createPausedNotes, holdBox, onScreen, returnBox } from "../common/open-boxes.ts";
import { bindTableColumns } from "../common/table-columns.ts";
import type { TableColumnController } from "../common/table-columns.ts";
import type { BrollSheetPorts } from "./ports.ts";
import { createBrollShotInspector } from "./sheet-inspector.ts";
import type { BrollShotInspector } from "./sheet-inspector.ts";
import { sheetTableHtml } from "./sheet-table.ts";
import { createCutsClamp } from "./cuts-clamp.ts";
import { createBrollShotWriters } from "./sheet-writers.ts";
import { draftBox, restoreDraft, shotSubmit, submitShotDraft, submitShotField } from "./shot-fields.ts";
import { createTypedDrafts, heldWrite, isHeld, typedOrphansHtml } from "../common/typed-drafts.ts";
import type { TypedDraft, TypedSave } from "../common/typed-drafts.ts";
import { inWorkspaceScope, scopeEmptyText } from "../common/workspace-scope.ts";
import type { WorkspaceScope } from "../common/workspace-scope.ts";

export interface BrollSheetRenderContext {
  readonly query: string;
  readonly scope?: WorkspaceScope | null;
  readonly selectMode: boolean;
  readonly inspectedId: string | null;
  readonly openInspector: (id: string) => void;
  readonly closeInspector: () => void;
  readonly render: () => void;
}

export interface BrollSheetView {
  readonly id: "broll";
  readonly label: "B-roll";
  readonly count: () => number;
  readonly render: (host: HTMLElement, ctx: BrollSheetRenderContext) => void;
  readonly beforeRedraw: () => void;
  readonly afterRedraw: () => void;
  readonly hasItem: (id: string, scope?: WorkspaceScope | null) => boolean;
  readonly inspectItem: (host: HTMLElement, id: string) => void;
  readonly refreshInspector: (host: HTMLElement, id: string) => void;
  readonly inspectorRecord: (id: string) => string | null;
  readonly inspectorKey: (id: string) => string;
  readonly isColsCustom: () => boolean;
  readonly resetCols: () => void;
  readonly supportsSelect: true;
  readonly onExitSelect: () => void;
  readonly renderBulkBar: (host: HTMLElement, ctx: { readonly exitSelect: () => void }) => void;
  readonly boxes: OpenBoxGroup;
  readonly dispose: () => void;
}

export const BROLL_SHEET_TABLE = "broll";

export const BROLL_SHEET_COLUMNS: readonly TableColumnDef[] = Object.freeze([
  { id: "shot", label: "Shot", defaultWidth: 90, minWidth: 68 },
  { id: "desc", label: "Description", defaultWidth: 260, minWidth: 140 },
  { id: "location", label: "Location", defaultWidth: 126, minWidth: 82 },
  { id: "props", label: "Props", defaultWidth: 148, minWidth: 84 },
  { id: "owner", label: "Owner", defaultWidth: 108, minWidth: 76 },
  { id: "cuts", label: "Cuts against", defaultWidth: 210, minWidth: 110 },
  { id: "notes", label: "Notes", defaultWidth: 230, minWidth: 110 }
]);

export const BROLL_SHEET_GROUPS = Object.freeze([
  { id: "scene", label: "By beat" },
  { id: "location", label: "By location" },
  { id: "prop", label: "By prop" }
] as const);

const NOTES_BOX = "broll-sheet-notes-input";
const UNSAVED_WHAT: Record<string, string> = { "broll-insp-rename-input": "new name", "broll-insp-prop-input": "prop" };
const SHEET_BOXES = ["broll-sheet-add-input", "broll-sheet-notes-input"];

interface NoteFocus {
  id: string;
  readonly group: string;
  readonly el: HTMLTextAreaElement;
  start: number;
  end: number;
}

type SheetGroup = typeof BROLL_SHEET_GROUPS[number]["id"];

function plural(n: number, one: string, many: string): string {
  return n + " " + (n === 1 ? one : many);
}

function isTag<K extends keyof HTMLElementTagNameMap>(el: Element, tag: K): el is HTMLElementTagNameMap[K] {
  return el.tagName.toLowerCase() === tag;
}

function emptyHtml(all: readonly BrollEntry[], scope: WorkspaceScope | null | undefined): string {
  const text = scope && all.length ? scopeEmptyText(scope, "shots")
    : all.length ? "No shots match this search." : "No B-roll shots yet. Write B-roll: in the script, or add one below.";
  return '<p class="broll-sheet-empty broll-muted">' + escapeHtml(text) + '</p>';
}

export function createBrollSheetView(ports: BrollSheetPorts): BrollSheetView {
  const writers = createBrollShotWriters(ports);
  let ctx: BrollSheetRenderContext | null = null;
  let shownIds: ReadonlySet<string> | null = null;
  let group: SheetGroup = "scene";
  let columns: TableColumnController | null = null;
  let listeners: (() => void)[] = [];
  const selection = new Set<string>();
  const drafts = createTypedDrafts(SHEET_BOXES, goneDraft);
  const pausedNotes = createPausedNotes();
  const cuts = createCutsClamp();
  let noteFocus: NoteFocus | null = null;
  let taken: NoteFocus | null = null;
  let adding = false;
  let addDraft = "";
  let addFocused = false;
  let addBox: HTMLInputElement | null = null;
  let drawn: HTMLElement | null = null;
  let stripBehind = false;

  const inspector: BrollShotInspector = createBrollShotInspector(ports, writers, {
    changed: () => ctx?.render(),
    closeInspector: () => ctx?.closeInspector(),
    sheetNote: id => drafts.draft(NOTES_BOX, id),
    follow: followShots,
    gone: goneDraft
  });
  const stopReplaced = ports.document.onReplaced(() => {
    disposeRender();
    inspector.reset();
    drafts.clear();
    pausedNotes.clear();
    cuts.reset();
    noteFocus = null;
    adding = false;
    addDraft = "";
    addFocused = false;
  });

  function unsavedLabel({ box, record }: TypedDraft): string {
    const what = UNSAVED_WHAT[box] ?? "note", shot = writers.entry(record);
    return shot ? (shot.name || "Untitled shot") + ": unsaved " + what : removedShotText(what);
  }

  function goneDraft(draft: TypedDraft): void {
    stripBehind = true;
    ports.notices.show(unsavedLabel(draft) + SHOT_TEXT_KEPT, "warn");
  }

  function followShots(): void {
    const entries = writers.entries(), { settledId } = ports.records;
    followInPage(drawn, settledId);
    drafts.follow(settledId);
    pausedNotes.follow(settledId);
    cuts.rename(settledId);
    for (const id of [...selection]) if (settledId(id) !== id) { selection.delete(id); selection.add(settledId(id)); }
    for (const focus of [noteFocus, taken]) if (focus) focus.id = settledId(focus.id);
    inspector.follow(entries);
  }

  function ownerName(e: BrollEntry): string {
    return ports.document.read(doc => personById(doc, e.owner))?.name ?? "";
  }

  function noteOf(e: BrollEntry): string {
    return drafts.draft(NOTES_BOX, e.id) ?? inspector.liveNote(e.id) ?? e.notes;
  }

  function matches(e: BrollEntry, query: string): boolean {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [e.shotNumber, e.name ?? "", e.desc, e.beatNumber, e.location, ...e.props.map(p => p.name), ownerName(e), e.audioRef, noteOf(e),
      // why: a note stored at a pause may stop matching the search while its writer is still typing in that row
      taken?.id === e.id ? pausedNotes.before(e.id, e.notes) ?? "" : ""]
      .some(text => text.toLowerCase().includes(q));
  }

  function layout(): TableColumnLayout {
    return ports.columns.read(BROLL_SHEET_TABLE, BROLL_SHEET_COLUMNS);
  }

  function disposeRender(): void {
    cuts.unwatch();
    columns?.dispose();
    columns = null;
    for (const off of listeners) off();
    listeners = [];
  }

  function listen<K extends keyof HTMLElementEventMap>(el: HTMLElement, type: K, handler: (event: HTMLElementEventMap[K]) => void): void {
    el.addEventListener(type, handler);
    listeners.push(() => el.removeEventListener(type, handler));
  }

  function noteInputs(root: ParentNode, id: string): HTMLTextAreaElement[] {
    return Array.from(root.querySelectorAll<HTMLTextAreaElement>('.broll-sheet-notes-input[data-id="' + cssAttr(id) + '"]'));
  }

  function syncNote(source: HTMLTextAreaElement, id: string, text: string, saved: boolean): void {
    const root = source.closest(".broll-sheet") ?? document;
    for (const box of noteInputs(root, id)) {
      if (box === source) continue;
      if (saved) box.defaultValue = text;
      box.value = text;
      box.toggleAttribute("data-unsaved", source.hasAttribute("data-unsaved"));
    }
    const notes = document.querySelector<HTMLTextAreaElement>('.broll-insp-notes[data-id="' + cssAttr(id) + '"]');
    if (!notes || notes === document.activeElement) return;
    if (saved) notes.defaultValue = text;
    notes.value = text;
  }

  function reviseNote(input: HTMLTextAreaElement): void {
    const id = input.getAttribute("data-id") ?? "";
    drafts.revise(NOTES_BOX, id, input.value, input.defaultValue);
    syncNote(input, id, input.value, false);
  }

  function noteSave(id: string): TypedSave {
    return text => {
      const run = writers.setNotes(id, text);
      if (run === "gone") return typedText(text).trim() ? "gone" : "saved";
      return heldWrite(run);
    };
  }

  function commitNote(input: HTMLTextAreaElement, stay = false, paused = false): void {
    const id = input.getAttribute("data-id") ?? "";
    if (!paused) pausedNotes.clear();
    if (input.value === input.defaultValue) {
      drafts.drop(NOTES_BOX, id);
      input.removeAttribute("data-unsaved");
      return;
    }
    const save = noteSave(id), recorded: TypedSave = (text, quiet) => {
      if (paused) pausedNotes.wrote(id, input.defaultValue, input.value);
      return save(text, quiet);
    };
    const wrote = submitShotField(shotSubmit(drafts, ports, "broll-sheet-notes-input", id, recorded, paused), "notes", input, writers.entry(id)?.notes ?? null);
    if (isHeld(wrote)) {
      input.setAttribute("data-unsaved", "true");
      syncNote(input, id, input.value, false);
      return;
    }
    input.removeAttribute("data-unsaved");
    input.defaultValue = input.value;
    syncNote(input, id, input.value, true);
    if (!stay) ctx?.render();
  }

  function revertNote(input: HTMLTextAreaElement): void {
    const id = input.getAttribute("data-id") ?? "", before = pausedNotes.before(id, input.defaultValue);
    drafts.drop(NOTES_BOX, id);
    input.value = before ?? input.defaultValue;
    input.removeAttribute("data-unsaved");
    syncNote(input, id, input.value, false);
  }

  function placeNotes(root: HTMLElement): void {
    for (const box of root.querySelectorAll<HTMLTextAreaElement>(".broll-sheet-notes-input")) {
      const draft = drafts.draft(NOTES_BOX, box.getAttribute("data-id") ?? "");
      if (draft !== null) {
        restoreDraft(box, draft, drafts.from(NOTES_BOX, box.getAttribute("data-id") ?? ""));
        box.setAttribute("data-unsaved", "true");
      } else {
        const live = inspector.liveNote(box.getAttribute("data-id") ?? "");
        if (live !== null) box.value = live;
      }
    }
    const focus = taken;
    if (!focus) return;
    const boxes = noteInputs(root, focus.id);
    const box = boxes.find(b => b.closest("tr.srow")?.getAttribute("data-group") === focus.group) ?? boxes[0];
    if (!box) return;
    box.focus();
    if (box.ownerDocument.activeElement !== box) return;
    taken = null;
    returnBox(box, { ...holdBox(focus.el), start: focus.start, end: focus.end });
  }

  function settleNote(): void {
    const focus = taken;
    taken = null;
    if (!focus) return;
    if (noteFocus === focus) noteFocus = null;
    const text = drafts.draft(NOTES_BOX, focus.id);
    if (text === null) return;
    const save = noteSave(focus.id);
    const failed: unknown[] = [];
    const stored = writers.entry(focus.id)?.notes ?? null, over = draftBox(drafts, NOTES_BOX, focus.id, text, stored);
    const wrote = submitShotField(shotSubmit(drafts, ports, "broll-sheet-notes-input", focus.id, (draft, quiet) => {
      try {
        return save(draft, quiet);
      } catch (error) {
        failed.push(error);
        return "kept";
      }
    }), "notes", over, stored);
    // why: no listener is left to throw into, so the failed save reaches the page as main's removal events did
    for (const error of failed) document.defaultView?.reportError(error);
    if (isHeld(wrote)) {
      for (const box of noteInputs(document, focus.id)) box.setAttribute("data-unsaved", "true");
      return;
    }
    for (const box of noteInputs(document, focus.id)) {
      box.defaultValue = over.value;
      box.value = over.value;
      box.removeAttribute("data-unsaved");
    }
  }

  function subbarHtml(shown: readonly BrollEntry[]): string {
    const left = shown.filter(e => e.status !== "shot").length;
    return '<div class="broll-sheet-bar">' +
      '<div class="broll-seg" role="group" aria-label="Group shots">' +
        BROLL_SHEET_GROUPS.map(g => '<button type="button" class="broll-sheet-group" data-group-by="' + g.id + '" aria-pressed="' +
          (g.id === group) + '">' + g.label + '</button>').join("") +
      '</div>' +
      '<span class="broll-sheet-summary">' + left + ' left · ' + plural(shown.length, "shot", "shots") + '</span>' +
    '</div>';
  }

  function addHtml(): string {
    return adding
      ? '<form class="broll-sheet-add-form">' +
          '<input type="text" class="broll-sheet-add-input ev-field" maxlength="200" placeholder="What to film" aria-label="New B-roll shot" value="' +
            escapeHtml(addDraft) + '">' +
          '<button type="submit" class="btn-outline is-small">Add</button>' +
          '<button type="button" class="btn-outline is-small broll-sheet-add-cancel">Cancel</button>' +
        '</form>'
      : '<button type="button" class="broll-sheet-add">+ Add B-roll shot</button>';
  }

  function inScope(e: BrollEntry, scope: WorkspaceScope | null | undefined): boolean {
    return inWorkspaceScope(scope, [e.rowId]);
  }

  function toggleFilmed(id: string, filmed: boolean): void {
    const e = writers.entry(id);
    if (!e || (e.status === "shot") === filmed) return;
    writers.setShots([id], { status: filmed ? "shot" : "unshot" });
    ctx?.render();
  }

  function submitAdd(name: string, stay = false): void {
    const added: { id: string | null } = { id: null };
    const wrote = drafts.submit("broll-sheet-add-input", "", name, text => {
      const made = writers.add(text);
      added.id = made.id;
      return heldWrite(made.run);
    });
    if (isHeld(wrote)) { addBox?.setAttribute("data-unsaved", "true"); return; }
    if (added.id === null) return;
    adding = stay;
    addDraft = "";
    addFocused = stay && addFocused;
    ports.notices.show("Added to the b-roll list.", "ok");
    if (!stay) ctx?.openInspector(added.id);
    ctx?.render();
  }

  function writeNotes(paused: boolean): void {
    for (const { box, record, text } of drafts.held()) {
      if (box !== NOTES_BOX) continue;
      const input = noteFocus?.id === record && noteFocus.el.isConnected ? noteFocus.el : noteInputs(document, record)[0];
      if (input) commitNote(input, true, paused);
      else submitShotDraft(shotSubmit(drafts, ports, "broll-sheet-notes-input", record, noteSave(record), paused), "notes", text, writers.entry(record)?.notes ?? null);
    }
  }

  function newShotWaits(): boolean {
    return addDraft.trim() !== "" && (onScreen(addBox) || drafts.refused("broll-sheet-add-input", ""));
  }

  const boxes: OpenBoxGroup = {
    open: () => newShotWaits() || drafts.held().some(draft => draft.box === NOTES_BOX) || inspector.boxes.open(),
    names: () => [
      ...newShotWaits() ? [boxName("the new shot", "", "the B-roll sheet")] : [],
      ...drafts.held().filter(draft => draft.box === NOTES_BOX)
        .map(draft => boxName("the note for", writers.entry(draft.record)?.name || "Untitled shot", "the B-roll sheet")),
      ...inspector.boxes.names()
    ],
    commit: () => {
      followShots();
      writeNotes(false);
      if (newShotWaits()) submitAdd(addDraft, true);
      inspector.boxes.commit();
      if (stripBehind) ctx?.render();
    },
    pause: () => {
      followShots();
      writeNotes(true);
      inspector.boxes.pause?.();
      if (stripBehind) ctx?.render();
    }
  };

  function bindList(root: HTMLElement, c: BrollSheetRenderContext): void {
    listen(root, "click", event => {
      followShots();
      const target = event.target as HTMLElement;
      const dismiss = target.closest('[data-action="typed-unsaved-dismiss"]');
      if (dismiss) {
        const box = dismiss.getAttribute("data-box") ?? "", record = dismiss.getAttribute("data-record") ?? "";
        (SHEET_BOXES.includes(box) ? drafts : inspector).dismiss(box, record);
        c.render();
        return;
      }
      const groupBtn = target.closest<HTMLElement>("[data-group-by]");
      if (groupBtn) {
        const next = BROLL_SHEET_GROUPS.find(g => g.id === groupBtn.getAttribute("data-group-by"));
        if (next && next.id !== group) { group = next.id; c.render(); }
        return;
      }
      if (target.closest(".broll-sheet-add")) { adding = true; addFocused = true; c.render(); return; }
      if (target.closest(".broll-sheet-add-cancel")) { adding = false; addDraft = ""; addFocused = false; c.render(); return; }
      if (target.closest(".broll-sheet-notes-input")) return;
      const more = target.closest(".broll-cuts-more");
      if (more) { cuts.toggle(more); return; }
      if (target.closest(".broll-sheet-lead")) {
        event.stopPropagation();
        return;
      }
      const row = target.closest<HTMLElement>("tr.srow[data-id]");
      if (!row || target.closest(".col-resizer")) return;
      const id = row.getAttribute("data-id") ?? "";
      if (c.selectMode) {
        if (selection.has(id)) selection.delete(id); else selection.add(id);
        c.render();
        return;
      }
      c.openInspector(id);
    });
    listen(root, "change", event => {
      followShots();
      const target = event.target as HTMLElement;
      if (isTag(target, "textarea") && target.classList.contains("broll-sheet-notes-input")) {
        noteFocus = null;
        commitNote(target);
        return;
      }
      if (!isTag(target, "input") || target.type !== "checkbox") return;
      const id = target.getAttribute("data-id") ?? "";
      if (target.classList.contains("broll-sheet-filmed")) toggleFilmed(id, target.checked);
      else if (target.classList.contains("broll-sheet-select")) {
        if (target.checked) selection.add(id); else selection.delete(id);
        c.render();
      }
    });
    listen(root, "submit", event => {
      event.preventDefault();
      const input = root.querySelector<HTMLInputElement>(".broll-sheet-add-input");
      if (input) submitAdd(input.value);
    });
    listen(root, "input", event => {
      const target = event.target as HTMLElement;
      if (isTag(target, "input") && target.classList.contains("broll-sheet-add-input")) {
        addDraft = target.value;
        drafts.revise("broll-sheet-add-input", "", target.value, target.defaultValue);
      } else if (isTag(target, "textarea") && target.classList.contains("broll-sheet-notes-input")) {
        reviseNote(target);
      }
    });
    listen(root, "focusin", event => {
      const target = event.target as HTMLElement;
      if (target.classList.contains("broll-sheet-add-input")) addFocused = true;
      else if (isTag(target, "textarea") && target.classList.contains("broll-sheet-notes-input")) {
        const row = target.closest("tr.srow");
        noteFocus = {
          id: target.getAttribute("data-id") ?? "",
          group: row?.getAttribute("data-group") ?? "",
          el: target,
          start: target.selectionStart ?? target.value.length,
          end: target.selectionEnd ?? target.value.length
        };
      }
    });
    listen(root, "focusout", event => {
      const target = event.target as HTMLElement;
      if (target.classList.contains("broll-sheet-add-input") && target.isConnected) addFocused = false;
      else if (isTag(target, "textarea") && target.classList.contains("broll-sheet-notes-input") && target.isConnected) {
        if (noteFocus?.el === target) noteFocus = null;
        followShots();
        commitNote(target);
      }
    });
    listen(root, "keydown", event => {
      const target = event.target as HTMLElement;
      if (isTag(target, "textarea") && target.classList.contains("broll-sheet-notes-input") && !event.isComposing &&
        (event.key === "Enter" || event.key === "Escape")) {
        event.preventDefault();
        followShots();
        noteFocus = null;
        if (event.key === "Escape") revertNote(target);
        // why: a save redraws the sheet at once, so leave the box first; its change and focusout save it
        target.blur();
        return;
      }
      if (event.key === "Escape" && target.classList.contains("broll-sheet-add-input")) {
        event.preventDefault();
        adding = false; addDraft = ""; addFocused = false;
        c.render();
      }
    });
  }

  function beforeRedraw(): void {
    followShots();
    if (noteFocus) {
      noteFocus.start = noteFocus.el.selectionStart ?? noteFocus.start;
      noteFocus.end = noteFocus.el.selectionEnd ?? noteFocus.end;
      taken = noteFocus;
    }
    disposeRender();
  }

  function render(host: HTMLElement, c: BrollSheetRenderContext): void {
    beforeRedraw();
    try {
      draw(host, c);
    } finally {
      settleNote();
    }
  }

  function draw(host: HTMLElement, c: BrollSheetRenderContext): void {
    ctx = c;
    drafts.letGo(draft => draft.box === NOTES_BOX && writers.has(draft.record, "notes", draft.text));
    inspector.letGoOfStored();
    const all = writers.entries();
    const live = new Set(all.map(e => e.id));
    for (const id of [...selection]) if (!live.has(id)) selection.delete(id);
    const unsaved = [...wordsOfRemovedShots(drafts, live), ...inspector.unsaved(live)];
    stripBehind = false;
    const shown = all.filter(e => inScope(e, c.scope) && matches(e, c.query));
    shownIds = new Set(shown.map(e => e.id));
    const doc = ports.document.current();
    const table = {
      tableId: BROLL_SHEET_TABLE, columns: BROLL_SHEET_COLUMNS, order: layout().order, selectMode: c.selectMode, inspectedId: c.inspectedId, selection, ownerName,
      cuts: cuts.html,
      groups: brollGroups(shown, group, { rows: doc?.rows ?? [], people: doc?.people ?? [] })
    };

    const root = document.createElement("div");
    root.className = "broll-sheet";
    root.innerHTML = subbarHtml(shown) + typedOrphansHtml(unsaved, unsavedLabel) + (shown.length ? sheetTableHtml(table) : emptyHtml(all, c.scope)) +
      '<div class="broll-sheet-add-row">' + addHtml() + '</div>';
    host.append(root);
    drawn = root;
    bindList(root, c);

    const tableEl = root.querySelector<HTMLTableElement>("table.broll-sheet-table");
    if (tableEl) {
      columns = bindTableColumns({
        table: tableEl,
        tableId: BROLL_SHEET_TABLE,
        defs: BROLL_SHEET_COLUMNS,
        layout: layout(),
        onCommit: next => {
          const before = layout().order.join("|");
          ports.columns.write(BROLL_SHEET_TABLE, next, BROLL_SHEET_COLUMNS);
          if (next.order.join("|") !== before) ctx?.render();
        }
      });
      cuts.watch(tableEl);
    }
    placeNotes(root);
    const last = addBox;
    addBox = root.querySelector<HTMLInputElement>(".broll-sheet-add-input");
    if (addBox && addFocused) {
      addBox.focus();
      const end = addBox.value.length;
      addBox.setSelectionRange(last?.selectionStart ?? end, last?.selectionEnd ?? end, last?.selectionDirection ?? undefined);
    }
  }

  return {
    id: "broll",
    label: "B-roll",
    count: () => writers.entries().filter(e => e.status !== "shot").length,
    render,
    beforeRedraw,
    afterRedraw: settleNote,
    hasItem: (id, scope) => writers.entries().some(e => e.id === id && inScope(e, scope)),
    inspectItem: (host, id) => inspector.inspectItem(host, id),
    refreshInspector: (host, id) => inspector.refresh(host, id),
    inspectorRecord: id => writers.entry(id)?.id ?? null,
    inspectorKey: id => ports.records.settledId(id),
    isColsCustom: () => isTableColumnLayoutCustom(layout(), BROLL_SHEET_COLUMNS),
    resetCols: () => { ports.columns.reset(BROLL_SHEET_TABLE, BROLL_SHEET_COLUMNS); },
    supportsSelect: true,
    onExitSelect: () => { selection.clear(); },
    renderBulkBar: (host, bulk) => renderSheetBulkBar(host, {
      writers, notices: ports.notices, visible: shownIds, done: bulk.exitSelect, changed: () => ctx?.render(),
      chosen: () => writers.entries().filter(e => selection.has(e.id))
    }),
    boxes,
    dispose: () => {
      settleNote();
      stopReplaced();
      disposeRender();
      inspector.reset();
      cuts.reset();
      noteFocus = null;
      ctx = null;
      drawn = null;
      shownIds = null;
    }
  };
}
