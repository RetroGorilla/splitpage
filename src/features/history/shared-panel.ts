import type {
  SharedHistoryComparison, SharedHistoryPanelPort, SharedHistoryPreview, SharedHistorySource, SharedHistoryVersion
} from "./ports.ts";
import type { SharedHistoryCellDiff, SharedHistoryRichPart, SharedHistoryTextPart } from "../../application/collaboration/history-changes.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import type { TagName } from "../../core/document/tags.ts";
import { escapeHtml, storedImageMarkup } from "../../core/document/text-policy.ts";
import { normalizeImageRef } from "../../../shared/blob-policy.ts";
import { toHtml } from "../../core/text/html.ts";
import { defaultTagOf } from "../../core/text/runs.ts";
import { handleDialogKey, restoreDialogFocus } from "../common/dialog-focus.ts";
import { renderSharedHistoryGroups } from "./shared-groups.ts";

const OFFLINE = "You are offline. Connect to see shared versions.";

function renderTextParts(parts: readonly SharedHistoryTextPart[]): string {
  const html = (text: string) => escapeHtml(text).replaceAll("\n", "<br>");
  return parts.map(part => part.kind === "added" ? '<ins class="diff-add">' + html(part.text) + "</ins>"
    : part.kind === "removed" ? '<del class="diff-del">' + html(part.text) + "</del>"
    : html(part.text)).join("");
}

function renderRichParts(parts: readonly SharedHistoryRichPart[], tagOf: (id: string) => TagName | null): string {
  return parts.map(part => {
    const html = toHtml(part.runs, { tagOf });
    if (part.kind === "added") return '<ins class="diff-add">' + html + "</ins>";
    if (part.kind === "removed") return '<del class="diff-del">' + html + "</del>";
    return html;
  }).join("");
}

function renderCellDiff(cell: SharedHistoryCellDiff, tagOf: (id: string) => TagName | null): string {
  if (cell.richParts) return renderRichParts(cell.richParts, tagOf);
  return cell.parts ? renderTextParts(cell.parts) : toHtml(cell.runs, { tagOf });
}

function renderBadges(badges: readonly { readonly kind: string; readonly label: string }[]): string {
  if (!badges.length) return "";
  return '<p class="shared-history-change-badges">' +
    badges.map(badge => '<span class="shared-history-badge" data-change="' + badge.kind + '">' + badge.label + "</span>").join("") +
    "</p>";
}

type PreviewFocusTarget =
  | { readonly kind: "button"; readonly action: string; readonly beatIndex: string | undefined }
  | {
    readonly kind: "link";
    readonly href: string;
    readonly text: string;
    readonly isVideo: boolean;
    readonly beatId: string | null;
    readonly beatRow: string | null;
    readonly cellLink: { readonly cellIndex: number; readonly offset: number } | undefined;
    readonly exactInScope: number;
    readonly hrefInScope: number;
    readonly exactInList: number;
    readonly hrefInList: number;
  };

function linkMatchesHref(link: HTMLAnchorElement, href: string, isVideo: boolean): boolean {
  return (link.getAttribute("href") ?? "") === href && link.classList.contains("video-embed-card") === isVideo;
}

function linkMatchesExact(link: HTMLAnchorElement, href: string, isVideo: boolean, text: string): boolean {
  return linkMatchesHref(link, href, isVideo) && (link.textContent ?? "") === text;
}

// why: Diff wrappers split anchors, but the selected cut's content gives each fragment its original position.
function selectedLinkRanges(cell: Element) {
  const ranges: { link: HTMLAnchorElement; from: number; to: number }[] = [];
  let offset = 0;
  const visit = (node: Node) => {
    if (node.nodeName === "DEL") return;
    if (node.nodeType === Node.TEXT_NODE) {
      offset += node.textContent?.length ?? 0;
      return;
    }
    if (node.nodeName === "BR" || node.nodeName === "IMG") offset++;
    const from = offset;
    node.childNodes.forEach(visit);
    if (node instanceof Element && node.matches("a[href]")) ranges.push({ link: node as HTMLAnchorElement, from, to: offset });
  };
  visit(cell);
  return ranges;
}

