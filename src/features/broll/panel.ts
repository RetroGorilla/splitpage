import { numberHtml } from "../common/number-html.ts";
import { groupItemsByScene } from "../../core/document/scene-items.ts";
import { brollSortedForList } from "../../core/production/broll.ts";
import { exposeTestHook } from "../common/test-hooks.ts";
import { BROLL_EDIT_FIELDS, BROLL_NAME_MAX, BROLL_TEXT_MAX } from "../../core/document/broll.ts";
import { tagCategory, tagStatus } from "../../core/production/looks.ts";
import { normalizeTagName } from "../../core/document/tags.ts";
import { formatTimecode, rowSeconds } from "../../core/production/timing.ts";
import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import { cssAttr } from "../common/dom.ts";
import { followHidden, holdBox, keepTypedFrom, onScreen, returnBox, returnCursor, sameName, sameSpot, sameWords, touched, typedFrom, whenStored } from "../common/open-boxes.ts";
import { BROLL_PANEL_GROUPS as GROUPS, brollGroups as brollGroupsFrom, filterCounts, FILTERS, matchesFilter, pageSummaryText, beatLabel, startOf } from "../../core/production/broll-view.ts";
import { cappedLongText, cappedText, escapeHtml, plainText } from "../../core/document/text-policy.ts";
import { mountBroll } from "./mount.ts";
import { addShotPropCommand, deleteShotCommand, setShotsCommand } from "../../application/commands/broll-records.ts";
import { newBrollRecord, removeBrollProp } from "../../application/commands/production-actions.ts";
import { recordCommandRun } from "../../application/commands/shared-records.ts";
import type { RecordCommandRun, SharedRecordBuild } from "../../application/commands/shared-records.ts";
import { createTypedDrafts, heldWrite, isHeld, typedOrphansHtml } from "../common/typed-drafts.ts";
import type { TypedDraft, TypedDrafts, TypedSave, TypedWrite } from "../common/typed-drafts.ts";
import { brollRecord as shotIn, PERSON_NAME_MAX, personById as personIn, personNamed } from "../../core/production/records.ts";

import type { BrollPanelEventsPorts, BrollPanelPorts, BrollPanelState } from "./ports.ts";
import type { BrollPorts } from "./mount.ts";
import type { BrollEntry } from "../../core/production/broll.ts";
import type { Person } from "../../core/production/records.ts";
import type { NewBrollPorts } from "../../application/commands/production-actions.ts";
import type { ShotFields } from "../../application/commands/broll-records.ts";
import type { OwnerChoice } from "../../application/commands/production-records.ts";

interface PanelDocument extends Pick<NonNullable<ReturnType<BrollPanelPorts["document"]["current"]>>, "rows" | "brollShots" | "sections"> {
  readonly people?: readonly (Person & Record<string, unknown>)[];
  readonly wordsPerMinute?: number | null | undefined;
}

interface PanelDocumentReader extends Pick<BrollPanelPorts["document"], "read"> {
  readonly current: () => PanelDocument | null;
}

interface PanelPortUse extends Omit<BrollPanelPorts, "document"> {
  readonly document: PanelDocumentReader;
}

type PanelGroup = Omit<ReturnType<typeof brollGroupsFrom>[number], "items"> & { items: BrollEntry[] };
type PanelShot = BrollEntry;
type PanelInput = HTMLInputElement | HTMLTextAreaElement;
type PanelEvent = Parameters<Parameters<typeof mountBroll>[0]["ports"]["click"]>[0];

let ports: BrollPanelPorts | null = null;

const shotEditPorts: NewBrollPorts = {
  run: (...args) => (ports as PanelPortUse).edits.edit(...args),
  edit: build => !editShots(build).held,
  get ids() { return (ports as PanelPortUse).ids; }
};

function editShots(build: SharedRecordBuild, quiet = false) {
  const shared = (ports as PanelPortUse).shared;
  return recordCommandRun((ports as PanelPortUse).edits, quiet ? { ports: shared.ports, refused: () => {} } : shared, build);
}

function sharedRegistryLife() {
  const shared = (ports as PanelPortUse).shared;
  return shared.standalone?.() ? null : shared.native?.() ?? shared.ports();
}

function setShots(ids: readonly string[], fields: ShotFields, owner?: OwnerChoice, quiet = false): RecordCommandRun {
  const p = ports as PanelPortUse;
  return p.shared.native?.()?.setShots(ids, fields, owner)
    ?? editShots(shared => setShotsCommand(ids, fields, owner, p.ids, shared), quiet);
}

const BROLL_BOXES = ["broll-notes-input", "broll-ref-input", "broll-loc-input", "broll-rename-input", "broll-prop-input",
  "broll-person-input", "broll-bulk-input", "broll-add-input"];

const UNSAVED_WHAT: Record<string, string> = {
  "broll-notes-input": "note", "broll-ref-input": "line it cuts against", "broll-loc-input": "location", "broll-rename-input": "new name",
  "broll-prop-input": "prop", "broll-person-input": "new person", "broll-bulk-input": "text", "broll-add-input": "shot"
};

let drafts: TypedDrafts | null = null;

function typed(): TypedDrafts {
  return drafts as TypedDrafts;
}

function unsavedLabel(draft: TypedDraft): string {
  const what = UNSAVED_WHAT[draft.box] ?? "text";
  if (draft.box === "broll-bulk-input") return "Selected shots: unsaved " + draft.record;
  if (draft.box === "broll-add-input") return "New shot: unsaved name";
  const shot = brollRecord(draft.record);
  if (shot) return shot.name + ": unsaved " + what;
  return draft.record ? "The shot was removed, so its " + what + " was not saved" : "The selected shots were removed, so the " + what + " was not saved";
}

function goneDraft(draft: TypedDraft): void {
  if (!sharedRegistryLife()) return;
  (ports as PanelPortUse).notices.show(unsavedLabel(draft) + ". The text is kept at the top of the b-roll list.", "warn");
}

function productionEntries() {
  return ((ports as PanelPortUse).production.entries as (doc: ReturnType<PanelPortUse["document"]["current"]>) => ReturnType<BrollPanelPorts["production"]["entries"]>)((ports as PanelPortUse).document.current());
}

function setFilter(id: unknown) {
  (ports as PanelPortUse).view.setFilter(id);
  renderBrollViews();
}

let openId: string | null = null;
let renameTarget: BrollEntry | null = null;
const renameDrafts = new Map<string, BrollEntry>();
let addingPersonFor: string | null = null;
let editingLocFor: string | null = null;
let editingRefFor: string | null = null;
let menuFor: string | null = null;
let groupMenuOpen = false;
let selection: Record<string, boolean> = Object.create(null);
let selectionAnchor: { id: string; groupKey: string | null } | null = null;
let bulkInput: string | null = null;

const ICONS: Record<string, string> = {
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  flag: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
  note: '<path d="M6 3h9l4 4v14H6z"/><path d="M9 11h7M9 15h7M9 7h4"/>',
  go: '<path d="M5 12h13M13 6l6 6-6 6"/>',
  back: '<path d="M19 12H6M11 6l-6 6 6 6"/>',
  pencil: '<path d="M4 20l4-1 11-11-3-3L5 16z"/><path d="M14 6l3 3"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  expand: '<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>',
  unlink: '<path d="M9 17H7a5 5 0 0 1-2.5-9.3M15 7h2a5 5 0 0 1 2.5 9.3M3 3l18 18"/>',
  orphan: '<path d="M4 5h16M4 12h9M4 19h6"/><path d="M16 15l5 5M21 15l-5 5"/>',
  box: '<path d="M4 7.5l8-4 8 4v9l-8 4-8-4z"/><path d="M4 7.5l8 4 8-4M12 11.5v9"/>',
  print: '<path d="M7 9V3h10v6"/><rect x="4" y="9" width="16" height="8" rx="1.5"/><path d="M7 14h10v7H7z"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'
};

export function brollIcon(name: string, size?: number, cls?: string) {
  const px = size || 16;
  return '<svg class="broll-ico' + (cls ? " " + cls : "") + '" width="' + px + '" height="' + px +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" ' +
    'stroke-linejoin="round" aria-hidden="true" focusable="false">' + (ICONS[name] || "") + '</svg>';
}

function icon(name: string, cls?: string) {
  return '<svg class="broll-si' + (cls ? " " + cls : "") + '" aria-hidden="true" focusable="false"><use href="#i-' +
    name + '"/></svg>';
}

function catColor(id: string) {
  const cat = tagCategory(id);
  return cat ? cat.color : "var(--text-dim)";
}

function initials(name: string) {
  const words = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  const first = Array.from((words[0] as string))[0] || "";
  const last = words.length > 1 ? (Array.from((words[words.length - 1] as string))[0] || "") : "";
  return (first + last).toUpperCase();
}

function avatarHtml(person: Person) {
  return '<span class="person-avatar broll-avatar" aria-hidden="true" style="--presence:' +
    escapeHtml((ports as PanelPortUse).personColors.personColor(person.name)) + '">' + escapeHtml(initials(person.name)) + '</span>';
}

function plural(n: number, one: string, many: string) {
  return n + " " + (n === 1 ? one : many);
}

function beatStarts() {
  let t = 0;
  const out: Record<string, number> = Object.create(null);
  const doc = (ports as PanelPortUse).document.current();
  (doc?.rows || []).forEach(function (row) { out[row.id] = t; t += rowSeconds(row, doc, (ports as PanelPortUse).text.productionReaders); });
  return out;
}

function propChipHtml(e: PanelShot, p: BrollEntry["props"][number]) {
  const st = tagStatus(p.status);
  return '<span class="broll-prop-chip' + (p.tracked ? '' : ' is-untracked') + '" title="' +
      escapeHtml(p.auto
        ? p.name + " — tagged on this shot's lines in the script"
        : p.tracked ? p.name + " — added to this shot" : p.name + " — no longer in the breakdown") + '">' +
      (st ? itemLampHtml(st, "", true) : '') +
      '<span class="broll-prop-name">' + escapeHtml(p.name) + '</span>' +
      (st ? '<span class="broll-prop-st">' + escapeHtml(st.label) + '</span>' : '') +
      (p.ref
        ? '<button type="button" class="broll-prop-remove" data-action="broll-prop-remove" data-id="' +
            escapeHtml(e.id) + '" data-ref="' + escapeHtml(p.ref) + '" aria-label="' +
            escapeHtml("Take " + p.name + " off this shot") + '">' + icon("close") + '</button>'
        : '') +
    '</span>';
}

function itemLampHtml(st: NonNullable<ReturnType<typeof tagStatus>>, cls: string, besideWord?: boolean) {
  const named = ' title="' + escapeHtml(st.label) + '"' +
    (besideWord ? ' aria-hidden="true"' : ' role="img" aria-label="' + escapeHtml(st.label) + '"');
  const extra = cls ? " " + cls : "";
  if (st.id === "returned") {
    return '<span class="broll-lamp-returned' + extra + '"' + named + '>' +
      '<svg class="item-lamp is-returned" aria-hidden="true" focusable="false"><use href="#i-return"/></svg></span>';
  }
  return '<span class="item-lamp is-' + escapeHtml(st.id) + extra + '"' + named + '></span>';
}

function propOptionsHtml() {
  const seen: Record<string, boolean> = Object.create(null);
  return productionEntries().filter(function (t) { return t.cat.id === "prop"; })
    .map(function (t) { return t.name; })
    .sort(function (a, b) { return a.localeCompare(b); })
    .filter(function (n) { const k = normalizeTagName(n); if (seen[k]) return false; seen[k] = true; return true; })
    .map(function (n) { return '<option value="' + escapeHtml(n) + '"></option>'; }).join("");
}

