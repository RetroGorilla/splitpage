import type { ActionRegistry } from "../../application/actions.ts";
import type { FlowStep, Workspace } from "../../application/workspace.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";

export interface FlowSegPorts {
  readonly workspace: Pick<Workspace, "current" | "stored" | "set" | "onChange">;
  readonly actions: Pick<ActionRegistry, "invoke">;
  readonly postCount: () => number;
  readonly onDocumentChange: (listener: () => void) => () => void;
}

const STEP_BUTTONS: readonly (readonly [FlowStep, string])[] = [
  ["write", "btn-write"],
  ["split", "btn-split"],
  ["production", "btn-production"],
  ["post", "btn-post"]
];

const PRODUCTION_PANEL = "production-panel";
const BADGE_SETTLE_MS = 400;

export function mountFlowSeg(window: Window, ports: FlowSegPorts): { refresh: () => void; dispose: () => void } {
  const document = window.document;
  const seg = document.querySelector<HTMLElement>(".flow-seg");
  if (!seg) return { refresh: () => {}, dispose: () => {} };
  const life = createViewLifetime(window);
  const body = document.body;

  function refresh(): void {
    if (!life.active()) return;
    const step = ports.workspace.current();
    for (const [id, buttonId] of STEP_BUTTONS) {
      document.getElementById(buttonId)?.setAttribute("aria-pressed", id === step ? "true" : "false");
    }
    body.setAttribute("data-flow-step", step);
  }

  function refreshBadge(): void {
    if (!life.active()) return;
    const badge = document.getElementById("post-badge");
    if (!badge) return;
    const count = ports.postCount();
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.hidden = count === 0;
  }

  function followPanel(): void {
    const panel = document.getElementById(PRODUCTION_PANEL);
    if (!panel) return;
    const stored = ports.workspace.stored();
    if (!panel.hidden && stored === "split") ports.workspace.set("production");
    else if (panel.hidden && stored !== "split") ports.workspace.set("split");
    refresh();
  }

  let badgeTimer = 0;
  function scheduleBadge(): void {
    if (!life.active()) return;
    if (badgeTimer) window.clearTimeout(badgeTimer);
    badgeTimer = window.setTimeout(function () { badgeTimer = 0; refreshBadge(); }, BADGE_SETTLE_MS);
  }

  function goTo(step: FlowStep, action: string): void {
    if (ports.workspace.current() === step) return;
    ports.actions.invoke(action, "button");
  }

  life.listen(document.getElementById("btn-split"), "click", function () { goTo("split", "split"); });
  life.listen(document.getElementById("btn-production"), "click", function () { goTo("production", "workspace-production"); });
  life.listen(document.getElementById("btn-post"), "click", function () { goTo("post", "workspace-post"); });
  life.release(ports.workspace.onChange(refresh));
  life.release(ports.onDocumentChange(scheduleBadge));
  life.release(function () { if (badgeTimer) window.clearTimeout(badgeTimer); badgeTimer = 0; });
  const panel = document.getElementById(PRODUCTION_PANEL);
  const Observer = (window as Window & typeof globalThis).MutationObserver;
  if (panel && typeof Observer === "function") {
    const observer = new Observer(followPanel);
    observer.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
    life.release(function () { observer.disconnect(); });
  }
  life.release(function () { body.removeAttribute("data-flow-step"); });
  refresh();
  refreshBadge();
  return { refresh: function () { refresh(); refreshBadge(); }, dispose: life.dispose };
}
