import { numberHtml } from "../common/number-html.ts";
import { groupItemsByScene } from "../../core/document/scene-items.ts";
import { prepContext, prepSceneKey, renderProductionOutline } from "./outline.ts";
import type { Person } from "../../core/production/records.ts";
import type { TagPanelPorts } from "./ports.ts";
import type { RemoveTagPorts, RenameTagPorts } from "../../application/commands/production-actions.ts";
import type { TagChange, OwnerChoice } from "../../application/commands/production-records.ts";
import type { RegistryEditor, SharedTagRenameRun, TagPlaceRef } from "../../application/commands/registry-editor.ts";
import { PLACE_CATEGORIES, isPlacedItem, productionPlaces, shownTagName } from "../../core/production/places.ts";
import type { ProductionPlace } from "../../core/production/places.ts";
import type { Command, DeepReadonly, DocumentView } from "../../application/session/document-session.ts";
import type { PresentedProductionEntry } from "../../core/production/index.ts";
import type { TagCategoryLook } from "../../core/production/looks.ts";

type PanelTagStatus = (typeof TAG_STATUSES)[number];
type PanelRowStatus = (typeof ROW_STATUSES)[number];
type PanelTagMention = PresentedProductionEntry["mentions"][number];
type BeatMentionGroup = { m: PanelTagMention; n: number; visual: boolean; audio: boolean };
type PersonTagGroup = { id: string; label: string; items: PresentedProductionEntry[] };
type ShootTagGroup = { name: string; rows: number[]; needs: Record<string, PresentedProductionEntry>; needOrder: string[] };
type PanelProductionOwner = TagPanelPorts["production"];
type PanelReadonlyArgs<A extends readonly unknown[]> = { [K in keyof A]: DeepReadonly<A[K]> };
type PanelProductionRead<K extends keyof PanelProductionOwner> =
  (...args: PanelReadonlyArgs<Parameters<PanelProductionOwner[K]>>) => ReturnType<PanelProductionOwner[K]>;
type PanelQuickAddArgs<A extends readonly unknown[]> = {
  [K in keyof A]: K extends "0" ? DeepReadonly<A[K]> | null : K extends "3" ? A[K] | null : A[K]
};
type PanelQuickAddRead = (...args: PanelQuickAddArgs<Parameters<typeof planQuickAdd>>) => ReturnType<typeof planQuickAdd>;
type PanelNullableArgs<A extends readonly unknown[], K extends keyof A> = { [P in keyof A]: P extends K ? A[P] | null : A[P] };
type PanelNullableCall<F extends (...args: never[]) => unknown, K extends keyof Parameters<F>> =
  (...args: PanelNullableArgs<Parameters<F>, K>) => ReturnType<F>;
import { tagStatusLampHtml } from "../common/tag-status.ts";
import { nextTagStatus, normalizeTagName, tagKey, tagPlaceName } from "../../core/document/tags.ts";
import { formatDuration, rowSeconds } from "../../core/production/timing.ts";
import { ROW_STATUSES, rowStatus, TAG_CATEGORIES, TAG_STATUSES, groupTagsByCategory, tagStatus } from "../../core/production/looks.ts";
import { cssAttr } from "../common/dom.ts";
import { idMap } from "../../core/document/id-map.ts";
import { PATH_MAX, cappedLongText, cappedText, escapeHtml, plainText, safeId as safeIdFrom } from "../../core/document/text-policy.ts";
import type { TagCategoryId } from "../../core/document/tags.ts";
import { planQuickAdd, rebasedQuickAdd } from "../../core/production/tags.ts";
import { addPersonCommand, deletePersonCommand, deleteTagsCommand, gearQuickAddCommand, retagCommand, tagCellsCommand, updateTagsCommand } from "../../application/commands/production-records.ts";
import { NOTHING_RAN, RECORD_REFUSED, recordCommandRun } from "../../application/commands/shared-records.ts";
import type { RecordCommandRun } from "../../application/commands/shared-records.ts";
import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import { followHidden, holdBox, onScreen, returnBox, sameName, sameSpot, touched, whenStored } from "../common/open-boxes.ts";
import { createTypedDrafts, heldWrite, isHeld, typedOrphansHtml } from "../common/typed-drafts.ts";
import type { TypedDraft, TypedDrafts, TypedSave, TypedWrite } from "../common/typed-drafts.ts";
import { PERSON_NAME_MAX, mergedTagNotes, personById as personIn, personNamed, registryEntryOf } from "../../core/production/records.ts";
import { removeCueRewrites, renameRewrites, retagMentions, retagRewrites } from "../../application/commands/tag-rewrites.ts";
import type { TagRenameOccurrence, TagRenamePlan } from "../../application/commands/tag-rewrites.ts";
import type { TagRenameBlock, TagRenameStep } from "../../core/production/tag-rename.ts";

import { removeTag, renameTag } from "../../application/commands/production-actions.ts";
import { rewrittenCopies } from "../../application/commands/document-edit.ts";


export let IS_TOUCH: boolean | undefined;

let ports: TagPanelPorts | null = null;
let tagEditPorts: (RemoveTagPorts & RenameTagPorts) | null = null;

function safeId(id: unknown, prefix: string) {
  return safeIdFrom(id, prefix, (ports as TagPanelPorts).ids);
}

function productionEntries() {
  return ((ports as TagPanelPorts).production.entries as PanelProductionRead<"entries">)((ports as TagPanelPorts).document.current());
}

function currentProductionIndex() {
  return ((ports as TagPanelPorts).production.current as PanelProductionRead<"current">)((ports as TagPanelPorts).document.current());
}

function tagsByCategory(all?: readonly PresentedProductionEntry[]) {
  return groupTagsByCategory(all || productionEntries());
}

function registryEntry(cat: string, name: string) {
  return registryEntryOf((ports as TagPanelPorts).document.current(), cat, name);
}

function personById(id: string | null) {
  return personIn((ports as TagPanelPorts).document.current(), id);
}

export function openProductionPanel() {
  if (!(ports as TagPanelPorts).document.current()) return;
  syncGrouping(ports as TagPanelPorts);
  (ports as TagPanelPorts).panels.open("production-panel");
  renderProduction();
}

export function revealProductionItem(rowId: string | null, key: string): void {
  const p = ports as TagPanelPorts;
  if (p.view.productionGroupBy() !== "prep" || !rowId) return;
  const beat = p.document.numbering().beats[rowId];
  if (!beat) return;
  renderProduction();
  const rows = p.document.current()?.rows.slice(beat.scene.start, beat.scene.end) ?? [];
  const showFilmed = p.view.prep().current().filmed.has(prepSceneKey(beat.scene.id));
  const position = rows.filter(row => row.status !== "shot" || showFilmed || row.id === rowId).findIndex(row => row.id === rowId);
  p.view.prep().reveal(prepSceneKey(beat.scene.id), rowId, position, prepContext('beat:' + rowId, key));
  renderProduction();
}

function gearEntries() {
  return productionEntries().filter(function (e) { return e.cat.id === "gear"; });
}

export function openGearPanel() {
  if (!(ports as TagPanelPorts).document.current()) return;
  syncGrouping(ports as TagPanelPorts);
  (ports as TagPanelPorts).panels.open("gear-panel");
  fillGearQuickAdd(true);
  renderProduction();
}

function updateGearBadge(n: number) {
  const badge = document.getElementById("gear-badge");
  if (!badge) return;
  if (n > 0) { badge.hidden = false; badge.textContent = n > 99 ? "99+" : String(n); }
  else badge.hidden = true;
}

export function updateGearCount() {
  updateGearBadge((ports as TagPanelPorts).document.current() ? gearEntries().length : 0);
}

function updateProductionBadge(n: number) {
  const badge = document.getElementById("production-badge");
  if (!badge) return;
  if (n > 0) { badge.hidden = false; badge.textContent = n > 99 ? "99+" : String(n); }
  else badge.hidden = true;
}

export function updateProductionCount() {
  updateProductionBadge((ports as TagPanelPorts).document.current() ? productionEntries().length : 0);
}

export function productionPanelsOpen() {
  const panel = document.getElementById("production-panel");
  const gearPanel = document.getElementById("gear-panel");
  return !!((panel && !panel.hidden) || (gearPanel && !gearPanel.hidden));
}

function updateGearHeadCount(n: number) {
  const el = document.getElementById("gear-head-count");
  if (!el) return;
  el.hidden = !n;
  el.innerHTML = '<span class="panel-count">' + n + '</span> item' + (n === 1 ? '' : 's');
}

export function renderGearList() {
  const panel = document.getElementById("gear-panel");
  if (!panel || panel.hidden || !(ports as TagPanelPorts).document.current()) return;
  const listEl = document.getElementById("gear-list") as HTMLElement;
  const entries = gearEntries();
  updateGearBadge(entries.length);
  updateGearHeadCount(entries.length);

  document.querySelectorAll("#gear-modes [data-group]").forEach(function (b) {
    const on = b.getAttribute("data-group") === (ports as TagPanelPorts).view.gearGroupBy();
    b.classList.toggle("is-active", on);
    b.setAttribute("aria-checked", on ? "true" : "false");
  });

  if (!entries.length) {
    listEl.innerHTML = '<div class="comments-empty">No gear tracked yet.<br><br>' +
      'Type <code>&lt;a lens&gt;</code> straight into the script, select words and ' +
      'press <strong>Tag</strong>, or just list it below — gear doesn’t have to be ' +
      'written into a beat to be tracked.</div>';
    return;
  }

  if ((ports as TagPanelPorts).view.gearGroupBy() === "by-scene") {
    listEl.innerHTML = renderProductionByScene(entries, true);
    return;
  }
  if ((ports as TagPanelPorts).view.gearGroupBy() === "scene") {
    const untracked = entries.filter(function (e) { return e.orphaned; }).length;
    listEl.innerHTML = renderProductionByBeat(entries.filter(function (e) { return !e.orphaned; })) +
      (untracked ? '<div class="tag-orphan-note">' + untracked +
        (untracked === 1 ? " item isn't" : " items aren't") +
        ' mentioned in any beat — switch to List to see ' +
        (untracked === 1 ? "it" : "them") + '.</div>' : '');
    return;
  }

  const rename = listEl.querySelector<HTMLInputElement>(".tag-rename-input");
  const keepRename = rename && rename.getAttribute("data-key") === (ports as TagPanelPorts).view.tagRenamingKey();
  const focused = rename && document.activeElement === rename;
  const selection = rename && [rename.selectionStart, rename.selectionEnd, rename.selectionDirection] as const;
  listEl.innerHTML = '<ul class="tag-list" aria-label="Gear items">' +
    entries.map(function (e) { return tagEntityHtml(e, { gear: true }); }).join("") + '</ul>';
  const replacement = listEl.querySelector<HTMLInputElement>(".tag-rename-input");
  if (keepRename && replacement && replacement.getAttribute("data-key") === rename.getAttribute("data-key") &&
      rename.getAttribute("data-registry-id") &&
      replacement.getAttribute("data-registry-id") === rename.getAttribute("data-registry-id") &&
      replacement.getAttribute("data-document-epoch") === rename.getAttribute("data-document-epoch")) {
    replacement.replaceWith(rename);
    if (focused) rename.focus({ preventScroll: true });
    if (selection) rename.setSelectionRange(selection[0], selection[1], selection[2] || undefined);
  }
}

function gearNames(): string[] {
  return gearEntries().map(function (e) { return e.name; })
    .sort(function (a, b) { return a.localeCompare(b); });
}

function gearLineShift(box: HTMLTextAreaElement, list: string): number | null {
  const from = box.value.lastIndexOf("\n", box.selectionStart - 1) + 1, to = box.value.indexOf("\n", box.selectionEnd);
  const at = ("\n" + list + "\n").indexOf("\n" + box.value.slice(from, to < 0 ? undefined : to) + "\n");
  return at < 0 ? null : at - from;
}

const gearTyped = new Map<string, "typing" | "revisited">();

// why: a co-writer can add the very line being typed, and typing on must not take their item off the list
function gearStart(box: HTMLTextAreaElement | null, raw: string): string[] {
  const shown = (box?.defaultValue ?? "").split("\n");
  if (!gearTyped.size) return shown;
  const original = new Set(shown);
  // why: only a removal on a later visit is unambiguous. A different line may still be the writer finishing theirs
  const removing = raw.split("\n").every(line => !line.trim() || original.has(line));
  return shown.filter(line => !gearTyped.has(line) || removing && gearTyped.get(line) === "revisited");
}

function fillGearQuickAdd(startOver = false) {
  const box = (document.getElementById("gear-quickadd-input") as HTMLTextAreaElement | null);
  if (!box) return;
  const focused = document.activeElement === box, names = gearNames(), list = names.join("\n");
  if (box.value === list && box.defaultValue !== list) box.defaultValue = list;
  if ((startOver || !focused) && box.value === box.defaultValue) {
    for (const line of gearTyped.keys()) gearTyped.set(line, "revisited");
  }
  // why: the box keeps the list its writer started from, so Update list can tell their changes from everybody else's
  if (box.value !== box.defaultValue && (!startOver || focused)) return;
  const draft = sharedRegistryLife() ? typed().draft("gear-quickadd-input", "") : null;
  if (draft !== null) { box.value = draft; box.setAttribute("data-unsaved", "true"); return; }
  if (focused && box.value === list) return;
  const shift = focused ? gearLineShift(box, list) : null, { selectionStart, selectionEnd, selectionDirection } = box;
  // why: letters typed after a jump would change another item, so a list without the cursor's line waits for the writer
  if (focused && shift === null && !startOver) return;
  for (const line of gearTyped.keys()) if (!names.includes(line)) gearTyped.delete(line);
  box.value = list;
  box.defaultValue = list;
  if (shift !== null) box.setSelectionRange(selectionStart + shift, selectionEnd + shift, selectionDirection);
}

export function applyGearQuickAdd() {
  typed().submit("gear-quickadd-input", "", (document.getElementById("gear-quickadd-input") as HTMLTextAreaElement).value || "", gearSave);
}

function gearSave(raw: string): TypedWrite {
  const native = (ports as TagPanelPorts).shared.native?.();
  const box = document.getElementById("gear-quickadd-input") as HTMLTextAreaElement | null;
  if (native && box?.defaultValue === raw) { gearTyped.clear(); fillGearQuickAdd(); return "saved"; }
  const list = rebasedQuickAdd(raw, gearStart(box, raw).join("\n"), gearNames());
  function planned(doc: DocumentView | null) { return (planQuickAdd as PanelQuickAddRead)(doc, (ports as TagPanelPorts).text.productionReaders, list, currentProductionIndex()); }
  const plan = (ports as TagPanelPorts).document.read(planned);
  const added = plan.added, removed = plan.removed;

  const run = native?.gear(list) ?? editRecords(gearQuickAddCommand(planned));
  if (run.held) return heldWrite(run);
  gearTyped.clear();
  if (box?.value === raw) box.defaultValue = raw;
  if (!run.changed) { fillGearQuickAdd(); return "saved"; }
  if (!native) renderProduction();
  if (!sharedRegistryLife()) fillGearQuickAdd();
  const parts = [];
  if (added) parts.push("added " + added);
  if (removed) parts.push("removed " + removed);
  (ports as TagPanelPorts).notices.show("Gear list updated — " + parts.join(", ") + ".", "ok");
  return "saved";
}