function propStatusDot(p: PanelShot["props"][number]) {
  const st = tagStatus(p.status);
  if (!st) return "";
  return '<span class="broll-st-dot is-' + escapeHtml(st.id) + '" title="' + escapeHtml(st.label) +
    '" role="img" aria-label="' + escapeHtml(st.label) + '"></span>';
}

function propListHtml(e: PanelShot) {
  return e.props.map(function (p) {
    return '<span class="broll-prop-item">' + propStatusDot(p) + escapeHtml(p.name) + '</span>';
  }).join(", ");
}

function propLampListHtml(e: PanelShot) {
  return e.props.map(function (p) {
    const st = tagStatus(p.status);
    return '<span class="broll-prop-item">' + (st ? itemLampHtml(st, "broll-prop-lamp") : '') + escapeHtml(p.name) + '</span>';
  }).join(", ");
}

function propListTitle(e: PanelShot) {
  return e.props.map(function (p) {
    const st = tagStatus(p.status);
    return p.name + (st ? " (" + st.label + ")" : "");
  }).join(", ");
}

function propsEditHtml(e: PanelShot) {
  const id = escapeHtml(e.id);
  return '<div class="broll-props">' +
      e.props.map(function (p) { return propChipHtml(e, p); }).join("") +
      '<input type="text" class="broll-prop-input ev-field" data-id="' + id + '" list="broll-prop-options" ' +
        'maxlength="80" placeholder="Add prop" aria-label="Add a prop this shot needs">' +
    '</div>';
}

function knownLocations() {
  const seen: Record<string, boolean> = Object.create(null), out: string[] = [];
  function add(name: string | undefined) {
    const clean = String(name || "").trim();
    const k = normalizeTagName(clean);
    if (!clean || seen[k]) return;
    seen[k] = true;
    out.push(clean);
  }
  productionEntries().forEach(function (t) { if (t.cat.id === "location") add(t.name); });
  ((ports as PanelPortUse).document.current()?.brollShots || []).forEach(function (r) { add(r.location); });
  return out.sort(function (a, b) { return a.localeCompare(b); });
}

function datalistsHtml() {
  return '<datalist id="broll-prop-options">' + propOptionsHtml() + '</datalist>' +
    '<datalist id="broll-loc-options">' + knownLocations().map(function (n) {
      return '<option value="' + escapeHtml(n) + '"></option>';
    }).join("") + '</datalist>';
}

function progressBarHtml(entries: readonly PanelShot[]) {
  const n: Record<string, number> & ReturnType<typeof filterCounts> = filterCounts(entries);
  const gap = n.all <= 12 ? 2 : n.all <= 24 ? 1 : 0;
  return '<div class="broll-bar" role="progressbar" aria-label="Shots done" aria-valuemin="0" aria-valuemax="' + n.all +
      '" aria-valuenow="' + n.shot + '" aria-valuetext="' +
      escapeHtml(n.shot + " of " + n.all + " filmed" + (n.flagged ? ", " + n.flagged + " flagged" : "")) +
      '" style="--seg-gap:' + gap + 'px">' +
      brollSortedForList(entries).map(function (e) {
        const cls = e.reshoot ? "is-flagged" : e.status === "shot" ? "is-shot" : "is-todo";
        return '<span class="broll-bar-seg ' + cls + '"></span>';
      }).join("") +
    '</div>';
}

function summaryHtml(entries: readonly PanelShot[]) {
  const n: Record<string, number> & ReturnType<typeof filterCounts> = filterCounts(entries);
  return '<span class="broll-summary-line"><span class="broll-summary-n">' + n.shot + '</span> of ' +
      '<span class="broll-summary-n">' + n.all + '</span> filmed</span>' +
    progressBarHtml(entries);
}

function filterTabsHtml(entries: readonly PanelShot[]) {
  const n: Record<string, number> & ReturnType<typeof filterCounts> = filterCounts(entries);
  return '<div class="panel-tabs broll-tabs" role="radiogroup" aria-label="Show shots">' +
    FILTERS.map(function (f) {
      const on = f.id === (ports as PanelPortUse).view.current().filter;
      return '<button type="button" class="panel-tab broll-chip' + (on ? ' is-active' : '') +
        '" role="radio" aria-checked="' + (on ? 'true' : 'false') + '" data-action="broll-filter" data-filter="' +
        f.id + '">' + escapeHtml(f.label) + ' <span class="panel-count broll-chip-n">' + n[f.id] + '</span></button>';
    }).join("") +
  '</div>';
}

function filterChipsHtml(entries: readonly PanelShot[]) {
  const n: Record<string, number> & ReturnType<typeof filterCounts> = filterCounts(entries);
  return '<div class="broll-filters" role="radiogroup" aria-label="Show">' +
    FILTERS.map(function (f) {
      const on = f.id === (ports as PanelPortUse).view.current().filter;
      return '<button type="button" class="broll-chip' + (on ? ' is-active' : '') +
        '" role="radio" aria-checked="' + (on ? 'true' : 'false') + '" data-action="broll-filter" data-filter="' +
        f.id + '">' + escapeHtml(f.label) + ' <span class="broll-chip-n">' + n[f.id] + '</span></button>';
    }).join("") +
  '</div>';
}

function groupMenuHtml() {
  const current = GROUPS.filter(function (g) { return g.id === (ports as PanelPortUse).view.current().group; })[0] || (GROUPS[0] as { id: string; label: string; button: string; });
  return '<div class="broll-group-wrap">' +
      '<button type="button" class="broll-group-btn" data-action="broll-group-menu" aria-haspopup="menu" ' +
        'aria-expanded="' + (groupMenuOpen ? 'true' : 'false') + '" title="Group the shots">' + escapeHtml(current.button) +
        icon("chevron-down") + '</button>' +
      (groupMenuOpen
        ? '<div class="broll-menu broll-group-menu" role="menu" aria-label="Group shots by">' +
            GROUPS.map(function (g) {
              const on = g.id === (ports as PanelPortUse).view.current().group;
              return '<button type="button" role="menuitemradio" aria-checked="' + (on ? 'true' : 'false') +
                '" class="broll-menu-item' + (on ? ' is-active' : '') + '" data-action="broll-group" data-group="' +
                g.id + '">' + escapeHtml(g.label) + (on ? icon("check", "broll-menu-check") : '') + '</button>';
            }).join("") +
          '</div>'
        : '') +
    '</div>';
}

function brollGroups(entries: readonly PanelShot[], by: string, from?: Parameters<typeof brollGroupsFrom>[2]) {
  if (by === "by-scene" && !from) {
    const doc = (ports as PanelPortUse).document.current();
    const result = groupItemsByScene(doc ?? { rows: [] }, brollSortedForList(entries), entry => entry.rowId);
    const groups: PanelGroup[] = result.groups.map(({ scene, items }) => ({
      key: scene.id ?? "opening", kind: "script-scene", label: "Scene " + scene.letter + (scene.name ? " · " + scene.name : ""), items
    }));
    if (result.unassigned.length) groups.push({ key: "unassigned", kind: "added", label: "No scene", items: result.unassigned });
    return groups;
  }
  return brollGroupsFrom(entries, by, from || { rows: (ports as PanelPortUse).document.current()?.rows || [], people: ((ports as PanelPortUse).document.current()?.people as readonly (Person & Record<string, unknown>)[] | undefined) || [] }) as PanelGroup[];
}

function doneCountHtml(items: readonly PanelShot[], cls: string) {
  const done = items.filter(function (e) { return e.status === "shot"; }).length;
  return '<span class="' + cls + (done === items.length ? ' is-done' : '') + '">' + done + '/' + items.length + '</span>';
}

function groupHeadHtml(g: PanelGroup, starts: Record<string, number>) {
  if (g.kind === "flat") return "";
  let title, time = "";
  if (g.kind === "scene") {
    title = '<span class="broll-group-scene">' + escapeHtml(g.label) + '</span>';
    if (g.row && starts[g.row.id] !== undefined) {
      time = '<span class="broll-group-time">' + formatTimecode((starts[g.row.id] as number)) + '</span>';
    }
  } else if (g.kind === "location") {
    title = '<span class="broll-group-title">' +
      (g.none ? '' : '<span class="broll-loc-pin">' + icon("pin") + '</span>') +
      escapeHtml(g.label) + '</span>';
  } else {
    title = '<span class="broll-group-title">' + escapeHtml(g.label) + '</span>';
  }
  return '<h3 class="broll-group-head">' + title + time + doneCountHtml(g.items, "broll-group-count") + '</h3>';
}

function rowMetaHtml(e: PanelShot) {
  const parts = [];
  if (e.location) {
    parts.push('<span class="broll-meta-item broll-meta-loc"><span class="broll-loc-pin">' + icon("pin") + '</span>' +
      escapeHtml(e.location) + '</span>');
  }
  const who = personById(e.owner);
  if (who) {
    parts.push('<span class="broll-meta-item broll-meta-owner" title="' + escapeHtml("Assigned to " + who.name) + '">' +
      avatarHtml(who) + '<span class="broll-sr">' + escapeHtml(who.name) + '</span></span>');
  }
  if (e.props.length) {
    parts.push('<span class="broll-meta-item broll-meta-props" title="' + escapeHtml(propListTitle(e)) + '">' +
      propLampListHtml(e) + '</span>');
  }
  return parts.join("");
}

function rowStateIconsHtml(e: PanelShot) {
  let out = "";
  if (e.markerless) {
    out += '<span class="broll-state-ico broll-loose-badge" title="This line has no marker yet, so it is matched ' +
      'by name — click away from the script and it gets one." aria-label="Not anchored yet">' + brollIcon("unlink", 14) + '</span>';
  }
  if (e.orphaned) {
    out += '<span class="broll-state-ico broll-orphan-ico" title="The line this came from is no longer in the script." ' +
      'aria-label="No longer in the script">' + brollIcon("orphan", 14) + '</span>';
  }
  if (e.notes) out += '<span class="broll-state-ico broll-note-ico" title="Has a note" aria-label="Has a note">' + brollIcon("note", 15) + '</span>';
  if (e.reshoot) out += '<span class="broll-state-ico broll-flag-ico" title="Flagged" aria-label="Flagged">' + brollIcon("flag", 15) + '</span>';
  return out;
}

function checkHtml(e: PanelShot) {
  const shot = e.status === "shot";
  return '<button type="button" class="broll-check" role="checkbox" aria-checked="' + (shot ? 'true' : 'false') +
    '" data-action="broll-status-toggle" data-id="' + escapeHtml(e.id) + '" aria-label="' +
    escapeHtml("Filmed: " + (e.name || "Untitled shot")) + '" title="' +
    (shot ? 'Filmed — click to mark To film' : 'To film — click to mark Filmed') +
    '"><span class="broll-check-box">' + icon("check") + '</span></button>';
}

function rowHtml(e: PanelShot, starts: Record<string, number>) {
  const id = escapeHtml(e.id);
  const open = openId === e.id || renameTarget?.id === e.id;
  return '<div class="broll-row' + (e.status === "shot" ? ' is-shot' : '') + (e.reshoot ? ' is-flagged' : '') +
      (selection[e.id] ? ' is-selected' : '') + (open ? ' is-open' : '') + (e.orphaned ? ' is-orphaned' : '') +
      '" data-id="' + id + '" aria-selected="' + (selection[e.id] ? 'true' : 'false') + '">' +
      checkHtml(e) +
      '<button type="button" class="broll-row-main" data-action="broll-expand" data-id="' + id +
        '" aria-expanded="' + (open ? 'true' : 'false') + '">' +
        '<span class="broll-row-name">' + (e.shotNumber ? numberHtml(e.shotNumber) + " " : "") + escapeHtml(e.name || "Untitled shot") + '</span>' +
        '<span class="broll-row-meta">' + rowMetaHtml(e) + '</span>' +
      '</button>' +
      '<span class="broll-row-icons">' + rowStateIconsHtml(e) + '</span>' +
      (e.rowId
        ? '<button type="button" class="broll-row-go" data-action="broll-jump" data-id="' + id + '" title="Go to beat ' +
            beatLabel(e) + '">Go to beat' + icon("arrow-right") + '</button>'
        : '') +
    '</div>' +
    (open ? cardHtml(e, starts) : '');
}

