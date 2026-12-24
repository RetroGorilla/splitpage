import { BROLL_NAME_MAX } from "../../core/document/broll.ts";
import { cappedText, escapeHtml, typedText } from "../../core/document/text-policy.ts";
import { normalizeTagName } from "../../core/document/tags.ts";
import type { BrollEntry } from "../../core/production/broll.ts";
import { peopleOf, personById } from "../../core/production/records.ts";
import type { Person } from "../../core/production/records.ts";
import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import { cssAttr } from "../common/dom.ts";
import { followInPage, followKeys, followTarget, wordsOfRemovedShots } from "./follow-shots.ts";
import { knownLocations, knownProps } from "./sheet-choices.ts";
import { boxName, holdBox, onScreen, returnBox, sameName, showStored, typedFrom, whenStored } from "../common/open-boxes.ts";
import { createTypedDrafts, heldWrite, isHeld } from "../common/typed-drafts.ts";
import type { TypedDraft, TypedSave, TypedWrite } from "../common/typed-drafts.ts";
import { draftBox, markUnsaved, mirrorNote, restoreDraft, shotSubmit, submitShotField, submitShotName } from "./shot-fields.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";
import type { BrollSheetPorts } from "./ports.ts";
import type { BrollShotWriters } from "./sheet-writers.ts";

export interface ShotNoteDraft {
  readonly draft: (id: string) => string | null;
  readonly from: (id: string) => string | null;
  readonly drop: (id: string) => void;
}

export interface BrollShotInspectorHooks {
  readonly changed: () => void;
  readonly closeInspector: () => void;
  readonly sheetNote: ShotNoteDraft;
  readonly follow: () => void;
  readonly gone: (draft: TypedDraft) => void;
}

export interface BrollShotInspector {
  readonly inspectItem: (host: HTMLElement, id: string) => void;
  readonly refresh: (host: HTMLElement, id: string) => void;
  readonly note: ShotNoteDraft;
  readonly letGoOfStored: () => void;
  readonly follow: (entries: readonly BrollEntry[]) => void;
  readonly unsaved: (live: ReadonlySet<string>) => readonly TypedDraft[];
  readonly dismiss: (box: string, id: string) => void;
  readonly boxes: OpenBoxGroup;
  readonly reset: () => void;
}

const NOTES_BOX = "broll-insp-notes";
const RENAME_BOX = "broll-insp-rename-input";
const PROP_BOX = "broll-insp-prop-input";
const INSPECTOR_BOXES = ["broll-insp-notes", "broll-insp-rename-input", "broll-insp-prop-input"];
const UNSAVED_WHAT: Readonly<Record<string, string>> = { [NOTES_BOX]: "note", [RENAME_BOX]: "new name", [PROP_BOX]: "prop" };
const LOCATION_MAX = 80;
const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
const PARTS = ["head", "name", "status", "location", "owner", "props", "prop-add", "cuts", "notes", "foot"] as const;
type InspectorPart = typeof PARTS[number];

export function noteLinks(text: string): string[] {
  const out: string[] = [];
  for (const match of text.match(URL_RE) ?? []) {
    const url = match.replace(/[.,;:!?)\]]+$/, "");
    try {
      const parsed = new URL(url);
      if ((parsed.protocol === "http:" || parsed.protocol === "https:") && !out.includes(url)) out.push(url);
    } catch { }
  }
  return out;
}

export function shotNumberLabel(e: BrollEntry): string {
  if (e.orphaned) return "Orphan";
  return e.shotNumber || "Added here";
}

function isTag<K extends keyof HTMLElementTagNameMap>(el: Element, tag: K): el is HTMLElementTagNameMap[K] {
  return el.tagName.toLowerCase() === tag;
}

function syncNoteCells(id: string, source: HTMLTextAreaElement, saved: boolean, text = source.value): void {
  for (const cell of document.querySelectorAll<HTMLElement>('[data-note-cell="' + cssAttr("shot:" + id) + '"]')) {
    if (isTag(cell, "input") || isTag(cell, "textarea")) mirrorNote(source, [cell], saved);
    else {
      if (cell.textContent !== text) cell.textContent = text;
      cell.title = text;
    }
  }
}

