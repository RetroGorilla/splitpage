import type { TagCategoryId, TagStatusId } from "../../core/document/tags.ts";

export type OverviewRowId = "prop" | "location" | "cast" | "gear" | "broll";
export type OverviewSegmentId = TagStatusId | "tofilm" | "filmed";

export interface OverviewItemInput {
  readonly key: string;
  readonly name: string;
  readonly cat: { readonly id: TagCategoryId };
  readonly status: TagStatusId;
  readonly owner: string;
  readonly mentions: readonly { readonly rowId: string }[];
  readonly orphaned?: boolean | undefined;
}

export interface OverviewShotInput {
  readonly id: string;
  readonly name: string | undefined;
  readonly desc: string;
  readonly status: string;
}

export interface OverviewScriptInput {
  readonly rows: readonly { readonly id: string; readonly status?: string | undefined }[];
  readonly people: readonly { readonly id: string; readonly name: string }[];
  readonly scenes: readonly { readonly start: number; readonly end: number }[];
  readonly beatNumber: (rowId: string) => string;
}

export interface OverviewSegment {
  readonly id: OverviewSegmentId;
  readonly count: number;
}

export interface OverviewNextUp {
  readonly key: string;
  readonly name: string;
  readonly status: OverviewSegmentId;
}

export interface OverviewRow {
  readonly id: OverviewRowId;
  readonly label: string;
  readonly view: string;
  readonly viewLabel: string;
  readonly total: number;
  readonly segments: readonly OverviewSegment[];
  readonly next: readonly OverviewNextUp[];
  readonly more: number;
}

export interface OverviewAttention {
  readonly kind: "owner" | "location" | "gear";
  readonly title: string;
  readonly detail: string;
  readonly view: string;
  readonly viewLabel: string;
}

export interface OverviewCrewLine {
  readonly personId: string | null;
  readonly name: string;
  readonly items: number;
  readonly toPrep: number;
}

export interface ProductionOverview {
  readonly empty: boolean;
  readonly toPrep: number;
  readonly beats: number;
  readonly filmed: number;
  readonly items: number;
  readonly scenes: number;
  readonly rows: readonly OverviewRow[];
  readonly attention: readonly OverviewAttention[];
  readonly crew: readonly OverviewCrewLine[];
}

const NEXT_SHOWN = 3;
const NAMES_SHOWN = 4;
const TAG_ORDER: readonly TagStatusId[] = ["needed", "sourcing", "have", "returned"];

const TAG_ROWS: readonly { readonly id: Exclude<OverviewRowId, "broll">; readonly label: string; readonly view: string; readonly viewLabel: string }[] = [
  { id: "prop", label: "Props", view: "items", viewLabel: "Items" },
  { id: "location", label: "Locations", view: "shoot", viewLabel: "Shoot" },
  { id: "cast", label: "Cast", view: "items", viewLabel: "Items" },
  { id: "gear", label: "Gear", view: "packing", viewLabel: "Packing" }
];

function plural(n: number, one: string, many: string): string {
  return n + " " + (n === 1 ? one : many);
}

function open(item: OverviewItemInput): boolean {
  return item.status === "needed" || item.status === "sourcing";
}

function nameList(names: readonly string[]): string {
  return names.slice(0, NAMES_SHOWN).join(", ") + (names.length > NAMES_SHOWN ? "…" : "");
}

function nextUp<T>(list: readonly T[], pick: (item: T) => OverviewNextUp): { next: OverviewNextUp[]; more: number } {
  return { next: list.slice(0, NEXT_SHOWN).map(pick), more: Math.max(0, list.length - NEXT_SHOWN) };
}

function tagRow(spec: typeof TAG_ROWS[number], items: readonly OverviewItemInput[]): OverviewRow {
  const list = items.filter(item => item.cat.id === spec.id);
  const segments = TAG_ORDER.map(id => ({ id, count: list.filter(item => item.status === id).length }));
  const up = nextUp(list.filter(open), item => ({ key: item.key, name: item.name, status: item.status }));
  return { ...spec, total: list.length, segments, ...up };
}

function shotName(shot: OverviewShotInput): string {
  return (shot.name ?? "").trim() || shot.desc.trim() || "Untitled shot";
}

function brollRow(shots: readonly OverviewShotInput[]): OverviewRow {
  const toFilm = shots.filter(shot => shot.status !== "shot");
  const up = nextUp(toFilm, shot => ({ key: shot.id, name: shotName(shot), status: "tofilm" }));
  return {
    id: "broll", label: "B-roll", view: "broll", viewLabel: "B-roll", total: shots.length,
    segments: [{ id: "tofilm", count: toFilm.length }, { id: "filmed", count: shots.length - toFilm.length }],
    ...up
  };
}

