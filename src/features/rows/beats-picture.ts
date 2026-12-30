export interface PicturedBeat {
  readonly node: Element;
  readonly box: DOMRect;
}

interface BeatsPicture {
  readonly frame: HTMLElement;
  readonly content: HTMLElement;
}

const LIVE_ATTRIBUTES = ["id", "name", "tabindex", "contenteditable", "draggable", "autofocus", "for"] as const;
const COUNTED_COMMENTS = ".cmt-anchor:not(.resolved, .stray)";

const PAGE = "beats-page";

let sheet: CSSStyleSheet | null = null;

function pageStyles(): CSSStyleSheet {
  if (sheet) return sheet;
  sheet = new CSSStyleSheet();
  // why: :root matches nothing in a shadow tree, so the outer copy stands in for it with the page's own settings
  sheet.replaceSync(Array.from(document.querySelectorAll("style"), style => style.textContent).join("\n").replaceAll(":root[", `.${PAGE}[`) +
    "\n* { animation: none !important; transition: none !important; }");
  return sheet;
}

function commentsBefore(rowsEl: Element, node: Element): number {
  let count = 0;
  for (const anchor of rowsEl.querySelectorAll(COUNTED_COMMENTS)) {
    if (!(anchor.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
    count++;
  }
  return count;
}

export function copyBeats(beats: readonly PicturedBeat[], top: number, rowsEl: Element): HTMLElement {
  const copies = document.createElement("div");
  copies.style.counterReset = `cmt-marker ${beats[0] ? commentsBefore(rowsEl, beats[0].node) : 0}`;
  for (const { node, box } of beats) {
    const copy = node.cloneNode(true) as HTMLElement;
    for (const part of [copy, ...copy.querySelectorAll("*")]) for (const name of LIVE_ATTRIBUTES) part.removeAttribute(name);
    for (const image of copy.querySelectorAll("img")) image.decoding = "sync";
    Object.assign(copy.style, {
      position: "absolute", boxSizing: "border-box", margin: "0", left: `${box.left}px`, top: `${box.top - top}px`,
      width: `${box.width}px`, height: `${box.height}px`
    });
    copies.append(copy);
  }
  return copies;
}

function shell(id: string, from: Element | null): HTMLElement {
  const el = document.createElement("div");
  if (from instanceof HTMLElement) { el.className = from.className; el.style.cssText = from.style.cssText; }
  el.id = id;
  el.style.display = "contents";
  return el;
}

// why: a copy of a beat in the page would answer the app's own selectors, so it lives in a closed shadow tree
export function beatsPicture(rowsEl: Element, top: number, height: number): BeatsPicture {
  const frame = document.createElement("div"), content = document.createElement("div");
  frame.setAttribute("inert", "");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = `position:fixed;left:0;right:0;top:${top}px;height:${height}px;margin:0;overflow:hidden;pointer-events:none`;
  content.style.cssText = "position:absolute;inset:0";
  const root = shell("root", rowsEl.parentElement), rows = shell("rows", rowsEl);
  root.classList.add(PAGE);
  for (const { name, value } of document.documentElement.attributes) if (name.startsWith("data-")) root.setAttribute(name, value);
  rows.append(content);
  root.append(rows);
  const shadow = frame.attachShadow({ mode: "closed" });
  shadow.adoptedStyleSheets = [pageStyles()];
  shadow.append(root);
  return { frame, content };
}
