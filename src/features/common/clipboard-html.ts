const WHITE = "rgb(255, 255, 255)";
const BLACK = "rgb(0, 0, 0)";

function backgroundOf(element: Element): string {
  const color = (element as Partial<ElementCSSInlineStyle>).style?.backgroundColor ?? "";
  if (color === "white") return WHITE;
  if (color === "black") return BLACK;
  if (/^(transparent|inherit|initial|unset|revert|revert-layer)$/.test(color) || /^rgba\(.*, 0\)$/.test(color)) return "";
  return color;
}

function enclosingBackground(span: HTMLElement): string {
  for (let parent = span.parentElement; parent; parent = parent.parentElement) {
    if (!parent.matches("body, div, p, table, tr, td, th")) continue;
    const color = backgroundOf(parent);
    if (color) return color;
  }
  return "";
}

function uniformDarkBackground(body: Element): string {
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let common = "";
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (!text.nodeValue?.trim()) continue;
    let color = "";
    for (let parent = text.parentElement; parent && parent !== body && !color; parent = parent.parentElement) {
      if (parent.tagName === "SPAN") color = backgroundOf(parent);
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

export function tidyClipboardHtml(body: Element): void {
  body.querySelectorAll("style, script, template, noscript, title, meta, link").forEach(el => el.remove());
  const spans = body.querySelectorAll<HTMLElement>("span[style]");
  if (!spans.length) return;
  const fragmentBackground = uniformDarkBackground(body);
  spans.forEach(span => {
    const wordHighlight = /(?:^|;)\s*mso-highlight\s*:\s*([\w-]+)/i.exec(span.getAttribute("style") ?? "")?.[1];
    if (wordHighlight && !/^(none|auto|transparent)$/i.test(wordHighlight)) {
      span.style.backgroundColor = "yellow";
      return;
    }
    const color = backgroundOf(span);
    if (color && color !== WHITE && color !== (enclosingBackground(span) || fragmentBackground)) return;
    span.style.removeProperty("background");
    span.style.removeProperty("background-color");
  });
}
