import { cellLinkPopoverHtml, writerToolbarButtonsHtml } from "../common/editable-cell.ts";

export function mountFlowTopbar(window: Window): { refresh: () => void; dispose: () => void } {
  const document = window.document;
  const body = document.body;
  const writer = document.getElementById("writer");
  const row = document.querySelector<HTMLElement>(".topbar-row");
  const title = document.getElementById("writer-title");
  const mainTitle = document.getElementById("doc-title");
  if (!writer || !row || !title || !mainTitle) return { refresh: () => {}, dispose: () => {} };
  const titleHome = document.createTextNode("");
  title.before(titleHome);
  const bar = document.querySelector<HTMLElement>(".writer-bar");
  const stats = document.querySelector(".writer-stats");
  const statsHome = document.createTextNode("");
  stats?.before(statsHome);
  let tools: HTMLElement | null = null;
  let active = true;
  let bottom = "";

  function restoreControls(): void {
    if (title) titleHome.after(title);
    tools?.remove();
    tools = null;
    if (stats) statsHome.after(stats);
    body.classList.remove("writer-flow-bar", "writer-flow-open", "flow-seg-bar");
    body.style.removeProperty("--writer-topbar-bottom");
    bottom = "";
  }

  function measure(): void {
    if (!active) return;
    const value = row?.getBoundingClientRect().bottom + "px";
    if (value === bottom) return;
    bottom = value;
    body.style.setProperty("--writer-topbar-bottom", value);
  }

  function sync(): void {
    if (!active) return;
    const open = writer?.hidden === false;
    body.classList.add("writer-flow-bar", "flow-seg-bar");
    body.classList.toggle("writer-flow-open", open);
    if (!tools && bar) {
      tools = document.createElement("div");
      tools.className = "writer-format";
      tools.setAttribute("role", "toolbar");
      tools.setAttribute("aria-label", "Text formatting");
      tools.innerHTML = writerToolbarButtonsHtml();
      tools.querySelectorAll("button").forEach(button => button.classList.add("wr-fmt"));
      bar.prepend(tools);
      tools.insertAdjacentHTML("beforeend", cellLinkPopoverHtml());
      if (stats) bar.append(stats);
    }
    if (title && mainTitle && title.parentElement !== mainTitle.parentElement) mainTitle.before(title);
    measure();
  }

  sync();
  return { refresh: sync, dispose: () => {
    if (!active) return;
    active = false;
    restoreControls();
    statsHome.remove();
    titleHome.remove();
  } };
}
