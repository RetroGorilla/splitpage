import type {
  SharedHistoryComparison, SharedHistoryPanelPort, SharedHistoryPreview, SharedHistorySource, SharedHistoryVersion, UnconfirmedSharedRestore
} from "./ports.ts";
import type { SharedHistoryCellDiff, SharedHistoryDiff, SharedHistoryOtherChange, SharedHistoryRichPart, SharedHistoryTextPart } from "../../application/collaboration/history-changes.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import type { TagName } from "../../core/document/tags.ts";
import { escapeHtml, storedImageMarkup } from "../../core/document/text-policy.ts";
import { normalizeImageRef } from "../../../shared/blob-policy.ts";
import { toHtml } from "../../core/text/html.ts";
import { defaultTagOf, OBJ } from "../../core/text/runs.ts";
import { handleDialogKey, restoreDialogFocus } from "../common/dialog-focus.ts";
import { renderSharedHistoryGroups } from "./shared-groups.ts";

const OFFLINE = "You are offline. Connect to see shared versions.";

const OTHER_CHANGES: Readonly<Record<SharedHistoryOtherChange, string>> = {
  production: "Production items", shots: "B-roll shots", people: "people", statuses: "beat statuses", lengths: "beat lengths",
  paragraphs: "paragraph breaks", pictures: "pictures and videos", comments: "comments", packaging: "Packaging",
  target: "the target length", speed: "the reading speed", version: "the version number", archive: "archived beats"
};

function compareSummary(diff: SharedHistoryDiff, previous: string, editors: string): string {
  if (!diff.hasChanges) return "No changes since " + previous + ".";
  const names = (diff.otherChanges ?? []).map(kind => OTHER_CHANGES[kind]), last = names.at(-1);
  const since = "Changes since " + previous + " · " + editors;
  if (!last) return since;
  const list = names.length > 1 ? names.slice(0, -1).join(", ") + " and " + last : last;
  return diff.title.changed || diff.entries.some(entry => entry.status !== "unchanged")
    ? since + " · Also changed: " + list
    : "The words are the same as in " + previous + ", but " + list + " changed · " + editors;
}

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
  if (cell.beforeRuns) {
    return '<div data-history-before><strong>Before</strong><div>' + toHtml(cell.beforeRuns, { tagOf }) + '</div></div>' +
      '<div><strong data-history-label>After</strong><div>' + toHtml(cell.runs, { tagOf }) + '</div></div>';
  }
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
  | { readonly kind: "link"; readonly row: string; readonly cellIndex: number; readonly offset: number; readonly href: string }
  | { readonly kind: "fallback" };

// why: Counting selected content makes a link fragment address the same offset as the intact anchor.
function selectedCellContent(cell: Element) {
  const links: { link: HTMLAnchorElement; from: number; to: number }[] = [];
  let text = "";
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.textContent ?? "";
      return;
    }
    if (!(node instanceof Element) || node.matches("del, [data-history-before], [data-history-label]")) return;
    const from = text.length;
    if (node.matches("img, .video-embed-card, .who-anchor, .broll-key")) text += OBJ;
    else if (node.nodeName === "BR") text += "\n";
    else node.childNodes.forEach(visit);
    if (node.matches("a[href]")) links.push({ link: node as HTMLAnchorElement, from, to: text.length });
  };
  visit(cell);
  return { text, links };
}

