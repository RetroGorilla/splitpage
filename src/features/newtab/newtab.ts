import type { NewTabPorts, NewTabMount } from "./ports.ts";
import type { DocumentRow, ValidatedDocument } from "../../core/document/validated.ts";
import { formatDuration } from "../../core/production/timing.ts";
import { DEFAULT_WPM } from "../../core/document/timing.ts";
import { SCHEMA_VERSION } from "../../core/document/fields.ts";
import { createAccountScripts } from "./account-scripts.ts";
import { drawRows } from "./rows.ts";
import { formatRecentWhen } from "./recent-when.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import { NO_DESTINATION } from "../../application/transitions/ports.ts";
import { fileKindFromName } from "../../../shared/file-names.ts";
import { isFileDrag } from "../common/dom.ts";
import { addListener } from "../common/listeners.ts";
import { openRecentInTab } from "../common/recent-file.ts";
import { everyOverlayBut, inFront } from "../../application/screen.ts";
import type { DesktopWireRecent } from "../../../shared/desktop-contract.d.ts";
import { sharedScriptKey } from "../../../shared/shared-script.ts";


type RecentEntry = DesktopWireRecent;

type StarterState = {
  readonly wordsPerMinute?: number;
  readonly rows: readonly Pick<DocumentRow, "audioText">[];
};

type NewTabWindow = Window & {
  __splitpageNoNewTab?: boolean;
  __newTab?: {
    open: () => void;
    isOpen: () => boolean;
    eligible: () => Promise<boolean>;
    blankState: () => ValidatedDocument | null;
    starterIds: () => string[];
    starterState: (id: string) => ValidatedDocument | null;
    refreshRecents: () => Promise<void>;
  };
};

let ports: NewTabPorts;
((() => { (ports as unknown) = null; }) satisfies (() => void))();
let activeMount: object | null = null;
const listeners: Array<() => void> = [];

let newTabPageShown = false;
let openedOver: { readonly focus: Element | null } | null = null;
let accountList: ReturnType<typeof createAccountScripts> | null = null;
let recentEntries: RecentEntry[] = [];

function newTabPageEl() { return document.getElementById("newtab-page"); }

function newTabSuppressed() {
  return (window as NewTabWindow).__splitpageNoNewTab === true;
}

function openNewTabPage(overScript = false) {
  const el = newTabPageEl();
  if (!el || newTabPageShown) return;
  newTabPageShown = true;
  openedOver = overScript ? { focus: document.activeElement } : null;
  const dismiss = el.querySelector('[data-newtab-action="dismiss"]');
  if (dismiss) dismiss.textContent = overScript ? "Back to your script" : "Look at the example script";
  el.hidden = false;
  document.documentElement.classList.add("is-newtab-open");
  updateDesktopPitch();
  document.addEventListener("keydown", onNewTabKeydown, true);
  const first = el.querySelector<HTMLElement>('[data-newtab-action="new"]');
  if (first) first.focus();
  refreshRecents();
}

function closeNewTabPage() {
  const el = newTabPageEl();
  if (!newTabPageShown) return;
  newTabPageShown = false;
  openedOver = null;
  if (el) el.hidden = true;
  document.documentElement.classList.remove("is-newtab-open");
  setDropHover(false);
  document.removeEventListener("keydown", onNewTabKeydown, true);
}

function dismissNewTabPage() {
  const focus = openedOver?.focus;
  closeNewTabPage();
  if (focus?.isConnected) (focus as HTMLElement).focus({ preventScroll: true });
}

function onNewTabKeydown(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  if (inFront(everyOverlayBut("newtab"), ports.screen())) return;
  if (accountList?.closeMenu() || accountList?.clearSearch(e.target)) { e.stopPropagation(); e.preventDefault(); return; }
  e.stopPropagation();
  e.preventDefault();
  dismissNewTabPage();
}

function usualPackaging() {
  const ending = ports.preferences.usualEnding();
  return ending ? { packaging: { publish: { ending } } } : {};
}

function blankDocumentState() {
  return ports.prepareDocument({
    ...usualPackaging(),
    title: "Untitled Script",
    rows: [{ id: ports.ids.id("r"), visualText: "", imageRef: null, audioText: "" }],
    wordsPerMinute: ports.preferences.defaultWpm()
  });
}

function starterDocumentState(id: string | null) {
  const starter = ports.findStarter(id as string);
  return starter ? ports.prepareDocument(JSON.parse(JSON.stringify(starter.state))) : null;
}