function joinBeatLinks(rowIds: readonly string[], link: (rowId: string) => string) {
  const groups = new Map<string, string[]>();
  for (const rowId of rowIds) {
    const letter = (ports as TagPanelPorts).document.numbering().beats[rowId]?.scene.letter ?? "";
    const links = groups.get(letter) ?? [];
    links.push(link(rowId));
    groups.set(letter, links);
  }
  return Array.from(groups, ([letter, links]) => '<span class="tag-beat-group"><span class="tag-beat-letter">' +
    escapeHtml(letter) + '</span> <span class="tag-beat-links">' + links.join(' ') + '</span></span>').join(' ');
}

function beatLinksHtml(item: PresentedProductionEntry) {
  const byRow = idMap<BeatMentionGroup>(), order: BeatMentionGroup[] = [];
  item.mentions.forEach(function (m) {
    let s = byRow[m.rowId];
    if (!s) { s = byRow[m.rowId] = { m: m, n: 0, visual: false, audio: false }; order.push(s); }
    s.n++;
    if (m.field === "visualText") s.visual = true; else s.audio = true;
  });
  order.sort(function (a, b) { return a.m.rowIndex - b.m.rowIndex; });
  return joinBeatLinks(order.map(s => s.m.rowId), function (rowId) {
    const s = byRow[rowId] as BeatMentionGroup;
    const num = ((ports as TagPanelPorts).document.numbering().beats[s.m.rowId]?.full ?? "");
    const label = "Beat " + num + " · " +
      (s.visual && s.audio ? "Visual and Audio" : s.visual ? "Visual" : "Audio") +
      (s.n > 1 ? " · " + s.n + " mentions" : "") + " — go to it";
    return '<button type="button" class="tag-scene jump-link" data-action="jump-tag" data-row="' +
      escapeHtml(s.m.rowId) + '" data-key="' + escapeHtml(item.key) + '" title="' +
      escapeHtml(label) + '" aria-label="' + escapeHtml(label) + '">' + escapeHtml((ports as TagPanelPorts).document.numbering().beats[rowId]?.short ?? "") + '</button>';
  });
}

function mentionLinksHtml(item: PresentedProductionEntry) {
  const seen: Record<string, { n: number; m: PanelTagMention }> = {}, order: string[] = [];
  item.mentions.forEach(function (m) {
    const k = m.rowIndex + "|" + m.field;
    if (seen[k]) { (seen[k] as { n: number; m: PanelTagMention }).n++; return; }
    seen[k] = { n: 1, m: m };
    order.push(k);
  });
  return order.map(function (k) {
    const entry = seen[k] as { n: number; m: PanelTagMention };
    const num = ((ports as TagPanelPorts).document.numbering().beats[entry.m.rowId]?.full ?? "");
    return '<button type="button" class="tag-mention jump-link" data-action="jump-tag" data-row="' +
      escapeHtml(entry.m.rowId) + '" data-key="' + escapeHtml(item.key) + '" title="Go to this mention in beat ' +
      num + '"><span class="tag-figure">' + numberHtml(num) + '</span> ' +
      (entry.m.field === "visualText" ? "Visual" : "Audio") +
      (entry.n > 1 ? ' <span class="tag-figure">×' + entry.n + '</span>' : '') + '</button>';
  }).join(", ");
}

function personAvatarHtml(name: string) {
  const initial = Array.from(String(name || "").trim())[0] || "?";
  return '<span class="person-avatar" style="--presence:' + (ports as TagPanelPorts).personColors.personColor(name) + '" aria-hidden="true">' +
    escapeHtml(initial.toUpperCase()) + '</span>';
}

function ownerCellHtml(owner: ReturnType<typeof personIn>) {
  if (!owner) {
    return '<span class="tag-owner is-none"><span aria-hidden="true">—</span>' +
      '<span class="tag-sr">Unassigned</span></span>';
  }
  const first = String(owner.name).trim().split(/\s+/)[0] || owner.name;
  return '<span class="tag-owner" title="' + escapeHtml(owner.name) + '">' + personAvatarHtml(owner.name) +
    '<span class="tag-owner-name">' + escapeHtml(first) + '</span></span>';
}

function statusCellHtml(item: PresentedProductionEntry) {
  const st = tagStatus(item.status) || (TAG_STATUSES[0] as PanelTagStatus);
  const k = escapeHtml(item.key);
  const inner = tagStatusLampHtml(st.id) + escapeHtml(st.label);
  const nextSt = tagStatus(nextTagStatus(st.id)) || (TAG_STATUSES[0] as PanelTagStatus);
  return '<button type="button" class="tag-status-pill" data-action="tag-status-cycle" data-key="' + k +
    '" title="' + escapeHtml(st.label + " — click for " + nextSt.label) + '" aria-label="' +
    escapeHtml("Status: " + st.label + ". Click for " + nextSt.label) + '">' + inner + '</button>';
}

function tagFieldId(what: string, gear: boolean, key: string) {
  return "tag-" + what + "-" + (gear ? "g-" : "p-") +
    String(key).replace(/[^A-Za-z0-9]/g, function (c) { return "_" + c.charCodeAt(0).toString(16); });
}

function iconHtml(id: string, cls?: string) {
  return '<svg' + (cls ? ' class="' + cls + '"' : '') + ' aria-hidden="true" focusable="false"><use href="#' + id + '"/></svg>';
}

function shownName(item: PresentedProductionEntry): string {
  return shownTagName(item.cat.id, item);
}

function namedInScript(item: PresentedProductionEntry): boolean {
  return isPlacedItem(item.cat.id, item);
}

function untaggedMentionCount(item: PresentedProductionEntry) {
  if (!(ports as TagPanelPorts).document.current() || !item.name) return 0;
  const native = (ports as TagPanelPorts).shared.native?.();
  if (native) return native.untaggedMentionCount(item.name);
  return (ports as TagPanelPorts).bulkTag(((ports as TagPanelPorts).document.current() as DocumentView).rows, item.name, item.cat.id, item.name, false, true).hits;
}

function untaggedMentionsHtml(item: PresentedProductionEntry) {
  const n = namedInScript(item) ? 0 : untaggedMentionCount(item);
  if (!n) return "";
  return '<dt>Untagged</dt><dd class="tag-untagged-dd">' +
    '<button type="button" class="btn-outline is-small" data-action="tag-all-mentions" data-key="' +
      escapeHtml(item.key) + '" title="Tag every plain-text mention of ' + escapeHtml(shownName(item)) +
      ' in the Visual column">Tag all ' + n + ' mention' + (n === 1 ? '' : 's') + '</button></dd>';
}

export function tagAllMentions(key: string | null) {
  const native = (ports as TagPanelPorts).shared.native?.();
  if (!native && (ports as TagPanelPorts).sharedCommands.refuseUnsupported()) return;
  const item = findTagByKey(key);
  if (!item) return;
  (ports as TagPanelPorts).undo.breakCoalescing();
  const hits = native ? native.tagMentions(tagRef(item)) : tagAllMentionsAlone(item);
  if (hits.run.held) return;
  if (!hits.hits) {
    (ports as TagPanelPorts).notices.show("No untagged mentions of " + shownName(item) + " left.", "warn");
    return;
  }
  (ports as TagPanelPorts).undo.breakCoalescing();
  (ports as TagPanelPorts).notices.show("Tagged " + hits.hits + " mention" + (hits.hits === 1 ? "" : "s") + " of " + shownName(item), "ok");
}

function tagAllMentionsAlone(item: PresentedProductionEntry): { readonly run: RecordCommandRun; readonly hits: number } {
  const p = ports as TagPanelPorts;
  const hits = p.bulkTag(jsonRows(), item.name, item.cat.id, item.name, false, true).hits;
  const tagged = rewrittenCopies(["visualText"], function (rows) { p.bulkTag(rows, item.name, item.cat.id, item.name, false, false); });
  const changed = !!hits && p.edits.edit(tagCellsCommand("tag-all-mentions", tagged, tagRef(item), p.edits.stamps));
  return { run: NOTHING_RAN, hits: changed ? hits : 0 };
}

function unmergedTagEditsHtml(item: PresentedProductionEntry): string {
  return (item.unmergedEdits ?? []).map(({ field, value }) => {
    const label = field === "notes" ? "Notes" : field === "owner" ? "Assigned to" : field === "path" ? "File path / link" : "Status";
    const text = field === "owner" ? personById(value)?.name ?? value : field === "status" ? tagStatus(value)?.label ?? value : value;
    return '<dt>Unmerged edit · ' + label + '</dt><dd>' + escapeHtml(text).replace(/\n/g, '<br>') + '</dd>';
  }).join("");
}

function tagEntityDetailHtml(item: PresentedProductionEntry, renaming: boolean, gear: boolean, detailId: string, prep = false, idKey = item.key) {
  if (sharedRegistryLife() && typed().draft("tag-rename-input", item.id ?? "") !== null) renaming = true;
  const k = escapeHtml(item.key);
  const name = escapeHtml(shownName(item)), renames = !gear && !namedInScript(item);
  const st = tagStatus(item.status) || (TAG_STATUSES[0] as PanelTagStatus);
  const ownerId = tagFieldId("owner", gear, idKey);
  const notesId = tagFieldId("notes", gear, idKey);
  const renameId = tagFieldId("rename", gear, idKey);

  const choices = TAG_STATUSES.map(function (s) {
    const on = s.id === st.id;
    return '<button type="button" role="' + (gear ? 'menuitemradio' : 'radio') + '" class="' +
        (gear ? 'tag-menu-item' : 'tag-status-choice') + (on ? ' is-active' : '') +
        '" data-action="tag-status-set" data-key="' + k + '" data-status="' + escapeHtml(s.id) +
        '" aria-checked="' + (on ? 'true' : 'false') + '">' +
      tagStatusLampHtml(s.id) + escapeHtml(s.label) + '</button>';
  }).join("");
  const status = gear
    ? '<div class="tag-menu-wrap">' +
        '<button type="button" class="tag-status-menu-btn tag-menu-btn" aria-haspopup="menu" aria-expanded="false" ' +
          'aria-label="' + escapeHtml("Status: " + st.label + ". Change") + '">' +
          tagStatusLampHtml(st.id) + escapeHtml(st.label) + iconHtml("i-chevron-down", "tag-chevron") +
        '</button>' +
        '<div class="tag-menu tag-status-seg" role="menu" aria-label="Status of ' + name + '" hidden>' + choices + '</div>' +
      '</div>'
    : '<div class="tag-status-seg" role="radiogroup" aria-label="Status of ' + name + '">' + choices + '</div>';

  const ownerField = '<span class="ev-field tag-owner-field">' +
      '<select class="tag-owner-select' + (personById(item.owner) ? '' : ' is-unassigned') + '" id="' + ownerId +
        '" data-key="' + k + '">' +
        '<option value=""' + (item.owner ? '' : ' selected') + '>Unassigned</option>' +
        (((ports as TagPanelPorts).document.current()?.people as readonly Person[] | null | undefined) || []).map(function (p) {
          return '<option value="' + escapeHtml(p.id) + '"' +
            (p.id === item.owner ? ' selected' : '') + '>' + escapeHtml(p.name) + '</option>';
        }).join("") +
      '</select>' +
      iconHtml("i-chevron-down", "ev-chevron") +
    '</span>';
  const addPerson =
    '<button type="button" class="tag-person-add tag-quiet-btn" data-action="tag-person-new" data-key="' + k +
      '" title="Add someone to the crew list"' +
      (gear ? ' aria-label="Add a person to the crew list">' + iconHtml("i-plus") + 'Person' : '>Add person') +
    '</button>';
  const personRow = ((ports as TagPanelPorts).view.tagAddingPersonKey() === item.key ||
    !!sharedRegistryLife() && typed().draft("tag-person-input", item.id ?? "") !== null)
    ? '<div class="tag-person-row">' +
        '<input type="text" class="tag-person-input ev-field" data-registry-id="' + escapeHtml(item.id || '') + '" data-key="' + k +
          '" placeholder="Their name" maxlength="60" aria-label="The new person’s name">' +
        '<button type="button" class="btn-outline is-small" data-action="tag-person-save" data-key="' + k + '">Add</button>' +
        '<button type="button" class="tag-quiet-btn" data-action="tag-person-cancel">Cancel</button>' +
      '</div>'
    : '';

  const more =
    '<div class="tag-menu-wrap tag-more">' +
      '<button type="button" class="tag-more-btn tag-menu-btn' + (gear ? ' tag-icon-btn' : ' btn-outline is-small is-icon') +
        '" aria-haspopup="menu" aria-expanded="false" title="More" aria-label="' +
        escapeHtml("More actions for " + shownName(item) + ": " + (renames ? "Rename, " : "") +
          (item.orphaned ? "Delete from list" : "Remove label")) + '">' + iconHtml("i-more") + '</button>' +
      '<div class="tag-menu" role="menu" aria-label="' + escapeHtml("Actions for " + shownName(item)) + '" hidden>' +
        (!renames ? '' :
          '<button type="button" role="menuitem" class="tag-menu-item" data-action="tag-rename" data-key="' + k + '">' +
            iconHtml("i-pen") + '<span class="tag-menu-label">Rename</span></button>') +
        (item.orphaned
          ? '<button type="button" role="menuitem" class="tag-menu-item danger" data-action="tag-delete" data-key="' + k + '">' +
              iconHtml("i-trash") + '<span class="tag-menu-label">Delete from list</span></button>'
          : '<button type="button" role="menuitem" class="tag-menu-item danger" data-action="tag-remove" data-key="' + k + '">' +
              iconHtml("i-tag") + '<span class="tag-menu-label">Remove label</span></button>') +
      '</div>' +
    '</div>';

  const dl = '<dl class="tag-entity-detail' + (gear ? ' is-gear' : '') + '" id="' + detailId + '">' +
      (renaming
        ? '<dt><label for="' + renameId + '">Name</label></dt>' +
          '<dd class="tag-rename-row">' +
            '<input type="text" class="tag-rename-input ev-field" id="' + renameId + '" value="' + name +
              '" data-key="' + k + '" data-registry-id="' + escapeHtml(item.id || '') +
              '" data-document-epoch="' + (ports as TagPanelPorts).lifetime.epoch() + '">' +
            '<button type="button" class="btn-outline is-small" data-action="tag-rename-save" data-key="' + k + '">Save</button>' +
            '<button type="button" class="tag-quiet-btn" data-action="tag-rename-cancel">Cancel</button>' +
          '</dd>'
        : '') +
      '<dt>Status</dt><dd class="tag-status-dd">' + status + '</dd>' +
      untaggedMentionsHtml(item) +
      (gear
        ? '<dt>Mentions</dt><dd class="tag-mentions">' +
            (item.orphaned ? '<span class="tag-orphan-badge">Not in script</span>' : mentionLinksHtml(item)) + '</dd>'
        : '') +
      '<dt><label for="' + ownerId + '">Assigned to</label></dt>' +
      '<dd class="tag-owner-dd">' + ownerField + addPerson + (gear ? '' : more) + personRow + '</dd>' +
      '<dt><label for="' + notesId + '">Notes &amp; links</label></dt>' +
      '<dd class="tag-notes-dd">' +
        '<textarea class="tag-notes-input ev-field" data-registry-id="' + escapeHtml(item.id || '') + '" id="' + notesId + '" data-key="' + k + '" rows="2" ' +
          'placeholder="Reference link, file path, spec, where it’s coming from…">\n' + escapeHtml(item.notes) + '</textarea>' +
      '</dd>' + unmergedTagEditsHtml(item) +
    '</dl>';
  if (prep) return '<div class="prep-notes" id="' + detailId + '">' +
    (renaming ? '<div class="tag-rename-row"><input type="text" class="tag-rename-input ev-field" value="' + name +
      '" data-key="' + k + '" data-registry-id="' + escapeHtml(item.id || '') + '" data-document-epoch="' +
      (ports as TagPanelPorts).lifetime.epoch() + '" aria-label="Item name">' +
      '<button type="button" class="btn-outline is-small" data-action="tag-rename-save" data-key="' + k + '">Save</button>' +
      '<button type="button" class="tag-quiet-btn" data-action="tag-rename-cancel">Cancel</button></div>' : '') +
    '<label for="' + notesId + '">Notes &amp; links</label>' +
    '<textarea class="tag-notes-input ev-field" data-registry-id="' + escapeHtml(item.id || '') + '" id="' + notesId + '" data-key="' + k + '" rows="2" placeholder="Reference link, spec, where it is coming from">\n' + escapeHtml(item.notes) + '</textarea>' +
    '<div class="prep-notes-tools">' + addPerson + more + '</div>' + personRow +
    '<dl class="prep-untagged">' + untaggedMentionsHtml(item) + unmergedTagEditsHtml(item) + '</dl></div>';
  if (!gear) return dl;
  return dl +
    '<div class="tag-detail-foot">' +
      (renaming ? '' :
        '<button type="button" class="tag-quiet-btn tag-rename-btn" data-action="tag-rename" data-key="' + k + '">' +
          iconHtml("i-pen") + 'Rename</button>') +
      more +
    '</div>';
}

