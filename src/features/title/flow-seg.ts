import type { ActionRegistry } from "../../application/actions.ts";
import type { FlowStep, Workspace } from "../../application/workspace.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";
import { enterFlowStep } from "./flow-motion.ts";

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
  ["post", "btn-post"],
  ["packaging", "btn-packaging"]
];

const BADGE_SETTLE_MS = 400;

export function mountFlowSeg(window: Window, ports: FlowSegPorts): { refresh: () => void; dispose: () => void } {
  const document = window.document;
  const seg = document.querySelector<HTMLElement>(".flow-seg");
  if (!seg) return { refresh: () => {}, dispose: () => {} };
  const segment: HTMLElement = seg;
  const life = createViewLifetime(window);
  const body = document.body;
  const pill = document.createElement("span");
  pill.className = "flow-seg-pill";
  pill.setAttribute("aria-hidden", "true");
  segment.prepend(pill);
  let pillBox = "";
  let shownStep = ports.workspace.current();
  let stepQueued = false;

  function refresh(): void {
    if (!life.active()) return;
    const step = ports.workspace.current();
    for (const [id, buttonId] of STEP_BUTTONS) {
      document.getElementById(buttonId)?.setAttribute("aria-pressed", id === step ? "true" : "false");
    }
    body.setAttribute("data-flow-step", step);
  }

  function placePill(glide: boolean): void {
    if (!life.active()) return;
    const active = segment.querySelector<HTMLElement>('.flow-step[aria-pressed="true"]');
    const width = active?.offsetWidth ?? 0;
    if (!active || width <= 0) {
      segment.classList.remove("has-pill");
      pillBox = "";
      return;
    }
    const box = [active.offsetLeft, active.offsetTop, width, active.offsetHeight].join(" ");
    if (box === pillBox) return;
    const snap = !glide || pillBox === "";
    if (snap) pill.classList.add("is-snapping");
    pill.style.top = active.offsetTop + "px";
    pill.style.height = active.offsetHeight + "px";
    pill.style.width = width + "px";
    pill.style.transform = `translate3d(${active.offsetLeft}px, 0, 0)`;
    segment.classList.add("has-pill");
    pillBox = box;
    if (!snap) return;
    void pill.offsetWidth;
    pill.classList.remove("is-snapping");
  }

  function settleStep(): void {
    stepQueued = false;
    if (!life.active()) return;
    const step = ports.workspace.current();
    const moved = step !== shownStep;
    placePill(moved);
    if (!moved) return;
    const from = shownStep;
    shownStep = step;
    enterFlowStep(window, from, step);
  }

  function stepChanged(): void {
    refresh();
    if (stepQueued || !life.active()) return;
    stepQueued = true;
    void Promise.resolve().then(settleStep);
  }

  function refreshBadge(): void {
    if (!life.active()) return;
    const badge = document.getElementById("post-badge");
    if (!badge) return;
    const count = ports.postCount();
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.hidden = count === 0;
    placePill(false);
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
  life.listen(document.getElementById("btn-flow-present"), "click", function () { ports.actions.invoke("present", "button"); });
  life.listen(document.getElementById("btn-post"), "click", function () { goTo("post", "workspace-post"); });
  life.listen(document.getElementById("btn-packaging"), "click", function () { goTo("packaging", "workspace-packaging"); });
  life.release(ports.workspace.onChange(stepChanged));
  life.release(ports.onDocumentChange(scheduleBadge));
  life.release(function () { if (badgeTimer) window.clearTimeout(badgeTimer); badgeTimer = 0; });
  life.release(function () { body.removeAttribute("data-flow-step"); });
  life.release(function () { pill.remove(); segment.classList.remove("has-pill"); });
  const Observer = (window as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
  if (typeof Observer === "function") {
    const observer = new Observer(function () { placePill(false); });
    observer.observe(segment);
    life.release(function () { observer.disconnect(); });
  }
  refresh();
  refreshBadge();
  return { refresh: function () { refresh(); refreshBadge(); }, dispose: life.dispose };
}
