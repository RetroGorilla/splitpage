import { projection } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";
import { listItemLabels } from "../common/clipboard-html.ts";

export const LIST_MARKER = /^(?:[•‣⁃∙·▪▫■□●○◦*§o]|[-–—]|[0-9A-Za-z]{1,8}[.)])[^\S\n]+(?!\s)/;
const BULLET_MARKER = /^[•‣⁃∙·▪▫■□●○◦*§–—-][^\S\n]+/;
const LETTER_OR_NUMBER_MARKER = /^(?:(?:[0-9]{1,3}(?:\.[0-9]{1,3})*|[A-Za-z]|[ivx]{1,8}|[IVX]{1,8})[.)]|o)[^\S\n]+/;
const ADDRESS = /<?((?:https?:\/\/|mailto:)[^\s<>"]+)>?/gi;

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

const MARKS = /\uE000\d+\uE000/g;

interface Item { readonly forms: readonly string[]; readonly labels: readonly string[] }
type Items = readonly Item[];
type Listed = (rest: string, marker: string, whole?: boolean) => boolean;

const labelIn = (marker: string): string => (marker.match(/[0-9A-Za-z]+(?=[.)])/g)?.at(-1) ?? "").toLowerCase();

// why: a line can hold a link's address in place of its title, so an item is read both ways
function listItems(body: Element, mark: (href: string, title: string) => string): Items {
  const labels = listItemLabels(body);
  return Array.from(body.querySelectorAll('li, [style*="mso-list"]'), item => {
    const own = item.cloneNode(true) as Element;
    own.querySelectorAll("ul, ol").forEach(list => { list.remove(); });
    const title = own.textContent;
    own.querySelectorAll("a[href]").forEach(link => {
      link.textContent = mark(link.getAttribute("href") ?? "", link.textContent) || link.textContent;
    });
    const texts = [...new Set([title, own.textContent])];
    // why: Word writes an item's number as text inside it, so the item's words start after that
    if (!item.matches("li")) return {
      forms: texts.flatMap(text => [text, text.trimStart().replace(LETTER_OR_NUMBER_MARKER, "")]),
      labels: [labelIn(LETTER_OR_NUMBER_MARKER.exec(title.trimStart())?.[0] ?? "")]
    };
    return { forms: texts, labels: labels.get(item) ?? [] };
  });
}

// why: a line the app bulleted or numbered stands for a list item when the HTML has no list to read
function drawnItems(pasted: string): Items {
  return pasted.split("\n").flatMap(line => {
    const text = line.trimStart(), drawn = BULLET_MARKER.exec(text) ?? /^\d{1,3}\.[^\S\n]+/.exec(text);
    return drawn ? [{ forms: [text.slice(drawn[0].length)], labels: [labelIn(drawn[0])] }] : [];
  });
}

// why: each list item vouches for one line, in order, so it cannot excuse a second line's symbol
function inOrder(items: Items, ownLabels = false): Listed {
  const prepared = items.map(item => ({ forms: item.forms.map(joined), labels: item.labels }));
  let from = 0;
  return (rest, marker, whole) => {
    const marked = joined(withoutInlineSyntax(rest)), wanted = [...new Set([marked, marked.replace(MARKS, "")])].filter(Boolean);
    const holds = (item: string) => wanted.some(words => whole ? item === words : item.startsWith(words));
    // why: beside an address, a label that is not the item's own can be a scene number or an initial
    const label = ownLabels || marked !== marked.replace(MARKS, "") ? labelIn(marker) : "";
    const at = prepared.findIndex(({ forms, labels }, index) => index >= from && (!label || labels.includes(label)) && forms.some(holds));
    if (at >= 0) from = at + 1;
    return at >= 0;
  };
}

// why: a line has one list marker, and what follows it is words even when it looks like another
function withoutMarker(line: string, listed: Listed): string {
  const bullet = BULLET_MARKER.exec(line), marker = bullet ?? LETTER_OR_NUMBER_MARKER.exec(line);
  if (!marker) return line;
  const rest = line.slice(marker[0].length), held = listed(rest, marker[0]);
  return bullet || held ? rest : line;
}

export function lacksWords(pasted: string, plain: string, items: Items = drawnItems(pasted)): boolean {
  const listed = inOrder(items, plain.search(MARKS) >= 0);
  const lines = plain.replace(/<(?:https?|mailto):[^>\s]*>/gi, " ").split("\n").map(line => {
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

function sameAddress(address: string): string {
  try { return new URL(address).href.replace(/\/$/, ""); } catch { return address; }
}

function replaceAddresses(plain: string, standIn: (address: string) => string | undefined): string {
  return plain.replace(ADDRESS, (found, written: string) => {
    const address = written.replace(/[.,;:!?)\]]+$/, ""), whole = standIn(sameAddress(written));
    if (whole !== undefined) return whole;
    const own = standIn(sameAddress(address));
    return own === undefined ? found : own + written.slice(address.length);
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
        const text = projection([run]), { href } = run.marks;
        title += text;
        if (cell[at + 1]?.marks.href === href) return text;
        const mark = beside(href, title);
        title = "";
        return text + mark;
      }).join("");
    },
    body(body: Element): Element {
      const copy = body.cloneNode(true) as Element;
      copy.querySelectorAll("a[href]").forEach(link => { link.append(beside(link.getAttribute("href") ?? "", link.textContent)); });
      return copy;
    },
    plain: (plain: string): string => replaceAddresses(plain, address => marks.get(address))
  };
}