function tagEntityHtml(item: PresentedProductionEntry, opts?: { gear?: boolean; selection?: boolean; dot?: boolean; idSuffix?: string }) {
  opts = opts || {};
  const gear = !!opts.gear;
  const renaming = (ports as TagPanelPorts).view.tagRenamingKey() === item.key;
  const shared = (ports as TagPanelPorts).shared;
  const hasDraft = shared.native?.() && item.id && ["tag-notes-input", "tag-person-input", "tag-rename-input"]
    .some(box => typed().draft(box, item.id as string) !== null);
  const expanded = (ports as TagPanelPorts).view.tagExpandedKey() === item.key || renaming || hasDraft;
  const k = escapeHtml(item.key);
  const selected = opts.selection && (ports as TagPanelPorts).selection.selected(item.key);
  const idKey = item.key + (opts.idSuffix ?? "");
  const detailId = tagFieldId("detail", gear, idKey);
  const dot = '<span class="tag-row-dot" data-tag-cat="' + item.cat.id + '" aria-hidden="true"></span>';
  return '<li class="tag-entity' + (gear ? ' is-gear' : '') + (item.orphaned ? ' is-orphaned' : '') +
      (expanded ? ' is-expanded' : '') +
      (selected ? ' is-selected' : '') +
      '" style="--dot:' + item.cat.color + '" data-key="' + k +
      '" aria-selected="' + (selected ? 'true' : 'false') + '">' +
    '<div class="tag-entity-row">' +
      (gear ? dot : '') +
      '<button type="button" class="tag-entity-head" data-action="tag-expand" data-key="' + k +
        '" aria-expanded="' + (expanded ? 'true' : 'false') + '"' +
        (expanded ? ' aria-controls="' + detailId + '"' : '') + '>' +
        (opts.dot ? dot : '') + '<span class="tag-entity-name">' + escapeHtml(shownName(item)) + '</span>' +
      '</button>' +
      statusCellHtml(item) +
      '<span class="tag-scenes">' +
        (item.orphaned ? '<span class="tag-orphan-badge">Not in script</span>' : beatLinksHtml(item)) +
      '</span>' +
      (gear ? '' : ownerCellHtml(personById(item.owner))) +
    '</div>' +
    (expanded ? tagEntityDetailHtml(item, renaming, gear, detailId, false, idKey) : '') +
  '</li>';
}

function renderProductionByScene(entries: readonly PresentedProductionEntry[], gear: boolean): string {
  const doc = (ports as TagPanelPorts).document.current();
  const numbering = (ports as TagPanelPorts).document.numbering();
  const mentions = entries.flatMap(item => item.mentions.map(mention => ({ item, rowId: mention.rowId })));
  const result = groupItemsByScene(doc ?? { rows: [] }, mentions, mention => mention.rowId, numbering);
  const assigned = new Set(result.groups.flatMap(group => group.items.map(mention => mention.item.key)));
  const section = (title: string, items: readonly PresentedProductionEntry[], suffix: string, scene: string) =>
    '<section class="tag-scene-group" data-scene-group="' + escapeHtml(suffix) + '" data-tag-scene="' + escapeHtml(scene) + '"><h3 class="tag-scene-group-head">' + escapeHtml(title) + '</h3>' +
    '<ul class="tag-list">' + items.map(item => tagEntityHtml(item, { gear, idSuffix: suffix })).join("") + '</ul></section>';
  const groups = result.groups.map((group, index) => {
    const items = Array.from(new Map(group.items.map(mention => [mention.item.key, mention.item])).values());
    return section('Scene ' + group.scene.letter + (group.scene.name ? ' · ' + group.scene.name : ''), items, ':scene:' + index, prepSceneKey(group.scene.id));
  });
  const unassigned = entries.filter(item => !assigned.has(item.key));
  if (unassigned.length) groups.push(section('No scene', unassigned, ':unassigned', 'unassigned'));
  return groups.join("");
}

function renderProductionByBeat(all: readonly PresentedProductionEntry[]) {
  const byRow: Record<number, Record<string, PresentedProductionEntry>> = {};
  all.forEach(function (item) {
    item.mentions.forEach(function (m) {
      if (!byRow[m.rowIndex]) byRow[m.rowIndex] = {};
      (byRow[m.rowIndex] as Record<string, PresentedProductionEntry>)[item.key] = item;
    });
  });
  const indexes = Object.keys(byRow).map(Number).sort(function (a, b) { return a - b; });
  return indexes.map(function (idx) {
    const items = Object.keys(byRow[idx] as Record<string, PresentedProductionEntry>).map(function (k) { return (byRow[idx] as Record<string, PresentedProductionEntry>)[k] as PresentedProductionEntry; });
    return '<section class="tag-scene-group">' +
      '<h3 class="tag-scene-group-head">Beat <span class="tag-figure">' + numberHtml((ports as TagPanelPorts).document.numbering().beats[(ports as TagPanelPorts).document.current()?.rows[idx]?.id ?? ""]?.full ?? "") + '</span></h3>' +
      '<ul class="tag-pills">' +
        items.map(function (item) {
          return '<li class="tag-pill" style="--dot:' + item.cat.color + '">' +
            '<span class="tag-cat-dot" data-tag-cat="' + item.cat.id + '" aria-hidden="true"></span>' +
            escapeHtml(shownName(item)) + '</li>';
        }).join("") +
      '</ul>' +
    '</section>';
  }).join("");
}

function renderProductionByPerson(all: readonly PresentedProductionEntry[]) {
  const buckets = idMap<PersonTagGroup>(), order: string[] = [];
  function bucket(id: string, label: string) {
    if (!buckets[id]) { buckets[id] = { id: id, label: label, items: [] }; order.push(id); }
    return buckets[id] as PersonTagGroup;
  }
  (((ports as TagPanelPorts).document.current()?.people as readonly Person[] | null | undefined) || []).forEach(function (p) { bucket(p.id, p.name); });
  all.forEach(function (item) {
    const p = personById(item.owner);
    bucket(p ? p.id : "", p ? p.name : "Unassigned").items.push(item);
  });
  order.sort(function (a, b) { return (a === "" ? 1 : 0) - (b === "" ? 1 : 0); });

  return order.map(function (id) {
    const g = buckets[id] as PersonTagGroup;
    return '<section class="tag-group">' +
      '<h3 class="tag-group-head tag-person-head">' +
        (id ? personAvatarHtml(g.label) : iconHtml("i-person", "tag-person-none")) +
        '<span class="tag-person-name">' + escapeHtml(g.label) + '</span>' +
        '<span class="tag-group-count">' + g.items.length + '</span>' +
        (id ? '<button type="button" class="tag-person-remove" data-action="person-delete" ' +
                'data-person="' + escapeHtml(id) + '" title="Remove from the crew list" aria-label="' +
                escapeHtml("Remove " + g.label + " from the crew list") + '">' +
                iconHtml("i-close") + '</button>' : '') +
      '</h3>' +
      (g.items.length
        ? '<ul class="tag-list">' +
            g.items.map(function (e) { return tagEntityHtml(e, { selection: true, dot: true }); }).join("") +
          '</ul>'
        : '<div class="tag-orphan-note">Nothing assigned yet.</div>') +
    '</section>';
  }).join("");
}

function renderProductionByShoot(entries?: readonly PresentedProductionEntry[]) {
  const doc = (ports as TagPanelPorts).document.current();
  if (!doc) return '<div class="comments-empty">Nothing to schedule yet.</div>';
  const numbering = (ports as TagPanelPorts).document.numbering();
  const live = entries || productionEntries();
  const byRow: Record<number, PresentedProductionEntry[]> = {};
  live.forEach(function (item) {
    item.mentions.forEach(function (m) {
      (byRow[m.rowIndex] = byRow[m.rowIndex] || []).push(item);
    });
  });

  const groups: Record<string, ShootTagGroup> = {}, order: string[] = [];
  function group(key: string, name: string) {
    if (!groups[key]) { groups[key] = { name: name, rows: [], needs: {}, needOrder: [] }; order.push(key); }
    return groups[key] as ShootTagGroup;
  }

  doc.rows.forEach(function (row, i) {
    const here = byRow[i] || [];
    const locs = here.filter(function (t) { return t.cat.id === "location"; });
    const targets = locs.length
      ? locs.map(function (t) { return { key: t.key, name: t.name }; })
      : [{ key: "", name: "No location set" }];
    targets.forEach(function (t) {
      const g = group(t.key, t.name);
      if (g.rows.indexOf(i) === -1) g.rows.push(i);
      here.forEach(function (item) {
        if (item.cat.id === "location") return;
        if (g.needs[item.key]) return;
        g.needs[item.key] = item;
        g.needOrder.push(item.key);
      });
    });
  });

  if (!order.length) return '<div class="comments-empty">Nothing to schedule yet.</div>';
  order.sort(function (a, b) { return (a === "" ? 1 : 0) - (b === "" ? 1 : 0); });

  return order.map(function (key) {
    const g = groups[key] as ShootTagGroup;
    const shot = g.rows.filter(function (i) { return (doc.rows[i] as DocumentView["rows"][number]).status === "shot"; }).length;
    const secs = g.rows.reduce(function (n, i) { return n + rowSeconds(doc.rows[i] as DocumentView["rows"][number], doc, (ports as TagPanelPorts).text.productionReaders); }, 0);
    const done = shot === g.rows.length;
    return '<section class="shoot-group" data-shoot-key="' + escapeHtml(key) + '" style="--dot:' + (key ? (TAG_CATEGORIES[1] as TagCategoryLook).color : "var(--border-strong)") + '">' +
      '<h3 class="shoot-head">' +
        '<span class="tag-cat-dot"' + (key ? ' data-tag-cat="' + (TAG_CATEGORIES[1] as TagCategoryLook).id + '"' : '') + ' aria-hidden="true"></span>' +
        '<span class="shoot-name">' + escapeHtml(g.name) + '</span>' +
        '<span class="shoot-progress' + (done ? ' is-done' : '') + '">' +
          '<span class="tag-figure">' + shot + ' of ' + g.rows.length + '</span> filmed · ' +
          '<span class="tag-figure">' + formatDuration(secs) + '</span></span>' +
      '</h3>' +
      '<dl class="shoot-detail">' +
        '<dt>Beats</dt>' +
        '<dd class="shoot-scenes">' +
          groupItemsByScene(doc, g.rows.map(i => doc.rows[i] as DocumentView["rows"][number]), row => row.id, numbering).groups.map(function (group) {
            return '<section class="shoot-scene"><h4>' + escapeHtml('Scene ' + group.scene.letter + (group.scene.name ? ' · ' + group.scene.name : '')) + '</h4><div class="shoot-beats">' + group.items.map(function (row) {
            const st = rowStatus(row.status) || (ROW_STATUSES[0] as PanelRowStatus);
            const label = "Beat " + (numbering.beats[row.id]?.full ?? "") + " · " + st.label + " — go to it";
            return '<button type="button" class="shoot-beat' + (row.status === "shot" ? ' is-shot' : '') + (row.id === (ports as TagPanelPorts).focus.lastRow() ? ' is-current' : '') +
              '"' + (row.id === (ports as TagPanelPorts).focus.lastRow() ? ' aria-current="true"' : '') + ' data-action="jump-row" data-row="' + escapeHtml(row.id) + '" title="' + escapeHtml(label) +
              '" aria-label="' + escapeHtml(label) + '">' + escapeHtml(numbering.beats[row.id]?.short ?? "") +
              (row.status === "shot" ? iconHtml("i-check", "tag-scene-tick") : '') + '</button>';
            }).join('') + '</div></section>';
          }).join('') +
        '</dd>' +
        (g.needOrder.length
          ? '<dt>Needs on the day</dt>' +
            '<dd><ul class="shoot-needs">' +
              g.needOrder.map(function (k) {
                const item = g.needs[k] as PresentedProductionEntry;
                const owner = personById(item.owner);
                const nst = tagStatus(item.status) || (TAG_STATUSES[0] as PanelTagStatus);
                return '<li class="shoot-need" style="--dot:' + item.cat.color + '">' +
                  '<span class="tag-cat-dot" data-tag-cat="' + item.cat.id + '" aria-hidden="true"></span>' +
                  '<span class="shoot-need-name">' + escapeHtml(shownName(item)) + '</span>' +
                  '<span class="shoot-need-status">' + tagStatusLampHtml(nst.id) + escapeHtml(nst.label) + '</span>' +
                  ownerCellHtml(owner) +
                '</li>';
              }).join("") +
            '</ul></dd>'
          : '') +
      '</dl>' +
    '</section>';
  }).join("");
}