function capturePreviewFocus(list: HTMLElement): PreviewFocusTarget | null {
  if (!list.contains(document.activeElement)) return null;
  const activeElement = document.activeElement as Element | null;
  const button = activeElement?.closest<HTMLButtonElement>("button[data-shared-history]");
  if (button && button.dataset.sharedHistory) {
    return { kind: "button", action: button.dataset.sharedHistory, beatIndex: button.dataset.beatIndex };
  }
  const link = activeElement?.closest<HTMLAnchorElement>("a[href]");
  if (!link) return null;
  const href = link.getAttribute("href") ?? "";
  const text = link.textContent ?? "";
  const isVideo = link.classList.contains("video-embed-card");
  const article = link.closest<HTMLElement>("article");
  const cells = Array.from(article?.querySelectorAll(":scope > div") ?? []);
  const cellIndex = cells.findIndex(cell => cell.contains(link));
  const cell = cells[cellIndex];
  const range = cell && selectedLinkRanges(cell).find(span => span.link === link);
  const scope = article ?? list;
  const scopeLinks = Array.from(scope.querySelectorAll<HTMLAnchorElement>("a[href]")).filter(item => !item.closest("del"));
  const listLinks = Array.from(list.querySelectorAll<HTMLAnchorElement>("a[href]")).filter(item => !item.closest("del"));
  return {
    kind: "link",
    href,
    text,
    isVideo,
    beatId: article?.dataset.beatId ?? null,
    beatRow: article?.dataset.beatRow ?? null,
    cellLink: range ? { cellIndex, offset: range.from } : undefined,
    exactInScope: Math.max(0, scopeLinks.filter(item => linkMatchesExact(item, href, isVideo, text)).indexOf(link)),
    hrefInScope: Math.max(0, scopeLinks.filter(item => linkMatchesHref(item, href, isVideo)).indexOf(link)),
    exactInList: Math.max(0, listLinks.filter(item => linkMatchesExact(item, href, isVideo, text)).indexOf(link)),
    hrefInList: Math.max(0, listLinks.filter(item => linkMatchesHref(item, href, isVideo)).indexOf(link))
  };
}

function pickLink(links: readonly HTMLAnchorElement[], target: Extract<PreviewFocusTarget, { kind: "link" }>, inScope: boolean): HTMLAnchorElement | null {
  const exact = links.filter(item => linkMatchesExact(item, target.href, target.isVideo, target.text));
  if (exact.length) return exact[Math.min(inScope ? target.exactInScope : target.exactInList, exact.length - 1)] ?? null;
  const byHref = links.filter(item => linkMatchesHref(item, target.href, target.isVideo));
  if (byHref.length) return byHref[Math.min(inScope ? target.hrefInScope : target.hrefInList, byHref.length - 1)] ?? null;
  return null;
}

function restorePreviewFocus(list: HTMLElement, saved: PreviewFocusTarget | null): void {
  if (!saved) return;
  if (saved.kind === "button") {
    const button = saved.action === "put-back" && saved.beatIndex !== undefined
      ? list.querySelector<HTMLButtonElement>('[data-shared-history="put-back"][data-beat-index="' + saved.beatIndex + '"]')
      : list.querySelector<HTMLButtonElement>('[data-shared-history="' + saved.action + '"]');
    (button ?? list.querySelector<HTMLButtonElement>('[data-shared-history="changes"]') ?? list.querySelector<HTMLElement>("h3"))?.focus();
    return;
  }
  const articles = Array.from(list.querySelectorAll<HTMLElement>("article"));
  const sameBeat = saved.beatId !== null ? articles.find(article => article.dataset.beatId === saved.beatId) : undefined;
  const sameRow = !sameBeat && saved.beatRow !== null
    ? articles.find(article => article.dataset.beatRow === saved.beatRow || article.dataset.beatId === saved.beatRow) : undefined;
  const scope = sameBeat ?? sameRow;
  if (scope) {
    if (sameBeat && saved.cellLink) {
      const { cellIndex, offset } = saved.cellLink;
      const cell = sameBeat.querySelectorAll(":scope > div")[cellIndex];
      const match = cell && selectedLinkRanges(cell).find(({ link, from, to }) =>
        from <= offset && offset < to && linkMatchesHref(link, saved.href, saved.isVideo));
      if (match) { match.link.focus(); return; }
    }
    const scopeLinks = Array.from(scope.querySelectorAll<HTMLAnchorElement>("a[href]")).filter(item => !item.closest("del"));
    const match = pickLink(scopeLinks, saved, true);
    if (match) { match.focus(); return; }
  }
  const allLinks = Array.from(list.querySelectorAll<HTMLAnchorElement>("a[href]")).filter(item => !item.closest("del"));
  const fallbackLink = pickLink(allLinks, saved, false);
  if (fallbackLink) { fallbackLink.focus(); return; }
  const fallbackControl = scope?.querySelector<HTMLButtonElement>('[data-shared-history="put-back"]')
    ?? list.querySelector<HTMLButtonElement>('[data-shared-history="changes"]')
    ?? list.querySelector<HTMLElement>("h3");
  fallbackControl?.focus();
}