function field(label: string, valueHtml: string) {
  return '<dt class="broll-label">' + escapeHtml(label) + '</dt><dd class="broll-value">' + valueHtml + '</dd>';
}

function chevronHtml() {
  return '<svg class="ev-chevron" aria-hidden="true" focusable="false"><use href="#i-chevron-down"/></svg>';
}

const SHOT_STATUSES = [{ id: "unshot", label: "To film" }, { id: "shot", label: "Filmed" }];

function statusLampHtml(status: string) {
  return '<span class="broll-status-lamp' + (status === "shot" ? ' is-shot' : '') + '" aria-hidden="true">' +
    (status === "shot" ? icon("check") : '') + '</span>';
}

function statusFieldHtml(e: PanelShot) {
  const id = escapeHtml(e.id);
  const cur = SHOT_STATUSES.filter(function (s) { return s.id === e.status; })[0] || (SHOT_STATUSES[0] as { id: string; label: string; });
  const next = (SHOT_STATUSES.filter(function (s) { return s.id !== cur.id; })[0] as { id: string; label: string; });
  const says = "Status: " + cur.label + ". Click to mark " + next.label.toLowerCase();
  return '<span class="ev-field broll-status-field">' +
      '<button type="button" class="broll-status-btn" data-action="broll-status-toggle" data-id="' + id + '" data-status="' +
        cur.id + '" aria-label="' + escapeHtml(says) + '" title="' + escapeHtml(says) + '">' +
        statusLampHtml(cur.id) + escapeHtml(cur.label) + '</button>' +
    '</span>';
}

function cardHtml(e: PanelShot, starts: Record<string, number>) {
  const id = escapeHtml(e.id);
  const renaming = renameTarget?.id === e.id;

  const when = startOf(e, starts);
  const beat = e.rowId
    ? '<button type="button" class="jump-link broll-scene-link" data-action="broll-jump" data-id="' + id + '" title="Go to beat ' +
        beatLabel(e) + '"><span class="broll-scene-n">' + beatLabel(e) + '</span>' + (when ? ' · ' + when : '') + '</button>'
    : e.orphaned
      ? '<span class="broll-muted">No longer in the script — its line was deleted.</span>'
      : '<span class="broll-muted">Added here</span>';

  const location = editingLocFor === e.id
    ? '<input type="text" class="broll-loc-input ev-field" data-id="' + id + '" list="broll-loc-options" maxlength="80" ' +
        'placeholder="Where it gets shot" aria-label="Location" value="' + escapeHtml(e.location) + '">'
    : '<span class="ev-field broll-loc-field"><button type="button" class="broll-picker" data-action="broll-loc-edit" data-id="' + id +
        '" aria-label="' + escapeHtml("Location: " + (e.location || "none") + ". Change") + '">' +
        (e.location ? escapeHtml(e.location) : '<span class="broll-muted">Choose…</span>') + '</button>' +
        chevronHtml() + '</span>';

  const who = personById(e.owner);
  const assigned = '<div class="broll-owner-row">' +
      '<span class="ev-field broll-owner-field">' + (who ? avatarHtml(who) : '') +
        '<select class="broll-owner-select' + (who ? '' : ' is-empty') + '" data-id="' + id + '" aria-label="Assigned to">' +
          '<option value=""' + (e.owner ? '' : ' selected') + '>Unassigned</option>' +
          (((ports as PanelPortUse).document.current()?.people as readonly (Person & Record<string, unknown>)[] | undefined) || []).map(function (p) {
            return '<option value="' + escapeHtml(p.id) + '"' + (p.id === e.owner ? ' selected' : '') + '>' +
              escapeHtml(p.name) + '</option>';
          }).join("") +
        '</select>' +
        chevronHtml() +
      '</span>' +
      '<button type="button" class="broll-person-btn btn-outline is-small" data-action="broll-person-new" data-id="' + id +
        '" title="Add someone to the crew list">' + icon("plus") + 'Add person</button>' +
    '</div>' +
    (addingPersonFor === e.id
      ? '<div class="broll-owner-row">' +
          '<input type="text" class="broll-person-input ev-field" data-id="' + id + '" placeholder="Their name" maxlength="60" aria-label="New person\'s name">' +
          '<button type="button" class="btn-outline is-small" data-action="broll-person-save" data-id="' + id + '">Add</button>' +
          '<button type="button" class="btn-outline is-small" data-action="broll-person-cancel">Cancel</button>' +
        '</div>'
      : '');

  const cuts = editingRefFor === e.id
    ? '<textarea class="broll-ref-input ev-field" data-id="' + id + '" rows="3" aria-label="Cuts against" ' +
        'placeholder="The line of audio this cuts against">\n' + escapeHtml(e.audioRef) + '</textarea>'
    : '<div class="broll-cuts">' +
        (e.audioRef
          ? '<blockquote class="broll-quote">' + escapeHtml(e.audioRef) + '</blockquote>'
          : '<span class="broll-muted">No line yet</span>') +
        '<button type="button" class="broll-icon-btn" data-action="broll-ref-edit" data-id="' + id +
          '" aria-label="Edit the line this cuts against" title="Edit">' + brollIcon("pencil", 16) + '</button>' +
      '</div>';

  const foot = '<div class="broll-card-foot">' +
      '<button type="button" class="broll-flag-btn btn-outline is-small' + (e.reshoot ? ' is-active' : '') + '"' +
        ' data-action="broll-reshoot-toggle" data-id="' + id + '" aria-pressed="' + (e.reshoot ? 'true' : 'false') + '" title="' +
        (e.reshoot ? 'Flagged — click to clear' : 'Flag it: a reshoot, or anything else worth a second look') + '">' +
        icon("flag") + (e.reshoot ? 'Flagged' : 'Flag for reshoot') + '</button>' +
      '<div class="broll-more-wrap">' +
        '<button type="button" class="broll-more-btn btn-outline is-small is-icon" data-action="broll-menu" data-id="' + id +
          '" aria-haspopup="menu" aria-expanded="' + (menuFor === e.id ? 'true' : 'false') +
          '" aria-label="More actions for this shot" title="More">' + icon("more") + '</button>' +
        (menuFor === e.id
          ? '<div class="broll-menu broll-more-menu" role="menu">' +
              (e.rowId ? '<button type="button" role="menuitem" class="broll-menu-item" data-action="broll-rename" data-id="' + id +
                '">Rename in script</button>' : '') +
              (deletable(e) ? '<button type="button" role="menuitem" class="broll-menu-item danger" data-action="broll-delete" data-id="' + id +
                '">Delete from list</button>' : '') +
            '</div>'
          : '') +
      '</div>' +
    '</div>';

  return '<div class="broll-card" data-id="' + id + '">' +
      (renaming
        ? '<div class="broll-card-rename">' +
            '<input type="text" class="broll-rename-input ev-field" data-id="' + id + '" maxlength="200" aria-label="Shot name" value="' +
              escapeHtml(e.name) + '">' +
            '<button type="button" class="btn-outline is-small" data-action="broll-rename-save" data-id="' + id + '">Save</button>' +
            '<button type="button" class="btn-outline is-small" data-action="broll-rename-cancel">Cancel</button>' +
          '</div>'
        : e.desc ? '<div class="broll-card-desc">' + escapeHtml(e.desc) + '</div>' : '') +
      '<dl class="broll-fields">' +
        field("Status", statusFieldHtml(e)) +
        field("Beat", beat) +
        field("Location", location) +
        field("Assigned", assigned) +
        field("Props", propsEditHtml(e)) +
        field("Cuts against", cuts) +
        field("Note", '<textarea class="broll-notes-input ev-field" data-id="' + id + '" rows="1" aria-label="Note" ' +
          'placeholder="Add a note…">\n' + escapeHtml(e.notes) + '</textarea>') +
        (ports?.shared.native?.()?.shotUnmergedEdits(e.id) ?? []).map(({ field: key, value }) =>
          field("Unmerged edit · " + BROLL_EDIT_FIELDS[key], escapeHtml(value).replace(/\n/g, '<br>'))).join("") +
      '</dl>' +
      foot +
    '</div>';
}

function selectedIds(entries: readonly PanelShot[]) {
  return entries.filter(function (e) { return selection[e.id]; }).map(function (e) { return e.id; });
}

function bulkBarHtml(entries: readonly PanelShot[], shown: readonly PanelShot[]) {
  const chosen = entries.filter(function (e) { return selection[e.id]; });
  if (!chosen.length) return "";
  const hidden = chosen.length - selectedIds(shown).length;
  const allShot = chosen.every(function (e) { return e.status === "shot"; });
  const allFlagged = chosen.every(function (e) { return e.reshoot; });
  return '<div class="broll-bulk-row">' +
      '<span class="broll-bulk-n">' + chosen.length + ' selected' + (hidden ? ', ' + hidden + ' not shown' : '') + '</span>' +
      '<button type="button" class="broll-bulk-btn btn-outline is-small" data-action="broll-bulk-shot">' +
        icon("check") + (allShot ? 'Mark to film' : 'Mark filmed') + '</button>' +
      '<select class="broll-bulk-select" id="broll-bulk-owner" aria-label="Assign the selected shots">' +
        '<option value="__none__" selected>Assign</option>' +
        '<option value="">Unassigned</option>' +
        (((ports as PanelPortUse).document.current()?.people as readonly (Person & Record<string, unknown>)[] | undefined) || []).map(function (p) {
          return '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.name) + '</option>';
        }).join("") +
        '<option value="__new__">+ Person…</option>' +
      '</select>' +
      '<select class="broll-bulk-select" id="broll-bulk-location" aria-label="Set the location of the selected shots">' +
        '<option value="__none__" selected>Location</option>' +
        '<option value="">No location</option>' +
        knownLocations().map(function (n) {
          return '<option value="' + escapeHtml(n) + '">' + escapeHtml(n) + '</option>';
        }).join("") +
        '<option value="__new__">New location…</option>' +
      '</select>' +
      '<button type="button" class="broll-bulk-btn btn-outline is-small" data-action="broll-bulk-flag">' +
        icon("flag") + (allFlagged ? 'Unflag' : 'Flag') + '</button>' +
      '<button type="button" class="broll-bulk-clear" data-action="broll-bulk-clear" aria-label="Clear the selection" ' +
        'title="Clear the selection (Esc)">' + icon("close") + '</button>' +
    '</div>' +
    (bulkInput
      ? '<div class="broll-bulk-row">' +
          '<input type="text" id="broll-bulk-input" data-kind="' + bulkInput + '" class="ev-field" maxlength="' + (bulkInput === "person" ? 60 : 80) + '" placeholder="' +
            (bulkInput === "person" ? 'Their name' : 'Where they get shot') + '" aria-label="' +
            (bulkInput === "person" ? 'New person' : 'New location') + '"' +
            (bulkInput === "location" ? ' list="broll-loc-options"' : '') + '>' +
          '<button type="button" class="broll-bulk-btn btn-outline is-small" data-action="broll-bulk-input-save">' +
            (bulkInput === "person" ? 'Assign' : 'Set') + '</button>' +
          '<button type="button" class="broll-bulk-btn btn-outline is-small" data-action="broll-bulk-input-cancel">Cancel</button>' +
        '</div>'
      : '');
}

function groupKeyOf(el: Element | null): string | null {
  return el?.closest("[data-group-key]")?.getAttribute("data-group-key") ?? null;
}

