import type { ButtonActions } from "../../application/actions.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";
import { beatTabHtml, beatView } from "./beat-tab.ts";
import type { BeatView, SidekickLink, SidekickSectionId } from "./beat-tab.ts";
import { inspectedItem, inspectorHtml, steppedPlace } from "./inspector.ts";
import type { InspectorPlace } from "./inspector.ts";
import { BEAT_PANEL, COMMENTS_PANEL } from "./ports.ts";
import type { SidekickMount, SidekickPorts } from "./ports.ts";

export interface SidekickMountPorts extends SidekickPorts {
  readonly runFromButton: ButtonActions["runFromButton"];
}

type ReadEntries = (doc: DocumentView) => ReturnType<SidekickPorts["production"]["entries"]>;

interface Inspecting {
  readonly section: SidekickSectionId;
  readonly item: string;
  readonly index: number;
}

function plainTextIn(document: Document): (html: string) => string {
  const template = document.createElement("template");
  return function (html: string): string {
    if (!html) return "";
    template.innerHTML = html;
    for (const line of template.content.querySelectorAll("br, div, p, li, blockquote, h1, h2, h3, h4, h5, h6")) {
      line.before(" ");
      if (line.tagName !== "BR") line.after(" ");
    }
    return (template.content.textContent ?? "").replace(/\s+/g, " ").trim();
  };
}

