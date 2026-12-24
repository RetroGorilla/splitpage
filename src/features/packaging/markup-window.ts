import { element } from "./parts.ts";

const TOOLS: readonly [string, string, string, string][] = [
  ["pen", "i-pen", "Pen", "P"],
  ["highlight", "i-highlight", "Highlighter", "H"],
  ["text", "i-text", "Text", "T"],
  ["eraser", "i-eraser", "Eraser", "E"]
];

function svgUse(document: Document, id: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "#" + id);
  svg.append(use);
  return svg;
}

function toolButton(document: Document, act: string, label: string, extra: Record<string, string>, content: Node | string): HTMLButtonElement {
  const button = element(document, "button", "annotate-btn");
  button.type = "button";
  button.dataset.aact = act;
  Object.keys(extra).forEach(function (key) { button.setAttribute(key, extra[key] as string); });
  button.setAttribute("aria-label", label);
  button.title = label;
  button.append(content);
  return button;
}

function group(document: Document, label: string, className = "annotate-group"): HTMLElement {
  const g = element(document, "div", className);
  g.setAttribute("role", "group");
  g.setAttribute("aria-label", label);
  return g;
}

export function markupWindow(document: Document) {
  const modal = element(document, "div", "modal-backdrop annotate-overlay pk-markup");
  modal.hidden = true;
  const panel = element(document, "div", "modal-panel annotate-panel pk-markup-panel");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  const bar = element(document, "div", "annotate-bar");
  const title = element(document, "h2", "annotate-title", "Mark up thumbnail");
  title.id = "pk-markup-title";
  panel.setAttribute("aria-labelledby", title.id);
  const tools = element(document, "div", "annotate-tools");
  const toolGroup = group(document, "Tool");
  TOOLS.forEach(function ([tool, iconId, label, key]) {
    const b = toolButton(document, "tool", label, { "data-tool": tool, "aria-pressed": tool === "pen" ? "true" : "false", "aria-keyshortcuts": key }, svgUse(document, iconId));
    b.title = label + " (" + key + ")";
    toolGroup.append(b);
  });
  const swatches = group(document, "Colour", "annotate-group annotate-swatches");
  const sizes = group(document, "Size");
  ["Small", "Medium", "Large"].forEach(function (label, i) {
    const b = toolButton(document, "size", label, { "data-size": String(i), "aria-pressed": i === 1 ? "true" : "false" }, label.charAt(0));
    b.classList.add("annotate-size");
    sizes.append(b);
  });
  const history = group(document, "History");
  history.append(
    toolButton(document, "undo", "Undo", {}, svgUse(document, "i-undo")),
    toolButton(document, "redo", "Redo", {}, svgUse(document, "i-redo")),
    toolButton(document, "clear", "Take every mark of yours away", {}, "Clear all"));
  history.lastElementChild?.classList.add("annotate-clear");
  tools.append(toolGroup, swatches, sizes, history);
  const end = element(document, "div", "annotate-end");
  const cancelButton = element(document, "button", "btn", "Cancel");
  cancelButton.type = "button";
  cancelButton.dataset.aact = "cancel";
  const doneButton = element(document, "button", "btn btn-accent", "Done");
  doneButton.type = "button";
  doneButton.dataset.aact = "done";
  end.append(cancelButton, doneButton);
  bar.append(title, tools, end);
  const body = element(document, "div", "pk-markup-body");
  const stage = element(document, "div", "annotate-stage");
  const frame = element(document, "div", "annotate-frame");
  frame.dataset.tool = "pen";
  const img = element(document, "img", "annotate-img");
  img.alt = "";
  img.draggable = false;
  const under = element(document, "canvas", "annotate-canvas pk-markup-others");
  under.setAttribute("aria-hidden", "true");
  const canvas = element(document, "canvas", "annotate-canvas");
  frame.append(img, under, canvas);
  const status = element(document, "p", "annotate-status");
  status.setAttribute("role", "status");
  stage.append(frame, status);
  const side = element(document, "div", "pk-markup-side");
  const noteLabel = element(document, "label", "pk-markup-label", "Notes");
  const note = element(document, "textarea", "pk-markup-note");
  note.id = "pk-markup-note";
  note.maxLength = 2000;
  note.rows = 6;
  note.placeholder = "What should change in this thumbnail?";
  noteLabel.htmlFor = note.id;
  const othersLine = element(document, "p", "pk-markup-others-list");
  side.append(noteLabel, note, othersLine);
  body.append(stage, side);
  panel.append(bar, body);
  modal.append(panel);
  document.body.append(modal);
  return { modal, title, swatches, cancelButton, doneButton, stage, frame, img, under, canvas, status, note, othersLine };
}
