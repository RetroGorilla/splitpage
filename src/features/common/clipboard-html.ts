const WHITE = "rgb(255, 255, 255)";
const EMOJI_ONLY = /^(?:(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\uFE0F?\u20E3)(?:\p{Emoji_Modifier}|\uFE0E|\uFE0F|\u200D|[\u{E0020}-\u{E007F}])*)+$/u;

// why: many pages draw an emoji as a picture and keep the character only in its alt text
export function emojiPicturesToText(body: Element): void {
  body.querySelectorAll("img[alt]:not([data-blob])").forEach(image => {
    const alt = image.getAttribute("alt") ?? "";
    if (EMOJI_ONLY.test(alt)) (image.closest("picture") ?? image).replaceWith(alt);
  });
}

function backgroundOf(element: Element, namedColors: Map<string, string>): string {
  const color = (element as Partial<ElementCSSInlineStyle>).style?.backgroundColor ?? "";
  if (/^(transparent|currentcolor|inherit|initial|unset|revert|revert-layer)$/.test(color) ||
    /^rgba\(.*, 0\)$/.test(color) || /\/ 0\)$/.test(color)) return "";
  if (!/^[a-z]+$/.test(color)) return color;
  const known = namedColors.get(color);
  if (known !== undefined) return known;
  const sample = document.createElement("span");
  sample.hidden = true;
  sample.style.backgroundColor = color;
  // why: The inert clipboard document has no view for resolving named CSS colors.
  document.body.append(sample);
  try {
    const resolved = window.getComputedStyle(sample).backgroundColor || color;
    namedColors.set(color, resolved);
    return resolved;
  } finally {
    sample.remove();
  }
}

function enclosingBackground(span: HTMLElement, namedColors: Map<string, string>): string {
  for (let parent = span.parentElement; parent; parent = parent.parentElement) {
    if (!parent.matches("body, div, p, table, tr, td, th")) continue;
    const color = backgroundOf(parent, namedColors);
    if (color) return color;
  }
  return "";
}

function uniformDarkBackground(body: Element, namedColors: Map<string, string>): string {
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let common = "";
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (!text.nodeValue?.trim()) continue;
    let color = "";
    for (let parent = text.parentElement; parent && parent !== body && !color; parent = parent.parentElement) {
      if (parent.tagName === "SPAN") color = backgroundOf(parent, namedColors);
    }
    if (common) {
      if (common !== color) return "";
    } else {
      const channels = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
      if (!channels || !channels.slice(1).every(channel => Number(channel) < 128)) return "";
      common = color;
    }
  }
  return common;
}

const WORD_MARKS = '[class^="Mso"], [class*=" Mso"], [style*="mso-"], o\\:p';
const WORD_COMMENT_DECLARATION = /^(mso-element:comment(-list)?|mso-special-character:comment)$/;
const WORD_COMMENT_TARGET = /^#_mso(com|anchor)_\d+$/;

function fromOfficeEditor(body: Element): boolean {
  return body.querySelector('[id^="docs-internal-guid"], ' + WORD_MARKS) !== null;
}

function isWordComment(element: Element): boolean {
  if (WORD_COMMENT_TARGET.test(element.getAttribute("href") ?? "")) return true;
  return (element.getAttribute("style") ?? "").split(";").some(part => WORD_COMMENT_DECLARATION.test(part.replace(/\s+/g, "").toLowerCase()));
}

function numberHolder(item: Element): Element {
  const first = Array.from(item.childNodes).find(node => node.nodeType === 1 || (node.nodeType === 3 && /[^\t\n\f\r ]/.test(node.nodeValue ?? "")));
  return first?.nodeType === 1 && /^(P|DIV)$/.test((first as Element).tagName) ? numberHolder(first as Element) : item;
}

const BULLET = "• ";
const OWN_BULLET = /^\s*([•‣⁃∙·▪▫■□●○◦]|[-–—]\s)/;
const TYPE_ATTRIBUTE: Readonly<Record<string, string>> = Object.freeze({ "1": "decimal", a: "lower-alpha", A: "upper-alpha", i: "lower-roman", I: "upper-roman" });
const ROMAN: readonly (readonly [number, string])[] = Object.freeze([[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"],
  [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]]);

function declaredListStyle(element: Element): string {
  let style = "";
  for (const declaration of (element.getAttribute("style") ?? "").split(";")) {
    const colon = declaration.indexOf(":");
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).trim().toLowerCase();
    if (colon < 0 || !value) continue;
    if (property === "list-style-type") style = value;
    else if (property === "list-style") style = value.split(/\s+/).find(part => !/^(inside|outside|url\(.*)$/.test(part)) ?? style;
  }
  return style;
}

const COUNTER_MAX = 2147483647;
const WORD_LIST_LABEL = /(?:^|;)\s*mso-list\s*:\s*ignore\s*(;|$)/i;

function listNumber(attribute: string | null): number {
  const n = Number.parseInt(attribute ?? "", 10);
  // why: browsers keep list numbers within a 32-bit integer and draw the bound for any number past it
  return Number.isNaN(n) ? NaN : Math.min(COUNTER_MAX, Math.max(-COUNTER_MAX - 1, n));
}

function isWordListLabel(element: Element): boolean {
  return element.tagName === "SPAN" && WORD_LIST_LABEL.test(element.getAttribute("style") ?? "");
}

function startsWithWordListLabel(holder: Element): boolean {
  const walker = holder.ownerDocument.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (!/[^\t\n\f\r ]/.test(text.nodeValue ?? "")) continue;
    for (let parent = text.parentElement; parent && parent !== holder; parent = parent.parentElement) {
      if (isWordListLabel(parent)) return true;
    }
    return false;
  }
  return false;
}

