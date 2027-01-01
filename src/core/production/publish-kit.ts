import { isOwnPublishRef, publishKey, readPublishKey } from "../document/publish.ts";
import type { PublishFields, PublishPatch, PublishRowField, PublishRowKind } from "../document/publish.ts";
import type { PublishSources } from "./publish-sources.ts";
import { formatDuration } from "./timing.ts";

export const DESCRIPTION_MAX = 5000;
const CHAPTER_MIN = 10;
const CHAPTERS_MIN = 3;

export interface ChapterProblem {
  readonly kind: "order" | "short" | "name" | "time" | "start";
  readonly text: string;
}

export interface KitChapter {
  readonly ref: string;
  readonly letter: string;
  readonly scene: string;
  readonly own: boolean;
  readonly on: boolean;
  readonly name: string;
  readonly at: number | null;
  readonly time: number | null;
  readonly estimated: boolean;
  readonly fixed: boolean;
  readonly joins: string | null;
  readonly problem: ChapterProblem | null;
}

interface KitRow {
  readonly ref: string;
  readonly own: boolean;
  readonly on: boolean;
  readonly name: string;
  readonly from: string;
}

export interface KitLink extends KitRow {
  readonly url: string;
  readonly shared: boolean;
}

export interface KitCredit extends KitRow {
  readonly role: string;
  readonly hint: string;
}

export interface DescriptionLine {
  readonly to: string;
  readonly text: string;
  readonly time?: string;
  readonly estimated?: boolean;
  readonly url?: string;
}

export interface PublishKit {
  readonly opening: string;
  readonly ending: string;
  readonly length: number | null;
  readonly end: number;
  readonly chapters: readonly KitChapter[];
  readonly links: readonly KitLink[];
  readonly credits: readonly KitCredit[];
  readonly estimates: number;
  readonly tooFew: boolean;
  readonly lines: readonly (DescriptionLine | null)[];
  readonly openingLines: number;
  readonly text: string;
}

const SHARED_HOSTS = /(^|\.)(dropbox\.com|drive\.google\.com|docs\.google\.com|onedrive\.live\.com|1drv\.ms|sharepoint\.com|wetransfer\.com|we\.tl|icloud\.com|box\.com|frame\.io|f\.io)$/i;