function queryInGroup(root: HTMLElement, groupKey: string | null, selector: string): HTMLInputElement | null {
  if (groupKey !== null) {
    const found = root.querySelector<HTMLInputElement>('[data-group-key="' + cssAttr(groupKey) + '"] ' + selector);
    if (found) return found;
  }
  return root.querySelector<HTMLInputElement>(selector);
}

function focusKey(el: Element | null) {
  if (!el || el === document.body) return null;
  if (el.id) return "#" + cssAttr(el.id) + (el.getAttribute("data-kind") ? '[data-kind="' + cssAttr(el.getAttribute("data-kind")) + '"]' : "");
  const cls = el.classList && el.classList[0];
  if (!cls) return null;
  let sel = "." + cls;
  ["data-id", "data-action", "data-filter", "data-group", "data-status", "data-ref"].forEach(function (a) {
    const v = el.getAttribute(a);
    if (v !== null) sel += "[" + a + '="' + cssAttr(v) + '"]';
  });
  const groupKey = groupKeyOf(el);
  return groupKey !== null ? '[data-group-key="' + cssAttr(groupKey) + '"] ' + sel : sel;
}

const RECORD_INPUTS: { cls: string; field: "notes" | "audioRef" | "location" }[] = [
  { cls: "broll-notes-input", field: "notes" },
  { cls: "broll-ref-input", field: "audioRef" },
  { cls: "broll-loc-input", field: "location" }
];

function recordField(el: Element | null) {
  if (!el || !el.classList || !el.getAttribute || !el.getAttribute("data-id")) return null;
  for (let i = 0; i < RECORD_INPUTS.length; i++) {
    if (el.classList.contains((RECORD_INPUTS[i] as { cls: string; field: "notes" | "audioRef" | "location"; }).cls)) return (RECORD_INPUTS[i] as { cls: string; field: "notes" | "audioRef" | "location"; }).field;
  }
  return null;
}

function typedSinceDrawn(el: PanelInput) {
  return el.value !== el.defaultValue;
}

const FIELD_BOX: Record<"notes" | "audioRef" | "location", string> = { notes: "broll-notes-input", audioRef: "broll-ref-input", location: "broll-loc-input" };

function fieldText(field: "notes" | "audioRef" | "location", text: string): string {
  return field === "location" ? cappedText(text, 80) : cappedLongText(plainText(text), BROLL_TEXT_MAX);
}

function fieldSave(id: string, field: "notes" | "audioRef" | "location"): TypedSave {
  return (text, quiet) => {
    const rec = brollRecord(id);
    if (!rec) return plainText(text).trim() ? "gone" : "saved";
    const next = fieldText(field, text);
    if (rec[field] === next) return "saved";
    const change: ShotFields = { [field]: next };
    return heldWrite(setShots([id], change, undefined, quiet));
  };
}

function submitField(el: PanelInput, quiet = false): TypedWrite | null {
  const field = recordField(el), id = el.getAttribute("data-id");
  if (!field || id === null || !typedSinceDrawn(el)) return null;
  const wrote = typed().submit(FIELD_BOX[field], id, el.value, fieldSave(id, field), quiet);
  if (wrote === "saved") {
    el.defaultValue = el.value;
    el.removeAttribute("data-unsaved");
  }
  return wrote;
}

let drawingPanel = 0;
let typedLife: { readonly ports: BrollPanelPorts | null; readonly shared: object | null; readonly epoch: number } | null = null;

function drawnThisLife(): boolean {
  return typedLife !== null && typedLife.ports === ports && typedLife.shared === sharedRegistryLife() &&
    typedLife.epoch === (ports as PanelPortUse).lifetime.epoch();
}

function sameSharedLife(): boolean {
  const shared = sharedRegistryLife(), same = shared !== null && drawnThisLife();
  typedLife = { ports, shared, epoch: (ports as PanelPortUse).lifetime.epoch() };
  if (!same) {
    typed().clear();
    renameDrafts.clear();
  }
  return same;
}

function draftBoxes(container: HTMLElement, draft: TypedDraft, includeHidden = false): PanelInput[] {
  const selector = draft.box === "broll-bulk-input" ? '#broll-bulk-input[data-kind="' + cssAttr(draft.record) + '"]'
    : draft.record ? "." + draft.box + '[data-id="' + cssAttr(draft.record) + '"]' : "#" + draft.box;
  return Array.from(container.querySelectorAll<PanelInput>(selector)).filter(box => includeHidden || !box.closest("[hidden]"));
}

function draftKeyOf(box: PanelInput): string | null {
  const kind = box.id === "broll-bulk-input" ? box.id : BROLL_BOXES.find(name => box.id === name || box.classList.contains(name));
  if (!kind) return null;
  const record = kind === "broll-bulk-input" ? box.getAttribute("data-kind") ?? "location" : box.getAttribute("data-id") ?? "";
  return kind + "\0" + record;
}

function reviseBox(box: PanelInput): void {
  const kind = box.id === "broll-bulk-input" ? box.id : BROLL_BOXES.find(name => box.id === name || box.classList.contains(name));
  if (!kind) return;
  typed().revise(kind, kind === "broll-bulk-input" ? box.getAttribute("data-kind") ?? "location" : box.getAttribute("data-id") ?? "", box.value, box.defaultValue);
  box.toggleAttribute("data-unsaved", box.value !== box.defaultValue);
}

function alreadyStored({ box, record, text }: TypedDraft): boolean {
  const field = RECORD_INPUTS.find(input => input.cls === box)?.field;
  if (field) return (brollRecord(record)?.[field] ?? "") === fieldText(field, text);
  return box === "broll-rename-input" && entryById(record)?.name === cappedText(text, BROLL_NAME_MAX);
}

// why: a name box with nothing of its writer's own shows a co-writer's new name, so Enter has to start from that one
function renameFollows(): void {
  const id = renameTarget?.id, now = id ? entryById(id) : null;
  if (!id || !now || typed().draft("broll-rename-input", id) !== null) return;
  for (const box of document.querySelectorAll<PanelInput>('.broll-rename-input[data-id="' + cssAttr(id) + '"]')) {
    if (typedSinceDrawn(box) && cappedText(box.value, BROLL_NAME_MAX) !== now.name) return;
  }
  renameTarget = now;
  renameDrafts.set(id, now);
}

function keepingFocus(container: HTMLElement, draw: () => void) {
  const drawnFor = drawnThisLife(), sameLife = sameSharedLife(), shared = sharedRegistryLife() !== null;
  const active = document.activeElement as PanelInput | null;
  const activeKey = active && container.contains(active) ? draftKeyOf(active) : null;
  if (shared && !sameLife) for (const box of container.querySelectorAll<PanelInput>('input[type="text"], textarea:not([readonly])')) box.value = box.defaultValue;
  // why: a box nobody typed in says nothing about the words held for its shot, so a redraw never lets go of them
  if (sameLife) for (const { cls } of RECORD_INPUTS) for (const box of container.querySelectorAll<PanelInput>("." + cls)) if (typedSinceDrawn(box)) reviseBox(box);
  if (shared) typed().letGo(alreadyStored);
  renameFollows();
  let kept = null;
  if (active && container.contains(active)) {
    const typedBox = active.tagName === "TEXTAREA" || (active.tagName === "INPUT" && active.type === "text");
    const field = recordField(active), ownValue = typedBox && typedSinceDrawn(active);
    const held = field && ownValue ? typed().draft(FIELD_BOX[field], active.getAttribute("data-id") as string) : null;
    const saved = !field || !ownValue || !shared && held !== active.value && submitField(active) === "saved";
    kept = { key: focusKey(active), typed: typedBox, ownValue: ownValue, saved: saved, value: active.value, from: typedFrom(active),
             start: typedBox ? active.selectionStart : 0, end: typedBox ? active.selectionEnd : 0 };
  }
  const unsaved = !drawnFor ? [] : Array.from(container.querySelectorAll<PanelInput>('input[type="text"], textarea'))
    .filter(el => el !== active && !(activeKey && draftKeyOf(el) === activeKey) && typedSinceDrawn(el) && !recordField(el))
    .map(el => ({ key: focusKey(el), value: el.value }));
  drawingPanel++;
  try {
    draw();
  } finally {
    drawingPanel--;
  }
  const hidden = typed().hidden(draft => draftBoxes(container, draft).length > 0,
    draft => draft.box === "broll-bulk-input" || !draft.record || !!brollRecord(draft.record));
  for (const draft of typed().held()) for (const box of draftBoxes(container, draft)) { box.value = draft.text; box.setAttribute("data-unsaved", "true"); }
  container.querySelector(".typed-unsaved")?.remove();
  const strip = container.querySelector(container.id === "broll-panel" ? "#broll-list" : "#broll-page-table");
  strip?.insertAdjacentHTML("afterbegin", typedOrphansHtml(hidden, unsavedLabel));
  for (const box of unsaved) {
    const again = box.key ? container.querySelector<PanelInput>(box.key) : null;
    if (again) again.value = box.value;
  }
  if (!kept || !kept.key) return;
  const again = container.querySelector<PanelInput>(kept.key);
  if (!again) return;
  const stored = kept.typed && !kept.ownValue && sameWords(kept.value, again.value);
  if (kept.ownValue || stored) again.value = kept.value;
  if (stored || kept.ownValue && kept.saved && recordField(again)) again.defaultValue = kept.value;
  else if (kept.ownValue) keepTypedFrom(again, kept.from);
  if (kept.typed) {
    const spot = (at: number | null): number | null => at === null ? null : sameSpot(kept.value, again.value, at);
    try { again.setSelectionRange(spot(kept.start), spot(kept.end)); } catch (e) { }
  }
  again.focus({ preventScroll: true });
}

function emptyListHtml(entries: readonly PanelShot[]) {
  if (!entries.length) {
    return '<div class="broll-empty">No b-roll yet.<br><br>Start a line in the Visual column with ' +
      '<code>B-roll:</code> and whatever follows it becomes a shot to track — or add one below.</div>';
  }
  const msg = ({
    unshot: "Nothing left to film — everything on the list is in the can.",
    shot: "Nothing filmed yet.",
    flagged: "Nothing flagged."
  } as Record<string, string>)[(ports as PanelPortUse).view.current().filter] || "No shots match.";
  return '<div class="broll-empty">' + escapeHtml(msg) + '</div>';
}

export function renderBroll() {
  (ports as PanelPortUse).records.updateBrollBadge();
  const panel = document.getElementById("broll-panel");
  if (!panel || panel.hidden || !(ports as PanelPortUse).document.current()) return;
  if (brollMount?.deferPanelRender()) return;
  const summary = document.getElementById("broll-summary");
  const controls = (document.getElementById("broll-controls") as HTMLElement);
  const listEl = (document.getElementById("broll-list") as HTMLElement);
  const bulk = (document.getElementById("broll-bulk") as HTMLElement);

  keepingFocus(panel, function () {
    const entries = (ports as PanelPortUse).records.brollEntries();
    pruneSelection(entries);
    if (summary) summary.innerHTML = entries.length ? summaryHtml(entries) : '';
    controls.innerHTML = entries.length ? filterTabsHtml(entries) + groupMenuHtml() : '';
    const shown = entries.filter(function (e) { return matchesFilter(e, (ports as PanelPortUse).view.current().filter); });
    const starts = beatStarts();
    listEl.innerHTML = datalistsHtml() + (shown.length
      ? brollGroups(shown, (ports as PanelPortUse).view.current().group).map(function (g) {
          return '<div class="broll-group" role="group" data-group-key="' + escapeHtml(g.key) + '" aria-label="' + escapeHtml(g.label || "Shots") + '">' +
            groupHeadHtml(g, starts) + g.items.map(function (e) { return rowHtml(e, starts); }).join("") + '</div>';
        }).join("")
      : emptyListHtml(entries));
    const bar = bulkBarHtml(entries, shown);
    bulk.innerHTML = bar;
    bulk.hidden = !bar;
  });
  fitNotes(listEl);
}