function ownerAttention(items: readonly OverviewItemInput[], known: ReadonlySet<string>): OverviewAttention[] {
  const loose = items.filter(item => item.status !== "have" && item.status !== "returned" && !known.has(item.owner));
  if (!loose.length) return [];
  return [{
    kind: "owner", title: plural(loose.length, "item has", "items have") + " nobody on " + (loose.length === 1 ? "it" : "them"),
    detail: nameList(loose.map(item => item.name)), view: "people", viewLabel: "People"
  }];
}

function locationAttention(items: readonly OverviewItemInput[]): OverviewAttention[] {
  const unsorted = items.filter(item => item.cat.id === "location" && open(item));
  const first = unsorted[0];
  if (!first) return [];
  // why: the Shoot tab leaves out locations no longer in the script, so those are only reachable from Items
  const link = unsorted.some(item => item.orphaned) ? { view: "items", viewLabel: "Items" } : { view: "shoot", viewLabel: "Shoot" };
  if (unsorted.length > 1) {
    return [{ kind: "location", title: unsorted.length + " locations aren't sorted", detail: nameList(unsorted.map(item => item.name)), ...link }];
  }
  const beats = new Set(first.mentions.map(mention => mention.rowId)).size;
  return [{
    kind: "location", title: first.name + " isn't sorted", detail: beats ? plural(beats, "beat shoots", "beats shoot") + " there" : "Not in the script yet",
    ...link
  }];
}

function gearAttention(items: readonly OverviewItemInput[], script: OverviewScriptInput): OverviewAttention[] {
  const beat = script.rows.find(row => row.status !== "shot");
  if (!beat) return [];
  const missing = items.filter(item => item.cat.id === "gear" && open(item) && item.mentions.some(mention => mention.rowId === beat.id));
  const first = missing[0];
  if (!first) return [];
  const number = script.beatNumber(beat.id);
  return [{
    kind: "gear",
    title: missing.length === 1 ? first.name + " still needed for " + number : missing.length + " gear items still needed for " + number,
    detail: (missing.length > 1 ? nameList(missing.map(item => item.name)) + " · " : "") + "the next unfilmed beat",
    view: "packing", viewLabel: "Packing"
  }];
}

function crewLines(items: readonly OverviewItemInput[], script: OverviewScriptInput, known: ReadonlySet<string>): OverviewCrewLine[] {
  const lines: OverviewCrewLine[] = script.people.map(person => {
    const owned = items.filter(item => item.owner === person.id);
    return { personId: person.id, name: person.name, items: owned.length, toPrep: owned.filter(open).length };
  });
  const loose = items.filter(item => !known.has(item.owner));
  if (loose.length) lines.push({ personId: null, name: "Nobody", items: loose.length, toPrep: loose.filter(open).length });
  return lines;
}

export function productionOverview(
  items: readonly OverviewItemInput[], shots: readonly OverviewShotInput[], script: OverviewScriptInput
): ProductionOverview {
  const known = new Set(script.people.map(person => person.id));
  const mentioned = new Set(items.flatMap(item => item.mentions.map(mention => mention.rowId)));
  const scenes = script.scenes.filter(scene => script.rows.slice(scene.start, scene.end).some(row => mentioned.has(row.id))).length;
  return {
    empty: items.length === 0 && shots.length === 0,
    toPrep: items.filter(open).length,
    beats: script.rows.length,
    filmed: script.rows.filter(row => row.status === "shot").length,
    items: items.length,
    scenes,
    rows: [...TAG_ROWS.map(spec => tagRow(spec, items)), brollRow(shots)],
    attention: [...ownerAttention(items, known), ...locationAttention(items), ...gearAttention(items, script)],
    crew: crewLines(items, script, known)
  };
}

export function overviewHeading(model: ProductionOverview): string {
  if (model.empty) return "Nothing tracked yet";
  return model.toPrep ? plural(model.toPrep, "thing", "things") + " still to prep" : "Nothing left to prep";
}

export function overviewSummary(model: ProductionOverview): string {
  return model.filmed + " of " + plural(model.beats, "beat", "beats") + " filmed · " + plural(model.items, "item", "items") +
    (model.scenes ? " across " + plural(model.scenes, "scene", "scenes") : "");
}
