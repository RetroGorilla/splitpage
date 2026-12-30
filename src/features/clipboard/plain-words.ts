import { linkSpans } from "../../core/text/links.ts";
import { projection } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";
import { VIDEO_FILE_EXT } from "../../../shared/video-path.ts";
import { drawnListLabels, isWordComment } from "../common/clipboard-html.ts";

export const LIST_MARKER = /^(?:[•‣⁃∙·▪▫■□●○◦*§o]|[-–—]|[0-9A-Za-z]{1,8}[.)])[^\S\n]+(?!\s)/;
const BULLET_MARKER = /^[•‣⁃∙·▪▫■□●○◦*§–—-][^\S\n]+/;
const LETTER_OR_NUMBER_MARKER = /^(?:(?:[0-9]{1,3}(?:\.[0-9]{1,3})*|[A-Za-z]|[ivx]{1,8}|[IVX]{1,8})[.)]|o)[^\S\n]+/;
const BRACKETED_ADDRESS = /<(?:https?|mailto):[^>\s]*>/gi;
const ADDRESS = /<?((?:https?:\/\/|mailto:)[^\s<>"]+)>?/gi;
const MARKS = /\uE000\d+\uE000/g;
const PLACES = /\uE002\d+\uE002/g;
const TITLED = /\uE001([^\uE000]*)(\uE000\d+\uE000)/g;
const LISTED = "ul > li, ol > li";
const LABEL = /^(?:([•‣⁃∙·▪▫■□●○◦*§–—-])|\+|o|\(?((?:\d{1,9}\.)*\d{1,9}|[A-Za-z]{1,8})[.)])[^\S\n]+/;

function comparable(text: string): string {
  return text.normalize("NFKC").replace(/[\p{P}\p{Cf}\uFE0E\uFE0F]/gu, "").toUpperCase();
}

function lacksLines(pasted: string, plain: string): boolean {
  const words = comparable(pasted).match(/\S+/g) ?? [];
  const wanted = comparable(plain).match(/\S+/g) ?? [];
  let at = 0;
  for (const word of words) {
    if (word === wanted[at]) at++;
  }
  // why: adjacent table cells can lose their separator, so compare the complete text before dropping formatting
  return at < wanted.length && words.join("") !== wanted.join("");
}

function joined(text: string): string {
  return comparable(text).replace(/\s+/g, "");
}

function withoutInlineSyntax(line: string): string {
  return line.replace(/`([^`]+)`|~~(.+?)~~/g, "$1$2");
}

interface ListItem { readonly forms: readonly string[]; readonly label: string; readonly list: Element | null; readonly position: number }
type Listed = (rest: string, label: string, whole?: boolean) => boolean;

function labelOf(marker: string): string {
  return /^(.*[0-9A-Za-z])[.)]\s*$/.exec(marker)?.[1] ?? "";
}

function listItems(body: Element): ListItem[] {
  const drawn = drawnListLabels(body), sizes = new Map<Element | null, number>();
  return Array.from(body.querySelectorAll('li, [style*="mso-list"]'), item => {
    const own = item.cloneNode(true) as Element, list = item.parentElement, position = (sizes.get(list) ?? 0) + 1;
    own.querySelectorAll("ul, ol").forEach(inner => { inner.remove(); });
    sizes.set(list, position);
    const text = own.textContent;
    if (item.matches("li")) return { forms: [joined(text)], label: labelOf(drawn.get(item) ?? ""), list, position };
    // why: Word writes an item's number as text inside it, so the item's words start after that
    const label = LETTER_OR_NUMBER_MARKER.exec(text.trimStart())?.[0] ?? "";
    return { forms: [text, text.trimStart().slice(label.length)].map(joined), label: labelOf(label), list, position };
  });
}

// why: a line the app bulleted or numbered stands for a list item when the HTML has no list to read
function drawnItems(pasted: string): ListItem[] {
  return pasted.split("\n").flatMap(line => {
    const text = line.trimStart(), drawn = BULLET_MARKER.exec(text) ?? /^\d{1,3}\.[^\S\n]+/.exec(text);
    return drawn ? [{ forms: [joined(text.slice(drawn[0].length))], label: labelOf(drawn[0]), list: null }] : [];
  }).map((item, at) => ({ ...item, position: at + 1 }));
}

function romanNumber(label: string): number {
  const signs = Array.from(label.toLowerCase(), sign => [1, 5, 10]["ivx".indexOf(sign)] ?? NaN);
  return signs.reduce((sum, sign, at) => sum + (sign < (signs[at + 1] ?? 0) ? -sign : sign), 0);
}

function levelOf(list: Element | null): number {
  const above = list?.parentElement?.closest("ul, ol");
  return above ? levelOf(above) + 1 : 0;
}

// why: one letter reads as an initial, so only letters that run on are labels, also where a paragraph splits their list
function runningLetters(found: ReadonlyMap<ListItem, string>): ReadonlySet<ListItem> {
  const levels = new Map<number, [ListItem, string][]>();
  for (const [item, label] of found) {
    const level = levelOf(item.list), same = levels.get(level) ?? [];
    if (label) same.push([item, label]);
    levels.set(level, same);
  }
  const letter = (label: string) => /^[A-Za-z]$/.test(label) ? label.charCodeAt(0) : NaN;
  const follows = (label = "1", before = "1") => [letter, romanNumber].some(read => read(label) === read(before) + 1);
  return new Set(Array.from(levels.values()).flatMap(same => same.flatMap(([item, label], at) => {
    return follows(label, same[at - 1]?.[1]) || follows(same[at + 1]?.[1], label) ? [item] : [];
  })));
}

// why: labels are the list's own only when they count on through all of it; any other is a person's, as in J. Smith
function countsOn(items: readonly ListItem[], found: ReadonlyMap<ListItem, string>, running: ReadonlySet<ListItem>): boolean {
  const labels = items.flatMap(item => found.get(item) || []), numbered = !!items[0]?.label;
  if (items.every(item => !found.get(item) || running.has(item))) return true;
  if (items.some(item => item.forms.some(Boolean) && !found.has(item))) return false;
  if (numbered && labels.every(label => label === "1") || labels.length === 1 && /^[ai]$/.test(labels[0] ?? "")) return true;
  const outlines = new Set(labels.map(label => /^(?:\d+\.)*/.exec(label)?.[0]));
  const starts = new Set(items.flatMap(item => found.get(item) ? [Number(/\d+$/.exec(found.get(item) ?? "")?.[0] ?? NaN) - item.position] : []));
  const start = outlines.size === 1 && starts.size === 1 ? Array.from(starts)[0] ?? NaN : NaN;
  return numbered ? !Number.isNaN(start) : start === 0 && outlines.has("");
}

// why: each list item vouches for one line, in order, so it cannot excuse a second line's symbol
function inOrder(items: readonly ListItem[], accepts: (item: ListItem, label: string) => boolean): Listed {
  let from = 0;
  return (rest, label, whole) => {
    const words = joined(withoutInlineSyntax(rest));
    const holds = (form: string) => whole ? form === words : form.startsWith(words);
    const at = words ? items.findIndex((item, index) => index >= from && item.forms.some(holds)) : -1, item = items[at];
    if (!item) return false;
    from = at + 1;
    return accepts(item, label);
  };
}

function withListLabels(items: readonly ListItem[], read: (listed: Listed) => string[], keepsLabels = true): string {
  const found = new Map<ListItem, string>();
  const lines = read(inOrder(items, (item, label) => { found.set(item, label); return true; }));
  if (!keepsLabels) return lines.join("\n");
  const differing = new Set(Array.from(found).flatMap(([item, label]) => label && label !== item.label ? [item.list] : []));
  const running = differing.size ? runningLetters(found) : new Set<ListItem>();
  const written = new Set(Array.from(differing).filter(list => !countsOn(items.filter(item => item.list === list), found, running)));
  return (written.size ? read(inOrder(items, (item, label) => !label || label === item.label || !written.has(item.list))) : lines).join("\n");
}

// why: a line has one list marker, and what follows it is words even when it looks like another
function withoutMarker(line: string, listed: Listed): string {
  const bullet = BULLET_MARKER.exec(line), marker = bullet ?? LETTER_OR_NUMBER_MARKER.exec(line);
  if (!marker) return line;
  const rest = line.slice(marker[0].length), held = listed(rest, labelOf(marker[0]));
  return bullet || held ? rest : line;
}

export function lacksWords(pasted: string, plain: string, items: readonly ListItem[] = drawnItems(pasted), keepsLabels = true): boolean {
  const lines = plain.replace(BRACKETED_ADDRESS, " ").split("\n").map(line => line.trimStart());
  // why: LIST_MARKER leaves an outline number such as 1.1. to count as words
  const read = (listed: Listed) => lines.map(text => LIST_MARKER.test(text) ? withoutMarker(text, listed) : text);
  return lacksLines(pasted, withListLabels(items, read, keepsLabels));
}

function wordsOf(body: Element): string {
  // why: the original can include Word review notes and picture descriptions, but repeats the cell's words
  body.querySelectorAll("style, script, template, noscript, title").forEach(node => node.remove());
  body.querySelectorAll("img[alt]").forEach(image => image.replaceWith(" " + image.getAttribute("alt") + " "));
  return body.textContent;
}

// why: the script never gets a Word note, so a word found only in the note must not count as kept
export function withoutWordNotes(body: Element, plain: string): { readonly script: string; readonly byAddress: boolean } {
  const parts = Array.from(body.querySelectorAll("*")).filter(isWordComment), marks = parts.filter(part => part.hasAttribute("href"));
  const names = new Set(marks.map(mark => mark.textContent.trim()).filter(name => /^\[[^[\]]+\]$/.test(name)));
  const unmarked = (written: string) => [...names].reduce((left, name) => left.replaceAll(name, " "), written);
  marks.forEach(mark => { mark.replaceWith(" "); });
  const note = parts.filter(part => !part.hasAttribute("href") && !parts.some(other => other !== part && other.contains(part)));
  const script = unmarked(plain).split("\n"), beside = addressesBesideTitles();
  const held = beside.plain(unmarked(note.map(part => beside.body(part).textContent).join(" "))).replace(PLACES, "");
  note.forEach(part => { part.remove(); });
  const lines = script.map(line => withoutSpaces(beside.plain(line))), written = lines.join("");
  const starts = noteStarts(held, written);
  let from = written.length;
  for (let at = lines.length; at >= 0; from -= lines[--at]?.length ?? 0) {
    if (starts.has(from)) return { script: script.slice(0, at).join("\n").trimEnd(), byAddress: written.includes("\uE000", from) };
  }
  return { script: script.join("\n"), byAddress: false };
}

function withoutSpaces(text: string): string {
  return text.replace(/\s+/g, "");
}

// why: the plain text can write a link in the note as its title, its address, or both with brackets
function noteStarts(held: string, written: string): ReadonlySet<number> {
  let ends = new Set([written.length]);
  const before = (part: string) => Array.from(ends).flatMap(end => written.endsWith(part, end) ? [end - part.length] : []);
  const pieces = held.split(TITLED).map(withoutSpaces);
  for (let at = pieces.length - 1; at >= 0; at -= 3) {
    ends = new Set(before(pieces[at] ?? ""));
    const title = pieces[at - 2], mark = pieces[at - 1];
    if (title === undefined || mark === undefined) break;
    const titled = before(title);
    ends = new Set([...before(mark), ...before(`(${mark})`)]);
    ends = new Set([...titled, ...ends, ...before(title)]);
  }
  return ends;
}

function sameAddress(address: string): string {
  try { return new URL(address).href.replace(/\/$/, ""); } catch { return address; }
}

// why: a sign after an address can belong to it, as in Alien_(film), or to the words around it
function addressReadings(written: string): string[] {
  const shortest = written.replace(/[.,;:!?)\]]+$/, "").length;
  return Array.from({ length: written.length - shortest + 1 }, (_, cut) => written.slice(0, written.length - cut));
}

function addressesIn(plain: string): Set<string> {
  return new Set(Array.from(plain.matchAll(ADDRESS)).flatMap(match => addressReadings(match[1] ?? "").map(sameAddress)));
}

export function givesAddresses(plain: string, links: readonly string[]): boolean {
  // why: an address with no space in front of it is in the plain text, but the script would not make it a link
  const given = new Set(linkSpans(plain).map(link => sameAddress(link.href)));
  return links.every(link => given.has(sameAddress(link)));
}

function replaceAddresses(plain: string, standIn: (address: string) => string | undefined): string {
  return plain.replace(ADDRESS, (found, written: string) => {
    for (const address of addressReadings(written)) {
      const own = standIn(sameAddress(address));
      if (own !== undefined) return own + written.slice(address.length);
    }
    return found;
  });
}

// why: a title accounts for the plain text's words only where the plain text gives that title in front of the address
function withWrittenTitles(held: string, written: string): string {
  let from = 0;
  return held.replace(TITLED, (_, title: string, mark: string) => {
    const at = written.indexOf(mark, from);
    if (at < 0) return title + mark;
    const line = written.slice(written.lastIndexOf("\n", at) + 1, at).trimStart(), wanted = joined(title);
    from = at + mark.length;
    return joined(line).endsWith(wanted) && wanted !== joined(LABEL.exec(line)?.[0] ?? "") ? title + mark : mark;
  });
}

function spaceBlocks(body: Element): void {
  body.querySelectorAll("p, div, li, br, td, th, h1, h2, h3, h4, h5, h6").forEach(block => { block.before(" "); block.after(" "); });
}

function linkPieces(cell: readonly Run[]): { readonly href: string | undefined; readonly text: string }[] {
  let text = "";
  return cell.flatMap((run, at) => {
    const { href } = run.marks, next = cell[at + 1];
    text += projection([run]);
    if (next && next.marks.href === href) return [];
    const piece = { href, text };
    text = "";
    return [piece];
  });
}

// why: a link on a space or an invisible sign is in the script, but nobody can see its address
export function visibleLinks(cell: readonly Run[]): string[] {
  return linkPieces(cell).flatMap(({ href, text }) => href && /[^\s\p{Cf}]/u.test(text) ? [href] : []);
}

// why: the plain text can write a link as its address, so each title is compared with its address after it
function addressesBesideTitles() {
  const marks = new Map<string, string>();
  const beside = (href: string | undefined, title: string): string => {
    if (!href || !comparable(title).trim() || title.includes(href.replace(/\/$/, ""))) return "";
    const address = sameAddress(href), mark = marks.get(address) ?? ` \uE000${marks.size}\uE000 `;
    marks.set(address, mark);
    return mark;
  };
  return {
    mark: beside,
    cell(cell: readonly Run[]): string {
      return linkPieces(cell).map(({ href, text }) => {
        const mark = beside(href, text);
        return mark ? "\uE001" + text + mark : text;
      }).join("");
    },
    body(body: Element): Element {
      const copy = body.cloneNode(true) as Element;
      copy.querySelectorAll(LISTED).forEach((item, at) => { item.prepend(` \uE002${at}\uE002 `); });
      spaceBlocks(copy);
      copy.querySelectorAll("a[href]").forEach(link => {
        const mark = beside(link.getAttribute("href") ?? "", link.textContent);
        if (!mark) return;
        link.before(...link.querySelectorAll("img"));
        link.prepend("\uE001");
        link.append(mark);
      });
      return copy;
    },
    plain: (plain: string): string => replaceAddresses(plain, address => marks.get(address))
  };
}

function lacksWordsOf(body: Element, cell: readonly Run[], plain: string, keepsAll: boolean): boolean {
  const pasted = projection(cell), read = listItems(body), items = read.length ? read : drawnItems(pasted);
  // why: a label alone may not bring in a plain text that would lose a word or a link's address of the HTML instead
  const keepsLabels = keepsAll || holdsCellWords(plain, cell) && givesAddresses(plain, visibleLinks(cell));
  return [pasted, wordsOf(body)].every(held => lacksWords(held, plain, items, keepsLabels));
}

interface DrawnItem { readonly forms: readonly string[]; readonly label: string; readonly path: string; readonly position: number; readonly list: Element; readonly first: string }

function itemAbove(item: Element): Element | null {
  const list = item.parentElement, before = list?.parentElement?.matches("ul, ol") ? list.previousElementSibling : list;
  return before?.closest("li") ?? null;
}

function drawnListItems(body: Element, mark: (href: string, title: string) => string): DrawnItem[] {
  const labels = new Map(Array.from(drawnListLabels(body), ([item, label]) => [item, label.replace(/\. $/, "").trim()]));
  const read = new Map<Element, DrawnItem>(), last = new Map<Element, DrawnItem>();
  return Array.from(body.querySelectorAll(LISTED), item => {
    const own = item.cloneNode(true) as Element, list = item.parentElement as Element, drawn = labels.get(item) ?? "";
    own.querySelectorAll("ul, ol").forEach(inner => { inner.remove(); });
    const title = own.textContent, shown = drawn ? null : LABEL.exec(title.trimStart()), label = shown ? shown[2] ?? "•" : drawn;
    const words = (text: string) => joined(shown ? text.trimStart().replace(LABEL, "") : text);
    let elsewhere = false;
    own.querySelectorAll("a[href]").forEach(link => {
      const href = link.getAttribute("href") ?? "", text = link.textContent.trim();
      if (/^(?:https?|mailto):/i.test(text) && sameAddress(text) !== sameAddress(href)) elsewhere = true;
      link.textContent = mark(href, text) || text;
    });
    const above = itemAbove(item), before = last.get(list);
    const placed = {
      forms: elsewhere ? [] : [title, own.textContent].map(words), label, path: `${above && read.get(above)?.path || "-"}.${label}`.replace(/^-\./, ""),
      position: (before?.position ?? 0) + 1, list, first: before?.first ?? label
    };
    read.set(item, placed);
    last.set(list, placed);
    return placed;
  });
}

// why: a label becomes its item's place, so it goes only from the line where the script shows it again
function withDrawnPlaces(plain: string, items: readonly DrawnItem[]): string {
  const read = (counting: boolean): string | null => {
    const counted = new Map<Element, number>(), moved = new Set<Element>();
    let from = 0;
    const lines = plain.split("\n").map(raw => {
      const line = raw.trimStart(), marker = LABEL.exec(line);
      if (!marker) return line;
      const rest = line.slice(marker[0].length), [, bullet, label = ""] = marker, marked = joined(withoutInlineSyntax(rest));
      if (bullet) return rest;
      const wanted = [marked, marked.replace(MARKS, "")].filter(Boolean);
      const byPlace = (item: DrawnItem) => item.label === "•" ? label === String(item.position) : label === "1" && item.first === "1" && /^\d+$/.test(item.label);
      const agrees = (item: DrawnItem) => label ? label === item.label || label === item.path || counting && byPlace(item) : item.label === "•";
      const at = items.findIndex((item, index) => index >= from && agrees(item) && item.forms.some(form => wanted.some(words => label ? form.startsWith(words) : form === words)));
      const item = items[at];
      if (!item) return line;
      from = at + 1;
      if (label && byPlace(item)) counted.set(item.list, (counted.get(item.list) ?? 0) + 1);
      if (label && label !== item.label && label !== item.path) moved.add(item.list);
      return `\uE002${at}\uE002 ${rest}`;
    });
    // why: numbers may turn into bullets, or a Markdown list's repeated 1. into a count, only for a whole list
    const whole = Array.from(moved).every(list => counted.get(list) === items.filter(item => item.list === list).length);
    return whole ? lines.join("\n") : null;
  };
  return read(true) ?? read(false) ?? plain;
}

function lacksPlaced(held: string, written: string, shown: string): boolean {
  return lacksLines(withWrittenTitles(held, written).replace(PLACES, place => shown.includes(place) ? place : ""), shown);
}

// why: some apps put only a media file's name or the sign for an object in the plain text, in place of the HTML's words
function standsIn(plain: string, pasted: string): boolean {
  const name = plain.trim(), words = (text: string) => text.toUpperCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (/^[\uFFFC\s]+$/.test(name)) return !!joined(pasted);
  if (/[@:]/.test(name) || linkSpans(name).length || !PICTURE_FILE.test(name) && (/[\s/\\]/.test(name) || !VIDEO_FILE_EXT.test(name))) return false;
  const named = new Set(words(name)), held = words(pasted);
  return held.length > 0 && !held.some(word => named.has(word));
}

function linksFile(body: Element, name: string): boolean {
  return Array.from(body.querySelectorAll("a[href]"), link => link.getAttribute("href") ?? "").some(address => {
    if (address.includes(name)) return true;
    try { return decodeURIComponent(address).toLowerCase().includes(name.toLowerCase()); } catch { return false; }
  });
}

function hidesAddress(plain: string, cell: readonly Run[]): boolean {
  const shown = new Set(visibleLinks(cell).map(sameAddress));
  return Array.from(plain.matchAll(ADDRESS)).some(match => !addressReadings(match[1] ?? "").some(address => shown.has(sameAddress(address))));
}

export function losesPlainWords(parse: () => Element, plain: string, cell: readonly Run[], keepsAll = false): boolean {
  const pasted = projection(cell);
  if (keepsAll && hidesAddress(plain, cell)) return true;
  if (!lacksWords(pasted, plain) || standsIn(plain, pasted) && !linksFile(parse(), plain.trim())) return false;
  const beside = addressesBesideTitles(), linked = beside.cell(cell), written = beside.plain(plain);
  if (!lacksLines(withWrittenTitles(linked, written), written)) return false;
  const body = parse(), linkedBody = beside.body(body), items = drawnListItems(body, beside.mark);
  if (!lacksWordsOf(body, cell, plain, keepsAll)) return false;
  if (written === plain) return true;
  const shown = withDrawnPlaces(written.replace(BRACKETED_ADDRESS, " "), items);
  return lacksPlaced(wordsOf(linkedBody), written, shown);
}

const QUOTE = /^>+\s+/;
// why: a + bullet and a task box read as words, so they go only when a list item holds the line's words and no others
const MARKDOWN_MARKER = /^(?:\+|(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\])[ \t]+/;

function withoutSyntax(lines: readonly string[], listed: Listed): string[] {
  return lines.filter(line => !/^\s*(?:`{3,}[^\s`]*|~{3,}\w*|\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?)\s*$/.test(line))
    .map(line => {
      const text = line.trimStart().replace(QUOTE, ""), marker = MARKDOWN_MARKER.exec(text)?.[0];
      const rest = text.slice(marker?.length ?? 0);
      const bare = marker ? listed(rest, "", true) ? rest : text : withoutMarker(text, listed);
      return withoutInlineSyntax(bare.replace(QUOTE, "")).replace(/\s+\|\s+/g, " ").replace(/^\||\|$/g, "");
    });
}

const PICTURE = /!\[([^\]]*)\]\(\s*<?((?:[^\s<>()]|\([^\s()]*\))*)>?(?:\s+"([^"]*)")?\s*\)/g;
const PICTURE_FILE = /^[^\s/\\]+\.(?:png|jpe?g|gif|webp|svg|bmp|tiff?|heic|avif)$/i;

// why: these Markdown symbols read as words, so each is dropped only where the HTML holds what it turns into
function withoutMarkdownBlocks(lines: readonly string[], body: Element): string[] {
  const pictures = Array.from(body.querySelectorAll("img"));
  const titles = new Set(Array.from(body.querySelectorAll("h1"), title => joined(title.textContent)).filter(Boolean));
  return lines.map((line, index) => {
    if (/^\s*={2,}\s*$/.test(line) && titles.has(joined(withoutInlineSyntax(lines[index - 1] ?? "")))) return "";
    return line.replace(PICTURE, (written, alt: string, source: string, title: string | undefined) => {
      const at = pictures.findIndex(image => source !== "" && sameAddress(image.getAttribute("src") ?? "") === sameAddress(source)
        || alt !== "" && image.getAttribute("alt") === alt);
      const image = pictures[at];
      if (!image) return written;
      pictures.splice(at, 1);
      const described = joined(image.getAttribute("alt") ?? "");
      // why: the description now stands for this Markdown alone, so it cannot also stand for another line's words
      image.remove();
      return " " + [alt, title ?? ""].filter(text => joined(text) !== described && !PICTURE_FILE.test(text)).join(" ") + " ";
    });
  });
}

export function holdsCellWords(plain: string, cell: readonly Run[]): boolean {
  const left = new Map<string, number>();
  for (const word of comparable(plain).match(/\S+/g) ?? []) left.set(word, (left.get(word) ?? 0) + 1);
  const addresses = addressesIn(plain);
  const words = projection(cell.map(run => run.marks.href && addresses.has(sameAddress(run.marks.href)) ? { text: " ", marks: {} } : run));
  return (comparable(words).match(/\S+/g) ?? []).every(word => {
    const count = left.get(word) ?? 0;
    if (count) left.set(word, count - 1);
    return count > 0;
  });
}

function holdsLinkedList(parsed: Element, plain: string, kept: ReadonlySet<string>): boolean {
  const body = parsed.cloneNode(true) as Element;
  body.querySelectorAll("a[href]").forEach(link => { if (!kept.has(sameAddress(link.getAttribute("href") ?? ""))) link.removeAttribute("href"); });
  const beside = addressesBesideTitles(), linkedBody = beside.body(body), written = beside.plain(plain);
  return written !== plain && !lacksPlaced(wordsOf(linkedBody), written, withDrawnPlaces(written, drawnListItems(body, beside.mark)));
}

// why: some programs write a link whose title is its address as that address and again in brackets
const REPEATED_ADDRESS = /((?:https?:\/\/|mailto:)[^\s<>"]+)[^\S\n]*[<(]((?:https?:\/\/|mailto:)[^\s<>"]+)[>)]/gi;

function withoutRepeats(plain: string): string {
  return plain.replace(REPEATED_ADDRESS, (both, first: string, second: string) => sameAddress(first) === sameAddress(second) ? first : both);
}

export function losesSplitWords(parse: () => Element, plain: string, cell: readonly Run[], links: readonly string[], always: readonly string[] = [], keepsLabels = true): boolean {
  const pasted = projection(cell);
  if (!lacksLines(pasted, plain)) return false;
  // why: browsers copy a link as its title in HTML and its address in plain text, so each link holds one copy of it
  const left = new Map<string, number>();
  for (const address of links.map(sameAddress)) left.set(address, (left.get(address) ?? 0) + 1);
  for (const address of always.map(sameAddress)) left.set(address, Infinity);
  const kept = new Set(left.keys());
  const written = replaceAddresses(withoutRepeats(plain), address => {
    const count = left.get(address) ?? 0;
    left.set(address, count - 1);
    return count > 0 ? " " : undefined;
  }).split("\n");
  const unaddressed = (text: string) => replaceAddresses(text, address => kept.has(address) ? " " : undefined);
  const held = unaddressed(pasted);
  if (!lacksLines(held, withoutSyntax(written, () => false).join("\n"))) return false;
  const body = parse(), items = listItems(body);
  if (holdsLinkedList(body, plain, kept)) return false;
  const lines = withoutMarkdownBlocks(written, body), wanted = withListLabels(items, listed => withoutSyntax(lines, listed), keepsLabels), words = wordsOf(body);
  if (!lacksLines(held, wanted) || !lacksLines(words, plain)) return false;
  spaceBlocks(body);
  return lacksLines(unaddressed(body.textContent), wanted);
}