function fitNotes(root: HTMLElement) {
  if (typeof CSS !== "undefined" && CSS.supports && CSS.supports("field-sizing", "content")) return;
  Array.prototype.forEach.call(root.querySelectorAll("textarea.ev-field"), fitTextarea);
}

function fitTextarea(box: HTMLTextAreaElement) {
  if (typeof CSS !== "undefined" && CSS.supports && CSS.supports("field-sizing", "content")) return;
  box.style.height = "auto";
  box.style.height = (box.scrollHeight + box.offsetHeight - box.clientHeight) + "px";
}

function renderBrollViews() {
  renderBroll();
  renderBrollPage();
}

export function runBrollRefresh() {
  const panel = document.getElementById("broll-panel"), page = brollPageEl();
  if ((!panel || panel.hidden) && (!page || page.hidden) && sameSharedLife()) typed().letGo(alreadyStored);
  (ports as PanelPortUse).records.updateBrollBadge();
  renderBrollViews();
}

function entryById(id: string | null) {
  const all = (ports as PanelPortUse).records.brollEntries();
  for (let i = 0; i < all.length; i++) if ((all[i] as BrollEntry).id === id) return all[i];
  return null;
}

function brollRecord(id: unknown) {
  return (ports as PanelPortUse).document.read(function (doc) { return shotIn(doc, id); });
}

function personById(id: unknown) {
  return (ports as PanelPortUse).document.read(function (doc) { return personIn(doc, id); });
}

function writeRecord(id: string | null, fields: ShotFields) {
  if (!brollRecord(id)) return false;
  return !setShots([(id as string)], fields).held;
}

function updateRecord(id: string | null, fields: ShotFields) {
  if (writeRecord(id, fields)) renderBrollViews();
}

function toggleBrollShot(id: string | null) {
  const rec = brollRecord(id);
  if (!rec) return;
  updateRecord(id, { status: rec.status === "shot" ? "unshot" : "shot" });
}

function bulkUpdate(fields: ShotFields, describe: (n: number) => string, owner?: OwnerChoice, closing: () => void = () => {}, quiet = false): RecordCommandRun {
  const entries = (ports as PanelPortUse).records.brollEntries();
  const ids = selectedIds(entries);
  if (!ids.length) { closing(); return { changed: false, held: false }; }
  (ports as PanelPortUse).undo.breakCoalescing();
  const n = ids.filter(function (id) {
    const rec = brollRecord(id);
    return rec && Object.keys(fields).some(function (k) { return (rec as NonNullable<ReturnType<typeof brollRecord>>)[k] !== fields[k]; });
  }).length;
  const run = n ? setShots(ids, fields, owner, quiet) : { changed: false, held: false };
  if (run.held) return run;
  closing();
  if (!quiet) renderBrollViews();
  if (run.changed) (ports as PanelPortUse).notices.show(describe(n), "ok");
  return run;
}

function shotsWord(n: number) { return plural(n, "shot", "shots"); }

function bulkMarkShot() {
  const entries = (ports as PanelPortUse).records.brollEntries().filter(function (e) { return selection[e.id]; });
  const allShot = entries.length && entries.every(function (e) { return e.status === "shot"; });
  const want = allShot ? "unshot" : "shot";
  bulkUpdate({ status: want }, function (n) { return "Marked " + shotsWord(n) + (want === "shot" ? " filmed" : " to film") + "."; });
}

function bulkFlag() {
  const entries = (ports as PanelPortUse).records.brollEntries().filter(function (e) { return selection[e.id]; });
  const want = !(entries.length && entries.every(function (e) { return e.reshoot; }));
  bulkUpdate({ reshoot: want }, function (n) { return (want ? "Flagged " : "Unflagged ") + shotsWord(n) + "."; });
}

function bulkAssign(personId: string) {
  const owner = personById(personId) ? personId : "";
  bulkUpdate({ owner: owner }, function (n) {
    const who = personById(owner);
    return who ? "Assigned " + shotsWord(n) + " to " + who.name + "." : "Unassigned " + shotsWord(n) + ".";
  });
}

function bulkLocation(name: string, closing?: () => void, quiet = false): RecordCommandRun {
  const clean = cappedText(name, 80);
  return bulkUpdate({ location: clean }, function (n) { return clean ? "Moved " + shotsWord(n) + " to " + clean + "." : "Cleared the location of " + shotsWord(n) + "."; }, undefined, closing, quiet);
}

function bulkAssignNewPerson(name: string, closing: () => void, quiet = false): RecordCommandRun {
  const entries = (ports as PanelPortUse).records.brollEntries();
  const ids = selectedIds(entries);
  if (!ids.length) { closing(); return { changed: false, held: false }; }
  (ports as PanelPortUse).undo.breakCoalescing();
  const known = (ports as PanelPortUse).document.read(function (doc) { return personNamed(doc, name); });
  const n = ids.filter(function (sid) {
    const rec = brollRecord(sid);
    return rec && (!known || rec.owner !== known.id);
  }).length;
  const run = setShots(ids, {}, { name }, quiet);
  if (run.held) return run;
  closing();
  if (!quiet) renderBrollViews();
  if (!run.changed) return run;
  const who = (ports as PanelPortUse).document.read(function (doc) { return personNamed(doc, name); });
  const assigned = who?.name ?? ((ports as PanelPortUse).shared.native?.() ? cappedText(name, PERSON_NAME_MAX) : "them");
  (ports as PanelPortUse).notices.show("Assigned " + shotsWord(n) + " to " + assigned + ".", "ok");
  return run;
}

function bulkSave(kind: string): TypedSave {
  return (text, quiet) => {
    const closing = () => { if (bulkInput === kind) bulkInput = null; };
    if (!sharedRegistryLife()) closing();
    if (!selectedIds((ports as PanelPortUse).records.brollEntries()).length) {
      closing();
      if (!quiet) renderBrollViews();
      return plainText(text).trim() ? "gone" : "saved";
    }
    return heldWrite(kind === "person" ? bulkAssignNewPerson(text, closing, quiet) : bulkLocation(text, closing, quiet));
  };
}

function closeBulkInput() {
  const box = document.getElementById("broll-bulk-input") as PanelInput | null;
  if (box) box.value = box.defaultValue;
  if (bulkInput) drafts?.drop("broll-bulk-input", bulkInput);
  bulkInput = null;
}

function clearSelection() {
  selection = Object.create(null);
  selectionAnchor = null;
  bulkInput = null;
}

function pruneSelection(entries: readonly PanelShot[]) {
  const live: Record<string, boolean> = Object.create(null);
  entries.forEach(function (e) { live[e.id] = true; });
  Object.keys(selection).forEach(function (id) { if (!live[id]) Reflect.deleteProperty(selection, id); });
  if (!Object.keys(selection).length) bulkInput = null;
}

function orderIndex(order: readonly { id: string; groupKey: string | null }[], id: string, groupKey: string | null): number {
  if (groupKey !== null) {
    const exact = order.findIndex(item => item.id === id && item.groupKey === groupKey);
    if (exact !== -1) return exact;
  }
  return order.findIndex(item => item.id === id);
}

function selectWithModifier(
  e: Partial<Pick<MouseEvent, "shiftKey">>,
  id: string,
  groupKey: string | null,
  order: readonly { id: string; groupKey: string | null }[]
) {
  const a = selectionAnchor ? orderIndex(order, selectionAnchor.id, selectionAnchor.groupKey) : -1;
  const b = orderIndex(order, id, groupKey);
  if (e.shiftKey && a !== -1 && b !== -1) {
    const lo = Math.min(a, b), hi = Math.max(a, b);
    for (let i = lo; i <= hi; i++) selection[(order[i] as { id: string }).id] = true;
  } else {
    if (selection[id]) Reflect.deleteProperty(selection, id); else selection[id] = true;
    selectionAnchor = { id, groupKey };
  }
  const sel = window.getSelection();
  if (sel && sel.removeAllRanges) sel.removeAllRanges();
}

function shownOrder(container: HTMLElement): { id: string; groupKey: string | null }[] {
  return Array.prototype.map.call(container.querySelectorAll(".broll-row[data-id]"), function (r: Element) {
    return { id: r.getAttribute("data-id") as string, groupKey: groupKeyOf(r) };
  }) as { id: string; groupKey: string | null }[];
}

function addSave(text: string, quiet: boolean): TypedWrite {
  const name = cappedText(text, BROLL_NAME_MAX);
  if (!name) return "saved";
  let wrote: TypedWrite = "saved";
  const native = (ports as PanelPortUse).shared.native?.()?.addShot(name);
  if (native) wrote = heldWrite(native.run);
  const rec = native ?? newBrollRecord({ name: name, origin: "list" }, { ...shotEditPorts, edit: build => { wrote = heldWrite(editShots(build, quiet)); return !isHeld(wrote); } });
  if (isHeld(wrote)) return wrote;
  if (!rec?.id) return "saved";
  const input = document.getElementById("broll-add-input") as HTMLInputElement | null;
  if (input && input.value === text) input.value = "";
  openId = rec.id;
  if (!quiet) renderBrollViews();
  (ports as PanelPortUse).notices.show("Added to the b-roll list.", "ok");
  return "saved";
}

function addBrollFromPanel() {
  const input = document.getElementById("broll-add-input") as HTMLInputElement | null;
  if (!input || !cappedText(input.value, BROLL_NAME_MAX)) return;
  typed().submit("broll-add-input", "", input.value, addSave);
}

function jumpToBrollShot(id: string | null) {
  const e = entryById(id);
  if (!e || !e.rowId) return false;
  (ports as PanelPortUse).shotHiding.reveal(e.rowId);
  (ports as PanelPortUse).rows.focusField(e.rowId, "visualText");
  return true;
}

function propSave(id: string): TypedSave {
  return (text, quiet) => {
    if (!plainText(text).trim()) return "saved";
    if (!brollRecord(id)) return "gone";
    return heldWrite((ports as PanelPortUse).shared.native?.()?.addShotProp(id, text)
      ?? editShots(shared => addShotPropCommand(id, text, shared), quiet));
  };
}

function commitPropInput(input: PanelInput) {
  const id = input.getAttribute("data-id") as string;
  const blank = !plainText(input.value).trim();
  const text = input.value;
  if (!sharedRegistryLife()) input.value = "";
  if (isHeld(typed().submit("broll-prop-input", id, text, propSave(id)))) return;
  const selector = '.broll-prop-input[data-id="' + cssAttr(id) + '"]';
  input.value = "";
  if (blank) return;
  renderBrollViews();
  const again = document.querySelector<HTMLInputElement>(selector);
  if (again) again.focus();
}

function commitLocation(input: PanelInput) {
  if (!sharedRegistryLife()) editingLocFor = null;
  if (isHeld(submitField(input))) return;
  editingLocFor = null;
  renderBrollViews();
}

function renameSave(id: string): TypedSave {
  return (text, quiet) => {
    const e = renameTarget?.id === id ? renameTarget : entryById(id);
    if (!e) return plainText(text).trim() ? "gone" : "saved";
    const next = cappedText(text, BROLL_NAME_MAX);
    const run = next && next !== e.name ? (ports as PanelPortUse).records.renameBrollInScript(e, next, quiet) : null;
    if (run?.held) return heldWrite(run);
    if (renameTarget?.id === id) renameTarget = null;
    return "saved";
  };
}

