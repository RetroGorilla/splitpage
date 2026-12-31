import type { AccountScriptRow, AccountScriptsPort, AccountScriptsView, NewTabPorts } from "./ports.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import { addListener } from "../common/listeners.ts";
import { formatRecentWhen } from "./recent-when.ts";
import { drawRows } from "./rows.ts";
import { createScriptMenu, scriptMenuItems } from "./script-menu.ts";

const ROLES = { owner: "", editor: "Editor", viewer: "Viewer" };

function rowHtml(row: AccountScriptRow, offline: boolean): string {
  const title = row.title || "Untitled Script";
  const away = offline && row.openId === null;
  const note = away ? "Needs a connection" : row.level === null ? "Only on this device" : ROLES[row.level];
  const when = row.at === null ? "" : formatRecentWhen(row.at);
  return '<div class="newtab-recent"><button type="button" class="newtab-recent-open" data-row="' + escapeHtml(row.key) + '" ' +
    (away ? 'aria-disabled="true"' : row.openId === null
      ? 'data-newtab-action="join-account-script" data-script="' + escapeHtml(row.key) + '"'
      : 'data-newtab-action="open-recent" data-shared data-file-id="' + escapeHtml(row.openId) + '"') + '>' +
    '<svg class="nt-icon newtab-recent-icon" aria-hidden="true"><use href="#i-file"/></svg>' +
    '<span class="newtab-recent-text"><span class="newtab-recent-title">' + escapeHtml(title) + '</span>' +
    (note ? '<span class="newtab-shared-meta">' + note + '</span>' : "") + '</span>' +
    (when ? '<span class="newtab-recent-when">' + escapeHtml(when) + '</span>' : "") + '</button>' +
    (scriptMenuItems(row, offline).length ? '<button type="button" class="newtab-recent-forget" data-script-menu="' + escapeHtml(row.key) + '" ' +
      'data-row="menu:' + escapeHtml(row.key) + '" aria-haspopup="menu" aria-expanded="false" title="More" aria-label="More actions for ' +
      escapeHtml(title) + '"><svg class="nt-icon" aria-hidden="true"><use href="#i-more"/></svg></button>' : "") + '</div>';
}

export function createAccountScripts({ source, main, shown, changed, notices, confirm }: Pick<NewTabPorts, "notices" | "confirm"> & {
  readonly source: AccountScriptsPort;
  readonly main: HTMLElement;
  readonly shown: () => boolean;
  readonly changed: () => void;
}) {
  main.insertAdjacentHTML("afterbegin", '<section class="newtab-recents" id="newtab-shared" aria-labelledby="newtab-shared-label" hidden>' +
    '<div class="newtab-recents-head"><h3 class="newtab-label" id="newtab-shared-label">Shared scripts</h3>' +
    '<input type="search" class="newtab-shared-search" id="newtab-shared-search" placeholder="Search" aria-label="Search shared scripts"></div>' +
    '<p class="newtab-shared-note" id="newtab-shared-note" role="status"></p>' +
    '<div class="newtab-recents-list" id="newtab-shared-list"></div></section>');
  const section = main.firstElementChild as HTMLElement;
  const search = section.querySelector("input") as HTMLInputElement;
  const note = section.querySelector("[role=status]") as HTMLElement;
  const list = section.querySelector("#newtab-shared-list") as HTMLElement;
  let view: AccountScriptsView | null = null;
  let turn = 0;
  let disposed = false;
  const menu = createScriptMenu({ source, section, list, notices, confirm, refresh,
    row: key => view?.scripts.find(row => row.key === key), offline: () => view?.offline === true });

  function draw() {
    section.hidden = !view;
    main.classList.toggle("has-shared", !!view);
    if (!view) { drawRows(list, ""); menu.sync(); return; }
    const { scripts, offline } = view;
    search.hidden = !scripts.length;
    const wanted = search.value.trim().toLowerCase();
    const found = scripts.filter(row => (row.title || "Untitled Script").toLowerCase().includes(wanted));
    const said = scripts.length && !found.length ? "No shared scripts match." : offline ? "Offline. This is the list from your last visit." : "";
    if (note.textContent !== said) note.textContent = said;
    drawRows(list, scripts.length ? found.map(row => rowHtml(row, offline)).join("") :
      '<div class="newtab-recents-empty">Nothing shared yet. Scripts you share or join show up here.</div>');
    menu.sync();
  }

  async function refresh() {
    if (disposed) return;
    const mine = ++turn;
    await source.load(next => {
      if (mine !== turn) return;
      view = next;
      draw();
      changed();
    }).catch(() => {});
  }

  const refreshShown = () => { if (shown() && document.visibilityState !== "hidden") void refresh(); };
  const stops = [
    addListener(search, "input", draw),
    addListener(window, "online", refreshShown),
    addListener(document, "visibilitychange", refreshShown),
    source.onAccountChange(refreshShown)
  ];

  return {
    refresh,
    showing: () => view !== null,
    closeMenu: () => menu.close(true),
    clearSearch(target: EventTarget | null): boolean {
      if (target !== search || !search.value) return false;
      search.value = "";
      draw();
      return true;
    },
    dispose() {
      disposed = true;
      turn++;
      menu.dispose();
      for (const stop of stops) stop();
      main.classList.remove("has-shared");
      section.remove();
    }
  };
}
