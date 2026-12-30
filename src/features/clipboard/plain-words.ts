import { projection } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";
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

type Items = readonly (readonly string[])[];
type Listed = (rest: string, whole?: boolean) => boolean;

function listItems(body: Element): Items {
  return Array.from(body.querySelectorAll('li, [style*="mso-list"]'), item => {
    const own = item.cloneNode(true) as Element;
    own.querySelectorAll("ul, ol").forEach(list => { list.remove(); });
    const text = own.textContent;
    // why: Word writes an item's number as text inside it, so the item's words start after that
    return item.matches("li") ? [text] : [text, text.trimStart().replace(LETTER_OR_NUMBER_MARKER, "")];
  });
}

// why: a line the app bulleted or numbered stands for a list item when the HTML has no list to read
function drawnItems(pasted: string): Items {
  return pasted.split("\n").flatMap(line => {
    const text = line.trimStart(), drawn = BULLET_MARKER.exec(text) ?? /^\d{1,3}\.[^\S\n]+/.exec(text);
    return drawn ? [[text.slice(drawn[0].length)]] : [];
  });
}

// why: each list item vouches for one line, in order, so it cannot excuse a second line's symbol
function inOrder(items: Items): Listed {
  const prepared = items.map(forms => forms.map(joined));
  let from = 0;
  return (rest, whole) => {
    const words = joined(withoutInlineSyntax(rest));
    const holds = (item: string) => whole ? item === words : item.startsWith(words);
    const at = words ? prepared.findIndex((forms, index) => index >= from && forms.some(holds)) : -1;
    if (at >= 0) from = at + 1;
    return at >= 0;
  };
}

// why: a line has one list marker, and what follows it is words even when it looks like another
function withoutMarker(line: string, listed: Listed): string {
  const bullet = BULLET_MARKER.exec(line), marker = bullet ?? LETTER_OR_NUMBER_MARKER.exec(line);
  if (!marker) return line;
  const rest = line.slice(marker[0].length), held = listed(rest);
  return bullet || held ? rest : line;
}

export function lacksWords(pasted: string, plain: string, items: Items = drawnItems(pasted)): boolean {
  const listed = inOrder(items);
  const lines = plain.replace(BRACKETED_ADDRESS, " ").split("\n").map(line => {
    const text = line.trimStart();
    // why: LIST_MARKER leaves an outline number such as 1.1. to count as words
    return LIST_MARKER.test(text) ? withoutMarker(text, listed) : text;
  });
  return lacksLines(pasted, lines.join("\n"));
}

function wordsOf(body: Element): string {
  // why: the original can include Word review notes and picture descriptions, but repeats the cell's words
  body.querySelectorAll("style, script, template, noscript, title").forEach(node => node.remove());
  body.querySelectorAll("img[alt]").forEach(image => image.replaceWith(" " + image.getAttribute("alt") + " "));
  return body.textContent;
}

// why: the script never gets a Word note, so a word found only in the note must not count as kept
export function withoutWordNotes(body: Element, plain: string): string {
  const parts = Array.from(body.querySelectorAll("*")).filter(isWordComment), marks = parts.filter(part => part.hasAttribute("href"));
  const names = new Set(marks.map(mark => mark.textContent.trim()).filter(name => /^\[[^[\]]+\]$/.test(name)));
  const unmarked = (written: string) => [...names].reduce((left, name) => left.replaceAll(name, " "), written);
  marks.forEach(mark => { mark.replaceWith(" "); });
  const note = parts.filter(part => !part.hasAttribute("href") && !parts.some(other => other !== part && other.contains(part))).map(part => { part.remove(); return part.textContent; });
  const script = unmarked(plain), letters = unmarked(note.join(" ")).replace(/\s+/g, "");
  let end = script.length;
  for (let at = letters.length - 1; at >= 0; at--) {
    while (/\s/.test(script.charAt(end - 1))) end--;
    if (script.charAt(--end) !== letters.charAt(at)) return script;
  }
  const before = script.slice(0, end), line = before.trimEnd();
  return !line || before.slice(line.length).includes("\n") ? before : script;
}

function sameAddress(address: string): string {
  try { return new URL(address).href.replace(/\/$/, ""); } catch { return address; }
}

// why: a sign after an address can belong to it, as in Alien_(film), or to the words around it
function addressReadings(written: string): string[] {
  const shortest = written.replace(/[.,;:!?)\]]+$/, "").length;
  return Array.from({ length: written.length - shortest + 1 }, (_, cut) => written.slice(0, written.length - cut));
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
      let title = "";
      return cell.map((run, at) => {
        const { href } = run.marks;
        title += projection([run]);
        if (cell[at + 1]?.marks.href === href) return "";
        const text = title, mark = beside(href, text);
        title = "";
        return mark ? "\uE001" + text + mark : text;
      }).join("");
    },
    body(body: Element): Element {
      const copy = body.cloneNode(true) as Element;
      copy.querySelectorAll(LISTED).forEach((item, at) => { item.prepend(` \uE002${at}\uE002 `); });
      copy.querySelectorAll("p, div, li, br, td, th, h1, h2, h3, h4, h5, h6").forEach(block => { block.before(" "); block.after(" "); });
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

function lacksWordsOf(body: Element, pasted: string, plain: string): boolean {
  const read = listItems(body), items = read.length ? read : drawnItems(pasted);
  return lacksWords(pasted, plain, items) && lacksWords(wordsOf(body), plain, items);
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

export function losesPlainWords(parse: () => Element, plain: string, cell: readonly Run[]): boolean {
  const pasted = projection(cell);
  if (!lacksWords(pasted, plain)) return false;
  const beside = addressesBesideTitles(), linked = beside.cell(cell), written = beside.plain(plain);
  if (!lacksLines(withWrittenTitles(linked, written), written)) return false;
  const body = parse(), linkedBody = beside.body(body), items = drawnListItems(body, beside.mark);
  if (!lacksWordsOf(body, pasted, plain)) return false;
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
      const bare = marker ? listed(rest, true) ? rest : text : withoutMarker(text, listed);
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
  const addresses = new Set(Array.from(plain.matchAll(ADDRESS)).flatMap(match => addressReadings(match[1] ?? "").map(sameAddress)));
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

export function losesSplitWords(parse: () => Element, plain: string, cell: readonly Run[], links: readonly string[]): boolean {
  const pasted = projection(cell);
  if (!lacksLines(pasted, plain)) return false;
  // why: browsers copy a link as its title in HTML and its address in plain text, and a kept link holds both
  const kept = new Set(links.map(sameAddress));
  const written = replaceAddresses(plain, address => kept.has(address) ? " " : undefined).split("\n");
  if (!lacksLines(pasted, withoutSyntax(written, () => false).join("\n"))) return false;
  const body = parse(), listed = inOrder(listItems(body));
  if (holdsLinkedList(body, plain, kept)) return false;
  const wanted = withoutSyntax(withoutMarkdownBlocks(written, body), listed).join("\n"), words = wordsOf(body);
  return [pasted, words].every(held => lacksLines(held, wanted)) && lacksLines(words, plain);
}