function adoptNewDocument(next: ValidatedDocument, reason: string, written = false) {
  const shared = ports.collaboration.snapshot().active;
  if (ports.entry.replacing()) return false;
  const over = openedOver !== null;
  const leaves = over || ports.place.home().kind === "file" || ports.place.home().kind === "import";
  ports.resetProductionPanel();
  const { kept } = ports.transitions.startNew({ from: { document: next }, reason: reason, destination: leaves ? NO_DESTINATION : undefined,
    ...(written ? { baseline: null } : {}), ...(over ? { keep: "Before starting a new script", carry: true } : {}) });
  ports.saving.confirmSavedNow();
  if (typeof ports.syncIdentity === "function") ports.syncIdentity();
  closeNewTabPage();
  if (over) {
    const mounted = activeMount;
    void kept.then(function (stored) {
      if (activeMount === mounted) ports.notices.show((stored ? "New script — the one before is in Version history." : "New script.") +
        (shared ? " The shared script is still in the list of shared scripts." : ""), "ok");
    });
  }
  return true;
}

function startNewDocument(makeState: () => ValidatedDocument | null, reason: string): Promise<boolean> {
  const mounted = activeMount;
  const ready = ports.document.current() ? null : ports.startup.ready();
  if (ready) {
    return ready.then(function () { return activeMount === mounted ? startNewDocument(makeState, reason) : false; });
  }
  const next = makeState();
  if (!next) return Promise.resolve(false);
  return Promise.resolve(adoptNewDocument(next, reason));
}

function startBlankScript() {
  return startNewDocument(blankDocumentState, "startBlankScript: a new blank document");
}

function startStarterScript(id: string | null) {
  return startNewDocument(function () { return starterDocumentState(id); },
    "startStarterScript: a new document from the " + id + " starter");
}

function openPasteAsNewDocument() {
  if (ports.entry.before()) return;
  const mounted = activeMount;
  ports.importText({
    intoNewDocument: function (rows, scan) {
      if (activeMount !== mounted) return;
      const next = ports.prepareDocument({ ...usualPackaging(), schema: SCHEMA_VERSION, title: "Untitled Script", rows: rows,
        wordsPerMinute: ports.preferences.defaultWpm() });
      scan(next);
      return adoptNewDocument(next, "newtab paste: a new document from pasted text", true);
    }
  });
}

async function newTabOpenFile() {
  const mounted = activeMount, before = ports.place.home();
  await ports.openFile();
  if (activeMount !== mounted || (openedOver && ports.place.home() === before)) return;
  if (ports.place.home().kind === "import" || ports.place.home().kind === "file") closeNewTabPage();
}

function setDropHover(on: boolean) {
  const zone = document.getElementById("newtab-drop");
  if (zone) zone.classList.toggle("is-over", !!on);
}

type DroppedItem = DataTransferItem & { readonly getAsFileSystemHandle?: () => Promise<{ readonly kind: string } | null> };

// why: the browser empties the dropped items once the drop event returns, so this must be asked during it
function droppedHandle(data: DataTransfer) {
  const item: DroppedItem | undefined = Array.from(data.items ?? []).find(function (i) { return i.kind === "file"; });
  return item?.getAsFileSystemHandle?.().then(function (found) { return found?.kind === "file" ? found : null; },
    function () { return null; });
}

function newTabOpenDropped(data: DataTransfer) {
  const file = data.files && data.files[0];
  if (!file) return Promise.resolve(false);
  if (!(fileKindFromName(file.name) as unknown)) {
    ports.notices.show("Splitpage opens .md, .splitpage, .docx, .txt and .csv files — " +
      file.name + " isn't one of them.", "warn");
    return Promise.resolve(false);
  }
  const mounted = activeMount, protection = ports.openingActivity.protect();
  const open = function (handle: unknown) {
    return activeMount === mounted ? ports.opening.open({ kind: "file", file: file, handle: handle, protection }) : false;
  };
  if (ports.desktop()) return ports.openDroppedFile(file).then(function (opened) { return opened || open(null); });
  const held = droppedHandle(data);
  return held ? held.then(open) : open(null);
}

function starterBeatSeconds(state: StarterState) {
  const wpm = state.wordsPerMinute || DEFAULT_WPM;
  return state.rows.map(function (row) { return ports.text.productionReaders.wordCount(row.audioText) / wpm * 60; });
}