function isSharedFile(url: string): boolean {
  return SHARED_HOSTS.test(/^(?:https?:\/\/)?([^/?#:]+)/i.exec(url.trim())?.[1] ?? "");
}

export function readPublishTime(text: string): number | null {
  const typed = text.trim().toLowerCase();
  if (!typed) return null;
  const clock = /^(\d+):([0-5]?\d)(?::([0-5]\d))?$/.exec(typed);
  if (clock) {
    const [, a, b, c] = clock;
    return c === undefined ? Number(a) * 60 + Number(b) : Number(a) * 3600 + Number(b) * 60 + Number(c);
  }
  const units = /^(?:(\d+)\s*m(?:in)?)?\s*(?:(\d+)\s*s?)?$/.exec(typed);
  return units && (units[1] || units[2]) ? Number(units[1] ?? 0) * 60 + Number(units[2] ?? 0) : NaN;
}

export interface MarkerTimes {
  readonly times: readonly number[];
  readonly hourOff: boolean;
}

// why: editing programs start a timeline at 01:00:00:00, and the marker at the very start is the first chapter
export function readMarkerTimes(text: string): MarkerTimes {
  const marks = text.split("\n").flatMap(function (line) {
    const found = /(?<!\d)(\d{1,3}):(\d{2})(?::(\d{2}))?(?:[:;.]\d{2,3})?(?!\d)/.exec(line);
    return found ? [found] : [];
  });
  let times = marks.map(([, a, b, c]) => c === undefined ? Number(a) * 60 + Number(b) : Number(a) * 3600 + Number(b) * 60 + Number(c));
  const hourOff = marks[0]?.[3] !== undefined && Number(marks[0][1]) === 1;
  if (hourOff) times = times.map(time => time - 3600);
  return { times: times[0] === 0 ? times.slice(1) : times, hourOff };
}

export function markerPatch(kit: PublishKit, marks: MarkerTimes): PublishPatch {
  const waiting = kit.chapters.filter(chapter => chapter.on && !chapter.own && !chapter.fixed);
  return Object.fromEntries(waiting.slice(0, marks.times.length).map((chapter, i) => [publishKey("chapter", chapter.ref, "at"), marks.times[i] as number]));
}

function ownRefs(fields: PublishFields, kind: PublishRowKind): string[] {
  return [...new Set(Object.keys(fields).flatMap(function (key) {
    const row = readPublishKey(key);
    return row?.kind === kind && isOwnPublishRef(row.ref) ? [row.ref] : [];
  }))];
}

export function rowPatch(fields: PublishFields, kind: PublishRowKind, ref: string): PublishPatch {
  return Object.fromEntries(Object.keys(fields).flatMap(function (key) {
    const row = readPublishKey(key);
    return row?.kind === kind && row.ref === ref ? [[key, null]] : [];
  }));
}

function reading(fields: PublishFields, kind: PublishRowKind, ref: string) {
  const held = (field: PublishRowField) => fields[publishKey(kind, ref, field)];
  return {
    text: (field: "name" | "role" | "url") => { const value = held(field); return typeof value === "string" ? value : ""; },
    on: (usual: boolean) => { const value = held("on"); return typeof value === "boolean" ? value : usual; },
    at: () => { const value = held("at"); return typeof value === "number" ? value : null; }
  };
}

interface Draft {
  readonly ref: string;
  readonly letter: string;
  readonly scene: string;
  readonly own: boolean;
  readonly on: boolean;
  readonly name: string;
  readonly at: number | null;
  readonly start: number;
  time: number | null;
  estimated: boolean;
  fixed: boolean;
}

// why: a real time moves the guesses around it, so each one keeps its place between the nearest real times
function estimator(scenes: readonly Draft[], total: number, length: number | null): (start: number) => number {
  const known: [number, number][] = [[0, 0]];
  const last = () => known[known.length - 1] as [number, number];
  scenes.slice(1).forEach(function ({ at, start }) { if (at !== null && at > last()[1] && start > last()[0]) known.push([start, at]); });
  if (length !== null && length > last()[1] && total > last()[0]) known.push([total, length]);
  return function (start) {
    const next = known.findIndex(([from]) => start <= from);
    if (next > 0) {
      const [a, x] = known[next - 1] as [number, number], [b, y] = known[next] as [number, number];
      return x + (start - a) / (b - a) * (y - x);
    }
    const [a, x] = next === 0 ? [0, 0] : last();
    return x + start - a;
  };
}

function problemOf(list: readonly Draft[], i: number, end: number, endKnown: boolean, guessed: boolean): ChapterProblem | null {
  const chapter = list[i] as Draft, next = list[i + 1], time = chapter.time as number, before = list[i - 1]?.time, after = next?.time;
  if (i === 0 && time !== 0) return { kind: "start", text: "The first chapter has to start at 0:00." };
  if (guessed || !chapter.estimated) {
    if (before != null && time <= before) return { kind: "order", text: "This is before the chapter above it (" + formatDuration(before) + ")." };
    if (after == null && endKnown && time >= end) return { kind: "order", text: "This is past the end of the video (" + formatDuration(end) + ")." };
    const span = (after ?? end) - time;
    if (span >= 0 && span < CHAPTER_MIN && (next ? guessed || !next.estimated : endKnown)) {
      return { kind: "short", text: (span === 1 ? "1 second" : span + " seconds") + " long. YouTube needs at least " + CHAPTER_MIN + "." };
    }
  }
  return chapter.name ? null : { kind: "name", text: "This chapter needs a name." };
}

function chaptersOf(sources: PublishSources, fields: PublishFields, length: number | null) {
  const written = sources.total > 0;
  const scenes = sources.scenes.map(function ({ ref, letter, name, start, length: lasts }): Draft {
    const stored = reading(fields, "chapter", ref), at = stored.at();
    return { ref, letter, scene: name, own: false, on: stored.on(!written || at !== null || lasts >= CHAPTER_MIN), name: stored.text("name") || name,
      at, start, time: null, estimated: false, fixed: false };
  });
  const shown = scenes.filter(chapter => chapter.on), timeAt = estimator(shown, sources.total, length);
  shown.forEach(function (chapter, i) {
    chapter.fixed = i === 0;
    chapter.estimated = i > 0 && chapter.at === null;
    chapter.time = i === 0 ? 0 : chapter.at ?? Math.round(timeAt(chapter.start));
  });
  const all = [...scenes], untimed: Draft[] = [];
  ownRefs(fields, "chapter").forEach(function (ref) {
    const stored = reading(fields, "chapter", ref), at = stored.at();
    const added: Draft = { ref, letter: "", scene: "", own: true, on: true, name: stored.text("name"), at, start: 0, time: at, estimated: false, fixed: false };
    if (at === null) { untimed.push(added); return; }
    const next = all.findIndex(chapter => chapter.time !== null && chapter.time > at);
    all.splice(next < 0 ? all.length : next, 0, added);
  });
  const end = length ?? Math.round(timeAt(sources.total));
  const list = all.filter(chapter => chapter.time !== null), problems = new Map<string, ChapterProblem>();
  list.forEach(function (chapter, i) {
    const problem = problemOf(list, i, end, length !== null, written);
    if (problem) problems.set(chapter.ref, problem);
  });
  untimed.forEach(function ({ ref, name }) { if (name) problems.set(ref, { kind: "time", text: "Type when this chapter starts." }); });
  let above: string | null = null;
  const chapters = [...all, ...untimed].map(function ({ ref, letter, scene, own, on, name, at, time, estimated, fixed }): KitChapter {
    const joins = on ? null : above;
    if (on) above = name;
    return { ref, letter, scene, own, on, name, at, time, estimated, fixed, joins, problem: problems.get(ref) ?? null };
  });
  return { chapters, end };
}

function linksOf(sources: PublishSources, fields: PublishFields): KitLink[] {
  const found = sources.links.map(function ({ ref, name, url, from }): KitLink {
    const stored = reading(fields, "link", ref);
    return { ref, own: false, on: stored.on(false), name: stored.text("name") || name, url, from, shared: isSharedFile(url) };
  });
  return found.concat(ownRefs(fields, "link").map(function (ref): KitLink {
    const stored = reading(fields, "link", ref), url = stored.text("url").trim();
    return { ref, own: true, on: stored.on(true), name: stored.text("name"), url, from: "Added here", shared: isSharedFile(url) };
  }));
}

function creditsOf(sources: PublishSources, fields: PublishFields): KitCredit[] {
  const found = sources.credits.map(function ({ ref, role, name, from, hint }): KitCredit {
    const stored = reading(fields, "credit", ref), typed = stored.text("name");
    return { ref, own: false, on: stored.on(false), role: stored.text("role") || role, name: typed || name, from, hint: typed ? "" : hint };
  });
  return found.concat(ownRefs(fields, "credit").map(function (ref): KitCredit {
    const stored = reading(fields, "credit", ref);
    return { ref, own: true, on: stored.on(true), role: stored.text("role"), name: stored.text("name"), from: "Added here", hint: "" };
  }));
}

export function publishKit(sources: PublishSources, fields: PublishFields): PublishKit {
  const opening = typeof fields["opening"] === "string" ? fields["opening"].trim() : "";
  const ending = typeof fields["ending"] === "string" ? fields["ending"].trim() : "";
  const length = typeof fields["length"] === "number" ? fields["length"] : null;
  const { chapters, end } = chaptersOf(sources, fields, length);
  const links = linksOf(sources, fields), credits = creditsOf(sources, fields);
  const timed = chapters.filter(chapter => chapter.time !== null);
  const lines: (DescriptionLine | null)[] = [];
  function block(part: readonly DescriptionLine[]): void {
    if (!part.length) return;
    if (lines.length) lines.push(null);
    lines.push(...part);
  }
  const typed = (text: string, to: string) => text ? text.split("\n").map(line => ({ to, text: line })) : [];
  block(typed(opening, "opening"));
  const openingLines = lines.length;
  block(timed.map(({ ref, name, time, estimated }) => ({ to: "chapter-" + ref, text: name, time: formatDuration(time as number), estimated })));
  const picked = links.filter(link => link.on && link.url);
  if (picked.length) block([{ to: "links", text: "Links" }, ...picked.map(({ ref, name, url }) => ({ to: "link-" + ref, text: name ? name + ": " : "", url }))]);
  const thanked = credits.filter(credit => credit.on && credit.name);
  if (thanked.length) block([{ to: "credits", text: "Credits" }, ...thanked.map(({ ref, role, name }) => ({ to: "credit-" + ref, text: (role ? role + ": " : "") + name }))]);
  block(typed(ending, "ending"));
  return {
    opening, ending, length, end, chapters, links, credits, lines, openingLines,
    estimates: timed.filter(chapter => chapter.estimated).length,
    tooFew: timed.length > 0 && timed.length < CHAPTERS_MIN,
    text: lines.map(line => line ? ((line.time ? line.time + " " : "") + line.text + (line.url ?? "")).trimEnd() : "").join("\n")
  };
}