function typeAttribute(element: Element): string {
  const type = element.getAttribute("type") ?? "";
  return TYPE_ATTRIBUTE[type] ?? (/^(disc|circle|square)$/i.test(type) ? type.toLowerCase() : "");
}

function counterText(n: number, style: string): string {
  const upper = style.startsWith("upper-");
  let text = "";
  if (/^(lower|upper)-(alpha|latin)$/.test(style) && n > 0) {
    for (let rest = n; rest > 0; rest = Math.floor((rest - 1) / 26)) text = String.fromCharCode(97 + (rest - 1) % 26) + text;
  } else if (/^(lower|upper)-roman$/.test(style) && n > 0 && n < 4000) {
    let rest = n;
    for (const [worth, numeral] of ROMAN) for (; rest >= worth; rest -= worth) text += numeral;
  } else {
    return String(n);
  }
  return upper ? text.toUpperCase() : text;
}

function listItemNumbers(list: Element): (readonly [item: Element, number: number])[] {
  const ordered = list.tagName === "OL";
  const items = Array.from(list.children).filter(item => item.tagName === "LI");
  const step = ordered && list.hasAttribute("reversed") ? -1 : 1;
  const start = ordered ? listNumber(list.getAttribute("start")) : NaN;
  let next = (Number.isFinite(start) ? start : step < 0 ? items.length : 1) - step;
  return items.map(item => {
    const value = ordered ? listNumber(item.getAttribute("value")) : NaN;
    next = Number.isFinite(value) ? value : next + step;
    return [item, next];
  });
}

export function listItemLabels(body: Element): Map<Element, string[]> {
  return new Map(Array.from(body.querySelectorAll("ul, ol")).flatMap(list => listItemNumbers(list).map(([item, number]) =>
    [item, ["decimal", "lower-alpha", "lower-roman"].map(style => counterText(number, style))] as const)));
}

function markListItems(body: Element): void {
  body.querySelectorAll("ul, ol").forEach(list => {
    const ordered = list.tagName === "OL";
    const listStyle = declaredListStyle(list) || typeAttribute(list) || (ordered ? "decimal" : "disc");
    listItemNumbers(list).forEach(([item, number]) => {
      const style = declaredListStyle(item) || typeAttribute(item) || listStyle;
      const counted = /^(decimal|(lower|upper)-(alpha|latin|roman))$/.test(style) || ordered && !/^(disc|circle|square)$/.test(style);
      const holder = numberHolder(item);
      const text = holder.textContent ?? "";
      const label = counted ? counterText(number, style) : "";
      if (style !== "none" && !startsWithWordListLabel(holder) && (counted ? /^\s*([0-9A-Za-z]+)[.)]\s/.exec(text)?.[1] !== label : !OWN_BULLET.test(text))) {
        holder.prepend(counted ? label + ". " : BULLET);
      }
    });
  });
}

function fontFamilyOf(element: Element): string {
  return /(?:^|;)\s*font-family\s*:\s*["']?([^;"']*)/i.exec(element.getAttribute("style") ?? "")?.[1]?.trim().toLowerCase() ?? "";
}

function bulletWordLists(body: Element): void {
  body.querySelectorAll('span[style*="mso-list"]').forEach(marker => {
    if (!isWordListLabel(marker)) return;
    const glyph = (marker.textContent ?? "").replace(/\s+/g, "");
    let font = "";
    for (let parent = marker.parentElement; parent && !font && parent.tagName === "SPAN"; parent = parent.parentElement) font = fontFamilyOf(parent);
    const symbolDigit = font === "symbol" && /^[0-9]$/.test(glyph);
    // why: Word stores bullets as Symbol or Wingdings codes that only that font draws as bullets.
    if (/^(symbol|wingdings)$/.test(font) && glyph.length === 1 && !symbolDigit || font === "courier new" && glyph === "o") marker.textContent = BULLET;
  });
}

export function tidyClipboardHtml(body: Element, listLabels = true): boolean {
  if (listLabels) markListItems(body);
  bulletWordLists(body);
  body.querySelectorAll("style, script, template, noscript, title, meta, link").forEach(el => el.remove());
  let wordComments = false;
  if (body.querySelector(WORD_MARKS)) {
    body.querySelectorAll("[style], [href]").forEach(el => {
      if (!isWordComment(el)) return;
      el.remove();
      wordComments = true;
    });
  }
  tidyBackgrounds(body);
  return wordComments;
}

function tidyBackgrounds(body: Element): void {
  const spans = body.querySelectorAll<HTMLElement>("span[style]");
  if (!spans.length) return;
  const namedColors = new Map<string, string>();
  // why: Docs and Word only put a background on a run when the author highlighted it, so one dark colour on every
  // run from them is a highlight, not the page colour.
  const fragmentBackground = fromOfficeEditor(body) ? "" : uniformDarkBackground(body, namedColors);
  spans.forEach(span => {
    const wordHighlight = /(?:^|;)\s*mso-highlight\s*:\s*([\w-]+)/i.exec(span.getAttribute("style") ?? "")?.[1];
    if (wordHighlight && !/^(none|auto|transparent)$/i.test(wordHighlight)) {
      span.style.backgroundColor = "yellow";
      return;
    }
    const color = backgroundOf(span, namedColors);
    if (color && color !== WHITE && color !== (enclosingBackground(span, namedColors) || fragmentBackground)) return;
    span.style.removeProperty("background");
    span.style.removeProperty("background-color");
  });
}