export function renderProduction() {
  const draw = (startOver = false): void => {
    renderProductionPanel();
    renderGearList();
    if (!document.getElementById("gear-panel")?.hidden) fillGearQuickAdd(startOver);
    followArmedTag();
  };
  drawingTags++;
  try { keepingTyped(sharedRegistryLife(), ["production-list", "production-bulk", "gear-list", "gear-panel"], draw); }
  finally { drawingTags--; }
}

let drawingTags = 0;

export function drawingTagPanels(): boolean {
  return drawingTags > 0;
}

const TAG_DRAFT_BOXES = ["tag-notes-input", "tag-path-input", "tag-person-input", "tag-rename-input", "bulk-person-input", "gear-quickadd-input"];

const TAG_UNSAVED_WHAT: Record<string, string> = {
  "tag-notes-input": "notes", "tag-path-input": "file path", "tag-person-input": "new person", "tag-rename-input": "new name",
  "bulk-person-input": "new person", "gear-quickadd-input": "gear list"
};

let drafts: TypedDrafts | null = null;

function typed(): TypedDrafts {
  return drafts as TypedDrafts;
}

function tagByRecord(record: string): PresentedProductionEntry | undefined {
  const id = (ports as TagPanelPorts).shared.native?.()?.canonicalTagId(record) ?? record;
  return productionEntries().find(item => item.id === id);
}

function tagUnsavedLabel(draft: TypedDraft): string {
  const what = TAG_UNSAVED_WHAT[draft.box] ?? "text";
  if (!draft.record) return "Unsaved " + what;
  const target = targetByRecord(draft.record);
  if (target) return (target.place?.text ?? shownName(target.item)) + ": unsaved " + what;
  return draft.record ? "The item was removed, so its " + what + " was not saved" : "The selected items were removed, so the " + what + " was not saved";
}

function goneTagDraft(draft: TypedDraft): void {
  if (!sharedRegistryLife()) return;
  (ports as TagPanelPorts).notices.show(tagUnsavedLabel(draft) + ". The text is kept at the top of the list.", "warn");
}

function draftSelector(box: string, record: string): string {
  return record ? "." + box + '[data-registry-id="' + cssAttr(record) + '"]' : "#" + box;
}

function draftBoxes(roots: readonly string[], draft: TypedDraft, includeHidden = false): TypedBox[] {
  const box = draftSelector(draft.box, draft.record);
  return Array.from(document.querySelectorAll<TypedBox>(roots.map(root => root + " " + box).join(", "))).filter(box => includeHidden || !box.closest("[hidden]"));
}

function showTagOrphans(rootIds: readonly string[]): void {
  const roots = rootIds.map(id => "#" + id);
  const hidden = typed().hidden(draft => draftBoxes(roots, draft).length > 0,
    draft => !draft.record || !!targetByRecord(draft.record));
  const html = typedOrphansHtml(hidden, tagUnsavedLabel);
  for (const id of rootIds) document.getElementById(id)?.querySelector(".typed-unsaved")?.remove();
  if (!html) return;
  for (const id of ["production-list", "gear-list"]) {
    const root = document.getElementById(id);
    if (root && rootIds.includes(id) && !root.closest("[hidden]")) root.insertAdjacentHTML("afterbegin", html);
  }
}

type TypedBox = HTMLInputElement | HTMLTextAreaElement;
type TypedSpot = { readonly root: HTMLElement; readonly selector: string; readonly fallback?: string };

const TYPED_BOXES = [".tag-notes-input", ".tag-person-input", ".tag-rename-input", "#bulk-person-input", "#gear-quickadd-input"];

function reviseTagBox(el: TypedBox): void {
  const box = TAG_DRAFT_BOXES.find(box => el.id === box || el.classList.contains(box));
  if (!box) return;
  typed().revise(box, el.getAttribute("data-registry-id") ?? "", el.value, el.defaultValue);
  el.toggleAttribute("data-unsaved", el.value !== el.defaultValue);
}

function onTypedInput(event: Event): void {
  if (!sharedRegistryLife() || !typedLife) return;
  const box = event.target as TypedBox;
  if (!box.matches?.(TYPED_BOXES.join(", ")) || box.classList.contains("tag-notes-input")) return;
  reviseTagBox(box);
}

function dismissTypedBox(event: Event): void {
  if (!sharedRegistryLife()) return;
  const target = event.target as HTMLElement;
  if (!target?.closest) return;
  const cancel = target.closest('[data-action="tag-person-cancel"], [data-action="tag-rename-cancel"], [data-action="bulk-person-cancel"]');
  const selector = cancel?.getAttribute("data-action") === "tag-rename-cancel" ? ".tag-rename-input" : ".tag-person-input, #bulk-person-input";
  const box = event.type === "keydown" ? target as TypedBox : cancel?.closest(".tag-entity, #production-bulk")?.querySelector<TypedBox>(selector);
  if (!box?.matches(event.type === "keydown" ? ".tag-rename-input, .tag-person-input, #bulk-person-input" : TYPED_BOXES.join(", ")) ||
    event.type === "keydown" && (event as KeyboardEvent).key !== "Escape") return;
  box.value = box.defaultValue;
  reviseTagBox(box);
}

function typedSpot(root: HTMLElement, el: TypedBox): TypedSpot {
  const scene = el.closest("[data-scene-group]")?.getAttribute("data-scene-group") ?? null;
  const prefix = scene === null ? "" : '[data-scene-group="' + cssAttr(scene) + '"] ';
  const record = el.getAttribute("data-registry-id"), cls = el.classList[0];
  return { root, selector: prefix + typedBoxKey(el), ...(record && cls && (ports as TagPanelPorts).shared.native?.() ? {
    fallback: prefix + "." + cssAttr(cls) + '[data-registry-id="' + cssAttr(record) + '"]'
  } : {}) };
}

function typedBoxAt(spot: TypedSpot): TypedBox | null {
  if (!spot.root.isConnected) return null;
  return spot.root.querySelector<TypedBox>(spot.selector) ?? (spot.fallback ? spot.root.querySelector<TypedBox>(spot.fallback) : null);
}

function typedBoxKey(el: TypedBox): string {
  let selector = (el.classList[0] ? "." + cssAttr(el.classList[0]) : el.tagName.toLowerCase()) + (el.id ? '[id="' + cssAttr(el.id) + '"]' : "");
  for (const name of ["data-key", "data-id", "data-prep", "data-row", "data-registry-id"]) {
    const value = el.getAttribute(name);
    if (value !== null) selector += "[" + name + '="' + cssAttr(value) + '"]';
  }
  return selector;
}

function panelCopy(el: TypedBox): string {
  return [el.closest("#production-panel, #gear-panel")?.id, el.classList[0] ?? el.id, el.getAttribute("data-registry-id")].join("\0");
}

function unsavedTyping(el: TypedBox): boolean {
  if (el.value === el.defaultValue) return false;
  if (!el.classList.contains("tag-notes-input")) return true;
  return findTagByKey(el.getAttribute("data-key"))?.notes !== cappedLongText(plainText(el.value), 2000);
}