export function createSharedHistoryPanel(ports: SharedHistoryPanelPort, formatTime: (time: Date) => string,
  notice: NoticePort["show"], renderHistory: () => Promise<void>) {
  let request: AbortController | undefined;
  let compareRequest: AbortController | undefined;
  let preview: SharedHistoryPreview | undefined;
  let outlineByBeat = new Map<string, number>();
  let outlineByRow = new Map<string, number[]>();
  let comparison: SharedHistoryComparison | undefined;
  let openedVersion: SharedHistoryVersion | undefined;
  let previousVersion: SharedHistoryVersion | undefined;
  let showingChanges = false, comparing = false, saving = false, saveToken = 0;
  let versions: readonly SharedHistoryVersion[] = [];
  let source: SharedHistorySource | null = null;
  let online = false, active = false;
  let endFocus: (() => void) | undefined;
  let restore: (() => void) | undefined;
  let versionId: string | undefined;
  let canName = false, namedOnly = false;

  function listElement() { return document.getElementById("history-list"); }
  function visible() { return document.getElementById("history-panel")?.hidden === false; }

  function focusOnOpen(trigger: Element | null, close: () => void) {
    const panel = document.getElementById("history-panel");
    if (!panel || endFocus) return;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-labelledby", "history-panel-title");
    panel.setAttribute("aria-describedby", "history-subtitle");
    panel.dataset.shared = "";
    const keydown = (event: KeyboardEvent) => handleDialogKey(event, panel, close);
    panel.addEventListener("keydown", keydown);
    const Observer = panel.ownerDocument.defaultView?.MutationObserver;
    const observer = Observer && new Observer(() => {
      if (panel.hidden) closeShared(document.activeElement === document.body || panel.contains(document.activeElement));
    });
    observer?.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
    endFocus = () => {
      observer?.disconnect();
      panel.removeEventListener("keydown", keydown);
      panel.removeAttribute("role");
      panel.removeAttribute("aria-labelledby");
      panel.removeAttribute("aria-describedby");
      delete panel.dataset.shared;
    };
    restore = () => restoreDialogFocus(document, trigger);
    document.getElementById("history-close")?.focus();
  }

  function closeShared(returnFocus = true) {
    endFocus?.();
    endFocus = undefined;
    if (returnFocus) restore?.();
    restore = undefined;
    versionId = undefined;
    namedOnly = false;
    reset();
  }

  function clearPreview() {
    compareRequest?.abort();
    compareRequest = undefined;
    preview = undefined;
    outlineByBeat = new Map();
    outlineByRow = new Map();
    comparison = undefined;
    openedVersion = undefined;
    previousVersion = undefined;
    showingChanges = false;
    comparing = false;
    saving = false;
    saveToken++;
  }

  function reset() {
    request?.abort();
    request = undefined;
    source?.closePreview();
    clearPreview();
    versions = [];
    canName = false;
    active = ports.active();
    source = ports.current();
    online = source?.online() ?? false;
  }

  function message(text: string) {
    const list = listElement();
    if (!list) return;
    if (list.contains(document.activeElement)) document.getElementById("history-close")?.focus();
    list.innerHTML = '<p class="history-empty" role="status">' + escapeHtml(text) + '</p>';
  }

  const unsubscribe = ports.onChange(() => {
    const next = ports.current();
    if (visible() && (active !== ports.active() || source !== next || online !== (next?.online() ?? false))) {
      if (!ports.active()) {
        if (listElement()?.contains(document.activeElement)) document.getElementById("history-close")?.focus();
        closeShared(false);
      }
      void renderHistory();
    }
  });

  function begin() {
    request?.abort();
    request = new AbortController();
    return request.signal;
  }

  function isCurrentRequest(signal: AbortSignal): boolean {
    return !signal.aborted && visible() && ports.active() && ports.current() === source;
  }

  function current(signal: AbortSignal): boolean {
    return isCurrentRequest(signal) && !!source?.online();
  }

  function showList(returnTo?: string) {
    const list = listElement();
    if (!list) return;
    const cuts = namedOnly ? versions.filter(version => version.name) : versions;
    const time = (version: SharedHistoryVersion) => escapeHtml(formatTime(new Date(version.at)));
    function card(version: SharedHistoryVersion) {
      const id = escapeHtml(version.id);
      const who = escapeHtml(version.names.join(" · ") || "Editors unnamed");
      const kind = version.kind === "reconnect" ? "Synced after reconnect" : version.kind === "legacy" ? "Older version" : "";
      return '<li class="history-card"><button type="button" class="btn-outline shared-history-version" data-shared-version="' +
        id + '">' + (version.name ? '<strong>' + escapeHtml(version.name) + '</strong>' : "") +
        '<time datetime="' + new Date(version.at).toISOString() + '">' + time(version) + '</time><span>' + who + '</span>' +
        (kind ? '<span>' + kind + '</span>' : "") + '</button>' +
        (canName && version.sequence !== undefined ? '<button type="button" class="btn-outline is-small" data-shared-history="name" data-cut="' +
          id + '">' + (version.name ? "Rename version" : "Name version") + '</button>' : "") + '</li>';
    }
    list.innerHTML = '<button type="button" class="btn-outline is-small shared-history-filter" data-shared-history="named" aria-pressed="' +
      namedOnly + '">Only show named versions</button>' + (cuts.length
      ? namedOnly ? '<ol class="history-day-list shared-history-versions">' + cuts.map(card).join("") + '</ol>'
        : renderSharedHistoryGroups(cuts, card, time)
      : '<p class="history-empty" role="status">No named versions yet.</p>');
    if (!returnTo) return;
    const chosen = Array.from(list.querySelectorAll<HTMLButtonElement>("[data-shared-version]"))
      .find(button => button.dataset.sharedVersion === returnTo);
    for (let element = chosen?.parentElement; element && element !== list; element = element.parentElement) {
      if (element.tagName === "DETAILS") (element as HTMLDetailsElement).open = true;
    }
    (chosen ?? list.querySelector<HTMLButtonElement>('[data-shared-history="named"]'))?.focus();
  }

  async function render() {
    reset();
    if (!active) return;
    const subtitle = document.getElementById("history-subtitle");
    if (subtitle) subtitle.textContent = "Versions kept by the relay for this shared script.";
    for (const id of ["history-older", "history-usage"]) {
      const element = document.getElementById(id);
      if (element) { element.hidden = true; }
    }
    if (!source || !online) { message(OFFLINE); return; }
    await loadList();
  }

  async function loadList(returnTo?: string) {
    const from = source;
    if (!from) return;
    clearPreview();
    message("Loading versions…");
    const signal = begin();
    try {
      const listed = await from.list(signal);
      if (!current(signal)) return;
      versions = listed.cuts;
      canName = listed.canName;
      if (!versions.length) { message("No shared versions yet."); return; }
      showList(returnTo);
    } catch {
      if (isCurrentRequest(signal)) message(source?.online() ? "Could not load versions. Check your connection and reopen Version history." : OFFLINE);
    }
  }

  function renderPreview(focusHeading: boolean) {
    const list = listElement();
    if (!list || !preview || !openedVersion) return;
    const opened = preview;
    const version = openedVersion;
    const previous = previousVersion;
    const activeDiff = showingChanges ? comparison?.diff : undefined;
    const diffTags = activeDiff?.tags;
    const tagOf = (id: string): TagName | null => diffTags?.[id] ?? defaultTagOf(id);
    const titleHtml = activeDiff?.title.changed && activeDiff.title.parts
      ? renderTextParts(activeDiff.title.parts) : escapeHtml(opened.title);
    const changesButton = previous
      ? '<button type="button" class="btn-outline shared-history-changes-toggle" data-shared-history="changes" aria-pressed="' +
        (showingChanges && !comparing) + '"' + (comparing ? ' aria-disabled="true"' : "") + '>Show changes</button>'
      : "";
    let compareMeta = "";
    if (comparing) {
      compareMeta = '<p class="history-older-meta shared-history-compare-meta" role="status">Comparing versions…</p>';
    } else if (activeDiff && previous) {
      const previousLabel = previous.name
        ? previous.name + " (" + formatTime(new Date(previous.at)) + ")" : formatTime(new Date(previous.at));
      const editors = version.names.length ? "Edited by " + version.names.join(" · ") : "Editors unnamed";
      const summary = activeDiff.hasChanges
        ? "Changes since " + previousLabel + " · " + editors : "No changes since " + previousLabel + ".";
      compareMeta = '<p class="history-older-meta shared-history-compare-meta" role="status">' + escapeHtml(summary) + "</p>";
    }
    const diffBeatIds = activeDiff
      ? new Set(activeDiff.entries.filter(entry => entry.kind === "beat").map(entry => entry.id))
      : undefined;
    const putBackButton = (index: number, label = "Put this beat back") =>
      '<button type="button" class="btn-outline" data-shared-history="put-back" data-beat-index="' + index +
      '">' + label + "</button>";
    const beatsHtml = activeDiff
      ? activeDiff.entries.map(entry => {
        if (entry.kind === "heading") {
          const badges = [
            ...(entry.status === "added" ? [{ kind: "added", label: "Added" }] : []),
            ...(entry.status === "removed" ? [{ kind: "removed", label: "Removed" }] : []),
            ...(entry.moved ? [{ kind: "moved", label: "Moved" }] : [])
          ];
          return '<h4 data-change="' + entry.status + '"' + (entry.moved ? ' data-moved="true"' : "") + ">" +
            (entry.parts ? renderTextParts(entry.parts) : escapeHtml(entry.name)) + renderBadges(badges) + "</h4>";
        }
        const badges = [
          ...(entry.status === "added" ? [{ kind: "added", label: "Added" }] : []),
          ...(entry.status === "removed" ? [{ kind: "removed", label: "Removed" }] : []),
          ...(entry.moved ? [{ kind: "moved", label: "Moved" }] : []),
          ...(entry.formattingChanged ? [{ kind: "format", label: "Formatting changed" }] : []),
          ...(entry.pictureChanged ? [{ kind: "picture", label: "Picture changed" }] : [])
        ];
        const ownIndex = outlineByBeat.get(entry.id);
        const ownItem = ownIndex !== undefined ? opened.outline[ownIndex] : undefined;
        const rowId = ownItem && "beat" in ownItem ? ownItem.beat.row : entry.id;
        const extraMembers = entry.status === "removed"
          ? []
          : (outlineByRow.get(entry.id) ?? []).filter(index => {
            const item = opened.outline[index];
            return !!item && "beat" in item && item.beat.id !== entry.id && !diffBeatIds?.has(item.beat.id);
          });
        const putBackIndices = [
          ...(ownIndex !== undefined ? [ownIndex] : []),
          ...extraMembers
        ];
        return '<article data-beat-id="' + escapeHtml(entry.id) + '" data-beat-row="' + escapeHtml(rowId) +
          '" data-change="' + entry.status + '"' +
          (entry.moved ? ' data-moved="true"' : "") +
          (entry.formattingChanged ? ' data-format-changed="true"' : "") + ">" +
          renderBadges(badges) +
          "<div>" + (entry.imageRef ? storedImageMarkup(entry.imageRef) : "") + renderCellDiff(entry.visual, tagOf) + "</div>" +
          "<div>" + renderCellDiff(entry.narration, tagOf) + "</div>" +
          putBackIndices.map((index, order) => putBackButton(index, putBackIndices.length > 1
            ? "Put beat " + (order + 1) + " of " + putBackIndices.length + " back" : undefined)).join("") +
          "</article>";
      }).join("")
      : opened.outline.map((entry, index) => {
        if ("heading" in entry) return "<h4>" + escapeHtml(entry.heading) + "</h4>";
        const beat = entry.beat;
        const picture = normalizeImageRef(beat.fields.imageRef);
        return '<article data-beat-id="' + escapeHtml(beat.id) + '" data-beat-row="' + escapeHtml(beat.row) + '"><div>' +
          (picture ? storedImageMarkup(picture) : "") +
          toHtml(beat.visual) + "</div><div>" + toHtml(beat.narration) + "</div>" +
          putBackButton(index) + "</article>";
      }).join("");
    const savedFocus = focusHeading ? null : capturePreviewFocus(list);
    list.innerHTML = '<section class="shared-history-preview" contenteditable="false" aria-label="Read-only version">' +
      '<h3 tabindex="-1">' + titleHtml + '</h3><p class="history-older-meta">Read-only · ' +
      escapeHtml(formatTime(new Date(version.at))) + "</p>" +
      '<div class="shared-history-actions"><button type="button" class="btn-outline" data-shared-history="back">Back to versions</button>' +
      changesButton +
      '<button type="button" class="btn-outline" data-shared-history="save"' +
      (saving ? ' aria-disabled="true"' : "") + '>Save a copy…</button></div>' +
      compareMeta + '<div class="shared-history-beats">' + beatsHtml + "</div></section>";
    if (focusHeading) list.querySelector<HTMLElement>("h3")?.focus();
    else restorePreviewFocus(list, savedFocus);
  }

  async function open(version: SharedHistoryVersion) {
    const from = source;
    if (!from) return;
    versionId = version.id;
    clearPreview();
    const index = versions.findIndex(entry => entry.id === version.id);
    const previous = index >= 0 ? versions[index + 1] : undefined;
    const signal = begin();
    message("Opening version…");
    try {
      const opened = await from.read(version, signal);
      if (!current(signal)) return;
      preview = opened;
      outlineByBeat = new Map();
      outlineByRow = new Map();
      opened.outline.forEach((item, at) => {
        if (!("beat" in item)) return;
        outlineByBeat.set(item.beat.id, at);
        const members = outlineByRow.get(item.beat.row) ?? [];
        members.push(at);
        outlineByRow.set(item.beat.row, members);
      });
      openedVersion = version;
      previousVersion = previous;
      renderPreview(true);
      void opened.loadPictures(signal).catch(() => {});
    } catch {
      if (isCurrentRequest(signal)) {
        const list = listElement();
        if (list) {
          message(from.online() ? "Could not open this version. Check your connection and try again." : OFFLINE);
          list.insertAdjacentHTML("beforeend", '<button type="button" class="btn-outline" data-shared-history="back">Back to versions</button>');
          list.querySelector("button")?.focus();
        }
      }
    }
  }

  async function toggleChanges() {
    const from = source;
    if (!from || !preview || !openedVersion || !previousVersion || comparing) return;
    if (showingChanges) {
      showingChanges = false;
      renderPreview(false);
      return;
    }
    if (comparison) {
      showingChanges = true;
      renderPreview(false);
      return;
    }
    compareRequest?.abort();
    const controller = new AbortController();
    compareRequest = controller;
    const signal = controller.signal;
    comparing = true;
    renderPreview(false);
    try {
      const compared = await from.compare(openedVersion, previousVersion, signal);
      if (compareRequest !== controller || !current(signal)) return;
      comparing = false;
      comparison = compared;
      showingChanges = true;
      renderPreview(false);
      void compared.loadPictures(signal).catch(() => {});
    } catch {
      if (compareRequest === controller && isCurrentRequest(signal)) {
        comparing = false;
        showingChanges = false;
        renderPreview(false);
        notice(from.online() ? "Could not compare these versions. Check your connection and try again." : OFFLINE, "warn");
      }
    }
  }

  function editName(version: SharedHistoryVersion) {
    const sequence = version.sequence;
    const from = source;
    if (!canName || sequence === undefined || !from) return;
    showList(version.id);
    const card = document.activeElement?.closest(".history-card");
    if (!card) return;
    const form = document.createElement("form");
    form.className = "shared-history-name";
    form.innerHTML = '<label>Version name<input type="text" maxlength="100" required></label>' +
      '<button type="submit" class="btn-outline is-small">Save name</button>' +
      (version.name ? '<button type="submit" value="remove" formnovalidate class="btn-outline is-small">Remove name</button>' : "") +
      '<button type="button" class="btn-outline is-small" data-shared-history="cancel-name">Cancel</button>';
    const field = form.querySelector("input");
    if (!field) return;
    field.value = version.name ?? "";
    card.append(form);
    field.select();
    field.focus();
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (!form.isConnected || field.disabled) return;
      const name = (event.submitter as HTMLButtonElement | null)?.value === "remove" ? null : field.value.trim();
      if (name === "") { field.focus(); return; }
      const signal = begin();
      const controls = form.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button");
      for (const control of controls) control.disabled = true;
      try {
        await from.name(sequence, name, signal);
        if (!current(signal)) return;
        versions = versions.map(cut => cut.id === version.id ? { ...cut, name } : cut);
        showList(version.id);
      } catch {
        if (current(signal)) notice("Could not save the version name. Try again.", "warn");
      } finally {
        for (const control of controls) control.disabled = false;
        if (form.isConnected) field.focus();
      }
    });
  }

  async function save(opened: SharedHistoryPreview, signal: AbortSignal) {
    if (saving) return;
    saving = true;
    const token = ++saveToken;
    listElement()?.querySelector<HTMLButtonElement>('[data-shared-history="save"]')?.setAttribute("aria-disabled", "true");
    try {
      await opened.saveCopy(signal);
    } catch {
      if (saveToken === token && current(signal)) notice("Could not save this version. Check that its pictures are available and try again.", "warn");
    } finally {
      if (saveToken === token) {
        saving = false;
        listElement()?.querySelector<HTMLButtonElement>('[data-shared-history="save"]')?.removeAttribute("aria-disabled");
      }
    }
  }

  function click(event: MouseEvent): boolean {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>("button[data-shared-history], button[data-shared-version]");
    if (!button) return false;
    if (listElement()?.querySelector(".shared-history-name input:disabled")) return true;
    const { sharedVersion, sharedHistory, beatIndex, cut } = button.dataset;
    const version = versions.find(entry => entry.id === (sharedVersion ?? cut));
    if (sharedHistory === "name" && version) editName(version);
    if (sharedVersion && version) void open(version);
    if (sharedHistory === "back") void loadList(versionId);
    if (sharedHistory === "named") {
      namedOnly = !namedOnly;
      showList();
      listElement()?.querySelector<HTMLButtonElement>('[data-shared-history="named"]')?.focus();
    }
    if (sharedHistory === "cancel-name") showList(button.closest(".history-card")?.querySelector<HTMLButtonElement>("[data-shared-version]")?.dataset.sharedVersion);
    const signal = request?.signal;
    if (!preview || !signal || !current(signal)) return true;
    if (sharedHistory === "changes") void toggleChanges();
    if (sharedHistory === "save") void save(preview, signal);
    if (sharedHistory === "put-back") {
      const entry = preview.outline[Number(beatIndex)];
      if (entry && "beat" in entry) {
        if (source?.putBack(entry.beat)) notice("Put the beat back in the shared script.", "ok");
        else notice("Could not put this beat back. Check that the shared script can be edited.", "warn");
      }
    }
    return true;
  }

  return { render, click, reset, focusOnOpen, close: closeShared, dispose() { unsubscribe(); closeShared(false); } };
}
