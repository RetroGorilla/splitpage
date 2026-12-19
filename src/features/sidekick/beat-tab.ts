import type { DocumentView } from "../../application/session/document-session.ts";
import type { WorkspaceId } from "../../application/workspace.ts";
import type { DocumentNumbering } from "../../core/document/numbering.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import type { BrollEntry } from "../../core/production/broll.ts";
import type { PresentedProductionEntry } from "../../core/production/index.ts";
import { tagStatus } from "../../core/production/looks.ts";
import { isPlaceCategory, placeRows } from "../../core/production/places.ts";

const POST_CATEGORIES: readonly string[] = ["vfx", "sound"];

export type SidekickSectionId = "onset" | "broll" | "post" | "comments";

export type SidekickLink =
  | { readonly kind: "workspace"; readonly workspace: WorkspaceId }
  | { readonly kind: "broll" }
  | { readonly kind: "comments" };

export interface SidekickTagItem {
  readonly kind: "tag";
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly color: string;
  readonly status: string;
  readonly done: boolean;
  readonly owner: string;
  readonly notes: string;
  readonly beats: readonly string[];
}

export interface SidekickShotItem {
  readonly kind: "shot";
  readonly id: string;
  readonly number: string;
  readonly name: string;
  readonly done: boolean;
  readonly reshoot: boolean;
  readonly status: string;
  readonly location: string;
  readonly owner: string;
  readonly notes: string;
  readonly cutsAgainst: string;
}

export interface SidekickCommentItem {
  readonly kind: "comment";
  readonly id: string;
  readonly quote: string;
  readonly author: string;
  readonly body: string;
  readonly replies: number;
}

export type SidekickItem = SidekickTagItem | SidekickShotItem | SidekickCommentItem;

export interface SidekickSection {
  readonly id: SidekickSectionId;
  readonly title: string;
  readonly stat: string;
  readonly warn: boolean;
  readonly link: SidekickLink;
  readonly linkLabel: string;
  readonly empty: string;
  readonly items: readonly SidekickItem[];
}

export interface BeatView {
  readonly rowId: string;
  readonly label: string;
  readonly index: number;
  readonly total: number;
  readonly snippet: string;
  readonly openComments: number;
  readonly sections: readonly SidekickSection[];
}

export interface BeatSources {
  readonly doc: DocumentView;
  readonly numbering: DocumentNumbering;
  readonly rowId: string | null;
  readonly entries: readonly PresentedProductionEntry[];
  readonly shots: readonly BrollEntry[];
  readonly plain: (html: string) => string;
}