// why: one '#root .box' selector list makes the browser match every element of the page, scripts of 300 beats included
function typedBoxesIn(rootIds: readonly string[]): TypedBox[] {
  const found = new Set<TypedBox>(), selector = TYPED_BOXES.join(", ");
  for (const id of rootIds) for (const box of document.getElementById(id)?.querySelectorAll<TypedBox>(selector) ?? []) found.add(box);
  return [...found].sort((a, b) => a === b ? 0 : a.compareDocumentPosition(b) & a.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
}

let typedLife: { readonly ports: TagPanelPorts | null; readonly shared: object | null; readonly epoch: number } | null = null;

function alreadyStored({ box, record, text }: TypedDraft): boolean {
  if (box === "gear-quickadd-input") {
    const names = gearNames();
    if (text !== names.join("\n")) return false;
    // why: the matching draft can be released while Gear is hidden, before the next fill of the box
    const input = document.getElementById(box) as HTMLTextAreaElement | null;
    const shown = new Set(input?.defaultValue.split("\n"));
    for (const name of names) if (!shown.has(name)) gearTyped.set(name, "typing");
    return true;
  }
  const item = targetByRecord(record)?.item;
  if (!item) return false;
  if (box === "tag-notes-input") return (item.notes ?? "") === cappedLongText(plainText(text), 2000);
  if (box === "tag-path-input") return (item.path ?? "") === cappedText(text, PATH_MAX);
  return box === "tag-rename-input" && shownName(item) === cappedText(text, 80);
}

let renameItem: { key: string; id: string } | null = null;

// why: a hidden panel can still have a box for a different item that used to have this name
function renamingFollows(): void {
  const view = (ports as TagPanelPorts).view, key = view.tagRenamingKey();
  if (!key) { renameItem = null; return; }
  const item = renameItem?.key === key ? tagByRecord(renameItem.id) : findTagByKey(key);
  renameItem = item?.id ? { key: item.key, id: item.id } : null;
  if (item && item.key !== key) view.setTagRenaming(item.key);
}

function keepingTyped(shared: object | null, rootIds: readonly string[], draw: (startOver?: boolean) => void): void {
  const epoch = (ports as TagPanelPorts).lifetime.epoch();
  const sameLife = typedLife !== null && typedLife.ports === ports && typedLife.shared === shared && typedLife.epoch === epoch;
  typedLife = { ports, shared, epoch };
  // why: in a script of one's own only the writer closes a box or removes its item, so that text is given up, not lost
  if (!sameLife || !shared) typed().clear();
  const active = document.activeElement;
  const roots = rootIds.map(id => "#" + id), boxes = typedBoxesIn(rootIds);
  if (!sameLife) {
    gearTyped.clear();
    renameItem = null;
    // why: a draw that renders nothing leaves the boxes standing, and their text belongs to the lifetime before
    for (const el of boxes) {
      if ((ports as TagPanelPorts).shared.standalone?.() && el.classList.contains("tag-rename-input") &&
          el.getAttribute("data-document-epoch") === String(epoch)) continue;
      el.value = el.defaultValue;
    }
    draw(true); showTagOrphans(rootIds); return;
  }
  // why: a box nobody typed in says nothing about the words held for its item, so a redraw never lets go of them
  if (shared) for (const el of boxes) if (el.classList.contains("tag-notes-input") && unsavedTyping(el)) reviseTagBox(el);
  if (shared) { typed().letGo(alreadyStored); renamingFollows(); }
  const kept = boxes.flatMap(el => {
    const root = el.closest<HTMLElement>(roots.join(", ")), focused = el === active, unsaved = unsavedTyping(el);
    return root && (focused || unsaved) ? [{ spot: typedSpot(root, el), focused, unsaved, value: el.value,
      start: el.selectionStart, end: el.selectionEnd, direction: el.selectionDirection }] : [];
  });
  const restoreMenu = shared ? rememberTagMenu(active) : null;
  draw();
  restoreMenu?.();
  showTagOrphans(rootIds);
  const drawn = kept.map(box => ({ ...box, again: typedBoxAt(box.spot) }));
  // why: two cards of one item on screen can hold different words, so held ones fill only a panel that has none
  const typedIn = new Set(drawn.flatMap(({ unsaved, again }) => unsaved && again ? [panelCopy(again)] : []));
  for (const draft of typed().held()) for (const box of draftBoxes(roots, draft)) {
    if (typedIn.has(panelCopy(box))) continue;
    box.value = draft.text;
    box.setAttribute("data-unsaved", "true");
  }
  for (const { again, ...box } of drawn) {
    if (!again) continue;
    if (box.unsaved) again.value = box.value;
    if (box.unsaved && shared) again.toggleAttribute("data-unsaved", again.value !== again.defaultValue);
    const lost = !document.activeElement || document.activeElement === document.body;
    if (!box.focused || again.disabled || !lost) continue;
    again.focus({ preventScroll: true });
    if (box.start === null || box.end === null) continue;
    again.setSelectionRange(sameSpot(box.value, again.value, box.start), sameSpot(box.value, again.value, box.end), box.direction ?? undefined);
  }
}

const TAG_PANELS = ["production-panel", "gear-panel"];

function hiddenTagBoxesFollow(box: string, record: string, text: string | null): void {
  for (const id of TAG_PANELS) {
    followHidden(document.getElementById(id)?.querySelectorAll<TypedBox>(draftSelector(box, record)) ?? [], text);
  }
}

function heldTagBoxes(): TypedBox[] {
  return typedBoxesIn(TAG_PANELS).filter(el => !el.classList.contains("tag-notes-input"));
}

// why: a panel on screen names its undrawn words in a strip at its top, so those are not out of sight
function tagWordsWait(box: string, record: string): boolean {
  return !!sharedRegistryLife() && (box === "tag-notes-input" || box === "tag-path-input" || typed().refused(box, record) ||
    TAG_PANELS.some(id => onScreen(document.getElementById(id))));
}

function openTagBoxes(): TypedBox[] {
  return heldTagBoxes().filter(el => touched(el) && onScreen(el));
}

// why: a hidden panel is not drawn again after a write, so there the draft counts and not the box
function undrawnDrafts(): readonly TypedDraft[] {
  const drawn = heldTagBoxes().filter(el => onScreen(el));
  return typed().held().filter(draft => tagWordsWait(draft.box, draft.record) && !drawn.some(el => el.value === draft.text));
}

function saveTagBox(el: TypedBox): void {
  if (el.id === "gear-quickadd-input") { applyGearQuickAdd(); return; }
  const view = (ports as TagPanelPorts).view, held = holdBox(el), key = el.getAttribute("data-key");
  const panel = el.closest("#production-panel, #gear-panel"), scene = el.closest("[data-scene-group]")?.getAttribute("data-scene-group") ?? null;
  const renaming = el.classList.contains("tag-rename-input"), bulk = el.id === "bulk-person-input";
  const putBack = (selector: string, text: string): void => {
    renderProduction();
    const inScene = scene === null ? null : panel?.querySelector<TypedBox>('[data-scene-group="' + cssAttr(scene) + '"] ' + selector);
    returnBox(inScene ?? panel?.querySelector<TypedBox>(selector), { ...held, text }, true);
  };
  if (renaming) {
    if (!held.text.trim()) { el.value = el.defaultValue; return; }
    const next = saveTagRename(key, held.text, false) ?? key;
    whenStored(() => { const item = findTagByKey(next); return !!item && (next !== key || sameName(shownName(item), held.text)); }, stored => {
      if (!stored || !drafts) return;
      view.setTagRenaming(next);
      putBack('.tag-rename-input[data-key="' + cssAttr(next) + '"]', held.text);
    });
    return;
  }
  if (bulk ? typed().submit("bulk-person-input", "", held.text, bulkPersonSave) !== "saved" : addPersonForTag(key, held.text).held) return;
  el.value = el.defaultValue;
  view.setTagAddingPerson(bulk ? "__bulk__" : key);
  putBack(bulk ? "#bulk-person-input" : '.tag-person-input[data-key="' + cssAttr(key) + '"]', "");
}

function heldTagSave(draft: TypedDraft): TypedSave {
  const key = tagByRecord(draft.record)?.key ?? null;
  if (draft.box === "tag-notes-input") return notesSave(key ?? "", draft.record);
  if (draft.box === "tag-path-input") return pathSave(key ?? "", draft.record);
  if (draft.box === "tag-person-input") return personSave(key);
  if (draft.box === "tag-rename-input") return (text, quiet) => renameOnce(key, text, quiet).wrote;
  return draft.box === "bulk-person-input" ? bulkPersonSave : gearSave;
}

function saveOpenTagBoxes(): void {
  const tried = new Set<string>();
  const next = (): TypedBox | undefined => openTagBoxes().find(el => !tried.has(typedBoxKey(el)));
  for (let el = next(); el; el = next()) {
    tried.add(typedBoxKey(el));
    saveTagBox(el);
  }
  for (const draft of undrawnDrafts()) {
    if (draft.box === "tag-rename-input" && nameTaken(tagByRecord(draft.record), draft.text)) continue;
    typed().submit(draft.box, draft.record, draft.text, heldTagSave(draft));
  }
}

const tagBoxes: OpenBoxGroup = Object.freeze({
  open: () => drafts !== null && (openTagBoxes().length > 0 || undrawnDrafts().length > 0),
  commit: () => { if (drafts) saveOpenTagBoxes(); }
});

function renderProductionPanel() {
  const panel = document.getElementById("production-panel");
  if (!panel || panel.hidden || !(ports as TagPanelPorts).document.current()) return;
  const entries = productionEntries();
  if ((ports as TagPanelPorts).selection.selectedKeys().length) (ports as TagPanelPorts).selection.prune(entries);
  renderProductionList(entries);
  renderBulkBar(entries);
  updateProductionBadge(entries.length);
}

function renderProductionList(entries?: readonly PresentedProductionEntry[]) {
  const listEl = document.getElementById("production-list");
  const panel = document.getElementById("production-panel");
  if (!listEl || !panel || panel.hidden || !(ports as TagPanelPorts).document.current()) return;
  entries = entries || productionEntries();
  const group = (ports as TagPanelPorts).view.productionGroupBy();
  const viewLabel = document.getElementById("production-view-label");
  if (viewLabel) viewLabel.textContent = ({ prep: "Scene prep", cat: "Category", person: "Person", scene: "Beat", shoot: "Shoot", "by-scene": "By scene" } as Record<string, string>)[group] ?? "Scene prep";

  document.querySelectorAll("#production-modes [data-group]").forEach(function (b) {
    const on = b.getAttribute("data-group") === (ports as TagPanelPorts).view.productionGroupBy();
    b.classList.toggle("is-active", on);
    b.setAttribute("aria-checked", on ? "true" : "false");
  });

  const groups = tagsByCategory(entries);
  const cols = document.getElementById("production-cols");
  if (cols) {
    cols.hidden = !groups.length ||
      ((ports as TagPanelPorts).view.productionGroupBy() !== "cat" && (ports as TagPanelPorts).view.productionGroupBy() !== "person");
  }

  if (group === "prep") {
    const p = ports as TagPanelPorts;
    const native = p.shared.native?.();
    if (native) {
      const box = listEl.querySelector(".prep-notes .tag-notes-input");
      const id = box?.getAttribute("data-registry-id");
      const item = id ? entries.find(entry => entry.id === id) : undefined;
      const prep = p.view.prep(), context = prep.current().notes;
      if (item && context !== null) {
        const moved = renamedNotes(context, box?.getAttribute("data-key") ?? null, item.key);
        if (moved !== null && moved !== context) prep.renameNotes(context, moved);
      }
    }
    const rename = listEl.querySelector<HTMLInputElement>(".tag-rename-input");
    const keepRename = rename && rename.getAttribute("data-key") === p.view.tagRenamingKey();
    const active = document.activeElement;
    const focused = active && listEl.contains(active) ? active as HTMLElement : null;
    const focusedText = focused && isPrepTextField(focused) ? focused : null;
    const matchRecord = native && focusedText !== null;
    const identity = focused ? {
      prep: focused.getAttribute("data-prep"), id: focused.getAttribute("data-id"),
      key: focused.getAttribute("data-key"), row: focused.getAttribute("data-row"),
      className: focused.className, text: focusedText?.value ?? null, value: focusedText && (!native || unsavedTyping(focusedText)) ? focusedText.value : null,
      record: matchRecord ? focused.getAttribute("data-registry-id") : null,
      context: focused.closest(".prep-resource")?.getAttribute("data-prep-context") ?? null,
      start: focusedText?.selectionStart ?? null, end: focusedText?.selectionEnd ?? null,
      direction: focusedText?.selectionDirection ?? null
    } : null;
    const scroll = listEl.scrollTop;
    const html = renderProductionOutline(p, entries, (item, id) =>
      tagEntityDetailHtml(item, p.view.tagRenamingKey() === item.key, false, id, true));
    if (listEl.innerHTML === html) return;
    listEl.innerHTML = html;
    const replacement = listEl.querySelector<HTMLInputElement>(".tag-rename-input");
    if (keepRename && replacement && replacement.getAttribute("data-registry-id") === rename.getAttribute("data-registry-id") &&
      (!native || replacement.getAttribute("data-key") === rename.getAttribute("data-key")) &&
      replacement.getAttribute("data-document-epoch") === rename.getAttribute("data-document-epoch")) replacement.replaceWith(rename);
    if (identity) {
      const next = Array.from(listEl.querySelectorAll<HTMLElement>("button, select, input, textarea, a")).find(el =>
        el.className === identity.className && el.getAttribute("data-prep") === identity.prep &&
        (!matchRecord || el.getAttribute("data-registry-id") === identity.record) &&
        (el.closest(".prep-resource")?.getAttribute("data-prep-context") ?? null) === identity.context &&
        el.getAttribute("data-id") === identity.id && el.getAttribute("data-key") === identity.key && el.getAttribute("data-row") === identity.row);
      if (next) {
        if (isPrepTextField(next)) {
          if (identity.value !== null) next.value = identity.value;
          const before = identity.text ?? next.value;
          if (identity.start !== null && identity.end !== null) {
            next.setSelectionRange(sameSpot(before, next.value, identity.start), sameSpot(before, next.value, identity.end), identity.direction ?? undefined);
          }
        }
        if (next.matches(":disabled")) next.closest(".prep-resource")?.querySelector<HTMLSelectElement>(".prep-status-select")?.focus({ preventScroll: true });
        else next.focus({ preventScroll: true });
      }
    }
    listEl.scrollTop = scroll;
    return;
  }

  if ((ports as TagPanelPorts).view.productionGroupBy() === "shoot") {
    const active = document.activeElement;
    const focused = active && listEl.contains(active) && active.matches(".shoot-beat") ? active as HTMLElement : null;
    const row = focused?.getAttribute("data-row");
    const key = focused?.closest(".shoot-group")?.getAttribute("data-shoot-key");
    const scroll = listEl.scrollTop;
    const html = renderProductionByShoot(entries);
    if (listEl.innerHTML === html) return;
    listEl.innerHTML = html;
    if (row != null && key != null) {
      const group = Array.from(listEl.querySelectorAll<HTMLElement>(".shoot-group")).find(el => el.getAttribute("data-shoot-key") === key);
      Array.from(group?.querySelectorAll<HTMLElement>(".shoot-beat") ?? []).find(el => el.getAttribute("data-row") === row)?.focus({ preventScroll: true });
    }
    listEl.scrollTop = scroll;
    return;
  }

  if (!groups.length) {
    listEl.innerHTML = '<div class="comments-empty">Nothing labelled yet.<br><br>' +
      'Type <code>[a prop]</code>, <code>{a location}</code> or <code>~an effect~</code> ' +
      'straight into the script, or select any words and press <strong>Tag</strong>. ' +
      'Everything you label shows up here with every beat it appears in — and you can ' +
      'assign who is responsible for it, track it from Needed through to Returned, ' +
      'and keep notes and links against it.</div>';
    return;
  }

  if (group === "by-scene") {
    listEl.innerHTML = renderProductionByScene(entries, false);
    return;
  }
  if ((ports as TagPanelPorts).view.productionGroupBy() === "scene") {
    const orphanCount = groups.reduce(function (n, g) {
      return n + g.items.filter(function (i) { return i.orphaned; }).length;
    }, 0);
    listEl.innerHTML = renderProductionByBeat(entries.filter(function (e) { return !e.orphaned; })) +
      (orphanCount ? '<div class="tag-orphan-note">' + orphanCount +
        (orphanCount === 1 ? " item doesn't" : " items don't") +
        ' appear in any beat — group by category or person to see ' +
        (orphanCount === 1 ? "it" : "them") + '.</div>' : '');
    return;
  }

  if ((ports as TagPanelPorts).view.productionGroupBy() === "person") {
    listEl.innerHTML = renderProductionByPerson(entries);
    return;
  }

  listEl.innerHTML = groups.map(function (g) {
    return '<section class="tag-group">' +
      '<h3 class="tag-group-head" style="--dot:' + g.cat.color + '">' +
        '<span class="tag-cat-dot" data-tag-cat="' + g.cat.id + '" aria-hidden="true"></span>' +
        '<span class="tag-group-label">' + escapeHtml(g.cat.plural) + '</span>' +
        '<span class="tag-group-count">' + g.items.length + '</span>' +
      '</h3>' +
      '<ul class="tag-list">' +
        g.items.map(function (e) { return tagEntityHtml(e, { selection: true }); }).join("") +
      '</ul>' +
    '</section>';
  }).join("");
}

function isPrepTextField(el: Element): el is HTMLInputElement | HTMLTextAreaElement {
  return el.tagName === "TEXTAREA" || el.tagName === "INPUT" && (el as HTMLInputElement).type !== "checkbox";
}

function prepNotice(message: string): void {
  const p = ports as TagPanelPorts;
  if (sharedRegistryLife()) { p.notices.show(message, "ok"); return; }
  const epoch = p.lifetime.epoch();
  const last = p.undo.last();
  p.notices.showAction(message, "ok", "Undo", () => {
    if (ports !== p || p.lifetime.epoch() !== epoch || p.undo.last() !== last) return;
    p.undo.undo();
    renderProduction();
  });
}

export function clickProductionOutline(e: MouseEvent): boolean {
  const target = e.target as Element;
  const button = target.closest<HTMLElement>("#production-list [data-prep]");
  if (!button) return false;
  const id = button.dataset["id"] ?? "";
  const p = ports as TagPanelPorts;
  const state = p.view.prep();
  switch (button.dataset["prep"]) {
    case "scene": state.toggleScene(id); break;
    case "beat": state.toggleBeat(id); p.view.setTagRenaming(null); p.view.setTagAddingPerson(null); break;
    case "requirements": state.toggleRequirements(id); break;
    case "filmed": state.toggleFilmed(id); break;
    case "more": state.showMore(id); break;
    case "earlier": state.showEarlier(id); break;
    case "ready-fold": state.toggleReady(id); break;
    case "notes": state.toggleNotes(id); p.view.setTagRenaming(null); p.view.setTagAddingPerson(null); break;
    case "selection": state.toggleSelecting(); p.selection.clear(); break;
    case "select": p.selection.toggle(id); break;
    case "jump": p.beats.reveal(id); return true;
    case "shot": p.footage.open(id); return true;
    case "ready": if (!statusSet(id, "have").held) prepNotice("Marked as Have it"); return true;
    default: return false;
  }
  renderProduction();
  return true;
}

export function changeProductionOutline(target: HTMLElement): void {
  if (target.tagName === "SELECT" && target.classList.contains("prep-status-select")) {
    if (!statusSet(target.dataset["key"] ?? null, (target as HTMLSelectElement).value).held) prepNotice("Requirement status updated");
  } else if (target.tagName === "INPUT" && target.classList.contains("prep-film-input")) {
    (ports as TagPanelPorts).undo.breakCoalescing();
    (ports as TagPanelPorts).beats.setFilmed(target.dataset["row"] ?? "", (target as HTMLInputElement).checked);
    renderProduction();
    prepNotice((target as HTMLInputElement).checked ? "Beat marked as Filmed" : "Beat marked as To do");
  }
}

function jsonRows() {
  return (ports as TagPanelPorts).document.read(function (doc) {
    return doc ? doc.rows.map(function (row) { return { id: row.id, visualText: row.visualText }; }) : [];
  });
}

function tagRef(item: PresentedProductionEntry) {
  return { cat: item.cat.id, name: item.name };
}

function entryValue(item: PresentedProductionEntry, field: "owner") {
  const entry = registryEntry(item.cat.id, item.name);
  return entry ? entry[field] || "" : "";
}

function editRecords(command: Command): RecordCommandRun {
  return recordCommandRun((ports as TagPanelPorts).edits, command);
}

function sharedRegistryLife() {
  const shared = (ports as TagPanelPorts).shared;
  return shared.standalone?.() ? null : shared.native?.() ?? null;
}

function removeTags(items: readonly PresentedProductionEntry[], rewrites: boolean, command: () => Command): RecordCommandRun {
  const shared = (ports as TagPanelPorts).shared;
  const native = shared.native?.();
  if (!native) return editRecords(command());
  const ids = items.flatMap(item => item.id ? [item.id] : []);
  if (ids.length !== items.length) {
    shared.refused({ kind: "rejected", reason: "not shared" });
    return RECORD_REFUSED;
  }
  const labelled = items.filter(item => !item.orphaned).map(tagRef);
  return rewrites && labelled.length ? native.untagMentions(labelled, ids) : native.removeTags(ids);
}

function updateTags(items: readonly PresentedProductionEntry[], change: TagChange, saveNow?: boolean) {
  const p = ports as TagPanelPorts;
  return p.shared.native?.()?.updateTags(items.map(item => ({ ...tagRef(item), id: item.id })), change, saveNow)
    ?? editRecords(updateTagsCommand(items.map(tagRef), change, p.ids, saveNow));
}

function findTagByKey(key: string | null) {
  const all = productionEntries();
  for (let i = 0; i < all.length; i++) if ((all[i] as PresentedProductionEntry).key === key) return all[i];
  return null;
}

interface TagTarget {
  readonly item: PresentedProductionEntry;
  readonly place: ProductionPlace<PresentedProductionEntry> | null;
}

function tagPlaces() {
  const p = ports as TagPanelPorts, items = productionEntries().filter(item => PLACE_CATEGORIES.includes(item.cat.id));
  return productionPlaces(p.document.current()?.rows ?? [], items, PLACE_CATEGORIES, p.text.productionReaders).placed;
}

function findTagTarget(key: string | null): TagTarget | null {
  const item = findTagByKey(key);
  if (item) return { item, place: null };
  const place = key?.startsWith("[") ? tagPlaces().find(place => place.key === key) : undefined;
  return place ? { item: place.item, place } : null;
}

function placeRef({ item, rowId, field, ordinal }: ProductionPlace<PresentedProductionEntry>): TagPlaceRef {
  return { ...tagRef(item), rowId, field, ordinal };
}

function updateTargets(targets: readonly TagTarget[], change: TagChange, saveNow?: boolean): RecordCommandRun {
  const native = (ports as TagPanelPorts).shared.native?.();
  const placed = native ? targets.flatMap(({ place }) => place ?? []) : [];
  if (!native || !placed.length) return updateTags([...new Set(targets.map(({ item }) => item))], change, saveNow);
  return native.updatePlaces(placed.map(placeRef), targets.flatMap(({ item, place }) => place ? [] : [tagRef(item)]), change, saveNow);
}

function targetRecord(key: string, { item, place }: TagTarget): string {
  return place ? key : item.id ?? "";
}

function targetByRecord(record: string): TagTarget | null {
  if (record.startsWith("[")) return findTagTarget(record);
  const item = tagByRecord(record);
  return item ? { item, place: null } : null;
}

export function jumpToTag(rowId: string | null, key: string | null) {
  ((ports as TagPanelPorts).shotHiding.reveal as PanelNullableCall<TagPanelPorts["shotHiding"]["reveal"], "0">)(rowId);
  const row = document.querySelector('#rows .row[data-id="' + safeId(rowId, "r") + '"]');
  if (!row) { (ports as TagPanelPorts).notices.show("That beat is no longer here.", "warn"); return; }
  row.scrollIntoView({ behavior: "smooth", block: "center" });
  const item = findTagByKey(key);
  if (!item) return;
  Array.prototype.forEach.call(row.querySelectorAll(".tag-anchor"), function (el: HTMLElement) {
    if (el.getAttribute("data-tag-cat") !== item.cat.id) return;
    if (normalizeTagName(el.getAttribute("data-tag-name")) !== normalizeTagName(item.name)) return;
    el.classList.remove("flash");
    void el.offsetWidth;
    el.classList.add("flash");
  });
  if (item.cat.id !== "sound") return;
  Array.prototype.forEach.call(row.querySelectorAll(".audio-cue"), function (el: HTMLElement) {
    const name = (el.textContent || "").replace(/\u200B/g, "").replace(/^\s*(sfx|music)\s*:/i, "");
    if (normalizeTagName(name) !== normalizeTagName(item.name)) return;
    el.classList.remove("flash");
    void el.offsetWidth;
    el.classList.add("flash");
  });
}

export function removeTagLabel(key: string | null, cuesOnly?: true): void {
  const target = findTagTarget(key);
  if (!target) return;
  const { item, place } = target;
  (ports as TagPanelPorts).undo.breakCoalescing();
  const native = (ports as TagPanelPorts).shared.native?.();
  if (place) {
    if (!native) (ports as TagPanelPorts).notices.show("Remove this label in the script.", "warn");
    else if (native.untagPlace(placeRef(place)).changed) {
      (ports as TagPanelPorts).undo.breakCoalescing();
      (ports as TagPanelPorts).notices.show("Removed the label from " + place.text, "ok");
    }
    return;
  }
  const n = cuesOnly ? removeCueLabels(native, item)
    : native ? removeLabelsShared(native, item) : removeTag(item.cat.id, item.name, tagEditPorts as RemoveTagPorts);
  if (n === null) return;
  (ports as TagPanelPorts).undo.breakCoalescing();
  (ports as TagPanelPorts).notices.show("Removed " + shownName(item) + " from " + n + " mention" + (n === 1 ? "" : "s"), "ok");
}

function removeCueLabels(native: RegistryEditor | null | undefined, item: PresentedProductionEntry): number | null {
  const count = item.mentions.filter(mention => mention.cue).length;
  if (!count) return 0;
  const tag = tagRef(item);
  if (native) {
    const run = native.untagMentions([tag], [], true);
    return run.held ? null : run.changed ? count : 0;
  }
  const edit = tagEditPorts as RemoveTagPorts;
  return edit.run(retagCommand(removeCueRewrites((ports as TagPanelPorts).text, tag.name), edit.stamps)) ? count : 0;
}

function removeLabelsShared(native: RegistryEditor, item: PresentedProductionEntry): number | null {
  const edit = tagEditPorts as RemoveTagPorts, tag = tagRef(item);
  const n = edit.read(doc => edit.mentions(doc, [tag]));
  if (!n) return 0;
  const run = native.untagMentions([tag], []);
  return run.held ? null : run.changed ? n : 0;
}

export function deleteTagFromList(key: string | null): void {
  const item = findTagByKey(key);
  if (!item) return;
  if (removeTags([item], false, () => deleteTagsCommand([{ cat: item.cat.id, name: item.name, unlabel: false }], function () { return []; }, (ports as TagPanelPorts).edits.stamps)).held) return;
  (ports as TagPanelPorts).notices.show("Deleted " + shownName(item) + " from the production list", "ok");
}

export function armRemoveTag(btn: Element, key: string | null) {
  if ((ports as TagPanelPorts).deletion.armedId("tag") === key) {
    (ports as TagPanelPorts).deletion.disarm("tag");
    removeTagLabel(key);
    return;
  }
  ((ports as TagPanelPorts).deletion.arm as PanelNullableCall<TagPanelPorts["deletion"]["arm"], "1">)("tag", key, unarmTagLook, function () { showArmedTag(btn); });
}

interface ArmedTagLook {
  readonly btn: Element;
  readonly undo: () => void;
  readonly list: string | null;
}

let armedTagLook: ArmedTagLook | null = null;

function showArmedTag(btn: Element): void {
  unarmTagLook();
  armedTagLook = {
    btn, undo: armButton(btn), list: btn.closest("#production-list, #gear-list")?.id ?? null
  };
}

function unarmTagLook(): void {
  const look = armedTagLook;
  armedTagLook = null;
  look?.undo();
}

function drawnTagButton(key: string, look: ArmedTagLook): Element | null {
  const person = key.indexOf("person:") === 0;
  const targets = person ? ['[data-action="person-delete"][data-person="' + cssAttr(key.slice(7)) + '"]']
    : ['[data-action="tag-remove"][data-key="' + cssAttr(key) + '"]', '[data-action="tag-delete"][data-key="' + cssAttr(key) + '"]'];
  const lists = look.list === "gear-list" ? ["#gear-panel:not([hidden]) #gear-list"]
    : look.list === "production-list" ? ["#production-panel:not([hidden]) #production-list"]
    : ["#production-panel:not([hidden]) #production-list", "#gear-panel:not([hidden]) #gear-list"];
  const copies = Array.from(document.querySelectorAll(lists.map(list => targets.map(target => list + " " + target).join(", ")).join(", ")))
    .filter(btn => btn.getAttribute("data-action") === look.btn.getAttribute("data-action") && sameTagCopy(look.btn, btn));
  return copies.length === 1 ? copies[0] as Element : null;
}

function followArmedTag(): void {
  const look = armedTagLook;
  if (!look) return;
  const key = (ports as TagPanelPorts).deletion.armedId("tag");
  if (key === null) { unarmTagLook(); return; }
  if (look.btn.isConnected) return;
  const btn = drawnTagButton(key, look);
  if (btn) { armedTagLook = { ...look, btn, undo: armButton(btn) }; return; }
  armedTagLook = null;
  (ports as TagPanelPorts).deletion.disarm("tag");
}

function armButton(btn: Element) {
  const label = btn.querySelector(".tag-menu-label") || btn;
  const was = label.innerHTML;
  const aria = btn.getAttribute("aria-label");
  label.textContent = "Confirm?";
  if (aria) btn.setAttribute("aria-label", "Confirm? " + aria);
  btn.classList.add("armed");
  return function () {
    label.innerHTML = was;
    if (aria) btn.setAttribute("aria-label", aria);
    btn.classList.remove("armed");
  };
}

export function armDeleteTag(btn: Element, key: string | null) {
  if ((ports as TagPanelPorts).deletion.armedId("tag") === key) {
    (ports as TagPanelPorts).deletion.disarm("tag");
    deleteTagFromList(key);
    return;
  }
  ((ports as TagPanelPorts).deletion.arm as PanelNullableCall<TagPanelPorts["deletion"]["arm"], "1">)("tag", key, unarmTagLook, function () { showArmedTag(btn); });
}

export function toggleCardSelection(key: string | null) {
  ((ports as TagPanelPorts).selection.toggle as PanelNullableCall<TagPanelPorts["selection"]["toggle"], "0">)(key);
  (ports as TagPanelPorts).selection.disarm();
  renderProduction();
}

export function handleSelectionClick(e: Pick<MouseEvent, "shiftKey">, card: Element) {
  const key = card.getAttribute("data-key");
  if (!key) return false;
  const order = Array.prototype.map.call(
    document.querySelectorAll("#production-list .tag-entity"),
    function (el: HTMLElement) { return el.getAttribute("data-key"); });
  if (!(ports as TagPanelPorts).selection.select(key, order as string[], e.shiftKey)) return false;

  const sel = window.getSelection();
  if (sel && sel.removeAllRanges) sel.removeAllRanges();
  (ports as TagPanelPorts).selection.disarm();
  renderProduction();
  return true;
}

function selectedEntries(entries?: readonly PresentedProductionEntry[]): PresentedProductionEntry[] {
  const byKey: Record<string, PresentedProductionEntry> = {};
  (entries || productionEntries()).forEach(function (e) { byKey[e.key] = e; });
  return (ports as TagPanelPorts).selection.selectedKeys().map(function (k) { return byKey[k]; }).filter(Boolean) as PresentedProductionEntry[];
}

export function bulkSetOwner(personId: string) {
  setOwnerOf(selectedEntries(), { id: personId });
}

function setOwnerOf(items: readonly PresentedProductionEntry[], choice: OwnerChoice, closing: () => void = () => {}, quiet = false): RecordCommandRun {
  if (!items.length) { closing(); return NOTHING_RAN; }
  const known = "id" in choice ? personById(choice.id) : (ports as TagPanelPorts).document.read(function (doc) { return personNamed(doc, choice.name); });
  const owner = known ? known.id : "";
  const n = items.filter(function (item) { return (!known && "name" in choice) || entryValue(item, "owner") !== owner; }).length;
  if (!sharedRegistryLife()) closing();
  const run = updateTags(items, { owner: choice });
  if (run.held) return run;
  closing();
  if (!quiet) renderProduction();
  if (!n) return run;
  const who = "id" in choice ? personById(choice.id) : (ports as TagPanelPorts).document.read(function (doc) { return personNamed(doc, choice.name); });
  const name = who?.name ?? ((ports as TagPanelPorts).shared.native?.() && "name" in choice ? cappedText(choice.name, PERSON_NAME_MAX) : "");
  (ports as TagPanelPorts).notices.show(name ? ("Assigned " + n + " item" + (n === 1 ? "" : "s") + " to " + name)
                : ("Unassigned " + n + " item" + (n === 1 ? "" : "s")), "ok");
  return run;
}

export function bulkSetStatus(statusId: string) {
  const items = selectedEntries();
  if (!items.length) return;
  const want = (tagStatus(statusId) || (TAG_STATUSES[0] as PanelTagStatus));
  const n = items.filter(function (item) {
    const entry = registryEntry(item.cat.id, item.name);
    return (entry ? entry.status : (TAG_STATUSES[0] as PanelTagStatus).id) !== want.id;
  }).length;
  if (updateTags(items, { status: want.id }).held) return;
  renderProduction();
  if (!n) return;
  (ports as TagPanelPorts).notices.show("Marked " + n + " item" + (n === 1 ? "" : "s") + " " + want.label, "ok");
}

export function bulkAddPerson() {
  const input = (document.getElementById("bulk-person-input") as HTMLInputElement | null);
  if (!input) return;
  if (!sharedRegistryLife()) (ports as TagPanelPorts).view.setTagAddingPerson(null);
  if (!cappedText(input.value, PERSON_NAME_MAX)) { closeBulkPerson(); renderProduction(); return; }
  typed().submit("bulk-person-input", "", input.value, bulkPersonSave);
}

function closeBulkPerson(): void {
  if ((ports as TagPanelPorts).view.tagAddingPersonKey() === "__bulk__") (ports as TagPanelPorts).view.setTagAddingPerson(null);
}

function bulkPersonSave(text: string, quiet: boolean): TypedWrite {
  const items = selectedEntries();
  if (!items.length) { closeBulkPerson(); if (!quiet) renderProduction(); return "gone"; }
  return heldWrite(setOwnerOf(items, { name: text }, closeBulkPerson, quiet));
}

export function bulkDeleteSelected() {
  const items = selectedEntries();
  if (!items.length) return;
  (ports as TagPanelPorts).undo.breakCoalescing();
  const labelled = items.filter(function (item) { return !item.orphaned; }).map(tagRef);
  const unlabelled = (ports as TagPanelPorts).document.read(function (doc) { return retagMentions((ports as TagPanelPorts).text, doc, labelled); });
  if (!sharedRegistryLife()) (ports as TagPanelPorts).selection.clear();
  if (removeTags(items, labelled.length > 0, () => deleteTagsCommand(items.map(function (item) {
    return { cat: item.cat.id, name: item.name, unlabel: !item.orphaned };
  }), retagRewrites((ports as TagPanelPorts).text, labelled, null), (ports as TagPanelPorts).edits.stamps)).held) return;
  (ports as TagPanelPorts).selection.clear();
  const n = items.length;
  (ports as TagPanelPorts).undo.breakCoalescing();
  (ports as TagPanelPorts).notices.show("Deleted " + n + " item" + (n === 1 ? "" : "s") +
    (unlabelled ? " and removed " + unlabelled + " label" + (unlabelled === 1 ? "" : "s") +
      " from the script" : ""), "ok");
}

function bulkCountsLabel(items: readonly PresentedProductionEntry[]) {
  let live = 0;
  items.forEach(function (i) { if (!i.orphaned) live += i.mentions.length; });
  return live;
}

function renderBulkBar(entries?: readonly PresentedProductionEntry[]) {
  const bar = document.getElementById("production-bulk");
  if (!bar) return;
  const items = selectedEntries(entries);
  const cardView = ["prep", "cat", "person"].includes((ports as TagPanelPorts).view.productionGroupBy());
  if (!items.length || !cardView) { bar.hidden = true; bar.innerHTML = ""; return; }

  const n = items.length;
  const liveMentions = bulkCountsLabel(items);
  bar.hidden = false;
  bar.innerHTML =
    '<div class="bulk-row bulk-head">' +
      '<span class="bulk-count"><span class="tag-figure">' + n + '</span> selected</span>' +
      '<button type="button" class="bulk-clear" data-action="bulk-clear" ' +
        'title="Clear the selection (Esc)" aria-label="Clear the selection">' + iconHtml("i-close") + '</button>' +
    '</div>' +
    '<div class="bulk-row">' +
      '<span class="ev-field">' +
        '<select class="bulk-select" id="bulk-owner" aria-label="Assign the selected items to">' +
          '<option value="__none__" selected>Assign to…</option>' +
          '<option value="">Unassigned</option>' +
          (((ports as TagPanelPorts).document.current()?.people as readonly Person[] | null | undefined) || []).map(function (p) {
            return '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.name) + '</option>';
          }).join("") +
        '</select>' + iconHtml("i-chevron-down", "ev-chevron") +
      '</span>' +
      '<button type="button" class="bulk-btn btn-outline is-small" data-action="bulk-person-new" ' +
        'title="Add someone to the crew list and assign these to them">' + iconHtml("i-plus") + 'Person</button>' +
      '<span class="ev-field">' +
        '<select class="bulk-select" id="bulk-status" aria-label="Set the status of the selected items">' +
          '<option value="__none__" selected>Status…</option>' +
          TAG_STATUSES.map(function (s) {
            return '<option value="' + escapeHtml(s.id) + '">' + escapeHtml(s.label) + '</option>';
          }).join("") +
        '</select>' + iconHtml("i-chevron-down", "ev-chevron") +
      '</span>' +
      '<button type="button" class="bulk-btn btn-outline is-small danger' + ((ports as TagPanelPorts).selection.armed() ? ' armed' : '') + '" ' +
        'data-action="bulk-delete">' + iconHtml("i-trash") +
        ((ports as TagPanelPorts).selection.armed()
          ? 'Delete ' + n + (liveMentions ? ' + ' + liveMentions + ' label' +
              (liveMentions === 1 ? '' : 's') : '') + '?'
          : 'Delete') +
      '</button>' +
    '</div>' +
    ((ports as TagPanelPorts).view.tagAddingPersonKey() === "__bulk__"
      ? '<div class="bulk-row bulk-person-row">' +
          '<input type="text" class="ev-field" id="bulk-person-input" placeholder="Their name" maxlength="60" ' +
            'aria-label="The new person’s name">' +
          '<button type="button" class="bulk-btn btn-outline is-small" data-action="bulk-person-save">Add</button>' +
          '<button type="button" class="tag-quiet-btn" data-action="bulk-person-cancel">Cancel</button>' +
        '</div>'
      : '') +
    ((ports as TagPanelPorts).selection.armed()
      ? '<div class="bulk-note">Removes ' + n + ' item' + (n === 1 ? '' : 's') +
          ' from the breakdown' +
          (liveMentions ? ', and their labels from the script — the words stay, the labels go' : '') +
          '. Click again to confirm.</div>'
      : '<div class="bulk-note">' + (IS_TOUCH
          ? 'Tap a card to add or drop it · long-press started this'
          : 'Ctrl+click a card to add or drop it · Shift+click for a run') + '</div>');
}

export function setTagStatus(key: string | null, statusId: string | null) {
  statusSet(key, statusId);
}

function statusSet(key: string | null, statusId: string | null): RecordCommandRun {
  const target = findTagTarget(key);
  if (!target) return NOTHING_RAN;
  const run = updateTargets([target], { status: statusId === null ? { next: true } : (tagStatus(statusId) || (TAG_STATUSES[0] as PanelTagStatus)).id });
  if (run.changed) renderProduction();
  return run;
}

export function setTagOwner(key: string | null, personId: string) {
  const target = findTagTarget(key);
  if (!target) return;
  const native = (ports as TagPanelPorts).shared.native?.();
  if (updateTargets([target], { owner: { id: personId } }).held) {
    if (native) {
      const owner = findTagByKey(key)?.owner ?? "";
      for (const select of document.querySelectorAll<HTMLSelectElement>('.tag-owner-select[data-key="' + cssAttr(key) + '"]')) {
        select.value = owner;
      }
    }
    return;
  }
  if (!native) renderProduction();
}

function notesSave(key: string, record: string): TypedSave {
  return text => {
    const target = sharedRegistryLife() && record ? targetByRecord(record) : findTagTarget(key);
    if (!target) return plainText(text).trim() ? "gone" : "saved";
    return heldWrite(updateTargets([target], { notes: cappedLongText(plainText(text), 2000) }));
  };
}

export function setTagNotes(key: string | null, text: string, resubmit = false) {
  if (drawingTags || key === null) return;
  const target = findTagTarget(key);
  if (!target) return;
  const record = targetRecord(key, target);
  if (!resubmit && sharedRegistryLife() && typed().draft("tag-notes-input", record) !== null) {
    typed().revise("tag-notes-input", record, text, target.item.notes ?? "");
    return;
  }
  typed().submit("tag-notes-input", record, text, notesSave(key, record));
}

function pathSave(key: string, record: string, saveNow = false): TypedSave {
  return text => {
    const target = sharedRegistryLife() && record ? targetByRecord(record) : findTagTarget(key);
    if (!target) return text.trim() ? "gone" : "saved";
    return heldWrite(updateTargets([target], { path: cappedText(text, PATH_MAX) }, saveNow));
  };
}

export function setTagPath(key: string | null, text: string, resubmit = false): void {
  if (drawingTags || key === null) return;
  const target = findTagTarget(key);
  if (!target) return;
  const record = targetRecord(key, target);
  if (!resubmit && sharedRegistryLife() && typed().draft("tag-path-input", record) !== null) {
    typed().revise("tag-path-input", record, text, target.item.path ?? "");
    return;
  }
  typed().submit("tag-path-input", record, text, pathSave(key, record, resubmit));
}

export function tagFieldDraft(field: "notes" | "path", key: string | null): string | null {
  const target = findTagTarget(key);
  if (key === null || !target || !sharedRegistryLife()) return null;
  return typed().draft(field === "notes" ? "tag-notes-input" : "tag-path-input", targetRecord(key, target));
}

export function addTagItem(cat: TagCategoryId, name: string, path: string): RecordCommandRun {
  const typedName = cappedText(name, 80);
  if (!typedName) return NOTHING_RAN;
  const p = ports as TagPanelPorts, known = findTagByKey(tagKey(cat, typedName));
  const placed = !!known && isPlacedItem(cat, known);
  if (known && !placed) {
    p.notices.show(typedName + " is already in the list", "warn");
    return NOTHING_RAN;
  }
  // why: the script may already use this name for other words, and a new item must not share that item's details
  const clean = placed ? tagPlaceName(cat, typedName, p.ids.id("t")) : typedName;
  const change: TagChange = path.trim() ? { path: cappedText(path, PATH_MAX) } : {};
  const run = p.shared.native?.()?.updateTags([{ cat, name: clean, id: null }], change, true)
    ?? editRecords(updateTagsCommand([{ cat, name: clean }], change, p.ids, true));
  if (run.changed) {
    renderProduction();
    p.notices.show("Added " + typedName, "ok");
  }
  return run;
}

export function setTagsStatus(keys: readonly string[], statusId: string, notShown = 0): void {
  const items = keys.flatMap(key => findTagTarget(key) ?? []);
  if (!items.length) return;
  const want = tagStatus(statusId) || (TAG_STATUSES[0] as PanelTagStatus);
  if (updateTargets(items, { status: want.id }).held) return;
  renderProduction();
  (ports as TagPanelPorts).notices.show("Marked " + items.length + " item" + (items.length === 1 ? "" : "s") + " " + want.label +
    (notShown ? ", " + notShown + " not shown" : ""), "ok");
}

export function untaggedMentions(key: string | null): number {
  const item = findTagByKey(key);
  return item ? untaggedMentionCount(item) : 0;
}

function personSave(key: string | null): TypedSave {
  return (text, quiet) => {
    const shared = sharedRegistryLife() !== null;
    if (!shared) (ports as TagPanelPorts).view.setTagAddingPerson(null);
    const item = findTagByKey(key);
    if (shared && key !== null && !item) return "gone";
    const native = (ports as TagPanelPorts).shared.native?.();
    const run = item ? updateTags([item], { owner: { name: text } })
      : native?.addPerson(text).run ?? editRecords(addPersonCommand(text, (ports as TagPanelPorts).ids));
    if (run.held) return heldWrite(run);
    if ((ports as TagPanelPorts).view.tagAddingPersonKey() === key) (ports as TagPanelPorts).view.setTagAddingPerson(null);
    if (!quiet) renderProduction();
    return "saved";
  };
}

export function addPersonForTag(key: string | null, value: string): RecordCommandRun {
  const wrote = typed().submit("tag-person-input", findTagByKey(key)?.id ?? "", value, personSave(key));
  return { changed: wrote === "saved", held: isHeld(wrote) };
}

export function armPersonDelete(btn: Element, personId: string | null) {
  if ((ports as TagPanelPorts).deletion.armedId("tag") === "person:" + personId) {
    (ports as TagPanelPorts).deletion.disarm("tag");
    const person = personById(personId);
    const native = (ports as TagPanelPorts).shared.native?.();
    const result = native && personId ? native.removePerson(personId)
      : editRecords((deletePersonCommand as PanelNullableCall<typeof deletePersonCommand, "0">)(personId));
    if (result.held) return;
    renderProduction();
    (ports as TagPanelPorts).notices.show("Removed " + (person ? person.name : "that person") +
      " — their items are now unassigned", "ok");
    return;
  }
  (ports as TagPanelPorts).deletion.arm("tag", "person:" + personId, unarmTagLook, function () { showArmedTag(btn); });
}

function renamedNotes(context: string, key: string | null, nextKey: string | null): string | null {
  const [container, open] = JSON.parse(context) as [string, string];
  return nextKey !== null && open === key ? prepContext(container, nextKey) : null;
}

function nameTaken(item: PresentedProductionEntry | null | undefined, renamed: string): boolean {
  const other = item ? findTagByKey(tagKey(item.cat.id, cappedText(renamed, 80))) : null;
  if (!other || other.key === item?.key) return false;
  (ports as TagPanelPorts).notices.show("There is already an item called " + shownName(other) + ". Press Enter to merge the two.", "warn");
  return true;
}

export function saveTagRename(key: string | null, renamed: string, merge = true): string | null {
  let result: string | null = key;
  const named = findTagByKey(key);
  // why: only Enter or the Save button says the name is finished, and a merge of two items is hard to undo later
  if (!merge && nameTaken(named, renamed)) return key;
  typed().submit("tag-rename-input", named?.id ?? "", renamed, (text, quiet) => {
    const done = renameOnce(key, text, quiet);
    result = done.key;
    return done.wrote;
  });
  return result;
}

function renameFromSheet(key: string | null, renamed: string, merge = true): string | null {
  const record = findTagByKey(key)?.id ?? "", next = saveTagRename(key, renamed, merge);
  // why: the side panel's box still holds these words after Save, and closing that box gives them up
  if (!merge) typed().drop("tag-rename-input", record);
  return next;
}

export function renameEditedOccurrence(key: string, name: string, occurrence: TagRenameOccurrence): boolean {
  const item = findTagByKey(key);
  return !!item && runTagRename(item, name, name, false, occurrence).changed;
}

function renameBlockedNotice(block: TagRenameBlock): string {
  const cat = TAG_CATEGORIES.find(c => c.id === block.label.cat);
  const label = cat ? cat.label + " " : "";
  if (block.why === "inner") return "Not renamed: the new name must include " + block.label.name + ", the " + label + "tag inside " + block.other.name + ".";
  if (block.why === "touching") return "Not renamed: two mentions of " + block.label.name + ", the " + label + "tag, sit side by side and would join into one.";
  if (block.why === "kept") return "Not renamed: " + block.label.name + ", the " + label + "tag this merge keeps, holds " + block.other.name + " and would have to be renamed too.";
  const outer = "Not renamed: " + block.label.name + ", the " + label + "tag around " + block.other.name + ", ";
  if (block.why === "taken") return outer + "would become " + block.to + ", which is already a " + label + "name.";
  if (block.why === "long") return outer + "would get a name longer than 80 characters.";
  if (block.why === "differs") return outer + "has a mention that reads differently from its name.";
  return outer + "does not hold " + block.other.name + " in the same place in every mention, so its new name is unclear.";
}

function cascadeNotice(steps: readonly TagRenameStep[]): string {
  return steps.map(step => "; " + step.from + " is now " + step.to).join("");
}

function renameOnce(key: string | null, renamed: string, quiet: boolean): { readonly key: string | null; readonly wrote: TypedWrite } {
  const item = findTagByKey(key);
  if (!item) {
    if ((ports as TagPanelPorts).view.tagRenamingKey() === key) (ports as TagPanelPorts).view.setTagRenaming(null);
    if (!quiet) renderProduction();
    return { key: null, wrote: plainText(renamed).trim() ? "gone" : "saved" };
  }
  const p = ports as TagPanelPorts;
  const previousExpanded = p.view.tagExpandedKey();
  const typedName = cappedText(renamed, 80);
  // why: a hidden key shows only its words, and saving them unchanged must not merge the item into a namesake
  const clean = typedName === shownName(item) ? item.name : typedName;
  const nextKey = clean ? tagKey(item.cat.id, clean) : key;
  if (previousExpanded === key) p.view.setTagExpanded(nextKey);
  const prep = p.view.prep();
  const notes = prep.current().notes;
  const movedNotes = notes === null ? null : renamedNotes(notes, key, nextKey);
  if (notes !== null && movedNotes !== null) prep.renameNotes(notes, movedNotes);
  const renaming = (ports as TagPanelPorts).view.tagRenamingKey();
  const shared = sharedRegistryLife() !== null;
  if (!shared) (ports as TagPanelPorts).view.setTagRenaming(null);
  const { wrote, changed } = runTagRename(item, clean, clean === typedName ? renamed : clean, quiet);
  const held = isHeld(wrote);
  if (held) p.view.setTagRenaming(quiet ? renaming : key);
  else if (shared) p.view.setTagRenaming(null);
  if (!changed) {
    p.view.setTagExpanded(previousExpanded);
    if (notes !== null && movedNotes !== null) prep.renameNotes(movedNotes, notes);
    if (!held && !quiet) renderProduction();
  }
  return { key: changed ? nextKey : key, wrote };
}

function runTagRename(
  item: PresentedProductionEntry, clean: string, renamed: string, quiet: boolean,
  occurrence?: TagRenameOccurrence
): { readonly changed: boolean; readonly wrote: TypedWrite } {
  const p = ports as TagPanelPorts;
  p.undo.breakCoalescing();
  let wrote: TypedWrite = "saved";
  const native = p.shared.standalone?.() ? null : p.shared.native?.();
  const from = native ? null : registryEntry(item.cat.id, item.name), into = from && clean ? registryEntry(item.cat.id, clean) : null;
  const shortened = !!(from && into && into !== from && !mergedTagNotes(into.notes ?? "", from.notes ?? "").whole);
  const recordRename = (run: RecordCommandRun) => {
    wrote = heldWrite(run);
    return run.changed;
  };
  let planned: TagRenamePlan | null = null;
  const edit = tagEditPorts as RemoveTagPorts & RenameTagPorts;
  const sharedRename = (): boolean => {
    const run: SharedTagRenameRun = (native as RegistryEditor).renameTag(item.id, clean, occurrence);
    planned = { rewrites: [], updated: run.updated ?? 0, blocked: run.blocked ?? null, cascade: run.cascade ?? [] };
    return recordRename(run);
  };
  const changed = native ? sharedRename()
    : renameTag(item.cat.id, item.name, renamed, { ...edit, run: command => recordRename(editRecords(command)), renames: (tag, toName) => {
      const plan = renameRewrites(p.text, tag, toName, occurrence);
      return doc => (planned = plan(doc));
    } });
  const blocked = changed ? null : (planned as TagRenamePlan | null)?.blocked ?? null;
  if (blocked) {
    wrote = "kept";
    if (!quiet) p.notices.show(renameBlockedNotice(blocked), "warn");
  }
  const updated = changed ? (planned as TagRenamePlan | null)?.updated ?? 0 : 0;
  const cascade = changed ? (planned as TagRenamePlan | null)?.cascade ?? [] : [];
  if (changed) {
    const prep = p.view.prep();
    for (const step of [{ cat: item.cat.id, from: item.name, to: clean }, ...cascade]) {
      const key = tagKey(step.cat, step.from), nextKey = tagKey(step.cat, step.to);
      const notes = prep.current().notes;
      const moved = notes === null ? null : renamedNotes(notes, key, nextKey);
      if (notes !== null && moved !== null) prep.renameNotes(notes, moved);
      if (p.view.tagExpandedKey() === key) p.view.setTagExpanded(nextKey);
    }
    p.undo.breakCoalescing();
    p.notices.show("Renamed to " + (native ? clean : plainText(renamed).trim()) +
      (updated ? " and updated " + updated + " mention" + (updated === 1 ? "" : "s") : "") + cascadeNotice(cascade) +
      (shortened ? " — the merged notes were shortened." : ""), shortened ? "warn" : "ok");
  }
  return { changed, wrote };
}

let openTagMenu: HTMLElement | null = null;

function sameTagCopy(before: Element, after: Element): boolean {
  const a = before.closest(".tag-entity"), b = after.closest(".tag-entity");
  return a?.getAttribute("data-key") === b?.getAttribute("data-key") &&
    a?.getAttribute("data-prep-context") === b?.getAttribute("data-prep-context") &&
    a?.closest("[data-tag-scene]")?.getAttribute("data-tag-scene") === b?.closest("[data-tag-scene]")?.getAttribute("data-tag-scene") &&
    a?.querySelector(".tag-notes-input")?.getAttribute("data-registry-id") === b?.querySelector(".tag-notes-input")?.getAttribute("data-registry-id");
}

function rememberTagMenu(active: Element | null): (() => void) | null {
  const menu = openTagMenu;
  const trigger = menu ? menu.parentElement?.querySelector(".tag-menu-btn") : active?.closest(".tag-menu-btn");
  if (!trigger?.isConnected || trigger.closest("[hidden]")) return null;
  const list = trigger.closest("#production-list, #gear-list");
  if (!list) return null;
  const selector = trigger.classList.contains("tag-status-menu-btn") ? ".tag-status-menu-btn" : ".tag-more-btn";
  const focused = active && menu?.contains(active) ? active.closest(".tag-menu-item") : null;
  return () => {
    if (menu !== openTagMenu || trigger.isConnected) return;
    closeTagMenu(false);
    if (!list.isConnected || list.closest("[hidden]")) return;
    const btn = Array.from(list.querySelectorAll<HTMLElement>(selector)).find(el => sameTagCopy(trigger, el));
    if (!btn) return;
    if (menu) openTagMenuFor(btn, false);
    if (document.activeElement && document.activeElement !== document.body) return;
    if (trigger === active) btn.focus({ preventScroll: true });
    if (!focused) return;
    const items = btn.parentElement?.querySelectorAll<HTMLElement>(".tag-menu-item:not(:disabled)") ?? [];
    const next = Array.from(items).find(el => el.dataset.action === focused.getAttribute("data-action") &&
      el.getAttribute("data-status") === focused.getAttribute("data-status"));
    (next ?? btn).focus({ preventScroll: true });
  };
}

function closeTagMenu(refocus: boolean) {
  const menu = openTagMenu;
  openTagMenu = null;
  if (!menu) return;
  menu.hidden = true;
  const btn = menu.parentNode && menu.parentNode.querySelector<HTMLElement>(".tag-menu-btn");
  if (!btn) return;
  btn.setAttribute("aria-expanded", "false");
  if (refocus && btn.isConnected) btn.focus();
}

function openTagMenuFor(btn: HTMLElement, focusFirst: boolean) {
  const menu = (btn.parentNode as ParentNode).querySelector<HTMLElement>(".tag-menu");
  if (!menu) return;
  closeTagMenu(false);
  menu.hidden = false;
  btn.setAttribute("aria-expanded", "true");
  openTagMenu = menu;
  menu.classList.remove("opens-up");
  const list = btn.closest(".comments-list");
  const box = list ? list.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
  const r = menu.getBoundingClientRect();
  if (r.bottom > box.bottom - 8 && r.top - r.height - btn.offsetHeight > box.top + 8) menu.classList.add("opens-up");
  if (focusFirst) {
    const first = menu.querySelector<HTMLElement>(".tag-menu-item.is-active") || menu.querySelector<HTMLElement>(".tag-menu-item");
    if (first) first.focus();
  }
}

function refocusIn(panel: Element | null, origin: Element, selector: string) {
  const a = document.activeElement;
  if (a && a !== document.body && a.isConnected) return;
  if (!panel) return;
  const scene = origin.closest("[data-scene-group]")?.getAttribute("data-scene-group");
  const scope = scene ? panel.querySelector('[data-scene-group="' + cssAttr(scene) + '"]') : panel;
  const key = origin.closest(".tag-entity")?.getAttribute("data-key") ?? origin.getAttribute("data-key");
  const el = scope?.querySelector<HTMLElement>('.tag-entity[data-key="' + cssAttr(key) + '"] ' + selector);
  if (el) el.focus();
}

function onTagMenuClick(e: MouseEvent) {
  const t = e.target as HTMLElement | null;
  if (!t || !t.closest) return;
  if (openTagMenu && !openTagMenu.isConnected) openTagMenu = null;
  const panel = document.querySelector("#production-panel:not([hidden]), #gear-panel:not([hidden])");
  const dismiss = t.closest('#production-panel [data-action="typed-unsaved-dismiss"], #gear-panel [data-action="typed-unsaved-dismiss"]');
  if (dismiss) {
    const draft = { box: dismiss.getAttribute("data-box") ?? "", record: dismiss.getAttribute("data-record") ?? "", text: "" };
    for (const box of draftBoxes(["#production-panel", "#gear-panel"], draft, true)) {
      box.value = box.defaultValue; box.removeAttribute("data-unsaved");
    }
    typed().dismiss(draft.box, draft.record);
    renderProduction();
    return;
  }

  const rename = t.closest('[data-action="tag-rename"]');
  if (rename) {
    const scene = rename.closest("[data-scene-group]")?.getAttribute("data-scene-group");
    const scope = scene ? panel?.querySelector('[data-scene-group="' + cssAttr(scene) + '"]') : panel;
    const key = rename.closest(".tag-entity")?.getAttribute("data-key");
    const input = scope?.querySelector<HTMLInputElement>('.tag-entity[data-key="' + cssAttr(key ?? null) + '"] .tag-rename-input');
    if (input) { input.focus(); input.select(); }
  }

  const redrawn = t.closest(".tag-entity-head, .tag-status-pill");
  if (redrawn && !redrawn.isConnected) {
    refocusIn(panel, redrawn,
      redrawn.getAttribute("data-action") === "tag-status-cycle" ? ".tag-status-pill" : ".tag-entity-head");
    return;
  }

  const btn = t.closest<HTMLButtonElement>(".tag-menu-btn");
  if (btn && btn.closest(".tag-entity")) {
    if (e.defaultPrevented) return;
    const menu = (btn.parentNode as ParentNode).querySelector<HTMLElement>(".tag-menu");
    if (menu && menu === openTagMenu) closeTagMenu(false);
    else openTagMenuFor(btn, e.detail === 0);
    return;
  }
  const picked = t.closest('.tag-status-seg [data-action="tag-status-set"]');
  if (picked && !picked.isConnected) {
    closeTagMenu(!!openTagMenu?.contains(document.activeElement));
    refocusIn(panel, picked, picked.classList.contains("tag-status-choice")
      ? '.tag-status-choice[data-status="' + cssAttr(picked.getAttribute("data-status")) + '"]'
      : ".tag-status-menu-btn");
    return;
  }
  if (!openTagMenu) return;
  const item = t.closest(".tag-menu-item");
  if (item && openTagMenu.contains(item)) {
    if (item.classList.contains("armed")) return;
    const fromStatus = item.getAttribute("data-action") === "tag-status-set";
    closeTagMenu(item.isConnected);
    if (fromStatus) refocusIn(panel, item, ".tag-status-menu-btn");
    return;
  }
  if (openTagMenu.contains(t)) return;
  closeTagMenu(false);
}

function onTagMenuKeydown(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  if (!t || !t.closest) return;
  if (openTagMenu && !openTagMenu.isConnected) openTagMenu = null;
  const btn = t.closest<HTMLButtonElement>(".tag-menu-btn");
  if (btn && btn.closest(".tag-entity") && !btn.disabled) {
    const own = (btn.parentNode as ParentNode).querySelector<HTMLElement>(".tag-menu");
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      openTagMenuFor(btn, true);
    } else if (e.key === "Escape" && own && own === openTagMenu) {
      e.preventDefault();
      e.stopPropagation();
      closeTagMenu(true);
    }
    return;
  }
  const menu = t.closest(".tag-menu");
  if (!menu || menu !== openTagMenu) return;
  const items: HTMLElement[] = Array.prototype.slice.call(menu.querySelectorAll(".tag-menu-item:not(:disabled)"));
  const i = items.indexOf(t);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    e.stopPropagation();
    if (items.length) (items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length] as HTMLElement).focus();
  } else if (e.key === "Home" || e.key === "End") {
    e.preventDefault();
    e.stopPropagation();
    if (items.length) (items[e.key === "Home" ? 0 : items.length - 1] as HTMLElement).focus();
  } else if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeTagMenu(true);
  } else if (e.key === "Tab") {
    closeTagMenu(false);
  }
}