function starterPreviewHtml(state: StarterState) {
  const secs = starterBeatSeconds(state);
  const total = secs.reduce(function (n, s) { return n + s; }, 0);
  return '<span class="newtab-preview" aria-hidden="true">' +
    '<span class="newtab-preview-bar">' + secs.map(function (s) {
      return '<i style="flex-grow:' + Math.max(1, Math.round(s)) + '"></i>';
    }).join("") + '</span>' +
    '<span class="newtab-preview-time">' + escapeHtml(formatDuration(total)) + '</span>' +
  '</span>';
}

function renderStarterCards() {
  const cards = document.getElementById("newtab-cards");
  if (!cards || cards.querySelector('[data-newtab-action="starter"]')) return;
  cards.insertAdjacentHTML("beforeend", ports.starters.map(function (s) {
    const beats = s.state.rows.length;
    return '<button type="button" class="newtab-card" data-newtab-action="starter" data-starter="' + escapeHtml(s.id) + '">' +
      '<strong class="newtab-card-name">' + escapeHtml(s.name) + '</strong>' +
      '<span class="newtab-card-desc">' + escapeHtml(s.desc) + '</span>' +
      '<span class="newtab-card-meta">' +
        '<span class="newtab-card-doc">' + escapeHtml(s.state.title) + '</span>' +
        '<span aria-hidden="true">·</span>' +
        '<span class="newtab-card-count">' + beats + (beats === 1 ? ' beat' : ' beats') + '</span>' +
      '</span>' +
      starterPreviewHtml(s.state as unknown as StarterState) +
    '</button>';
  }).join(""));
}

function updateDesktopPitch() {
  const pitch = document.getElementById("newtab-desktop");
  if (!pitch) return;
  pitch.hidden = !ports.desktopDownload.offered();
  const link = document.getElementById("newtab-desktop-link");
  if (link && ports.desktopDownload.offered()) (link as HTMLAnchorElement).href = ports.desktopDownload.url();
}

function recentsSupported() {
  return !!(ports.desktop() && ports.recents.available());
}

function renderContinue(entry: RecentEntry | null) {
  const row = document.getElementById("newtab-continue");
  const sub = document.querySelector<HTMLElement>("#newtab-page .newtab-sub");
  const btn = document.getElementById("newtab-continue-btn");
  if (!row || !btn) return;
  const has = !!(entry && entry.fileId);
  row.hidden = !has;
  if (sub) sub.hidden = !has;
  if (!has) { btn.setAttribute("data-file-id", ""); return; }
  const title = (entry as RecentEntry).title || (entry as RecentEntry).name;
  (document.getElementById("newtab-continue-title") as HTMLElement).textContent = title;
  (document.getElementById("newtab-continue-when") as HTMLElement).textContent = formatRecentWhen((entry as RecentEntry).at);
  btn.setAttribute("data-file-id", (entry as RecentEntry).fileId);
  btn.toggleAttribute("data-shared", entry?.shared === true);
  btn.setAttribute("aria-label", "Continue " + title);
  btn.title = (entry as RecentEntry).name;
}

function renderRecents(all: RecentEntry[]) {
  recentEntries = all;
  const browser = ports.desktop() ? undefined : ports.browserSharedScripts;
  const listed = accountList?.showing() === true;
  const entries = listed ? all.filter(entry => !entry.shared) : all;
  const col = document.getElementById("newtab-recents");
  const list = document.getElementById("newtab-recents-list");
  const main = document.querySelector("#newtab-page .newtab-main");
  if (!col || !list) return;
  col.hidden = !!browser && !entries.length;
  main?.classList.toggle("has-recents", !col.hidden);
  renderContinue(browser ? null : all[0] ?? null);
  const clear = document.getElementById("newtab-recents-clear");
  if (clear) clear.hidden = !!browser || !entries.length;
  const heading = document.getElementById("newtab-recents-label");
  if (heading) heading.textContent = browser?.heading ?? (listed ? "Recent on this computer" : "Recent");
  if (!entries.length) {
    drawRows(list, '<div class="newtab-recents-empty">Nothing yet — what you open shows up here.</div>');
    return;
  }
  drawRows(list, (browser ? '<p class="newtab-recent-meta">' + escapeHtml(browser.storageNotice) + '</p>' : '') +
    entries.map(function (r) {
    const when = formatRecentWhen(r.at);
    const title = r.title || r.name;
    return '<div class="newtab-recent">' +
      '<button type="button" class="newtab-recent-open" data-newtab-action="open-recent" ' +
        'data-row="' + escapeHtml(r.fileId) + '" data-file-id="' + escapeHtml(r.fileId) + '" title="' + escapeHtml(r.name) + '"' + (r.shared ? ' data-shared' : '') + '>' +
        '<svg class="nt-icon newtab-recent-icon" aria-hidden="true"><use href="#i-file"/></svg>' +
        '<span class="newtab-recent-text">' +
          '<span class="newtab-recent-title">' + escapeHtml(title) + '</span>' +
          '<span class="newtab-recent-meta">' + (r.shared ? '<span class="recent-shared-badge">Shared</span>' :
            '<span class="newtab-recent-name">' + escapeHtml(r.name) + '</span>') + '</span>' +
        '</span>' +
        (when ? '<span class="newtab-recent-when">' + escapeHtml(when) + '</span>' : '') +
      '</button>' +
      (browser ? '' : '<button type="button" class="newtab-recent-forget" data-newtab-action="forget-recent" ' +
        'data-row="forget:' + escapeHtml(r.fileId) + '" data-file-id="' + escapeHtml(r.fileId) + '" title="Forget this one" ' +
        'aria-label="Forget ' + escapeHtml(title) + '">' +
        '<svg class="nt-icon" aria-hidden="true"><use href="#i-close"/></svg></button>') +
    '</div>';
  }).join(""));
}