function personName(doc: DocumentView, id: string): string {
  if (!id) return "";
  return doc.people.find(person => person.id === id)?.name ?? "";
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function openComment(comment: DocumentView["comments"][number]): boolean {
  return !comment.resolved && !comment.resolvedAt;
}

export function beatLabel(numbering: DocumentNumbering, rowId: string | null): string {
  return rowId ? numbering.beats[rowId]?.full ?? "" : "";
}

function tagItem(doc: DocumentView, numbering: DocumentNumbering, entry: PresentedProductionEntry): SidekickTagItem {
  const status = tagStatus(entry.status);
  const beats: string[] = [];
  for (const mention of entry.mentions) {
    const label = beatLabel(numbering, mention.rowId);
    if (label && !beats.includes(label)) beats.push(label);
  }
  return {
    kind: "tag",
    id: entry.key,
    name: entry.name,
    category: entry.cat.label,
    color: entry.cat.color,
    status: status?.label ?? "",
    done: entry.status === "have" || entry.status === "returned",
    owner: personName(doc, entry.owner),
    notes: entry.notes,
    beats
  };
}

function shotItem(doc: DocumentView, shot: BrollEntry): SidekickShotItem {
  return {
    kind: "shot",
    id: shot.id,
    number: shot.shotNumber,
    name: shot.desc || shot.name || "Untitled shot",
    done: shot.status === "shot",
    reshoot: shot.reshoot,
    status: shot.reshoot ? "Reshoot" : shot.status === "shot" ? "Filmed" : "To film",
    location: shot.location,
    owner: personName(doc, shot.owner),
    notes: shot.notes,
    cutsAgainst: shot.audioRef
  };
}

function commentItem(comment: DocumentView["comments"][number], plain: (html: string) => string): SidekickCommentItem {
  return {
    kind: "comment",
    id: comment.id,
    quote: text(comment.quotedText),
    author: text(comment.author) || "Anonymous",
    body: plain(text(comment.body)),
    replies: comment.replies?.length ?? 0
  };
}

function count(n: number, one: string, many: string): string {
  return n + " " + (n === 1 ? one : many);
}

export function beatView(sources: BeatSources): BeatView | null {
  const { doc, numbering, entries, shots, plain } = sources;
  if (!doc.rows.length) return null;
  const index = Math.max(0, sources.rowId ? doc.rows.findIndex(row => row.id === sources.rowId) : 0);
  const row = doc.rows[index];
  if (!row) return null;
  const mentioned = entries.filter(entry => entry.mentions.some(mention => mention.rowId === row.id));
  const onset = mentioned.filter(entry => !POST_CATEGORIES.includes(entry.cat.id)).map(entry => tagItem(doc, numbering, entry));
  const places = placeRows(mentioned.filter(entry => isPlaceCategory(entry.cat.id))).filter(entry => entry.mentions[0]?.rowId === row.id);
  const post = [...places, ...mentioned.filter(entry => POST_CATEGORIES.includes(entry.cat.id) && !isPlaceCategory(entry.cat.id))]
    .map(entry => tagItem(doc, numbering, entry));
  const beatShots = shots.filter(shot => shot.rowId === row.id).map(shot => shotItem(doc, shot));
  const allOpen = doc.comments.filter(openComment);
  const comments = allOpen.filter(comment => comment.rowId === row.id).map(comment => commentItem(comment, plain));
  const label = beatLabel(numbering, row.id);
  const toPrep = onset.filter(item => !item.done).length;
  const toDo = post.filter(item => !item.done).length;
  const toFilm = beatShots.filter(item => !item.done).length;
  const reshoot = beatShots.some(item => item.reshoot);
  const snippet = plain(text(row.audioText)) || plain(text(row.visualText));
  return {
    rowId: row.id,
    label,
    index,
    total: doc.rows.length,
    snippet,
    openComments: allOpen.length,
    sections: [
      {
        id: "onset", title: "On-set production", items: onset, warn: false,
        stat: onset.length ? (toPrep ? toPrep + " to prep" : "All set") : "",
        link: { kind: "workspace", workspace: "production" }, linkLabel: "Production",
        empty: "No props, locations, cast or gear tagged in " + label + "."
      },
      {
        id: "broll", title: "B-roll", items: beatShots, warn: reshoot,
        stat: beatShots.length ? (reshoot ? "Reshoot" : toFilm ? toFilm + " to film" : "Filmed") : "",
        link: { kind: "broll" }, linkLabel: "All " + shots.length,
        empty: "No B-roll linked to " + label + "."
      },
      {
        id: "post", title: "Post & assets", items: post, warn: false,
        stat: post.length ? (toDo ? toDo + " to do" : "Ready") : "",
        link: { kind: "workspace", workspace: "post" }, linkLabel: "Post",
        empty: "No VFX or sound notes in " + label + "."
      },
      {
        id: "comments", title: "Comments", items: comments, warn: false,
        stat: comments.length ? comments.length + " open" : "",
        link: { kind: "comments" }, linkLabel: "All " + allOpen.length,
        empty: "No open comments on " + label + "."
      }
    ]
  };
}

function itemRowHtml(section: SidekickSectionId, item: SidekickItem, at: number): string {
  const attrs = ' type="button" class="sk-row" data-section="' + section + '" data-index="' + at + '" data-item="' + escapeHtml(item.id) + '"';
  if (item.kind === "tag") {
    return '<button' + attrs + ' style="--dot:' + escapeHtml(item.color) + '">' +
      '<span class="sk-dot" aria-hidden="true"></span>' +
      '<span class="sk-name">' + escapeHtml(item.name) + '</span>' +
      (item.owner ? '<span class="sk-meta">' + escapeHtml(item.owner) + '</span>' : '') +
      '<span class="sk-state' + (item.done ? " is-done" : "") + '">' + escapeHtml(item.status) + '</span></button>';
  }
  if (item.kind === "shot") {
    return '<button' + attrs + '>' +
      '<span class="sk-num">' + escapeHtml(item.number) + '</span>' +
      '<span class="sk-name">' + escapeHtml(item.name) + '</span>' +
      '<span class="sk-state' + (item.done ? " is-done" : "") + (item.reshoot ? " is-warn" : "") + '">' + escapeHtml(item.status) + '</span></button>';
  }
  return '<button' + attrs + '>' +
    '<span class="sk-name"><span class="sk-quote">' + escapeHtml(item.quote ? "“" + item.quote + "”" : "") + '</span> ' +
    '<span class="sk-body">' + escapeHtml(item.author + ": " + item.body) + '</span></span>' +
    (item.replies ? '<span class="sk-meta">' + count(item.replies, "reply", "replies") + '</span>' : '') + '</button>';
}

function linkAttrs(link: SidekickLink): string {
  if (link.kind === "workspace") return ' data-link="workspace" data-workspace="' + link.workspace + '"';
  return ' data-link="' + link.kind + '"';
}

export function beatTabHtml(view: BeatView): string {
  let html = '<div class="sk-beat-meta">' +
    '<span class="sk-beat-id">' + escapeHtml(view.label) + '</span>' +
    '<span class="sk-steps">' +
      '<button type="button" class="sk-step" data-step-beat="-1" aria-label="Previous beat" title="Previous beat"' + (view.index <= 0 ? " disabled" : "") + '>‹</button>' +
      '<button type="button" class="sk-step" data-step-beat="1" aria-label="Next beat" title="Next beat"' + (view.index >= view.total - 1 ? " disabled" : "") + '>›</button>' +
    '</span>' +
    '<span class="sk-beat-pos">' + (view.index + 1) + '/' + view.total + '</span>' +
  '</div>';
  if (view.snippet) html += '<p class="sk-snippet" title="' + escapeHtml(view.snippet) + '">' + escapeHtml(view.snippet) + '</p>';
  html += '<div class="sk-sections">';
  for (const section of view.sections) {
    html += '<section class="sk-section" data-section="' + section.id + '">' +
      '<div class="sk-sec-head"><h3 class="sk-sec-title">' + escapeHtml(section.title) + '</h3>' +
      (section.stat ? '<span class="sk-sec-stat' + (section.warn ? " is-warn" : "") + '">' + escapeHtml(section.stat) + '</span>' : '') +
      '<button type="button" class="sk-sec-link"' + linkAttrs(section.link) + '>' + escapeHtml(section.linkLabel) + ' →</button></div>';
    html += section.items.length
      ? section.items.map((item, at) => itemRowHtml(section.id, item, at)).join("")
      : '<p class="sk-empty">' + escapeHtml(section.empty) + '</p>';
    html += '</section>';
  }
  return html + '</div>';
}