function renameShot(id: string | null, box: PanelInput | null, groupKey: string | null = groupKeyOf(box)) {
  if (!sharedRegistryLife()) renameTarget = null;
  (ports as PanelPortUse).undo.breakCoalescing();
  const wrote = box && id !== null ? typed().submit("broll-rename-input", id, box.value, renameSave(id)) : "saved";
  if (wrote === "saved") clearRename(id);
  else if (!isHeld(wrote)) renameTarget = null;
  renderBrollViews();
  if (!isHeld(wrote)) return;
  const panel = document.getElementById("broll-panel");
  const again = panel ? queryInGroup(panel, groupKey, '.broll-rename-input[data-id="' + cssAttr(id) + '"]') : null;
  if (again && document.activeElement !== again) again.focus();
}

function personSave(id: string): TypedSave {
  return (text, quiet) => {
    if (!brollRecord(id)) return plainText(text).trim() ? "gone" : "saved";
    const run = setShots([id], {}, { name: text }, quiet);
    if (run.held) return heldWrite(run);
    if (addingPersonFor === id) addingPersonFor = null;
    return "saved";
  };
}

function clearRename(id: string | null) {
  for (const box of document.querySelectorAll<PanelInput>('.broll-rename-input[data-id="' + cssAttr(id) + '"]')) box.value = box.defaultValue;
  if (id !== null) {
    typed().drop("broll-rename-input", id);
    renameDrafts.delete(id);
  }
  renameTarget = null;
}

function deletable(e: PanelShot): boolean {
  return !e.rowId;
}

function deleteShot(id: string | null) {
  const e = entryById(id);
  if (!e || !deletable(e)) return;
  const removed = (ports as PanelPortUse).shared.native?.()?.removeShot(e.id) ?? editShots(shared => deleteShotCommand(e.id, shared));
  if (removed.held) return;
  if (openId === id) openId = null;
  menuFor = null;
  Reflect.deleteProperty(selection, (id as string));
  renderBrollViews();
  (ports as PanelPortUse).notices.show("Removed from the list.", "ok");
}

function onBrollClick(e: PanelEvent & Partial<MouseEvent>, root: HTMLElement, exportAs: BrollPanelEventsPorts["exportAs"]) {
  const btn = e.target.closest<HTMLElement>("[data-action]");
  if (!btn || !root.contains(btn)) {
    if (groupMenuOpen || menuFor) { groupMenuOpen = false; menuFor = null; renderBrollViews(); }
    return;
  }
  const action = btn.getAttribute("data-action");
  const id = btn.getAttribute("data-id");

  if (action !== "broll-group-menu" && action !== "broll-group") groupMenuOpen = false;
  if (action !== "broll-menu" && action !== "broll-rename" && action !== "broll-delete") menuFor = null;

  if (action === "broll-status-toggle") {
    e.stopPropagation();
    const fromField = btn.classList.contains("broll-status-btn");
    toggleBrollShot(id);
    const again = fromField && root.querySelector<HTMLInputElement>('.broll-status-btn[data-id="' + cssAttr(id) + '"]');
    if (again) again.focus();
  } else if (action === "broll-expand") {
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      e.preventDefault();
      selectWithModifier(e, (id as string), groupKeyOf(btn), shownOrder(root));
      renderBrollViews();
      return;
    }
    openId = openId === id ? null : id;
    renameTarget = null; editingLocFor = null; editingRefFor = null; addingPersonFor = null;
    renderBrollViews();
  } else if (action === "broll-reshoot-toggle") {
    const rec = brollRecord(id);
    if (!rec) return;
    const raising = !rec.reshoot;
    if (!sharedRegistryLife()) openId = id;
    if (!writeRecord(id, { reshoot: raising })) return;
    openId = id;
    renderBrollViews();
    if (raising) {
      const notes = root.querySelector<HTMLInputElement>('.broll-notes-input[data-id="' + cssAttr(id) + '"]');
      if (notes) notes.focus();
    }
  } else if (action === "broll-jump") {
    jumpToBrollShot(id);
  } else if (action === "broll-filter") {
    setFilter(btn.getAttribute("data-filter"));
  } else if (action === "broll-group-menu") {
    groupMenuOpen = !groupMenuOpen;
    renderBrollViews();
    if (groupMenuOpen) {
      const first = root.querySelector<HTMLInputElement>('.broll-group-menu .broll-menu-item.is-active, .broll-group-menu .broll-menu-item');
      if (first) first.focus();
    }
  } else if (action === "broll-group") {
    (ports as PanelPortUse).view.setGroup(btn.getAttribute("data-group"));
    (ports as PanelPortUse).preferences.setPanelGrouping("broll", (ports as PanelPortUse).view.current().group);
    groupMenuOpen = false;
    renderBrollViews();
    const gb = root.querySelector<HTMLInputElement>(".broll-group-btn");
    if (gb) gb.focus();
  } else if (action === "broll-menu") {
    menuFor = menuFor === id ? null : id;
    renderBrollViews();
  } else if (action === "broll-rename") {
    const groupKey = groupKeyOf(btn);
    menuFor = null;
    const retained = id && typed().draft("broll-rename-input", id) !== null ? renameDrafts.get(id) : null;
    renameTarget = retained ?? entryById(id) ?? null;
    if (renameTarget) renameDrafts.set(renameTarget.id, renameTarget);
    openId = id;
    renderBrollViews();
    const input = queryInGroup(root, groupKey, '.broll-rename-input[data-id="' + cssAttr(id) + '"]');
    if (input) { input.focus(); input.select(); }
  } else if (action === "broll-rename-save") {
    const scope = btn.closest(".broll-card-rename, .broll-card, .broll-row") || root;
    renameShot(id, scope.querySelector<HTMLInputElement>('.broll-rename-input[data-id="' + cssAttr(id) + '"]') ||
      root.querySelector<HTMLInputElement>('.broll-rename-input[data-id="' + cssAttr(id) + '"]'));
  } else if (action === "broll-rename-cancel") {
    clearRename(renameTarget?.id ?? null);
    renderBrollViews();
  } else if (action === "broll-delete") {
    deleteShot(id);
  } else if (action === "broll-loc-edit") {
    const groupKey = groupKeyOf(btn);
    editingLocFor = id;
    renderBrollViews();
    const loc = queryInGroup(root, groupKey, '.broll-loc-input[data-id="' + cssAttr(id) + '"]');
    if (loc) { loc.focus(); loc.select(); }
  } else if (action === "broll-ref-edit") {
    const groupKey = groupKeyOf(btn);
    editingRefFor = id;
    renderBrollViews();
    const ref = queryInGroup(root, groupKey, '.broll-ref-input[data-id="' + cssAttr(id) + '"]');
    if (ref) ref.focus();
  } else if (action === "broll-prop-remove") {
    const ref = btn.getAttribute("data-ref") as string;
    const native = (ports as PanelPortUse).shared.native?.()?.removeShotProp(id as string, ref);
    if (native ? native.held : !removeBrollProp(id as string, ref, shotEditPorts)) return;
    renderBrollViews();
  } else if (action === "broll-person-new") {
    const groupKey = groupKeyOf(btn);
    addingPersonFor = id;
    renderBrollViews();
    const pi = queryInGroup(root, groupKey, '.broll-person-input[data-id="' + cssAttr(id) + '"]');
    if (pi) pi.focus();
  } else if (action === "broll-person-save") {
    const scope = btn.closest(".broll-owner-row, .broll-card, .broll-row") || root;
    const nameBox = scope.querySelector<HTMLInputElement>('.broll-person-input[data-id="' + cssAttr(id) + '"]') ||
      root.querySelector<HTMLInputElement>('.broll-person-input[data-id="' + cssAttr(id) + '"]');
    if (!sharedRegistryLife()) addingPersonFor = null;
    (ports as PanelPortUse).undo.breakCoalescing();
    if (isHeld(typed().submit("broll-person-input", id as string, nameBox ? nameBox.value : "", personSave(id as string)))) return;
    addingPersonFor = null;
    renderBrollViews();
  } else if (action === "broll-person-cancel") {
    for (const box of root.querySelectorAll<PanelInput>(".broll-person-input")) box.value = box.defaultValue;
    if (addingPersonFor !== null) typed().drop("broll-person-input", addingPersonFor);
    addingPersonFor = null;
    renderBrollViews();
  } else if (action === "broll-bulk-shot") {
    bulkMarkShot();
  } else if (action === "broll-bulk-flag") {
    bulkFlag();
  } else if (action === "broll-bulk-clear") {
    clearSelection();
    renderBrollViews();
  } else if (action === "broll-bulk-input-save") {
    const box = document.getElementById("broll-bulk-input") as HTMLInputElement | null;
    const value = box ? box.value : "";
    if (bulkInput === "person" || bulkInput === "location" && plainText(value).trim()) typed().submit("broll-bulk-input", bulkInput, value, bulkSave(bulkInput));
    else { closeBulkInput(); renderBrollViews(); }
  } else if (action === "broll-bulk-input-cancel") {
    closeBulkInput();
    renderBrollViews();
  } else if (action === "typed-unsaved-dismiss") {
    const draft = { box: btn.getAttribute("data-box") ?? "", record: btn.getAttribute("data-record") ?? "", text: "" };
    for (const root of document.querySelectorAll<HTMLElement>("#broll-panel, #broll-page")) {
      for (const box of draftBoxes(root, draft, true)) { box.value = box.defaultValue; box.removeAttribute("data-unsaved"); }
    }
    typed().dismiss(draft.box, draft.record);
    if (draft.box === "broll-rename-input") {
      renameDrafts.delete(draft.record);
      if (renameTarget?.id === draft.record) renameTarget = null;
    }
    renderBrollViews();
  } else {
    onBrollPageAction(action, btn, exportAs);
  }
}

function onBrollChange(e: PanelEvent) {
  if (drawingPanel) return;
  const t = e.target as PanelInput;
  if (t.classList.contains("broll-owner-select")) {
    const id = t.getAttribute("data-id");
    const fields = { owner: personById(t.value) ? t.value : "" };
    if (!(ports as PanelPortUse).shared.native?.()) updateRecord(id, fields);
    else if (!writeRecord(id, fields)) t.value = brollRecord(id)?.owner ?? "";
  } else if (t.id === "broll-bulk-owner") {
    if (t.value === "__new__") { bulkInput = "person"; renderBrollViews(); focusBulkInput(); }
    else if (t.value !== "__none__") bulkAssign(t.value);
  } else if (t.id === "broll-bulk-location") {
    if (t.value === "__new__") { bulkInput = "location"; renderBrollViews(); focusBulkInput(); }
    else if (t.value !== "__none__") bulkLocation(t.value);
  }
}

function focusBulkInput() {
  const box = document.getElementById("broll-bulk-input");
  if (box) box.focus();
}

function onBrollFocusOut(e: PanelEvent) {
  if (drawingPanel) return;
  const el = e.target as PanelInput;
  const field = recordField(el);
  if (!field) return;
  if (field === "location") { commitLocation(el); return; }
  const wrote = submitField(el);
  if (isHeld(wrote)) return;
  if (field === "audioRef") editingRefFor = null;
  if (wrote !== null || field === "audioRef") renderBrollViews();
}

function submitEscapeField(input: PanelInput): void {
  if (!isHeld(submitField(input))) return;
  const field = recordField(input);
  if (!field) return;
  const draft = { box: FIELD_BOX[field], record: input.getAttribute("data-id") ?? "", text: input.value };
  for (const root of document.querySelectorAll<HTMLElement>("#broll-panel, #broll-page")) {
    for (const box of draftBoxes(root, draft, true)) { box.value = draft.text; box.setAttribute("data-unsaved", "true"); }
  }
}