async function refreshRecents() {
  await Promise.all([refreshDeviceRecents(), accountList?.refresh()]);
}

async function refreshDeviceRecents() {
  const mounted = activeMount;
  updateDesktopPitch();
  const browser = ports.desktop() ? undefined : ports.browserSharedScripts;
  if (browser) {
    const entries = await browser.list().catch(() => []);
    if (activeMount !== mounted) return;
    renderRecents(entries.map(entry => ({
      fileId: sharedScriptKey(entry), title: entry.title, name: entry.title, at: entry.at, shared: true
    })));
    return;
  }
  if (!recentsSupported()) { renderContinue(null); return; }
  let entries;
  try { entries = await ports.recents.list(); } catch (e) { return; }
  if (activeMount !== mounted) return;
  renderRecents(Array.isArray(entries) ? entries as RecentEntry[] : []);
}

function openRecent(fileId: string | null, shared: boolean): Promise<void> {
  if (fileId && shared && !ports.desktop() && ports.browserSharedScripts) return ports.browserSharedScripts.open(fileId);
  if (!fileId || !recentsSupported() || ports.entry.before()) return Promise.resolve();
  const mounted = activeMount;
  return ports.openingActivity.track(() => openRecentInTab(ports, fileId, shared, () => activeMount === mounted, refreshRecents));
}

function joinAccountScript(key: string | null) {
  if (key && !ports.entry.before()) ports.accountScripts?.join(key);
}

async function forgetRecent(fileId: string | null) {
  const mounted = activeMount;
  if (!fileId || !recentsSupported() || !ports.recents.canRemove()) return;
  let entries;
  try { entries = await ports.recents.remove(fileId); } catch (e) { return; }
  if (activeMount !== mounted) return;
  renderRecents(Array.isArray(entries) ? entries as RecentEntry[] : []);
}

async function clearFileRecents(): Promise<RecentEntry[]> {
  let left = recentEntries;
  for (let file = left.find(entry => !entry.shared); file; file = left.find(entry => !entry.shared)) {
    const { fileId } = file;
    const next = await ports.recents.remove(fileId);
    if (!next || next.some(entry => entry.fileId === fileId)) break;
    left = next;
  }
  return left;
}

async function clearRecents() {
  const mounted = activeMount;
  if (!recentsSupported() || !ports.recents.canClear()) return;
  let entries;
  try { entries = await (accountList?.showing() ? clearFileRecents() : ports.recents.clear()); } catch (e) { return; }
  if (activeMount !== mounted) return;
  renderRecents(Array.isArray(entries) ? entries as RecentEntry[] : []);
}

async function newTabEligibleForAutoShow() {
  const mounted = activeMount;
  if (newTabSuppressed()) return false;
  if (!ports.seedCheck.passes()) return false;
  if (ports.desktop() && ports.draftResume.restorePending()) return false;
  if (ports.place.home().kind === "file") return false;
  if (ports.desktop()) {
    if ((ports.launch.launchIntent() && (ports.launch.launchIntent() as { type: string }).type !== "blank") ||
        ports.launch.hasDraftToRestore()) return false;
  } else {
    let handle;
    try { handle = await ports.lastFile.load(); } catch (e) { handle = null; }
    if (activeMount !== mounted) return false;
    if (handle) return false;
  }
  if (ports.place.home().kind !== "none") return false;
  return true;
}