function syncGrouping(p: TagPanelPorts): void {
  const production = p.preferences.panelGrouping("production");
  const gear = p.preferences.panelGrouping("gear");
  if (production && ["prep", "cat", "person", "scene", "shoot", "by-scene"].includes(production)) p.view.setProductionGroupBy(production);
  if (gear && ["flat", "scene", "by-scene"].includes(gear)) p.view.setGearGroupBy(gear);
}

export function startTagPanels(nextPorts: TagPanelPorts) {
  ports = nextPorts;
  drafts = createTypedDrafts(TAG_DRAFT_BOXES, goneTagDraft, hiddenTagBoxesFollow);
  typedLife = null;
  syncGrouping(nextPorts);
  const stopPreferenceChanges = nextPorts.changes.onChange(change => {
    if (change.name !== "panelGrouping") return;
    syncGrouping(nextPorts);
    renderProduction();
  });
  tagEditPorts = {
    run: command => editRecords(command).changed, read: (ports as TagPanelPorts).document.read, stamps: (ports as TagPanelPorts).edits.stamps,
    rewrites: (tags, toName) => retagRewrites((ports as TagPanelPorts).text, tags, toName),
    renames: (tag, toName) => renameRewrites((ports as TagPanelPorts).text, tag, toName),
    mentions: (doc, tags) => retagMentions((ports as TagPanelPorts).text, doc, tags)
  };
  document.addEventListener("click", onTagMenuClick);
  document.addEventListener("keydown", onTagMenuKeydown, true);
  document.addEventListener("input", onTypedInput, true);
  document.addEventListener("keydown", dismissTypedBox, true);
  document.addEventListener("click", dismissTypedBox, true);

  IS_TOUCH = window.matchMedia && window.matchMedia("(hover: none)").matches;
  let active = true;
  function command<Args extends unknown[], Result>(handler: (...args: Args) => Result) {
    return function (...args: Args) {
      if (active && ports === nextPorts) return handler(...args);
    };
  }
  return {
    boxes: tagBoxes,
    openProductionPanel: command(openProductionPanel),
    openGearPanel: command(openGearPanel),
    renderProduction: command(renderProduction),
    saveTagRename: (...args: Parameters<typeof saveTagRename>) => command(saveTagRename)(...args) ?? null,
    addPersonForTag: (...args: Parameters<typeof addPersonForTag>) => command(addPersonForTag)(...args) ?? { changed: false, held: false },
    setTagOwner: command(setTagOwner),
    setTagNotes: command(setTagNotes),
    sheet: Object.freeze({
      setStatus: command(setTagStatus),
      setStatusOf: command(setTagsStatus),
      setOwner: command(setTagOwner),
      setNotes: command(setTagNotes),
      setPath: command(setTagPath),
      draft: (...args: Parameters<typeof tagFieldDraft>) => command(tagFieldDraft)(...args) ?? null,
      rename: (...args: Parameters<typeof renameFromSheet>) => command(renameFromSheet)(...args) ?? null,
      removeLabel: command(removeTagLabel),
      deleteFromList: command(deleteTagFromList),
      tagAll: command(tagAllMentions),
      untagged: (key: string) => command(untaggedMentions)(key) ?? 0,
      addItem: (...args: Parameters<typeof addTagItem>) => command(addTagItem)(...args) ?? NOTHING_RAN,
      addPerson: (name: string) => command(addPersonForTag)(null, name) ?? NOTHING_RAN
    }),
    dispose: function () {
      if (!active) return;
      active = false;
      stopPreferenceChanges();
      document.removeEventListener("click", onTagMenuClick);
      document.removeEventListener("keydown", onTagMenuKeydown, true);
      document.removeEventListener("input", onTypedInput, true);
      document.removeEventListener("keydown", dismissTypedBox, true);
      document.removeEventListener("click", dismissTypedBox, true);
      (ports as TagPanelPorts).deletion.disarm("tag");
      (ports as TagPanelPorts).selection.disarm();
      closeTagMenu(false);
      IS_TOUCH = undefined;
      tagEditPorts = null;
      ports = null;
      drafts = null;
    }
  };
}