function onBrollKeydown(e: PanelEvent, root: HTMLElement) {
  const t = e.target as PanelInput;
  const onPage = root.id === "broll-page";
  if (e.key === "Escape") {
    const shared = sharedRegistryLife() !== null;
    if (shared) drawingPanel++;
    try {
      if (shared && recordField(t)) submitEscapeField(t);
      let refocus = null;
      if (groupMenuOpen) { groupMenuOpen = false; refocus = ".broll-group-btn"; }
      else if (menuFor) { refocus = '[data-action="broll-menu"][data-id="' + cssAttr(menuFor) + '"]'; menuFor = null; }
      else if (t.classList.contains("broll-loc-input")) editingLocFor = null;
      else if (t.classList.contains("broll-ref-input")) editingRefFor = null;
      else if (t.classList.contains("broll-rename-input")) clearRename(t.getAttribute("data-id"));
      else if (t.classList.contains("broll-person-input")) { t.value = t.defaultValue; typed().drop("broll-person-input", t.getAttribute("data-id") ?? ""); addingPersonFor = null; }
      else if (t.id === "broll-bulk-input") closeBulkInput();
      else if (!onPage && Object.keys(selection).length) clearSelection();
      else if (!onPage && openId) {
        if (shared && t.classList.contains("broll-prop-input")) { t.value = t.defaultValue; typed().drop("broll-prop-input", t.getAttribute("data-id") ?? ""); }
        refocus = '.broll-row-main[data-id="' + cssAttr(openId) + '"]';
        openId = null;
      } else if (shared && onPage && recordField(t)) {
        e.preventDefault(); e.stopPropagation(); closeBrollPage(); return;
      } else return;
      e.preventDefault();
      e.stopPropagation();
      renderBrollViews();
      const back = refocus && root.querySelector<HTMLInputElement>(refocus);
      if (back) back.focus();
      return;
    } finally { if (shared) drawingPanel--; }
  }
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && t.classList && t.classList.contains("broll-menu-item")) {
    const items: HTMLElement[] = Array.prototype.slice.call((t.parentNode as ParentNode).querySelectorAll(".broll-menu-item"));
    const at = items.indexOf(t) + (e.key === "ArrowDown" ? 1 : -1);
    e.preventDefault();
    (items[(at + items.length) % items.length] as HTMLElement).focus();
    return;
  }
  if (e.key !== "Enter") return;
  if (t.id === "broll-add-input") { e.preventDefault(); addBrollFromPanel(); }
  else if (t.classList.contains("broll-prop-input")) { e.preventDefault(); commitPropInput(t); }
  else if (t.classList.contains("broll-loc-input")) { e.preventDefault(); commitLocation(t); }
  else if (t.classList.contains("broll-rename-input")) {
    e.preventDefault();
    renameShot(t.getAttribute("data-id"), t);
  } else if (t.classList.contains("broll-person-input")) {
    e.preventDefault();
    const scope = t.closest(".broll-owner-row, .broll-card, .broll-row") || root;
    const add = scope.querySelector<HTMLInputElement>('[data-action="broll-person-save"][data-id="' + cssAttr(t.getAttribute("data-id")) + '"]') ||
      root.querySelector<HTMLInputElement>('[data-action="broll-person-save"][data-id="' + cssAttr(t.getAttribute("data-id")) + '"]');
    if (add) add.click();
  } else if (t.id === "broll-bulk-input") {
    e.preventDefault();
    const save = root.querySelector<HTMLInputElement>('[data-action="broll-bulk-input-save"]');
    if (save) save.click();
  }
}

function syncSiblingBoxes(box: PanelInput): void {
  const key = draftKeyOf(box);
  const root = box.closest<HTMLElement>("#broll-panel, #broll-page");
  if (!key || !root) return;
  for (const other of root.querySelectorAll<PanelInput>('input[type="text"], textarea:not([readonly])')) {
    if (other === box || draftKeyOf(other) !== key) continue;
    other.value = box.value;
    other.toggleAttribute("data-unsaved", other.value !== other.defaultValue);
  }
}

function onBrollInput(e: PanelEvent & Partial<Pick<InputEvent, "inputType">>) {
  const box = e.target as HTMLTextAreaElement;
  syncSiblingBoxes(box);
  if (sharedRegistryLife() && sameSharedLife()) reviseBox(box);
  if (box.tagName === "TEXTAREA" && box.classList.contains("ev-field")) fitTextarea(box);
  if (box.classList && box.classList.contains("broll-prop-input") &&
      (e.inputType === "insertReplacementText" || e.inputType === undefined)) {
    commitPropInput(box);
  }
}

function panelBoxes(): PanelInput[] {
  const found: PanelInput[] = [];
  for (const id of BROLL_PANELS) {
    for (const box of document.getElementById(id)?.querySelectorAll<PanelInput>('input[type="text"], textarea:not([readonly])') ?? []) {
      if (draftKeyOf(box) !== null) found.push(box);
    }
  }
  return found;
}

const BROLL_PANELS = ["broll-panel", "broll-page"];

function hiddenBoxesFollow(box: string, record: string, text: string | null): void {
  for (const id of BROLL_PANELS) {
    const root = document.getElementById(id);
    if (root) followHidden(draftBoxes(root, { box, record, text: text ?? "" }, true), text);
  }
}

// why: a list on screen names its undrawn words in a strip at its top, so those are not out of sight
function wordsWait(kind: string, record: string): boolean {
  return RECORD_INPUTS.some(input => input.cls === kind) || sharedRegistryLife() !== null &&
    (typed().refused(kind, record) || BROLL_PANELS.some(id => onScreen(document.getElementById(id))));
}

function openPanelBoxes(): PanelInput[] {
  return panelBoxes().filter(box => {
    const [kind, record] = (draftKeyOf(box) as string).split("\0") as [string, string];
    return touched(box) && (onScreen(box) || wordsWait(kind, record));
  });
}

function draftSave(kind: string, record: string): TypedSave {
  const field = RECORD_INPUTS.find(input => input.cls === kind)?.field;
  if (field) return fieldSave(record, field);
  if (kind === "broll-rename-input") return renameSave(record);
  if (kind === "broll-person-input") return personSave(record);
  if (kind === "broll-prop-input") return propSave(record);
  return kind === "broll-bulk-input" ? bulkSave(record) : addSave;
}

function saveOpenName(box: PanelInput, kind: string, record: string): void {
  const held = holdBox(box), groupKey = groupKeyOf(box), root = box.closest("#broll-panel, #broll-page"), shown = openId;
  const renamed = kind === "broll-rename-input", name = cappedText(held.text, BROLL_NAME_MAX);
  const drawn = (): PanelInput[] => panelBoxes().filter(open => draftKeyOf(open) === kind + "\0" + record);
  const putBack = (text: string): void => {
    for (const open of drawn()) {
      if (renamed) open.defaultValue = open.value;
      else open.value = open.defaultValue;
      open.removeAttribute("data-unsaved");
    }
    renderBrollViews();
    const again = drawn();
    returnBox(again.find(open => root?.contains(open) && groupKeyOf(open) === groupKey) ?? again[0], { ...held, text }, true);
  };
  if (renamed && !name) { box.value = box.defaultValue; typed().drop(kind, record); return; }
  (ports as PanelPortUse).undo.breakCoalescing();
  if (typed().submit(kind, record, held.text, draftSave(kind, record)) !== "saved") return;
  openId = shown;
  if (renamed) {
    whenStored(() => sameName(entryById(record)?.name ?? "", name), stored => {
      const entry = entryById(record);
      if (!stored || !entry || !drafts) return;
      typed().drop(kind, record);
      renameTarget = entry;
      renameDrafts.set(record, entry);
      putBack(held.text);
    });
    return;
  }
  if (kind === "broll-person-input") addingPersonFor = record;
  else if (kind === "broll-bulk-input" && Object.keys(selection).length) bulkInput = record;
  putBack("");
}

function saveOpenBoxes(paused: boolean): void {
  const done = new Set<string>();
  const cursor = panelBoxes().find(box => box === document.activeElement), held = cursor && holdBox(cursor);
  const next = (): PanelInput | undefined => openPanelBoxes().find(box => {
    const field = recordField(box);
    return !done.has(draftKeyOf(box) as string) && (!paused || field === "notes" || field === "audioRef");
  });
  for (let box = next(); box; box = next()) {
    const key = draftKeyOf(box) as string, at = key.indexOf("\0");
    done.add(key);
    if (recordField(box)) submitField(box, paused);
    else saveOpenName(box, key.slice(0, at), key.slice(at + 1));
  }
  for (const draft of typed().held()) {
    if (done.has(draft.box + "\0" + draft.record) || !wordsWait(draft.box, draft.record) || paused && draft.box !== "broll-notes-input" && draft.box !== "broll-ref-input") continue;
    typed().submit(draft.box, draft.record, draft.text, draftSave(draft.box, draft.record), paused);
  }
  if (!cursor || !held || cursor.isConnected || document.activeElement !== document.body) return;
  const again = panelBoxes().filter(box => draftKeyOf(box) === draftKeyOf(cursor));
  const box = again.find(open => groupKeyOf(open) === groupKeyOf(cursor)) ?? again[0];
  if (box) returnCursor(box, held);
}

const boxes: OpenBoxGroup = Object.freeze({
  open: () => {
    // why: until the panel is drawn for the script now open, its boxes still hold what was typed for the one before
    if (!drafts || !drawnThisLife()) return false;
    const drawn = panelBoxes();
    return openPanelBoxes().length > 0 || drafts.held().some(draft => wordsWait(draft.box, draft.record) &&
      !drawn.some(box => draftKeyOf(box) === draft.box + "\0" + draft.record));
  },
  commit: () => { if (drafts) saveOpenBoxes(false); },
  pause: () => { if (drafts) saveOpenBoxes(true); }
});

export function openBrollPanel() {
  if (!(ports as PanelPortUse).document.current()) return;
  const savedGroup = (ports as PanelPortUse).preferences.panelGrouping("broll");
  if (savedGroup && savedGroup !== (ports as PanelPortUse).view.current().group) (ports as PanelPortUse).view.setGroup(savedGroup);
  (ports as PanelPortUse).panels.open("broll-panel");
  renderBroll();
}

function brollPanelClosed() {
  groupMenuOpen = false;
  menuFor = null;
}

let brollMount: ReturnType<typeof mountBroll> | null = null;
let brollPanelRegistration: (() => void) | null = null;

export function mountBrollPanel(exportPort: BrollPanelEventsPorts) {
  stopBrollFeature();
  brollPanelRegistration = (ports as PanelPortUse).panels.registerPanel("broll-panel", brollPanelClosed);
  const panel = document.getElementById("broll-panel");
  const page = brollPageEl();
  brollMount = mountBroll({
    window: window,
    ports: {
      click: function (event, root) { onBrollClick(event, root, exportPort.exportAs); },
      change: onBrollChange,
      focusout: onBrollFocusOut,
      keydown: onBrollKeydown,
      input: onBrollInput,
      add: addBrollFromPanel,
      closePanel: function () { (ports as PanelPortUse).panels.close("broll-panel"); },
      openPanel: function () { (ports as PanelPortUse).actions.invoke("panel-broll", "button"); },
      closePage: closeBrollPage,
      pageOpen: function () { return (ports as PanelPortUse).flags.brollPageOpen(); },
      screen: (ports as PanelPortUse).screen,
      setPageGroup: function (value) {
        (ports as PanelPortUse).view.setPageGroup(value);
        renderBrollPage();
      },
      menusOpen: function () { return groupMenuOpen || !!menuFor; },
      closeMenus: function () { groupMenuOpen = false; menuFor = null; },
      hasSelection: function () { return !!Object.keys(selection).length; },
      clearSelection: clearSelection,
      render: renderBrollViews,
      refresh: runBrollRefresh,
      reset: function () {
        openId = null; renameTarget = null; addingPersonFor = null;
        editingLocFor = null; editingRefFor = null;
        groupMenuOpen = false; menuFor = null;
        clearSelection();
        pageReturnFocus = null; pagePanelWasOpen = false;
        if (panel && document.getElementById("broll-panel") === panel) panel.hidden = true;
        if (page && brollPageEl() === page) {
          page.hidden = true;
          (ports as PanelPortUse).flags.setBrollPageOpen(false);
          document.body.classList.remove("broll-page-open");
        }
        (ports as PanelPortUse).panels.sync();
      }
    } as BrollPorts & { readonly refresh: () => void }
  });
  return brollMount;
}