export function startSidekick(window: Window, ports: SidekickMountPorts): SidekickMount {
  const document = window.document;
  const life = createViewLifetime(window);
  const plain = plainTextIn(document);
  let pinnedRow: string | null = null;
  let inspecting: Inspecting | null = null;
  let frame = 0;
  let painted: { host: HTMLElement; html: string } | null = null;

  function paint(host: HTMLElement, html: string): void {
    // why: the panel observer can request a second render between pointerdown and click on the same row
    if (painted?.host === host && painted.html === html) return;
    host.innerHTML = html;
    painted = { host, html };
  }

  function panel(id: string): HTMLElement | null {
    return document.getElementById(id);
  }

  function isShown(id: string): boolean {
    const el = panel(id);
    return el !== null && !el.hidden;
  }

  function currentView(): BeatView | null {
    const doc = ports.document.current();
    if (!doc) return null;
    return beatView({
      doc,
      numbering: ports.document.numbering(),
      rowId: pinnedRow ?? ports.focus.lastRow(),
      entries: (ports.production.entries as ReadEntries)(doc),
      shots: isShown(BEAT_PANEL) ? ports.footage.entries() : [],
      plain
    });
  }

  function placeOf(view: BeatView, at: Inspecting): InspectorPlace | null {
    const section = view.sections.find(s => s.id === at.section);
    if (!section || !section.items.length) return null;
    const found = section.items.findIndex(item => item.id === at.item);
    const index = found !== -1 ? found : Math.min(at.index, section.items.length - 1);
    return { section, index };
  }

  function labels(view: BeatView | null): void {
    document.querySelectorAll(".sidekick-beat-id").forEach(el => { el.textContent = view?.label ? " " + view.label : ""; });
    document.querySelectorAll(".sidekick-beat-word").forEach(el => { el.classList.toggle("sr-only", !!view?.label); });
    document.querySelectorAll<HTMLElement>(".sidekick-comment-count").forEach(el => {
      const n = view?.openComments ?? 0;
      el.textContent = String(n);
      el.hidden = n === 0;
    });
    pressed();
  }

  function pressed(): void {
    document.getElementById("btn-sidekick")?.setAttribute("aria-pressed", isShown(BEAT_PANEL) || isShown(COMMENTS_PANEL) ? "true" : "false");
  }

  const framed = typeof window.requestAnimationFrame === "function";

  function cancelFrame(): void {
    if (!frame) return;
    if (framed) window.cancelAnimationFrame(frame);
    else window.clearTimeout(frame);
    frame = 0;
  }

  function render(): void {
    if (!life.active()) return;
    cancelFrame();
    const view = currentView();
    labels(view);
    const host = document.getElementById("beat-panel-body");
    if (!host || !isShown(BEAT_PANEL)) return;
    if (!view) {
      inspecting = null;
      paint(host, '<p class="sk-empty">Open a script to see what each beat needs.</p>');
      return;
    }
    const place = inspecting ? placeOf(view, inspecting) : null;
    if (inspecting && !place) inspecting = null;
    if (place) {
      const item = inspectedItem(place);
      inspecting = item ? { section: place.section.id, item: item.id, index: place.index } : null;
      paint(host, inspectorHtml(place));
      return;
    }
    paint(host, beatTabHtml(view));
  }

  function schedule(): void {
    if (!life.active() || frame) return;
    const run = function (): void { frame = 0; render(); };
    frame = framed ? window.requestAnimationFrame(run) : window.setTimeout(run, 0);
  }

  function openBeat(): void {
    ports.panels.open(BEAT_PANEL);
    render();
  }

  function toggle(): void {
    if (isShown(BEAT_PANEL)) ports.panels.close(BEAT_PANEL);
    else if (isShown(COMMENTS_PANEL)) ports.panels.close(COMMENTS_PANEL);
    else openBeat();
  }

  function follow(link: SidekickLink): void {
    if (link.kind === "workspace") ports.openWorkspace(link.workspace);
    else if (link.kind === "broll") ports.openBroll();
    else ports.openComments();
  }

  function stepBeat(by: number): void {
    const doc = ports.document.current();
    const view = currentView();
    if (!doc || !view) return;
    const next = doc.rows[view.index + by];
    if (!next) return;
    pinnedRow = next.id;
    inspecting = null;
    render();
    ports.revealRow(next.id);
  }

  function inspect(section: SidekickSectionId, item: string, index: number): void {
    inspecting = { section, item, index };
    render();
    document.querySelector<HTMLElement>("#beat-panel-body .sk-insp-title")?.focus({ preventScroll: true });
  }

  function back(): void {
    const was = inspecting;
    inspecting = null;
    render();
    if (!was) return;
    const row = Array.from(document.querySelectorAll<HTMLElement>("#beat-panel-body .sk-row"))
      .find(el => el.getAttribute("data-section") === was.section && el.getAttribute("data-item") === was.item);
    row?.focus({ preventScroll: true });
  }

  function openInspected(): void {
    const view = currentView();
    const place = view && inspecting ? placeOf(view, inspecting) : null;
    const item = place ? inspectedItem(place) : null;
    if (!view || !item) return;
    if (item.kind === "tag") ports.revealTag(view.rowId, item.id);
    else if (item.kind === "shot") ports.openShot(item.id);
    else ports.showComment(item.id);
  }

  function onBodyClick(event: Event): void {
    const target = event.target as Element | null;
    const step = target?.closest("[data-step-beat]");
    if (step) { stepBeat(Number(step.getAttribute("data-step-beat"))); return; }
    const link = target?.closest(".sk-sec-link");
    if (link) {
      const kind = link.getAttribute("data-link");
      const workspace = link.getAttribute("data-workspace");
      if (kind === "workspace" && (workspace === "production" || workspace === "post")) follow({ kind, workspace });
      else if (kind === "broll" || kind === "comments") follow({ kind });
      return;
    }
    const row = target?.closest(".sk-row");
    if (row) {
      const section = row.getAttribute("data-section") as SidekickSectionId | null;
      if (section) inspect(section, row.getAttribute("data-item") ?? "", Number(row.getAttribute("data-index")) || 0);
      return;
    }
    const control = target?.closest("[data-inspector]")?.getAttribute("data-inspector");
    if (control === "back") back();
    else if (control === "open") openInspected();
    else if ((control === "prev" || control === "next") && inspecting) {
      const view = currentView();
      const place = view ? placeOf(view, inspecting) : null;
      if (!place) return;
      const next = steppedPlace(place, control === "prev" ? -1 : 1);
      const item = inspectedItem(next);
      if (item) inspect(next.section.id, item.id, next.index);
    }
  }

  function onTabClick(event: Event): void {
    const tab = (event.target as Element | null)?.closest("[data-sidekick-tab]");
    if (!tab || tab.getAttribute("aria-selected") === "true") return;
    if (tab.getAttribute("data-sidekick-tab") === "beat") openBeat();
    else ports.openComments();
  }

  const beat = panel(BEAT_PANEL);
  life.listen(document.getElementById("beat-panel-body"), "click", onBodyClick);
  life.listen(beat, "keydown", function (event) {
    if (event.key !== "Escape" || !inspecting || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    back();
  });
  for (const id of [BEAT_PANEL, COMMENTS_PANEL]) life.listen(panel(id)?.querySelector(".sidekick-tabs") ?? null, "click", onTabClick);
  life.listen(document.getElementById("beat-panel-close"), "click", function () { ports.panels.close(BEAT_PANEL); });
  life.listen(document.getElementById("btn-sidekick"), "click", function () { ports.runFromButton("panel-beat"); });
  life.listen(document, "focusin", function (event) {
    if (!isShown(BEAT_PANEL) || beat?.contains(event.target as Node)) return;
    pinnedRow = null;
    schedule();
  });
  function scheduleWhileShown(): void {
    if (isShown(BEAT_PANEL) || isShown(COMMENTS_PANEL)) schedule();
  }
  life.release(ports.document.onChange(scheduleWhileShown));
  life.release(ports.document.onReplaced(function () {
    inspecting = null;
    pinnedRow = null;
    scheduleWhileShown();
  }));
  const Observer = (window as Window & typeof globalThis).MutationObserver;
  if (typeof Observer === "function") {
    const observer = new Observer(function () {
      if (!isShown(BEAT_PANEL)) { inspecting = null; pinnedRow = null; }
      pressed();
      scheduleWhileShown();
    });
    for (const id of [BEAT_PANEL, COMMENTS_PANEL]) {
      const el = panel(id);
      if (el) observer.observe(el, { attributes: true, attributeFilter: ["hidden"] });
    }
    life.release(function () { observer.disconnect(); });
  }
  life.release(cancelFrame);

  return {
    toggle,
    openBeat,
    shown: () => isShown(BEAT_PANEL),
    render,
    dispose: life.dispose
  };
}