export function losesPlainWords(parse: () => Element, plain: string, cell: readonly Run[]): boolean {
  const pasted = projection(cell);
  if (!lacksWords(pasted, plain)) return false;
  const beside = addressesBesideTitles(), linked = beside.cell(cell), written = beside.plain(plain);
  if (!lacksWords(linked, written)) return false;
  const body = parse(), linkedBody = beside.body(body), items = listItems(body, beside.mark);
  return ([[body, pasted, plain], [linkedBody, linked, written]] as const).every(([source, held, text]) => {
    const read = items.length ? items : drawnItems(held);
    return lacksWords(held, text, read) && lacksWords(wordsOf(source), text, read);
  });
}

const QUOTE = /^>+\s+/;
// why: a + bullet and a task box read as words, so they go only when a list item holds the line's words and no others
const MARKDOWN_MARKER = /^(?:\+|(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\])[ \t]+/;

function withoutSyntax(lines: readonly string[], listed: Listed): string[] {
  return lines.filter(line => !/^\s*(?:`{3,}[^\s`]*|~{3,}\w*|\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?)\s*$/.test(line))
    .map(line => {
      const text = line.trimStart().replace(QUOTE, ""), marker = MARKDOWN_MARKER.exec(text)?.[0];
      const rest = text.slice(marker?.length ?? 0);
      const bare = marker ? listed(rest, marker, true) ? rest : text : withoutMarker(text, listed);
      return withoutInlineSyntax(bare.replace(QUOTE, "")).replace(/\s+\|\s+/g, " ").replace(/^\||\|$/g, "").replace(MARKS, " ");
    });
}

const PICTURE = /!\[([^\]]*)\]\(\s*<?((?:[^\s<>()]|\([^\s()]*\))*)>?(?:\s+"([^"]*)")?\s*\)/g;
const PICTURE_FILE = /^[^\s/\\]+\.(?:png|jpe?g|gif|webp|svg|bmp|tiff?|heic|avif)$/i;

// why: these Markdown symbols read as words, so each is dropped only where the HTML holds what it turns into
function withoutMarkdownBlocks(lines: readonly string[], body: Element): string[] {
  const pictures = Array.from(body.querySelectorAll("img"));
  const titles = new Set(Array.from(body.querySelectorAll("h1"), title => joined(title.textContent)).filter(Boolean));
  return lines.map((line, index) => {
    if (/^\s*={2,}\s*$/.test(line) && titles.has(joined(withoutInlineSyntax(lines[index - 1] ?? "")).replace(MARKS, ""))) return "";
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
  const addresses = new Set(Array.from(plain.matchAll(ADDRESS), match => sameAddress((match[1] ?? "").replace(/[.,;:!?)\]]+$/, ""))));
  const words = projection(cell.map(run => run.marks.href && addresses.has(sameAddress(run.marks.href)) ? { text: " ", marks: {} } : run));
  return (comparable(words).match(/\S+/g) ?? []).every(word => {
    const count = left.get(word) ?? 0;
    if (count) left.set(word, count - 1);
    return count > 0;
  });
}

export function losesSplitWords(parse: () => Element, plain: string, cell: readonly Run[], links: readonly string[]): boolean {
  const pasted = projection(cell);
  if (!lacksLines(pasted, plain)) return false;
  // why: browsers copy a link as its title in HTML and its address in plain text, and a kept link holds both
  const kept = new Map(links.map((href, at) => [sameAddress(href), ` \uE000${at}\uE000 `]));
  const written = replaceAddresses(plain, address => kept.get(address)).split("\n");
  if (!lacksLines(pasted, withoutSyntax(written, () => false).join("\n"))) return false;
  const body = parse(), copies = new Map<string, number>();
  for (const mark of written.join("\n").match(MARKS) ?? []) copies.set(mark, (copies.get(mark) ?? 0) + 1);
  body.querySelectorAll("a[href]").forEach(link => {
    const mark = kept.get(sameAddress(link.getAttribute("href") ?? ""))?.trim() ?? "";
    copies.set(mark, (copies.get(mark) ?? 0) - 1);
  });
  // why: an address the plain text repeats more often than the HTML links to it has a copy no list item holds
  const repeated = [...copies.values()].some(count => count > 0);
  const listed = inOrder(listItems(body, (href, title) => !repeated && title.trim() && kept.get(sameAddress(href)) || ""));
  const wanted = withoutSyntax(withoutMarkdownBlocks(written, body), listed).join("\n"), words = wordsOf(body);
  return [pasted, words].every(held => lacksLines(held, wanted)) && lacksLines(words, plain);
}