export function stopBrollFeature() {
  const owner = brollMount;
  const registration = brollPanelRegistration;
  brollMount = null;
  brollPanelRegistration = null;
  if (registration) registration();
  if (owner) owner.dispose();
}

let pageReturnFocus: Element | null = null;
let pagePanelWasOpen = false;

function brollPageEl() {
  return document.getElementById("broll-page");
}

export function openBrollPage() {
  const page = brollPageEl();
  if (!page || !(ports as PanelPortUse).document.current()) return;
  pageReturnFocus = document.activeElement;
  const panel = document.getElementById("broll-panel");
  pagePanelWasOpen = !!panel && !panel.hidden;
  groupMenuOpen = false;
  menuFor = null;
  (ports as PanelPortUse).panels.closeAll();
  page.hidden = false;
  (ports as PanelPortUse).flags.setBrollPageOpen(true);
  document.body.classList.add("broll-page-open");
  renderBrollPage();
  const back = document.getElementById("broll-page-close");
  if (back) back.focus();
}

export function closeBrollPage(andThen?: () => void) {
  const page = brollPageEl();
  if (!page || page.hidden) return;
  page.hidden = true;
  (ports as PanelPortUse).flags.setBrollPageOpen(false);
  document.body.classList.remove("broll-page-open");
  if (pagePanelWasOpen) openBrollPanel();
  if (andThen) { andThen(); return; }
  const back = pageReturnFocus;
  pageReturnFocus = null;
  if (back && document.body.contains(back) && (back as HTMLElement).offsetParent !== null) (back as HTMLElement).focus({ preventScroll: true });
  else {
    const btn = document.getElementById(pagePanelWasOpen ? "broll-open-page" : "btn-broll");
    if (btn) btn.focus();
  }
}

function pageGroupHeadHtml(g: PanelGroup) {
  const done = g.items.filter(function (e) { return e.status === "shot"; }).length;
  let title;
  if (g.kind === "location") {
    title = (g.none ? '' : '<span class="broll-loc-pin" style="--loc:' + catColor("location") + '">' + brollIcon("pin", 15) + '</span>') +
      '<span class="broll-page-group-name">' + escapeHtml(g.label) + '</span>';
  } else if (g.kind === "scene") {
    title = '<span class="broll-page-group-scene">' + escapeHtml(g.label) + '</span>';
  } else if (g.kind === "person") {
    const who = g.none ? null : personById((g.items[0] as BrollEntry).owner);
    title = (who ? avatarHtml(who) : '') + '<span class="broll-page-group-name">' + escapeHtml(g.label) + '</span>';
  } else {
    title = '<span class="broll-page-group-name">' + escapeHtml(g.label) + '</span>';
  }
  return '<tr class="broll-page-group"><th colspan="7" scope="rowgroup"><span class="broll-page-group-in">' + title +
    '<span class="broll-page-group-count' + (done === g.items.length ? ' is-done' : '') + '">' +
    done + '/' + g.items.length + ' filmed</span></span></th></tr>';
}

function pageRowHtml(e: PanelShot) {
  const id = escapeHtml(e.id);
  const props = e.props.map(function (p) { return p.name; }).join(", ");
  return '<tr class="broll-page-row' + (e.status === "shot" ? ' is-shot' : '') + (e.reshoot ? ' is-flagged' : '') +
      '" data-id="' + id + '">' +
    '<td class="broll-page-c-check">' + checkHtml(e) + '</td>' +
    '<td class="broll-page-c-shot" data-label="Shot"><span class="broll-row-name" title="' + escapeHtml(e.name || "Untitled shot") + '">' +
      (e.shotNumber ? numberHtml(e.shotNumber) + " " : "") + escapeHtml(e.name || "Untitled shot") + '</span>' + rowStateIconsHtml(Object.assign({}, e, { notes: "", reshoot: false })) + '</td>' +
    '<td class="broll-page-c-scene" data-label="Beat">' + (e.rowId
      ? '<button type="button" class="broll-page-scene" data-action="broll-page-jump" data-id="' + id + '" title="Go to beat ' +
          beatLabel(e) + '">' + beatLabel(e) + '</button>'
      : '<span class="broll-muted" title="' + (e.orphaned ? 'No longer in the script' : 'Added here') + '">—</span>') + '</td>' +
    '<td class="broll-page-c-props" data-label="Props" style="--prop:' + catColor("prop") + '">' +
      (props ? '<span class="broll-page-ellipsis" title="' + escapeHtml(propListTitle(e)) + '">' + propListHtml(e) + '</span>' : '<span class="broll-muted">—</span>') + '</td>' +
    '<td class="broll-page-c-cuts" data-label="Cuts against">' +
      (e.audioRef ? '<span class="broll-page-ellipsis broll-page-cuts" title="' + escapeHtml(e.audioRef) + '">' + escapeHtml(e.audioRef) + '</span>' : '<span class="broll-muted">—</span>') + '</td>' +
    '<td class="broll-page-c-owner" data-label="Assigned">' +
      '<select class="broll-owner-select broll-page-owner" data-id="' + id + '" aria-label="' + escapeHtml("Assigned to, " + (e.name || "Untitled shot")) + '">' +
        '<option value=""' + (e.owner ? '' : ' selected') + '>Unassigned</option>' +
        (((ports as PanelPortUse).document.current()?.people as readonly (Person & Record<string, unknown>)[] | undefined) || []).map(function (p) {
          return '<option value="' + escapeHtml(p.id) + '"' + (p.id === e.owner ? ' selected' : '') + '>' + escapeHtml(p.name) + '</option>';
        }).join("") +
      '</select></td>' +
    '<td class="broll-page-c-note" data-label="Note">' +
      (e.reshoot ? '<span class="broll-flag-ico" title="Flagged" aria-label="Flagged">' + brollIcon("flag", 14) + '</span>' : '') +
      '<textarea class="broll-notes-input broll-page-note" data-id="' + id + '" rows="1" maxlength="2000" ' +
        'placeholder="Add a note" aria-label="' + escapeHtml("Note, " + (e.name || "Untitled shot")) + '">\n' + escapeHtml(e.notes) + '</textarea></td>' +
  '</tr>';
}

function renderBrollPage() {
  const page = brollPageEl();
  if (!page || page.hidden || !(ports as PanelPortUse).document.current()) return;
  keepingFocus(page, function () {
    const entries = (ports as PanelPortUse).records.brollEntries();
    const shown = entries.filter(function (e) { return matchesFilter(e, (ports as PanelPortUse).view.current().filter); });
    (document.getElementById("broll-page-summary") as HTMLElement).textContent = pageSummaryText(entries);
    const sel = document.getElementById("broll-page-group") as HTMLSelectElement | null;
    if (sel) sel.value = (ports as PanelPortUse).view.current().pageGroup;
    (document.getElementById("broll-page-filters") as HTMLElement).innerHTML = filterChipsHtml(entries);
    (document.getElementById("broll-page-table") as HTMLElement).innerHTML = (shown.length
      ? '<table class="broll-page-table">' +
          '<colgroup><col class="broll-page-w-check"><col class="broll-page-w-shot"><col class="broll-page-w-scene">' +
          '<col class="broll-page-w-props"><col class="broll-page-w-cuts"><col class="broll-page-w-owner"><col class="broll-page-w-note"></colgroup>' +
          '<thead><tr><th scope="col"><span class="broll-sr">Filmed or to film</span></th><th scope="col">Shot</th><th scope="col">Beat</th>' +
            '<th scope="col">Props</th><th scope="col">Cuts against</th><th scope="col">Assigned</th><th scope="col">Note</th></tr></thead>' +
          brollGroups(shown, (ports as PanelPortUse).view.current().pageGroup).map(function (g) {
            return '<tbody>' + pageGroupHeadHtml(g) + g.items.map(pageRowHtml).join("") + '</tbody>';
          }).join("") +
        '</table>'
      : emptyListHtml(entries));
  });
}

function onBrollPageAction(action: string | null, btn: HTMLElement, exportAs: BrollPanelEventsPorts["exportAs"]) {
  if (action === "broll-open-page") openBrollPage();
  else if (action === "broll-page-close") closeBrollPage();
  else if (action === "broll-page-jump") {
    const id = btn.getAttribute("data-id");
    closeBrollPage(function () { jumpToBrollShot(id); });
  } else if (action === "broll-page-csv") exportAs("b-roll csv");
  else if (action === "broll-page-print") {
    if (!(ports as PanelPortUse).records.brollEntries().length) { (ports as PanelPortUse).notices.show("There is no b-roll to print yet.", "warn"); return; }
    exportAs("b-roll pdf");
  }
}

function resetPanelDocumentState(): void {
  openId = null;
  renameTarget = null;
  addingPersonFor = null;
  editingLocFor = null;
  editingRefFor = null;
  brollPanelClosed();
  clearSelection();
  typed().clear();
  renameDrafts.clear();
  typedLife = null;
  const add = document.querySelector<HTMLInputElement>("#broll-add-input");
  if (add) {
    add.value = add.defaultValue;
    add.removeAttribute("data-unsaved");
  }
  const active = document.activeElement?.closest<HTMLElement>("#broll-panel :focus, #broll-page :focus");
  drawingPanel++;
  try { active?.blur(); } finally { drawingPanel--; }
  renderBrollViews();
}

export function startBrollPanel(nextPorts: BrollPanelPorts): BrollPanelState {
  ports = nextPorts;
  drafts = createTypedDrafts(BROLL_BOXES, goneDraft, hiddenBoxesFollow);
  typedLife = null;
  (ports as PanelPortUse).view.load();
  const savedGroup = (ports as PanelPortUse).preferences.panelGrouping("broll");
  if (savedGroup) (ports as PanelPortUse).view.setGroup(savedGroup);
  const stopReplaced = nextPorts.document.onReplaced(resetPanelDocumentState);
  const stopPreferenceChanges = nextPorts.changes.onChange(function (change) {
    if (change.name !== "panelGrouping") return;
    const group = nextPorts.preferences.panelGrouping("broll");
    if (!group || group === nextPorts.view.current().group) return;
    nextPorts.view.setGroup(group);
    renderBrollViews();
  });
  let withdrawHook: (() => void) | null = null;
  exposeTestHook("__brollTest", function () { return {
    view: function () { return (ports as PanelPortUse).view.current(); },
    selected: function () { return Object.keys(selection); },
    drafts: function () { return drafts ? drafts.held() : []; },
    unsaved: function () { return drafts ? drafts.orphans() : []; }
  }; }, function (withdraw) { withdrawHook = withdraw; });
  let active = true;
  return { boxes, openShot: function (id) {
    if (!active) return;
    const entry = (ports as PanelPortUse).records.brollEntries().find(shot => shot.id === id);
    if (!entry) return;
    if (!matchesFilter(entry, (ports as PanelPortUse).view.current().filter)) (ports as PanelPortUse).view.setFilter("all");
    openId = id;
    openBrollPanel();
    document.querySelector<HTMLElement>('.broll-row-main[data-id="' + cssAttr(id) + '"]')?.scrollIntoView({ block: "nearest" });
  }, openBrollPanel: function () { if (active) openBrollPanel(); }, dispose: function () {
    if (!active) return;
    active = false;
    stopReplaced();
    stopPreferenceChanges();
    stopBrollFeature();
    ports = null;
    drafts = null;
    if (withdrawHook) withdrawHook();
  } };
}
