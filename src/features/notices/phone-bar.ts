import { createViewLifetime } from "../common/view-lifetime.ts";

const PANEL_CLOSERS: [string, string][] = [
  ["production-panel", "production-close"],
  ["gear-panel", "gear-close"],
  ["broll-panel", "broll-close"],
  ["comments-panel", "comments-panel-close"],
  ["beat-panel", "beat-panel-close"],
  ["history-panel", "history-close"],
  ["workspace", "btn-split"]
];

const COUNT_WORDS: Record<string, [string, string]> = {
  "production-badge": ["item", "items"],
  "post-badge": ["item", "items"],
  "comments-badge": ["open", "open"]
};

export function mountPhoneBar({ window }: { window: Window }) {
  const document = window.document;
  const life = createViewLifetime(window);
  const bar = document.getElementById("phone-bar");
  if (!bar) return { dispose: life.dispose };
  const script = bar.querySelector<HTMLElement>('[data-for="script"]');
  const modes = document.getElementById("phone-modes");
  let resumeWrite = false;

  function isShown(id: string) {
    const el = document.getElementById(id);
    return !!el && !el.hidden;
  }

  function syncTab(tab: HTMLElement, anyPanelOpen: boolean, workspaceStep: string) {
    const panelId = tab.getAttribute("data-panel");
    const target = tab.getAttribute("data-for");
    const current = target === "script" ? !anyPanelOpen
      : panelId === "workspace" ? target === workspaceStep
      : !!panelId && isShown(panelId);
    if (current) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }

  function syncBadge(tab: HTMLElement, activeView: string) {
    const badgeId = tab.getAttribute("data-badge");
    const countEl = tab.querySelector<HTMLElement>(".phone-tab-count");
    if (!badgeId || !countEl) return;
    const badge = document.getElementById(badgeId);
    const n = badge && !badge.hidden ? badge.textContent : "";
    if (countEl.textContent !== n) countEl.textContent = n;
    countEl.hidden = !n;
    const more = tab.id === "phone-more";
    const label = tab.querySelector(".phone-tab-label, .phone-link-label")?.textContent ?? "";
    const words = more ? ["open comment", "open comments"] : COUNT_WORDS[badgeId] || ["", ""];
    const current = more && activeView ? ", " + activeView : "";
    const count = n ? ", " + n + " " + words[n === "1" ? 0 : 1] : "";
    if (current || count) tab.setAttribute("aria-label", label + current + count);
    else tab.removeAttribute("aria-label");
  }

  function syncScript(anyPanelOpen: boolean) {
    if (anyPanelOpen) {
      script?.removeAttribute("popovertarget");
      script?.removeAttribute("aria-label");
      modes?.hidePopover?.();
      return;
    }
    resumeWrite = false;
    const writing = isShown("writer");
    script?.setAttribute("popovertarget", "phone-modes");
    script?.setAttribute("aria-label", "Script, " + (writing ? "Write" : "Split") + " view, change view");
    modes?.querySelectorAll<HTMLElement>("[data-mode]").forEach(button => {
      button.setAttribute("aria-pressed", String((button.dataset.mode === "write") === writing));
    });
  }

  function syncPhoneBar() {
    const bar = document.getElementById("phone-bar");
    if (!bar) return;
    const anyPanelOpen = PANEL_CLOSERS.some(function (pair) { return isShown(pair[0]); });
    syncScript(anyPanelOpen);
    const step = document.body.dataset.flowStep;
    const productionPanel = isShown("gear-panel") || isShown("broll-panel") || isShown("production-panel");
    const workspaceStep = isShown("workspace") && (step === "post" || step === "packaging") ? "btn-" + step
      : isShown("workspace") || productionPanel ? "btn-production" : "";
    bar.querySelectorAll<HTMLElement>("[data-for]").forEach(function (tab) { syncTab(tab, anyPanelOpen, workspaceStep); });
    const active = bar.querySelector(".phone-link[aria-current] .phone-link-label")?.textContent ?? "";
    bar.querySelectorAll<HTMLElement>("[data-badge]").forEach(tab => syncBadge(tab, active));
  }

  function closeOpenPanels() {
    PANEL_CLOSERS.forEach(function (pair) {
      if (!isShown(pair[0])) return;
      const close = document.getElementById(pair[1]);
      if (close) close.click();
    });
  }

  function leaveWriter(tab: HTMLElement): boolean {
    document.getElementById("wr-close")?.click();
    if (isShown("writer")) return false;
    resumeWrite = true;
    // why: leaving Write puts the caret back in the script, which would raise the keyboard over the panel
    tab.focus();
    return true;
  }

  function onClick(e: Event) {
    const tab = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-for], [data-mode]") : null;
    if (!tab) return;
    if (tab.dataset.mode) {
      modes?.hidePopover?.();
      if (tab.dataset.mode === "write" && !isShown("writer")) document.getElementById("btn-write")?.click();
      if (tab.dataset.mode === "split" && isShown("writer")) document.getElementById("wr-close")?.click();
      return;
    }
    document.getElementById("phone-views")?.hidePopover?.();
    const target = tab.getAttribute("data-for");
    if (target === "script") {
      if (tab.hasAttribute("popovertarget")) return;
      e.preventDefault();
      closeOpenPanels();
      if (resumeWrite && !isShown("writer") && !PANEL_CLOSERS.some(([id]) => isShown(id))) {
        document.getElementById("btn-write")?.click();
      }
      return;
    }
    if (isShown("writer")) {
      const focus = tab.closest("#phone-views") ? document.getElementById("phone-more") : tab;
      if (!isShown(tab.getAttribute("data-panel") ?? "") && !leaveWriter(focus ?? tab)) return;
    }
    const btn = target === "btn-sidekick" && isShown("comments-panel")
      ? document.querySelector<HTMLElement>('#comments-panel [data-sidekick-tab="beat"]')
      : target ? document.getElementById(target) : null;
    if (btn) btn.click();
  }
  life.listen(bar, "click", onClick);
  life.listen(document, "keydown", event => {
    if (event.key !== "Escape" || !bar.showPopover || !bar.querySelector(":popover-open")) return;
    // why: the browser dismisses the popover after keydown, so the same Escape must not reach the view beneath it.
    event.stopPropagation();
  }, true);

  if (typeof MutationObserver === "function") {
    const observer = new MutationObserver(function () { if (life.active()) syncPhoneBar(); });
    life.release(function () { observer.disconnect(); });
    ["writer", ...PANEL_CLOSERS.map(function (pair) { return pair[0]; })].forEach(function (id) {
      const panel = document.getElementById(id);
      if (panel) observer.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
    });
    observer.observe(document.body, { attributes: true, attributeFilter: ["data-flow-step"] });
    bar.querySelectorAll("[data-badge]").forEach(function (tab) {
      const badgeId = tab.getAttribute("data-badge");
      const badge = badgeId ? document.getElementById(badgeId) : null;
      if (badge) observer.observe(badge, { attributes: true, attributeFilter: ["hidden"], childList: true, characterData: true, subtree: true });
    });
  }
  syncPhoneBar();
  return { dispose: life.dispose };
}
