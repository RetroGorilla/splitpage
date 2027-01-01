import type { Seal } from "../document/freeze.ts";
import { rowSlots } from "../document/gallery.ts";
import { contentMemo } from "../document/memo.ts";
import { deriveDocumentNumbering } from "../document/numbering.ts";
import { normalizeTagName, tagKeyHash, tagPlaceWords } from "../document/tags.ts";
import { cleanId, textOf } from "../document/text-policy.ts";
import { isOwnPublishRef } from "../document/publish.ts";
import type { DocumentShape } from "../document/validated.ts";
import { linkSpans } from "../text/links.ts";
import { spokenText } from "../text/projections.ts";
import type { PresentedProductionEntry } from "./index.ts";
import type { ProductionReaders } from "./ports.ts";
import { rowSeconds } from "./timing.ts";

export interface PublishScene {
  readonly ref: string;
  readonly letter: string;
  readonly name: string;
  readonly start: number;
  readonly length: number;
}

export interface PublishLinkSource {
  readonly ref: string;
  readonly name: string;
  readonly url: string;
  readonly from: string;
}

export interface PublishCreditSource {
  readonly ref: string;
  readonly role: string;
  readonly name: string;
  readonly from: string;
  readonly hint: string;
}

export interface PublishSources {
  readonly scenes: readonly PublishScene[];
  readonly total: number;
  readonly links: readonly PublishLinkSource[];
  readonly credits: readonly PublishCreditSource[];
  readonly firstWords: string;
}

export type PublishDocument = Pick<DocumentShape, "rows" | "comments" | "people" | "brollShots"> & {
  readonly sections?: unknown;
  readonly wordsPerMinute?: unknown;
};

interface FoundLink {
  readonly url: string;
  readonly text: string;
}

const WEB_RE = /^https?:\/\//i;
const SFX_RE = /^[\s\u00a0]*sfx[\s\u00a0]*:/i;

function bareAddress(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
}

