import { projection } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";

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

function listItems(body: Element): string[] {
  return Array.from(body.querySelectorAll('li, [style*="mso-list"]'), item => item.textContent);
}

// why: a letter or number that starts a line is a word unless a list in the formatted copy holds the words after it
function withoutListMarkers(lines: readonly string[], items: readonly string[]): string {
  if (!lines.some(line => LETTER_OR_NUMBER_MARKER.test(line))) return lines.join("\n");
  const held = items.flatMap(item => {
    const text = item.trimStart();
    return [joined(text), joined(text.replace(LETTER_OR_NUMBER_MARKER, ""))];
  });
  return lines.map(line => {
    const bare = line.replace(LETTER_OR_NUMBER_MARKER, ""), words = bare === line ? "" : joined(bare);
    return words && held.some(item => item.startsWith(words)) ? bare : line;
  }).join("\n");
}

export function lacksWords(pasted: string, plain: string, items: readonly string[] = []): boolean {
  const lines = plain.replace(/<(?:https?|mailto):[^>\s]*>/gi, " ").split("\n").map(line => line.trimStart().replace(BULLET_MARKER, ""));
  const marked = pasted.split("\n").filter(line => BULLET_MARKER.test(line.trimStart()) || LETTER_OR_NUMBER_MARKER.test(line.trimStart()));
  return lacksLines(pasted, withoutListMarkers(lines, [...items, ...marked]));
}

function wordsOf(body: Element): string {
  // why: the original can include Word review notes and picture descriptions, but repeats the cell's words
  body.querySelectorAll("style, script, template, noscript, title").forEach(node => node.remove());
  body.querySelectorAll("img[alt]").forEach(image => image.replaceWith(" " + image.getAttribute("alt") + " "));
  return body.textContent;
}

export function losesPlainWords(parse: () => Element, plain: string, cell: readonly Run[]): boolean {
  const pasted = projection(cell);
  if (!lacksWords(pasted, plain)) return false;
  const body = parse(), items = listItems(body);
  return lacksWords(pasted, plain, items) && lacksWords(wordsOf(body), plain, items);
}

function sameAddress(address: string): string {
  try { return new URL(address).href.replace(/\/$/, ""); } catch { return address; }
}

function withoutLinkedAddresses(plain: string, links: readonly string[]): string {
  const linked = new Set(links.map(sameAddress));
  return plain.replace(ADDRESS, (found, written: string) => {
    const address = written.replace(/[.,;:!?)\]]+$/, "");
    if (linked.has(sameAddress(written))) return " ";
    return linked.has(sameAddress(address)) ? " " + written.slice(address.length) : found;
  });
}

function withoutInlineSyntax(line: string): string {
  return line.replace(/`([^`]+)`|~~(.+?)~~/g, "$1$2");
}

function withoutSyntax(lines: readonly string[]): string[] {
  return lines.filter(line => !/^\s*(?:`{3,}[^\s`]*|~{3,}\w*|\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?)\s*$/.test(line))
    .map(line => withoutInlineSyntax(line.trimStart().replace(BULLET_MARKER, "").replace(/^>+\s+/, "")).replace(/\s+\|\s+/g, " ").replace(/^\||\|$/g, ""));
}

// why: these Markdown symbols read as words, so each is dropped only where the HTML holds what it turns into
function withoutMarkdownBlocks(lines: readonly string[], body: Element): string[] {
  const items = listItems(body).map(joined), code = !!body.querySelector("pre"), title = !!body.querySelector("h1");
  const pictures = Array.from(body.querySelectorAll("img"));
  const sources = new Set(pictures.map(image => sameAddress(image.getAttribute("src") ?? "")));
  const described = new Set(pictures.map(image => image.getAttribute("alt")).filter(Boolean));
  return lines.map(line => {
    // why: only an attribute, a {range} or a file name may follow a fence's language, so a sentence there stays words
    if (code && /^\s*(?:>\s*)*(?:`{3,}|~{3,})[ \t]*[\w+#.-]*(?:[ \t]+(?:[\w-]+=(?:"[^"]*"|'[^']*'|[^\s`]+)|\{[^}`]*\}|[\w./\\-]*\w\.[A-Za-z0-9]{1,8}))*\s*$/.test(line)) return "";
    if (title && /^\s*={2,}\s*$/.test(line)) return "";
    const item = /^\s*(?:>\s*)*(?:\+|(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\])[ \t]+(.*)$/.exec(line)?.[1];
    const words = item === undefined ? "" : joined(withoutInlineSyntax(item));
    const listed = words && items.some(held => held.startsWith(words)) ? item ?? line : line;
    return listed.replace(/!\[([^\]]*)\]\(\s*<?((?:[^\s<>()]|\([^\s()]*\))*)>?(?:\s+"[^"]*")?\s*\)/g,
      (picture, alt: string, source: string) => sources.has(sameAddress(source)) || described.has(alt) ? " " : picture);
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
  const written = withoutLinkedAddresses(plain, links).split("\n");
  if (!lacksLines(pasted, withoutSyntax(written).join("\n"))) return false;
  const body = parse(), wanted = withoutListMarkers(withoutSyntax(withoutMarkdownBlocks(written, body)), listItems(body)), words = wordsOf(body);
  return [pasted, words].every(held => lacksLines(held, wanted)) && lacksLines(words, plain);
}