async function maybeAutoShowNewTabPage() {
  const mounted = activeMount;
  let eligible;
  try { eligible = await newTabEligibleForAutoShow(); } catch (e) { eligible = false; }
  if (eligible && activeMount === mounted) openNewTabPage();
}

export function startNewTab(given: NewTabPorts): NewTabMount {
  ports = given;
  const mounted = {};
  activeMount = mounted;
  let joinButton: HTMLButtonElement | undefined;
  (function wireNewTabPage() {
    const el = newTabPageEl();
    if (!el) return;
    renderStarterCards();
    const main = el.querySelector<HTMLElement>(".newtab-main");
    if (given.accountScripts && main) {
      accountList = createAccountScripts({ source: given.accountScripts, main, notices: given.notices, confirm: given.confirm, shown: () => newTabPageShown,
        changed: () => { if (given.browserSharedScripts || recentsSupported()) renderRecents(recentEntries); } });
    }
    if (given.joinItem) {
      const open = el.querySelector('[data-newtab-action="open"]');
      joinButton = document.createElement("button");
      joinButton.type = "button";
      joinButton.className = "btn-outline newtab-bar-btn";
      joinButton.dataset.newtabAction = given.joinItem.id;
      joinButton.textContent = given.joinItem.label;
      open?.before(joinButton);
    }
    listeners.push(addListener(el, "click", function (e) {
      const target = (e.target as Element).closest("[data-newtab-action]");
      if (!target) return;
      const action = target.getAttribute("data-newtab-action");
      e.preventDefault();
      if (action === "new") startBlankScript();
      else if (action === "starter") startStarterScript(target.getAttribute("data-starter"));
      else if (action === "long-demo") startStarterScript("long-demo");
      else if (action === "open") newTabOpenFile();
      else if (action && action === given.joinItem?.id) ports.actions.invoke(action, "button");
      else if (action === "paste") openPasteAsNewDocument();
      else if (action === "gdoc") ports.actions.invoke("show-gdoc-import", "button");
      else if (action === "dismiss") dismissNewTabPage();
      else if (action === "tour") { closeNewTabPage(); ports.actions.invoke("tour", "button"); }
      else if (action === "open-recent") openRecent(target.getAttribute("data-file-id"), target.hasAttribute("data-shared"));
      else if (action === "join-account-script") joinAccountScript(target.getAttribute("data-script"));
      else if (action === "forget-recent") forgetRecent(target.getAttribute("data-file-id"));
      else if (action === "clear-recents") clearRecents();
    }));

    listeners.push(addListener(el, "dragover", function (e) {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      try { (e.dataTransfer as DataTransfer).dropEffect = "copy"; } catch (err) {}
      setDropHover(true);
    }));
    listeners.push(addListener(el, "dragleave", function (e) {
      if (!e.relatedTarget || !(el as HTMLElement).contains(e.relatedTarget as Node)) setDropHover(false);
    }));
    listeners.push(addListener(el, "drop", function (e) {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      setDropHover(false);
      newTabOpenDropped(e.dataTransfer as DataTransfer);
    }));
  })();

  maybeAutoShowNewTabPage();

  (window as NewTabWindow).__newTab = {
    open: function () { if (activeMount === mounted) openNewTabPage(); },
    isOpen: function () { return activeMount === mounted && newTabPageShown; },
    eligible: function () { return activeMount === mounted ? newTabEligibleForAutoShow() : Promise.resolve(false); },
    blankState: function () { return activeMount === mounted ? blankDocumentState() : null; },
    starterIds: function () { return activeMount === mounted ? ports.starters.map(function (s) { return s.id; }) : []; },
    starterState: function (id: string) { return activeMount === mounted ? starterDocumentState(id) : null; },
    refreshRecents: function () { return activeMount === mounted ? refreshRecents() : Promise.resolve(); }
  };
  const probe = (window as NewTabWindow).__newTab;
  let disposed = false;
  return {
    openOverScript: function () { if (!disposed) openNewTabPage(true); },
    closeNewTabPage: function () { if (!disposed) closeNewTabPage(); },
    dispose: function () {
      if (disposed) return;
      disposed = true;
      while (listeners.length) (listeners.pop() as () => void)();
      closeNewTabPage();
      accountList?.dispose();
      accountList = null;
      recentEntries = [];
      joinButton?.remove();
      if ((window as NewTabWindow).__newTab === probe) delete (window as NewTabWindow).__newTab;
      activeMount = null;
      (ports as unknown) = null;
    }
  };
}