export function createSharedHistoryPanel(ports: SharedHistoryPanelPort, formatTime: (time: Date) => string,
  notice: NoticePort["show"], renderHistory: () => Promise<void>,
  editorName: () => string = () => "", openHistory: (beforeSequence: number) => void = () => {}) {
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
  let canName = false, canRestore = false, restoreSupported = false, namedOnly = false;
  let closeConfirmation: (() => void) | undefined;
  const uncertain = new WeakMap<SharedHistorySource, UnconfirmedSharedRestore>();
  const undoNotice = document.getElementById("shared-restore-banner");
  const viewBefore = document.getElementById("shared-restore-before");
  const dismiss = document.getElementById("shared-restore-dismiss");
  function openBeforeRestore() {
    const sequence = ports.restoredSequence?.();
    if (sequence) openHistory(sequence);
  }
  function dismissUndoNotice() {
    ports.dismissRestore?.();
    restoreDialogFocus(document, null);
  }
  viewBefore?.addEventListener("click", openBeforeRestore);
  dismiss?.addEventListener("click", dismissUndoNotice);

  function updateUndoNotice() {
    const hidden = !ports.restoredSequence?.();
    if (undoNotice && undoNotice.hidden !== hidden) undoNotice.hidden = hidden;
  }
  updateUndoNotice();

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
    reset();
    if (returnFocus) restore?.();
    restore = undefined;
    versionId = undefined;
    namedOnly = false;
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
    closeConfirmation?.();
    source?.closePreview();
    clearPreview();
    versions = [];
    canName = false;
    canRestore = false;
    restoreSupported = false;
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
    updateUndoNotice();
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

  function restoreCheckHtml() {
    return source && uncertain.has(source)
      ? '<p class="history-older-meta" role="status">Could not confirm whether the version was restored. Check Version history for Before restore before trying again.</p>' +
        '<button type="button" class="btn-outline" data-shared-history="check-restore">Check Version history</button>'
      : "";
  }

  function showList(returnTo?: string, checkStatus?: string) {
    const list = listElement();
    if (!list) return;
    const prominent = versions.filter(version => version.beforeRestore?.prominent);
    const cuts = versions.filter(version => !version.beforeRestore?.prominent && (!namedOnly || version.name));
    const time = (version: SharedHistoryVersion) => escapeHtml(formatTime(new Date(version.at)));
    const bySequence = new Map(versions.map(version => [version.sequence, version]));
    function card(version: SharedHistoryVersion) {
      const id = escapeHtml(version.id);
      const who = escapeHtml(version.names.join(" · ") || "Editors unnamed");
      const kind = version.kind === "reconnect" ? "Synced after reconnect" : version.kind === "legacy" ? "Older version" : "";
      const marker = version.beforeRestore;
      const target = marker && bySequence.get(marker.targetSequence);
      const targetLabel = marker?.targetName ? "“" + marker.targetName + "”"
        : target ? "the version from " + formatTime(new Date(target.at)) : "an earlier version";
      return '<li class="history-card"><button type="button" class="btn-outline shared-history-version" data-shared-version="' +
        id + '">' + (marker ? '<strong>Before restore</strong><span>' + escapeHtml(
          marker.restoredBy + " restored " + targetLabel
        ) + '</span>' : "") + (version.name ? '<strong>' + escapeHtml(version.name) + '</strong>' : "") +
        '<time datetime="' + new Date(version.at).toISOString() + '">' + time(version) + '</time><span>' + who + '</span>' +
        (version.namedBy ? '<span>Named by ' + escapeHtml(version.namedBy) + '</span>' : "") +
        (kind ? '<span>' + kind + '</span>' : "") + '</button>' +
        (canName && version.sequence !== undefined ? '<button type="button" class="btn-outline is-small" data-shared-history="name" data-cut="' +
          id + '">' + (version.name ? "Rename version" : "Name version") + '</button>' : "") + '</li>';
    }
    const resultStatus = checkStatus
      ? '<p class="history-older-meta" role="status" data-restore-check-status tabindex="-1">' + escapeHtml(checkStatus) + '</p>'
      : "";
    list.innerHTML = resultStatus + restoreCheckHtml() + (prominent.length
      ? '<ol class="history-day-list shared-history-versions" aria-label="Recent restore backups">' + prominent.map(card).join("") + '</ol>'
      : "") + '<button type="button" class="btn-outline is-small shared-history-filter" data-shared-history="named" aria-pressed="' +
      namedOnly + '">Only show named versions</button>' + (cuts.length
      ? namedOnly ? '<ol class="history-day-list shared-history-versions">' + cuts.map(card).join("") + '</ol>'
        : renderSharedHistoryGroups(cuts, card, time)
      : namedOnly ? '<p class="history-empty" role="status">No named versions yet.</p>' : "");
    if (!returnTo) {
      if (checkStatus) list.querySelector<HTMLElement>("[data-restore-check-status]")?.focus();
      return;
    }
    const chosen = Array.from(list.querySelectorAll<HTMLButtonElement>("[data-shared-version]"))
      .find(button => button.dataset.sharedVersion === returnTo);
    for (let element = chosen?.parentElement; element && element !== list; element = element.parentElement) {
      if (element.tagName === "DETAILS") (element as HTMLDetailsElement).open = true;
    }
    (chosen ?? list.querySelector<HTMLButtonElement>('[data-shared-history="named"]'))?.focus();
  }

  async function render(beforeSequence?: number) {
    reset();
    if (!active) return;
    const subtitle = document.getElementById("history-subtitle");
    if (subtitle) subtitle.textContent = "Versions kept by the relay for this shared script.";
    for (const id of ["history-older", "history-usage"]) {
      const element = document.getElementById(id);
      if (element) { element.hidden = true; }
    }
    if (!source || !online) { message(OFFLINE); return; }
    await loadList(beforeSequence === undefined ? undefined : String(beforeSequence), beforeSequence !== undefined);
  }

  async function loadList(returnTo?: string, openBefore = false, checkRestore = false) {
    const from = source;
    if (!from) return;
    closeConfirmation?.();
    clearPreview();
    message("Loading versions…");
    const signal = begin();
    try {
      const listed = await from.list(signal);
      if (!current(signal)) return;
      versions = listed.cuts;
      canName = listed.canName;
      canRestore = listed.canRestore;
      restoreSupported = listed.restoreSupported;
      const unconfirmed = checkRestore ? uncertain.get(from) : undefined;
      if (unconfirmed) {
        uncertain.delete(from);
        const candidates = versions.filter(cut => (cut.sequence ?? 0) > unconfirmed.latestBeforeSequence
          && cut.beforeRestore?.targetSequence === unconfirmed.targetSequence);
        const matches = candidates.filter(cut => cut.beforeRestore?.restoredByYou === true);
        const match = matches.length === 1 ? matches[0] : undefined;
        const found = match ? "Found a new matching Before restore entry."
          : matches.length ? "Found multiple new matching Before restore entries."
          : candidates.some(cut => cut.beforeRestore?.restoredByYou === undefined)
            ? "Splitpage can’t tell who made the newest matching restore."
            : "No new matching Before restore entry found.";
        if (match) namedOnly = false;
        showList(match?.id, found + " The outcome of this restore is still unconfirmed.");
        return;
      }
      if (openBefore) {
        const marker = versions.find(cut => cut.id === returnTo && cut.beforeRestore);
        if (marker) {
          namedOnly = false;
          return open(marker);
        }
        notice("Could not find the Before restore version.", "warn");
      }
      if (!versions.length) { message("No shared versions yet."); return; }
      showList(returnTo);
    } catch {
      if (isCurrentRequest(signal)) message(source?.online() ? "Could not load versions. Check your connection and reopen Version history." : OFFLINE);
    }
  }

  function focusCells(list: HTMLElement, row: string, cellIndex: number) {
    const members = new Map<string, { offset: number; text: string }>();
    let rowText = "";
    for (const index of outlineByRow.get(row) ?? []) {
      const entry = preview?.outline[index];
      if (!entry || !("beat" in entry)) continue;
      const runs = cellIndex === 0 ? entry.beat.visual : entry.beat.narration;
      const text = runs.map(run => run.atom ? OBJ : run.text).join("");
      if (text && rowText) rowText += cellIndex === 0 ? "\n" : entry.beat.joined?.glue ?? "";
      members.set(entry.beat.id, { offset: rowText.length, text });
      rowText += text;
    }
    return Array.from(list.querySelectorAll<HTMLElement>('article[data-beat-row]:not([data-change="removed"])')).flatMap(article => {
      if (article.dataset.beatRow !== row) return [];
      const cell = article.querySelectorAll("[data-history-cell]")[cellIndex];
      const member = members.get(article.dataset.beatId ?? "");
      if (!cell || !member) return [];
      const content = selectedCellContent(cell);
      const compared = article.hasAttribute("data-change");
      // why: Recovered or transformed content can differ from the member projection, so its offsets cannot be reused.
      if (content.text !== (compared ? rowText : member.text)) return [];
      return [{ offset: compared ? 0 : member.offset, links: content.links }];
    });
  }

  function capturePreviewFocus(list: HTMLElement): PreviewFocusTarget | null {
    const active = document.activeElement;
    if (!active || !list.contains(active)) return null;
    const button = active.closest<HTMLButtonElement>("button[data-shared-history]");
    if (button?.dataset.sharedHistory) {
      return { kind: "button", action: button.dataset.sharedHistory, beatIndex: button.dataset.beatIndex };
    }
    const link = active.closest<HTMLAnchorElement>("a[href]");
    if (!link) return null;
    const article = link.closest<HTMLElement>("article");
    const row = article?.dataset.beatRow;
    const cellIndex = Array.from(article?.querySelectorAll("[data-history-cell]") ?? []).findIndex(cell => cell.contains(link));
    if (row && cellIndex >= 0) {
      for (const { offset, links } of focusCells(list, row, cellIndex)) {
        const match = links.find(range => range.link === link);
        if (match) return { kind: "link", row, cellIndex, offset: offset + match.from, href: link.getAttribute("href") ?? "" };
      }
    }
    return { kind: "fallback" };
  }

  function restorePreviewFocus(list: HTMLElement, saved: PreviewFocusTarget | null): void {
    if (!saved) return;
    let target: HTMLElement | undefined | null;
    if (saved.kind === "button") {
      target = saved.action === "put-back" && saved.beatIndex !== undefined
        ? list.querySelector<HTMLButtonElement>('[data-shared-history="put-back"][data-beat-index="' + saved.beatIndex + '"]')
        : list.querySelector<HTMLButtonElement>('[data-shared-history="' + saved.action + '"]');
    } else if (saved.kind === "link") {
      for (const { offset, links } of focusCells(list, saved.row, saved.cellIndex)) {
        const point = saved.offset - offset;
        target = links.find(({ link, from, to }) => from <= point && point < to && link.getAttribute("href") === saved.href)?.link;
        if (target) break;
      }
    }
    (target ?? list.querySelector<HTMLButtonElement>('[data-shared-history="changes"]') ?? list.querySelector<HTMLElement>("h3"))?.focus();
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
      const summary = compareSummary(activeDiff, previousLabel, editors);
      compareMeta = '<p class="history-older-meta shared-history-compare-meta" role="status">' + escapeHtml(summary) + "</p>";
    }
    const diffBeatIds = activeDiff
      ? new Set(activeDiff.entries.filter(entry => entry.kind === "beat").map(entry => entry.id))
      : undefined;
    const putBackButton = (index: number, label = "Put this beat back") => !source?.putBack ? "" :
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
          "<div>" + (entry.imageRef ? storedImageMarkup(entry.imageRef) : "") +
          '<div data-history-cell>' + renderCellDiff(entry.visual, tagOf) + "</div></div>" +
          '<div data-history-cell>' + renderCellDiff(entry.narration, tagOf) + "</div>" +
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
          '<div data-history-cell>' + toHtml(beat.visual) + '</div></div><div data-history-cell>' + toHtml(beat.narration) + "</div>" +
          putBackButton(index) + "</article>";
      }).join("");
    const canOfferRestore = restoreSupported && version.sequence !== undefined && !opened.beforeUpgrade;
    const upgradeHint = opened.beforeUpgrade
      ? '<p class="history-older-meta">This version predates the script upgrade and cannot be restored for everyone. Use Save a copy instead.</p>' : "";
    const ownerHint = canOfferRestore && !canRestore
      ? '<p class="history-older-meta" id="shared-history-owner-hint">You don’t have permission to restore for everyone.</p>' : "";
    const restoreButton = canOfferRestore
      ? '<button type="button" class="btn-outline" data-shared-history="restore"' +
        (!canRestore ? ' disabled aria-describedby="shared-history-owner-hint"'
          : source && uncertain.has(source) ? ' disabled' : "") + '>Restore this version</button>' : "";
    const savedFocus = focusHeading ? null : capturePreviewFocus(list);
    list.innerHTML = '<section class="shared-history-preview" contenteditable="false" aria-label="Read-only version">' +
      '<h3 tabindex="-1">' + titleHtml + '</h3><p class="history-older-meta">Read-only · ' +
      escapeHtml(formatTime(new Date(version.at))) + (version.beforeRestore ? " · Before restore" : "") + "</p>" +
      '<div class="shared-history-actions"><button type="button" class="btn-outline" data-shared-history="back">Back to versions</button>' +
      changesButton +
      '<button type="button" class="btn-outline" data-shared-history="save"' +
      (saving ? ' aria-disabled="true"' : "") + '>Save a copy…</button>' + restoreButton + '</div>' +
      upgradeHint + ownerHint + restoreCheckHtml() + compareMeta + '<div class="shared-history-beats">' + beatsHtml + "</div></section>";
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

  function confirmRestore(trigger: HTMLButtonElement, signal: AbortSignal) {
    const from = source;
    const version = openedVersion;
    const sequence = version?.sequence;
    const opened = preview;
    if (!from || !opened || opened.beforeUpgrade || !version || sequence === undefined || !restoreSupported ||
        !canRestore || uncertain.has(from) || closeConfirmation) return;
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop collaboration-dialog";
    const label = version.name ?? formatTime(new Date(version.at));
    const missing = opened.missingPictures();
    backdrop.innerHTML = '<div class="modal-panel" role="dialog" aria-modal="true" tabindex="-1" aria-labelledby="shared-restore-confirm-title" aria-describedby="shared-restore-confirm-summary">' +
      '<div class="modal-header"><h2 id="shared-restore-confirm-title">Restore this version for everyone?</h2></div>' +
      '<div id="shared-restore-confirm-summary"><p>Restore ' + escapeHtml(label) + ' as the shared script for everyone. Version history will keep a Before restore copy at the top for 7 days.</p>' +
      '<p>Undo and Redo will be cleared for everyone when this change syncs.</p>' +
      (missing ? '<p>' + (missing === 1 ? "One picture is unavailable" : missing + " pictures are unavailable") +
        ' on this device and may appear as placeholders until the image files are available.</p>' : "") +
      '</div><p class="modal-hint" role="status"></p><div class="modal-footer"><button type="button" class="btn" data-restore-cancel>Cancel</button>' +
      '<div class="modal-footer-actions"><button type="button" class="btn btn-accent" data-restore-confirm>Restore for everyone</button></div>' +
      '</div></div>';
    const panel = backdrop.querySelector<HTMLElement>('[role="dialog"]');
    const cancel = backdrop.querySelector<HTMLButtonElement>("[data-restore-cancel]");
    const confirm = backdrop.querySelector<HTMLButtonElement>("[data-restore-confirm]");
    const status = backdrop.querySelector<HTMLElement>('[role="status"]');
    const history = document.getElementById("history-panel");
    if (!panel || !cancel || !confirm || !status || !history) return;
    const operation = new AbortController();
    function close() {
      if (closeConfirmation !== close) return;
      closeConfirmation = undefined;
      operation.abort();
      backdrop.remove();
      history?.removeAttribute("inert");
      const replacement = listElement()?.querySelector<HTMLButtonElement>('[data-shared-history="restore"]');
      restoreDialogFocus(document, trigger.isConnected ? trigger : replacement ?? null, "history-close");
    }
    closeConfirmation = close;
    cancel.addEventListener("click", close);
    backdrop.addEventListener("keydown", event => handleDialogKey(event, panel, close));
    confirm.addEventListener("click", async () => {
      if (confirm.disabled) return;
      confirm.disabled = true;
      status.textContent = "Restoring the shared script…";
      cancel.focus();
      const active = AbortSignal.any([signal, operation.signal]);
      try {
        const result = await from.restore(sequence, editorName(), active);
        if (typeof result === "object") {
          uncertain.set(from, result);
          if (ports.current() === from) {
            if (preview) renderPreview(false);
            else if (visible() && versions.length) showList();
            notice("Could not confirm whether the version was restored. Check Version history before trying again.", "warn");
          }
        } else if (current(active)) {
          if (result === "restored") {
            notice("Restored the shared script for everyone.", "ok");
            void loadList(version.id);
          } else if (result === "noop") {
            notice("The shared script already matches this version.", "ok");
          } else if (result === "too-large") {
            notice("This restore is too large to send to the relay. You can still put back individual beats.", "warn");
          } else if (result === "restore-limit") {
            notice("This shared script has reached its restore limit. You can still save the version as a separate copy.", "warn");
          } else if (result === "forbidden") {
            notice("You don’t have permission to restore for everyone.", "warn");
            void loadList(version.id);
          } else {
            notice("Someone is still typing. Ask them to pause and try again.", "warn");
          }
        }
      } catch {
        if (current(active)) notice("Could not restore this version. Check your connection and try again.", "warn");
      } finally { close(); }
    });
    document.body.append(backdrop);
    history.setAttribute("inert", "");
    cancel.focus();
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
    if (sharedHistory === "check-restore") void loadList(versionId, false, true);
    if (sharedHistory === "named") {
      namedOnly = !namedOnly;
      showList();
      listElement()?.querySelector<HTMLButtonElement>('[data-shared-history="named"]')?.focus();
    }
    if (sharedHistory === "cancel-name") showList(button.closest(".history-card")?.querySelector<HTMLButtonElement>("[data-shared-version]")?.dataset.sharedVersion);
    const signal = request?.signal;
    if (!preview || !signal || !current(signal)) return true;
    if (sharedHistory === "changes") void toggleChanges();
    if (sharedHistory === "restore") confirmRestore(button, signal);
    if (sharedHistory === "save") void save(preview, signal);
    if (sharedHistory === "put-back") {
      const entry = preview.outline[Number(beatIndex)];
      if (entry && "beat" in entry) {
        if (source?.putBack?.(entry.beat)) notice("Put the beat back in the shared script.", "ok");
        else notice("Could not put this beat back. Check that the shared script can be edited.", "warn");
      }
    }
    return true;
  }

  return { render, click, reset, focusOnOpen, close: closeShared, dispose() {
    viewBefore?.removeEventListener("click", openBeforeRestore);
    dismiss?.removeEventListener("click", dismissUndoNotice);
    if (undoNotice) undoNotice.hidden = true;
    unsubscribe();
    closeShared(false);
  } };
}
