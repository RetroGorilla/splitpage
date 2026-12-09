const WHITE = "rgb(255, 255, 255)";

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

function numberOrderedLists(body: Element): void {
  body.querySelectorAll("ol").forEach(list => {
    const items = Array.from(list.children).filter(item => item.tagName === "LI");
    const step = list.hasAttribute("reversed") ? -1 : 1;
    const start = Number.parseInt(list.getAttribute("start") ?? "", 10);
    let next = Number.isFinite(start) ? start : step < 0 ? items.length : 1;
    items.forEach(item => {
      const value = Number.parseInt(item.getAttribute("value") ?? "", 10);
      if (Number.isFinite(value)) next = value;
      const holder = numberHolder(item);
      if (!/^\s*\d+[.)]\s/.test(holder.textContent ?? "")) holder.prepend(next + ". ");
      next += step;
    });
  });
}

export function tidyClipboardHtml(body: Element): void {
  numberOrderedLists(body);
  body.querySelectorAll("style, script, template, noscript, title, meta, link").forEach(el => el.remove());
  if (body.querySelector(WORD_MARKS)) body.querySelectorAll("[style], [href]").forEach(el => { if (isWordComment(el)) el.remove(); });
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