export function createBrollShotInspector(ports: BrollSheetPorts, writers: BrollShotWriters, hooks: BrollShotInspectorHooks): BrollShotInspector {
  let renameTarget: BrollEntry | null = null;
  const renameDrafts = new Map<string, BrollEntry>();
  let confirmingId: string | null = null;
  let life: ReturnType<typeof createViewLifetime> | null = null;
  let drawn: HTMLElement | null = null;
  const drafts = createTypedDrafts(INSPECTOR_BOXES, hooks.gone, undefined,
    { box: RENAME_BOX, max: BROLL_NAME_MAX, stored: id => (writers.entry(id) ?? writers.entry(ports.records.settledId(id)))?.name ?? null });

  function people(): readonly Person[] {
    return ports.document.read(doc => peopleOf(doc));
  }

  function shownNote(e: BrollEntry): string {
    return drafts.draft(NOTES_BOX, e.id) ?? hooks.sheetNote.draft(e.id) ?? e.notes;
  }

  function linksHtml(text: string): string {
    return noteLinks(text).map(url => '<a class="broll-insp-link" href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' +
      escapeHtml(url) + '</a>').join("");
  }

  function partHtml(part: InspectorPart, e: BrollEntry): string {
    const id = escapeHtml(e.id);
    const name = e.name || "Untitled shot";
    switch (part) {
      case "head":
        return '<span class="broll-insp-num' + (e.orphaned ? ' is-orphan' : '') + '">' + escapeHtml(shotNumberLabel(e)) + '</span>' +
          (e.rowId ? '<button type="button" class="broll-insp-jump" data-act="jump">' + escapeHtml("Jump to " + e.beatNumber + " →") + '</button>' : '') +
          (e.orphaned ? '<p class="broll-insp-orphan" role="note">No longer in script</p>' : '');
      case "name":
        return renameTarget?.id === e.id
          ? '<form class="broll-insp-rename" data-act="rename-form">' +
              '<input type="text" class="broll-insp-rename-input ev-field" data-id="' + id + '" maxlength="200" aria-label="Shot name" value="' +
                escapeHtml(e.name ?? "") + '">' +
              '<button type="submit" class="btn-outline is-small">Save</button>' +
              '<button type="button" class="btn-outline is-small" data-act="rename-cancel">Cancel</button>' +
            '</form>'
          : '<h3 class="broll-insp-name">' + escapeHtml(name) + '</h3>' +
            (e.desc ? '<p class="broll-insp-desc">' + escapeHtml(e.desc) + '</p>' : '');
      case "status":
        return '<span class="broll-insp-label">Status</span><div class="broll-insp-status">' +
          '<div class="broll-seg" role="group" aria-label="Status">' +
            '<button type="button" data-act="status" data-status="unshot" aria-pressed="' + (e.status !== "shot") + '">To film</button>' +
            '<button type="button" data-act="status" data-status="shot" aria-pressed="' + (e.status === "shot") + '">Filmed</button>' +
          '</div>' +
          '<button type="button" class="broll-insp-reshoot' + (e.reshoot ? ' is-active' : '') + '" data-act="reshoot" aria-pressed="' +
            e.reshoot + '">' + (e.reshoot ? 'Reshoot' : 'Flag reshoot') + '</button></div>';
      case "location": {
        const known = knownLocations(ports);
        if (e.location && !known.some(n => normalizeTagName(n) === normalizeTagName(e.location))) known.unshift(e.location);
        return '<label class="broll-insp-label" for="broll-insp-loc-' + id + '">Location</label>' +
          '<select class="broll-insp-location ui-select" id="broll-insp-loc-' + id + '" data-act="location">' +
            '<option value=""' + (e.location ? '' : ' selected') + '>No location</option>' +
            known.map(n => '<option value="' + escapeHtml(n) + '"' +
              (normalizeTagName(n) === normalizeTagName(e.location) ? ' selected' : '') + '>' + escapeHtml(n) + '</option>').join("") +
          '</select>';
      }
      case "owner":
        return '<label class="broll-insp-label" for="broll-insp-owner-' + id + '">Owner</label>' +
          '<select class="broll-insp-owner ui-select" id="broll-insp-owner-' + id + '" data-act="owner">' +
            '<option value=""' + (e.owner ? '' : ' selected') + '>Unassigned</option>' +
            people().map(p => '<option value="' + escapeHtml(p.id) + '"' + (p.id === e.owner ? ' selected' : '') + '>' +
              escapeHtml(p.name) + '</option>').join("") +
          '</select>';
      case "props":
        return '<span class="broll-insp-label">Props</span>' +
          (e.props.length
            ? '<ul class="broll-insp-props">' + e.props.map(p => '<li class="broll-insp-prop"><span>' + escapeHtml(p.name) + '</span>' +
                (p.ref ? '<button type="button" class="broll-insp-prop-remove" data-act="prop-remove" data-ref="' + escapeHtml(p.ref) + '" aria-label="' +
                  escapeHtml("Remove prop " + p.name) + '">×</button>' : '') + '</li>').join("") + '</ul>'
            : '<p class="broll-muted">No props yet</p>');
      case "prop-add":
        return '<form class="broll-insp-prop-add" data-act="prop-form">' +
            '<input type="text" class="broll-insp-prop-input ev-field" data-id="' + id + '" list="broll-insp-prop-options" maxlength="80" ' +
              'placeholder="Add prop" aria-label="Add prop">' +
            '<button type="submit" class="btn-outline is-small">Add prop</button>' +
            '<datalist id="broll-insp-prop-options">' + knownProps(ports).map(n => '<option value="' + escapeHtml(n) + '"></option>').join("") + '</datalist>' +
          '</form>';
      case "cuts":
        return '<span class="broll-insp-label">Cuts against</span>' +
          (e.audioRef ? '<blockquote class="broll-insp-cuts">' + escapeHtml(e.audioRef) + '</blockquote>' : '<p class="broll-muted">No line yet</p>');
      case "notes": {
        const shown = shownNote(e);
        return '<label class="broll-insp-label" for="broll-insp-notes-' + id + '">Notes</label>' +
          '<textarea class="broll-insp-notes ev-field" id="broll-insp-notes-' + id + '" data-id="' + id + '" rows="4" maxlength="2000" ' +
            'placeholder="Notes for the shooter and producer">\n' + escapeHtml(e.notes) + '</textarea>' +
          '<div class="broll-insp-links"' + (noteLinks(shown).length ? '' : ' hidden') + '>' + linksHtml(shown) + '</div>';
      }
      case "foot":
        return '<button type="button" class="btn-outline is-small" data-act="rename">Rename</button>' +
          (writers.deletable(e)
            ? confirmingId === e.id
              ? '<button type="button" class="btn-outline is-small is-danger" data-act="delete-confirm">Confirm delete</button>' +
                '<button type="button" class="btn-outline is-small" data-act="delete-cancel">Cancel</button>'
              : '<button type="button" class="btn-outline is-small is-danger" data-act="delete">Delete shot</button>'
            : '');
    }
  }

  function buildPart(part: InspectorPart, e: BrollEntry): HTMLElement {
    const el = document.createElement("div");
    el.className = "broll-insp-part broll-insp-part-" + part;
    el.setAttribute("data-part", part);
    el.innerHTML = partHtml(part, e);
    const notes = el.querySelector<HTMLTextAreaElement>(".broll-insp-notes");
    const shown = shownNote(e);
    if (notes && shown !== e.notes) {
      restoreDraft(notes, shown, drafts.from(NOTES_BOX, e.id) ?? hooks.sheetNote.from(e.id));
      notes.setAttribute("data-unsaved", "true");
    }
    for (const box of [RENAME_BOX, PROP_BOX]) {
      const input = el.querySelector<HTMLInputElement>("." + box), draft = drafts.draft(box, e.id);
      if (input && draft !== null) restoreDraft(input, draft, drafts.from(box, e.id));
    }
    return el;
  }

  function buildRoot(e: BrollEntry): HTMLElement {
    const root = document.createElement("div");
    root.className = "broll-insp" + (e.reshoot ? " is-reshoot" : "");
    root.setAttribute("data-id", e.id);
    for (const part of PARTS) root.append(buildPart(part, e));
    bind(root);
    drawn = root;
    return root;
  }

  function dropNote(id: string, box: HTMLTextAreaElement): void {
    drafts.drop(NOTES_BOX, id);
    box.removeAttribute("data-unsaved");
    syncNoteCells(id, box, true);
  }

  function noteWritten(box: HTMLTextAreaElement, id: string, wrote: TypedWrite): TypedWrite {
    const held = isHeld(wrote);
    hooks.sheetNote.drop(id);
    if (!held) box.defaultValue = box.value;
    markUnsaved(box, held);
    syncNoteCells(id, box, !held, wrote === "gone" ? "" : box.value);
    return wrote;
  }

  function notesSave(id: string): TypedSave {
    return text => {
      const run = writers.setNotes(id, text);
      if (run === "gone") return typedText(text).trim() ? "gone" : "saved";
      return heldWrite(run);
    };
  }

  function commitNotes(box: HTMLTextAreaElement, quiet = false): TypedWrite | null {
    const id = box.getAttribute("data-id");
    if (id === null) return null;
    if (box.value === box.defaultValue) {
      dropNote(id, box);
      return null;
    }
    const stored = writers.entry(id)?.notes ?? null;
    return noteWritten(box, id, submitShotField(shotSubmit(drafts, ports, "broll-insp-notes", id, notesSave(id), quiet), "notes", box, stored));
  }

  function renameSave(id: string): TypedSave {
    return (text, quiet) => {
      const run = writers.rename(id, text, quiet, renameTarget);
      if (run === "gone") return typedText(text).trim() ? "gone" : "saved";
      return heldWrite(run);
    };
  }

  function propSave(id: string): TypedSave {
    return text => writers.entry(id) ? heldWrite(writers.addProp(id, text)) : "gone";
  }

  function rootId(root: HTMLElement): string {
    return root.getAttribute("data-id") ?? "";
  }

  function act(root: HTMLElement, action: string, target: HTMLElement): void {
    const id = rootId(root);
    const e = writers.entry(id);
    if (!e) return;
    if (action === "jump") {
      if (!e.rowId) return;
      ports.shotHiding.reveal(e.rowId);
      ports.rows.focusField(e.rowId, "visualText");
    } else if (action === "status") {
      const status = target.getAttribute("data-status") === "shot" ? "shot" : "unshot";
      if (status !== e.status && !writers.setShots([id], { status }).held) hooks.changed();
    } else if (action === "reshoot") {
      if (!writers.setShots([id], { reshoot: !e.reshoot }).held) hooks.changed();
    } else if (action === "prop-remove") {
      const ref = target.getAttribute("data-ref") ?? "";
      if (!writers.removeProp(id, ref).held) hooks.changed();
    } else if (action === "rename") {
      const waits = drafts.draft(RENAME_BOX, id) !== null;
      if (!waits && !writers.nameFits(e)) return;
      renameTarget = waits ? renameDrafts.get(id) ?? e : e;
      renameDrafts.set(id, renameTarget);
      confirmingId = null;
      redraw(root, e, "name");
      redraw(root, e, "foot");
      root.querySelector<HTMLInputElement>(".broll-insp-rename-input")?.focus();
    } else if (action === "rename-cancel") {
      renameTarget = null;
      renameDrafts.delete(id);
      drafts.drop(RENAME_BOX, id);
      redraw(root, e, "name");
      root.querySelector<HTMLElement>('[data-act="rename"]')?.focus();
    } else if (action === "delete") {
      confirmingId = id;
      redraw(root, e, "foot");
      root.querySelector<HTMLElement>('[data-act="delete-confirm"]')?.focus();
    } else if (action === "delete-cancel") {
      confirmingId = null;
      redraw(root, e, "foot");
      root.querySelector<HTMLElement>('[data-act="delete"]')?.focus();
    } else if (action === "delete-confirm") {
      const run = writers.remove(id);
      if (run.held) return;
      confirmingId = null;
      renameDrafts.delete(id);
      drafts.drop(NOTES_BOX, id);
      drafts.drop(RENAME_BOX, id);
      drafts.drop(PROP_BOX, id);
      if (run.changed) ports.notices.show("Removed from the list.", "ok");
      hooks.closeInspector();
      hooks.changed();
    }
  }

  function submitRename(root: HTMLElement, input: HTMLInputElement): void {
    const id = rootId(root);
    const wrote = submitShotName(shotSubmit(drafts, ports, "broll-insp-rename-input", id, renameSave(id)), input, input.value, writers.entry(id), renameTarget);
    if (isHeld(wrote)) { input.setAttribute("data-unsaved", "true"); return; }
    renameTarget = null;
    renameDrafts.delete(id);
    const e = writers.entry(id);
    if (e) redraw(root, e, "name");
    root.querySelector<HTMLElement>('[data-act="rename"]')?.focus();
    hooks.changed();
  }

  function saveOpenName(root: HTMLElement, input: HTMLInputElement): void {
    const id = rootId(root), held = holdBox(input), name = cappedText(held.text, BROLL_NAME_MAX);
    if (!name) { input.value = input.defaultValue; drafts.drop(RENAME_BOX, id); return; }
    const to = shotSubmit(drafts, ports, "broll-insp-rename-input", id, renameSave(id));
    if (isHeld(submitShotName(to, input, held.text, writers.entry(id), renameTarget))) { input.setAttribute("data-unsaved", "true"); return; }
    whenStored(() => sameName(writers.entry(id)?.name ?? "", name), stored => {
      const e = writers.entry(id);
      if (!stored || !e || drawn !== root) return;
      renameTarget = e;
      renameDrafts.set(id, e);
      redraw(root, e, "name");
      returnBox(root.querySelector<HTMLInputElement>(".broll-insp-rename-input"), held, true);
      hooks.changed();
    });
  }

  function submitProp(root: HTMLElement, input: HTMLInputElement, stay = false): void {
    const id = rootId(root), focused = input.ownerDocument.activeElement === input;
    const text = input.value;
    if (!typedText(text).trim()) return;
    const wrote = drafts.submit("broll-insp-prop-input", id, text, propSave(id));
    if (isHeld(wrote)) { input.setAttribute("data-unsaved", "true"); return; }
    input.value = "";
    input.defaultValue = "";
    hooks.changed();
    const e = writers.entry(id);
    if (e && root.isConnected) redraw(root, e);
    if (!stay || focused) input.focus();
  }

  function writeNotes(quiet: boolean): void {
    for (const { box, record, text } of drafts.held()) {
      if (box !== NOTES_BOX) continue;
      const area = drawnFor(record)?.querySelector<HTMLTextAreaElement>("." + NOTES_BOX);
      if (area) { commitNotes(area, quiet); continue; }
      const stored = writers.entry(record)?.notes ?? null, over = draftBox(drafts, NOTES_BOX, record, text, stored);
      noteWritten(over, record, submitShotField(shotSubmit(drafts, ports, "broll-insp-notes", record, notesSave(record), quiet), "notes", over, stored));
    }
  }

  function drawnFor(id: string): HTMLElement | null {
    return drawn && rootId(drawn) === id ? drawn : null;
  }

  function drawnBox({ box, record }: TypedDraft): HTMLInputElement | null {
    return drawnFor(record)?.querySelector<HTMLInputElement>("." + box) ?? null;
  }

  function nameWaits(draft: TypedDraft): boolean {
    if (draft.box === NOTES_BOX || draft.box === PROP_BOX && !draft.text.trim()) return false;
    return onScreen(drawnBox(draft)) || drafts.refused(draft.box, draft.record);
  }

  function emptiedName(): HTMLInputElement | null {
    const box = drawn?.querySelector<HTMLInputElement>("." + RENAME_BOX);
    return box && onScreen(box) && box.defaultValue && !box.value.trim() ? box : null;
  }

  function writeNames(): void {
    const emptied = emptiedName();
    if (drawn && emptied) saveOpenName(drawn, emptied);
    for (const draft of drafts.held()) {
      if (!nameWaits(draft)) continue;
      const { box, record, text } = draft, root = drawnFor(record), input = drawnBox(draft);
      if (root && input) { if (box === RENAME_BOX) saveOpenName(root, input); else submitProp(root, input, true); continue; }
      if (box === PROP_BOX) { drafts.submit("broll-insp-prop-input", record, text, propSave(record)); continue; }
      const target = renameTarget;
      renameTarget = renameDrafts.get(record) ?? null;
      const wrote = submitShotName(shotSubmit(drafts, ports, "broll-insp-rename-input", record, renameSave(record)),
        draftBox(drafts, RENAME_BOX, record, text, writers.entry(record)?.name ?? ""), text, writers.entry(record), renameTarget);
      renameTarget = target;
      if (!isHeld(wrote)) renameDrafts.delete(record);
    }
  }

  const waits = (draft: TypedDraft): boolean => draft.box === NOTES_BOX || nameWaits(draft);

  const boxes: OpenBoxGroup = {
    open: () => emptiedName() !== null || drafts.held().some(waits),
    names: () => drafts.held().filter(waits).map(({ box, record }) => boxName("the " + UNSAVED_WHAT[box] + " for",
      writers.entry(record)?.name || "Untitled shot", "the B-roll side panel")),
    commit: () => { writeNotes(false); writeNames(); },
    pause: () => { writeNotes(true); }
  };

  function bind(root: HTMLElement): void {
    const win = root.ownerDocument.defaultView;
    if (!win) return;
    life = createViewLifetime(win, () => true);
    life.listen(root, "click", event => {
      hooks.follow();
      const target = (event.target as Element | null)?.closest<HTMLElement>("[data-act]");
      if (!target || !root.contains(target) || target.tagName === "FORM" || target.tagName === "SELECT") return;
      act(root, target.getAttribute("data-act") ?? "", target);
    });
    life.listen(root, "submit", event => {
      event.preventDefault();
      hooks.follow();
      const form = event.target as unknown as HTMLFormElement;
      const action = form.getAttribute("data-act");
      if (action === "rename-form") {
        const input = form.querySelector<HTMLInputElement>(".broll-insp-rename-input");
        if (input) submitRename(root, input);
      } else if (action === "prop-form") {
        const input = form.querySelector<HTMLInputElement>(".broll-insp-prop-input");
        if (input) submitProp(root, input);
      }
    });
    life.listen(root, "change", event => {
      hooks.follow();
      const target = event.target as HTMLElement;
      const id = rootId(root);
      if (isTag(target, "select")) {
        const action = target.getAttribute("data-act");
        if (action === "location") {
          if (!writers.setShots([id], { location: cappedText(target.value, LOCATION_MAX) }).held) hooks.changed();
        } else if (action === "owner") {
          const owner = ports.document.read(doc => personById(doc, target.value)) ? target.value : "";
          if (!writers.setShots([id], { owner }).held) hooks.changed();
        }
      } else if (isTag(target, "textarea") && target.classList.contains("broll-insp-notes")) {
        if (!isHeld(commitNotes(target) ?? "kept")) hooks.changed();
      }
    });
    life.listen(root, "focusout", event => {
      const target = event.target as HTMLElement;
      // why: typed back to the text the box had on focus, a note already saved at a pause ends without a change event
      if (!isTag(target, "textarea") || !target.isConnected || target.value === target.defaultValue || target.hasAttribute("data-unsaved")) return;
      hooks.follow();
      if (!isHeld(commitNotes(target) ?? "kept")) hooks.changed();
    });
    life.listen(root, "input", event => {
      const target = event.target as HTMLElement;
      const id = rootId(root);
      if (isTag(target, "textarea") && target.classList.contains("broll-insp-notes")) {
        drafts.revise(NOTES_BOX, id, target.value, target.defaultValue, typedFrom(target));
        hooks.sheetNote.drop(id);
        if (target.value === target.defaultValue) dropNote(id, target); else syncNoteCells(id, target, false);
        const links = root.querySelector<HTMLElement>(".broll-insp-links");
        if (links) { links.innerHTML = linksHtml(target.value); links.hidden = !links.childElementCount; }
      } else if (isTag(target, "input") && target.classList.contains("broll-insp-rename-input")) {
        drafts.revise(RENAME_BOX, id, target.value, target.defaultValue);
        if (target.value === target.defaultValue) {
          const entry = writers.entry(id);
          if (entry?.name === target.value) renameFollows(entry);
        }
      } else if (isTag(target, "input") && target.classList.contains("broll-insp-prop-input")) {
        drafts.revise(PROP_BOX, id, target.value, target.defaultValue);
      }
    });
    life.listen(root, "keydown", event => {
      const target = event.target as HTMLElement;
      if (event.key === "Escape" && target.classList.contains("broll-insp-rename-input")) {
        event.preventDefault();
        hooks.follow();
        act(root, "rename-cancel", target);
      } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && isTag(target, "textarea")) {
        event.preventDefault();
        hooks.follow();
        if (!isHeld(commitNotes(target) ?? "kept")) hooks.changed();
      }
    });
  }

  function showsStored(select: HTMLSelectElement): boolean {
    const e = writers.entry(select.closest(".broll-insp")?.getAttribute("data-id") ?? "");
    const stored = select.getAttribute("data-act") === "owner" ? e?.owner : e?.location;
    return normalizeTagName(select.value) === normalizeTagName(stored);
  }

  function typingIn(el: Element | null): boolean {
    if (!el) return false;
    if (isTag(el, "select")) return showsStored(el);
    return el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && (el as HTMLInputElement).type === "text");
  }

  function focusKey(el: Element): string {
    return [el.getAttribute("data-act"), el.getAttribute("data-status"), el.getAttribute("data-ref")].join("|");
  }

  function keepsTyping(part: HTMLElement): boolean {
    const active = document.activeElement;
    if (active && part.contains(active) && typingIn(active)) return true;
    for (const box of part.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input[type=text], textarea")) {
      if (box.value !== box.defaultValue) return true;
    }
    return false;
  }

  function renameFollows(e: BrollEntry): void {
    // why: a name box with nothing of its writer's own shows a co-writer's new name, so Enter has to start from that one
    if (renameTarget?.id === e.id && drafts.draft(RENAME_BOX, e.id) === null) {
      renameTarget = e;
      renameDrafts.set(e.id, e);
    }
  }

  function redraw(root: HTMLElement, e: BrollEntry, rebuilt: InspectorPart | null = null): void {
    root.classList.toggle("is-reshoot", e.reshoot);
    renameFollows(e);
    for (const part of PARTS) {
      const old = root.querySelector<HTMLElement>(':scope > [data-part="' + part + '"]');
      const next = buildPart(part, e);
      if (old && part !== rebuilt && keepsTyping(old)) {
        const box = old.querySelector<HTMLInputElement | HTMLTextAreaElement>("input[type=text], textarea");
        const fresh = next.querySelector<HTMLInputElement | HTMLTextAreaElement>("input[type=text], textarea");
        if (box && fresh) showStored(box, fresh.defaultValue);
        continue;
      }
      const active = document.activeElement;
      const refocus = old && active && old.contains(active) && active.hasAttribute("data-act") ? focusKey(active) : null;
      if (old) old.replaceWith(next); else root.append(next);
      if (refocus !== null) {
        const again = Array.from(next.querySelectorAll<HTMLElement>("[data-act]")).find(el => focusKey(el) === refocus);
        again?.focus();
      }
    }
  }

  function letGoOfStored(): void {
    drafts.letGo(({ box, record, text }) => box !== PROP_BOX && writers.has(record, box === NOTES_BOX ? "notes" : "name", text));
  }

  function follow(entries: readonly BrollEntry[]): void {
    const { settledId } = ports.records, target = (was: BrollEntry, id: string) => followTarget(was, id, entries);
    followInPage(drawn, settledId);
    drafts.follow(settledId);
    followKeys(renameDrafts, settledId, target);
    if (renameTarget) renameTarget = target(renameTarget, settledId(renameTarget.id));
    if (confirmingId !== null) confirmingId = settledId(confirmingId);
  }

  function unsaved(live: ReadonlySet<string>): readonly TypedDraft[] {
    // why: taking a removed shot's pane away makes its focused box fire change, which would draw again inside this draw
    if (drawn && !live.has(rootId(drawn))) release();
    return wordsOfRemovedShots(drafts, live);
  }

  function inspect(host: HTMLElement, id: string): void {
    release();
    const e = writers.entry(id);
    // why: Version history and undo of a merge wait for a refused name, so its form is there again with its shot
    if (renameTarget?.id !== id) renameTarget = drafts.refused(RENAME_BOX, id) && renameDrafts.get(id) || null;
    if (confirmingId !== id) confirmingId = null;
    if (!e) {
      host.replaceChildren();
      const missing = document.createElement("p");
      missing.className = "broll-muted";
      missing.textContent = "This shot is no longer in the list.";
      host.append(missing);
      return;
    }
    renameFollows(e);
    host.replaceChildren(buildRoot(e));
  }

  function release(): void {
    life?.dispose();
    life = null;
    drawn = null;
  }

  return {
    inspectItem: inspect,
    refresh(host, id) {
      const root = host.querySelector<HTMLElement>(":scope > .broll-insp");
      const e = writers.entry(id);
      if (!life || !root || rootId(root) !== id || !e) { inspect(host, id); return; }
      redraw(root, e);
    },
    note: {
      draft: id => drafts.draft(NOTES_BOX, id),
      from: id => drafts.from(NOTES_BOX, id),
      drop: id => drafts.revise(NOTES_BOX, id, "", "")
    },
    letGoOfStored,
    follow,
    unsaved,
    dismiss: drafts.dismiss,
    boxes,
    reset() {
      release();
      renameTarget = null;
      confirmingId = null;
      renameDrafts.clear();
      drafts.clear();
    }
  };
}