// why: the address after the host can differ only by case, as YouTube video ids do
function addressKey(url: string): string {
  const bare = bareAddress(url), slash = bare.search(/[/?#]/);
  return slash < 0 ? bare.toLowerCase() : bare.slice(0, slash).toLowerCase() + bare.slice(slash);
}

function plainLinks(text: unknown): FoundLink[] {
  return linkSpans(textOf(text)).filter(link => WEB_RE.test(link.href)).map(link => ({ url: link.href, text: "" }));
}

function linkName(found: FoundLink): string {
  const text = found.text.replace(/\s+/g, " ").trim();
  return !text || linkSpans(text).length || addressKey(text) === addressKey(found.url) ? "" : text;
}

export function createPublishSources(readers: ProductionReaders, seal: Seal): (doc: PublishDocument, entries: readonly PresentedProductionEntry[]) => PublishSources {
  const linksInHtml = contentMemo(function (html): FoundLink[] {
    if (!/https?:|www\./i.test(html)) return [];
    const out: { url: string; text: string }[] = [];
    let open: { url: string; text: string } | null = null;
    readers.cellOf(html).forEach(function (run) {
      const href = run.atom === "video" ? run.href : run.marks.href;
      if (href && open?.url === href && run.atom !== "video") { open.text += run.text; return; }
      open = null;
      if (href) {
        if (!WEB_RE.test(href)) return;
        const found = { url: href, text: run.text };
        out.push(found);
        open = run.atom ? null : found;
      } else if (!run.atom) out.push(...plainLinks(run.text));
    });
    return out;
  }, seal);

  function scenesOf(doc: PublishDocument, lengths: readonly number[]): PublishScene[] {
    let at = 0;
    const starts = lengths.map(function (length) { const start = at; at += length; return start; });
    return deriveDocumentNumbering(doc).scenes.flatMap(function (scene) {
      if (!scene.id) return [];
      const id = cleanId(scene.id), length = lengths.slice(scene.start, scene.end).reduce((sum, seconds) => sum + seconds, 0);
      return [{ ref: isOwnPublishRef(id) ? "scene-" + id : id, letter: scene.letter, name: scene.name, start: starts[scene.start] ?? 0, length }];
    });
  }

  function linksOf(doc: PublishDocument, entries: readonly PresentedProductionEntry[]): PublishLinkSource[] {
    const byAddress = new Map<string, { ref: string; name: string; url: string; from: string }>();
    const beats = deriveDocumentNumbering(doc).beats;
    const beat = (id: unknown): string => typeof id === "string" ? beats[id]?.full ?? "" : "";
    function add(found: readonly FoundLink[], from: string, name = ""): void {
      found.forEach(function (link) {
        const key = addressKey(link.url), label = linkName(link) || name, held = byAddress.get(key);
        if (held) held.name ||= label;
        else byAddress.set(key, { ref: tagKeyHash(key), name: label, url: link.url, from });
      });
    }
    entries.forEach(function (entry) {
      add([...plainLinks(entry.path), ...plainLinks(entry.notes)], entry.cat.label, tagPlaceWords(entry.name));
    });
    doc.brollShots.forEach(function (shot) { add([...plainLinks(shot.desc), ...plainLinks(shot.notes)], "B-roll", textOf(shot.name)); });
    doc.rows.forEach(function (row) {
      const from = "Beat " + beat(row.id);
      add(linksInHtml(row.visualText), from);
      add(linksInHtml(row.audioText), from);
      add(rowSlots(row).flatMap(slot => slot.links).flatMap(link => link.href ? [{ url: link.href, text: "" }] : []), from + " gallery");
    });
    doc.comments.forEach(function (comment) {
      if (comment["resolved"] === true || comment["kind"] === "conflict") return;
      const on = beat(comment.rowId), from = on ? "Comment on " + on : "Comment";
      add(linksInHtml(textOf(comment["body"])), from);
      (comment.replies ?? []).forEach(function (reply) { add(linksInHtml(textOf(reply["body"])), from); });
    });
    return [...byAddress.values()];
  }

  function creditsOf(doc: PublishDocument, entries: readonly PresentedProductionEntry[]): PublishCreditSource[] {
    const out: PublishCreditSource[] = [], named = new Set<string>(), sounds = new Set<string>();
    entries.forEach(function (entry) {
      if (entry.cat.id !== "cast") return;
      const name = tagPlaceWords(entry.name), key = normalizeTagName(name);
      if (named.has(key)) return;
      named.add(key);
      out.push({ ref: "cast" + tagKeyHash(key), role: "", name, from: "Cast", hint: "" });
    });
    doc.people.forEach(function (person) {
      const key = normalizeTagName(person.name);
      if (!key || named.has(key)) return;
      named.add(key);
      out.push({ ref: "person" + cleanId(person.id), role: "", name: person.name, from: "People", hint: "" });
    });
    entries.forEach(function (entry) {
      if (entry.cat.id !== "sound" || entry.mentions.length && entry.mentions.every(mention => mention.cue && SFX_RE.test(mention.text))) return;
      const name = tagPlaceWords(entry.name), key = normalizeTagName(name);
      if (sounds.has(key)) return;
      sounds.add(key);
      const note = entry.notes.replace(/\s+/g, " ").trim();
      out.push({ ref: "sound" + tagKeyHash(key), role: "Music", name: "", from: "Music & SFX",
        hint: note ? "Your note on “" + name + "”: " + note : "For “" + name + "” in your script." });
    });
    return out;
  }

  return function (doc, entries) {
    const state = { wordsPerMinute: typeof doc.wordsPerMinute === "number" ? doc.wordsPerMinute : null, rows: doc.rows };
    const lengths = doc.rows.map(row => rowSeconds(row, state, readers));
    const first = doc.rows.find(row => readers.wordCount(row.audioText) > 0);
    return {
      scenes: scenesOf(doc, lengths),
      total: lengths.reduce((sum, seconds) => sum + seconds, 0),
      links: linksOf(doc, entries),
      credits: creditsOf(doc, entries),
      firstWords: first ? spokenText(readers.cellOf(first.audioText ?? "")).replace(/\s+/g, " ").trim() : ""
    };
  };
}
