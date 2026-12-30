import type { HelpPorts, HelpMount } from "./ports.ts";
import { addListener } from "../common/listeners.ts";
import { setShown } from "../common/motion.ts";

let ports: HelpPorts | null = null;
const listeners: Array<() => void> = [];

function scrollHelpTo(id: string) {
  const body = document.getElementById("help-body");
  const target = id && document.getElementById(id);
  if (!body || !target) return;
  const bodyRect = body.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  body.scrollTop += (targetRect.top - bodyRect.top) - 12;
}

let helpReturnFocus: (Element & { focus?: unknown }) | null = null;

function openHelp(anchor?: string) {
  const modal = document.getElementById("help-modal");
  if (!modal) return;
  suspendTourForHelp();
  (ports as HelpPorts).sidePanels.closeAll();
  helpReturnFocus = document.activeElement;
  modal.hidden = false;
  if (anchor) scrollHelpTo(anchor);
  else {
    const body = document.getElementById("help-body");
    if (body) body.scrollTop = 0;
  }
  const closeBtn = document.getElementById("help-close");
  if (closeBtn) closeBtn.focus();
}

function closeHelp() {
  const modal = document.getElementById("help-modal");
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  if (tourSuspendedAt >= 0) {
    helpReturnFocus = null;
    resumeTourAfterHelp();
    return;
  }
  if (helpReturnFocus && typeof helpReturnFocus.focus === "function") {
    try { helpReturnFocus.focus({ preventScroll: true }); } catch (e) {}
  }
  helpReturnFocus = null;
}

function suspendTourForHelp() {
  if (tourStepIndex < 0) return;
  const overlay = document.getElementById("tour-overlay");
  if (!overlay) return;
  tourSuspendedAt = tourStepIndex;
  tourStepIndex = -1;
  (ports as HelpPorts).viewFlags.setTourOpen(false);
  overlay.hidden = true;
}

function resumeTourAfterHelp() {
  const at = tourSuspendedAt;
  tourSuspendedAt = -1;
  if (at < 0) return;
  const overlay = document.getElementById("tour-overlay");
  if (!overlay) return;
  tourStepIndex = at;
  (ports as HelpPorts).viewFlags.setTourOpen(true);
  overlay.hidden = false;
  renderTourStep();
}

function injectTaggingHelpGuideLink() {
  const body = document.querySelector("#tagging-help .tagging-help-foot") ||
    document.querySelector("#tagging-help .tagging-help-body");
  if (!body || document.getElementById("tagging-help-fullguide")) return;
  const wrap = document.createElement("div");
  wrap.className = "tagging-help-fullguide";
  wrap.id = "tagging-help-fullguide";
  const a = document.createElement("a");
  a.href = "#";
  a.textContent = "Open the full guide";
  listeners.push(addListener(a, "click", function (e) {
    e.preventDefault();
    openHelp("help-tagging-and-breakdown");
  }));
  wrap.appendChild(a);
  body.appendChild(wrap);
}


interface HelpTourStep {
  selectors: readonly string[];
  title: string;
  body: string;
  slug: string;
  showTaggingHelp?: boolean;
}

const TOUR_STEPS: HelpTourStep[] = [
  {
    selectors: ["#rows .row"],
    title: "Two columns",
    body: "The left column is what the viewer sees. The right is what gets said out loud.",
    slug: "help-write-a-script"
  },
  {
    selectors: [".visual-cell .cell-editable"],
    title: "Tag shortcuts",
    body: "Type [prop], {location}, ^cast^, ~vfx~, |sfx| or <gear> in a visual note and the closing character makes the tag.",
    slug: "help-tagging-and-breakdown",
    showTaggingHelp: true
  },
  {
    selectors: ["#btn-comments", "#btn-sidekick", "#phone-more"],
    title: "Leave a comment",
    body: "Select some text in the script, then Comment — it stays anchored to that exact phrase.",
    slug: "help-comment-and-review"
  },
  {
    selectors: ["#btn-save"],
    title: "Save",
    body: "Save writes a Markdown file by default — readable anywhere a document opens.",
    slug: "help-saving-your-script"
  },
  {
    selectors: ["#btn-command"],
    title: "Present",
    body: "Search runs any command. Present opens the teleprompter, with Follow My Voice to scroll it as you read aloud.",
    slug: "help-presenting"
  }
];

let tourStepIndex = -1;
let tourSteps: HelpTourStep[] = TOUR_STEPS;
let tourResizeHandler: EventListener | null = null;
let tourTaggingHelpWasHidden: boolean | "until-found" = true;
let tourSuspendedAt = -1;

function markTourDone() {
  (ports as HelpPorts).preferences.tourFinished();
}

function shown(el: Element): boolean {
  return !el.closest("[hidden]") && (!el.checkVisibility || el.checkVisibility());
}

function tourTarget(step: HelpTourStep): Element | null {
  for (const selector of step.selectors) {
    const el = document.querySelector(selector);
    if (!el) continue;
    if (shown(el)) return el;
    const tab = el.id ? document.querySelector('#phone-bar [data-for="' + el.id + '"]') : null;
    if (tab && tab.getClientRects().length) return tab;
  }
  return null;
}

function positionTourStep() {
  if (tourStepIndex < 0) return;
  const step = tourSteps[tourStepIndex] as HelpTourStep;
  const target = tourTarget(step);
  const cutout = document.getElementById("tour-cutout");
  const card = document.getElementById("tour-card");
  if (!cutout || !card) return;
  if (!target) { cutout.style.width = cutout.style.height = "0px"; return; }

  const r = target.getBoundingClientRect();
  const pad = 6;
  cutout.style.left = (r.left - pad) + "px";
  cutout.style.top = (r.top - pad) + "px";
  cutout.style.width = (r.width + pad * 2) + "px";
  cutout.style.height = (r.height + pad * 2) + "px";

  let vw = window.innerWidth;
  const vh = window.innerHeight;
  if (vw <= 480) {
    card.style.left = "";
    card.style.top = "";
    return;
  }

  const cardW = card.offsetWidth || 300;
  const cardH = card.offsetHeight || 180;
  const reference = document.getElementById("tagging-help");
  const box = reference && !reference.hidden ? reference.getBoundingClientRect() : null;
  let sheetTop = 0;
  if (box && box.left >= cardW + 32) {
    if (r.right + 16 + cardW <= box.left || r.left - 16 - cardW >= 0 || r.bottom + 16 + cardH <= vh) vw = box.left;
  } else if (box) sheetTop = box.top;
  let left, top;
  if (r.right + 16 + cardW <= vw) {
    left = r.right + 16;
    top = Math.max(16, Math.min(r.top, vh - cardH - 16));
  } else if (r.left - 16 - cardW >= 0) {
    left = r.left - 16 - cardW;
    top = Math.max(16, Math.min(r.top, vh - cardH - 16));
  } else if (r.bottom + 16 + cardH <= vh) {
    left = Math.max(16, Math.min(r.left, vw - cardW - 16));
    top = r.bottom + 16;
  } else {
    left = Math.max(16, Math.min(r.left, vw - cardW - 16));
    top = Math.max(16, r.top - cardH - 16);
  }
  if (sheetTop) top = Math.max(8, Math.min(top, sheetTop - cardH - 16));
  card.style.left = left + "px";
  card.style.top = top + "px";
  document.getElementById("tour-overlay")?.classList.toggle("is-over-reference",
    !!box && left < box.right && left + cardW > box.left && top < box.bottom && top + cardH > box.top);
}

function renderTourStep() {
  const step = tourSteps[tourStepIndex] as HelpTourStep;
  (document.getElementById("tour-step") as HTMLElement).textContent = "Step " + (tourStepIndex + 1) + " of " + tourSteps.length;
  (document.getElementById("tour-title") as HTMLElement).textContent = step.title;
  (document.getElementById("tour-body") as HTMLElement).textContent = step.body;

  const link = document.getElementById("tour-readmore") as HTMLElement;
  link.onclick = function (e) {
    e.preventDefault();
    openHelp(step.slug);
  };
  tourReadMoreLink = link;

  (document.getElementById("tour-back") as HTMLButtonElement).disabled = tourStepIndex === 0;
  (document.getElementById("tour-next") as HTMLElement).textContent =
    tourStepIndex === tourSteps.length - 1 ? "Finish" : "Next";

  const taggingHelp = document.getElementById("tagging-help");
  if (taggingHelp) setShown(taggingHelp, !!step.showTaggingHelp);

  const target = tourTarget(step);
  // why: closing a panel holds the script's place for some frames, which would scroll back over the step
  (ports as HelpPorts).releaseScriptPlace();
  if (target && target.scrollIntoView) target.scrollIntoView({ block: "center" });
  positionTourStep();
}

function startTour() {
  if (!(ports as HelpPorts).document.current()) {
    (ports as HelpPorts).notices.show("Still loading…", "warn");
    return;
  }
  const overlay = document.getElementById("tour-overlay");
  if (!overlay) return;
  (ports as HelpPorts).sidePanels.closeAll();
  (ports as HelpPorts).sidePanels.close("newtab-page");
  (ports as HelpPorts).showScript();
  const root = document.getElementById("root");
  // why: the highlight is measured at once, so the closed panel's room must be given back to the script first
  if (root?.getAnimations) root.getAnimations().forEach(function (animation) { animation.finish(); });
  tourSuspendedAt = -1;
  closeHelp();
  const taggingHelp = document.getElementById("tagging-help");
  tourTaggingHelpWasHidden = taggingHelp ? taggingHelp.hidden : true;

  tourSteps = TOUR_STEPS.filter(function (step) { return tourTarget(step); });
  if (!tourSteps.length) return;
  tourStepIndex = 0;
  (ports as HelpPorts).viewFlags.setTourOpen(true);
  overlay.hidden = false;
  renderTourStep();

  if (!tourResizeHandler) {
    tourResizeHandler = function () { positionTourStep(); };
    listeners.push(addListener(window, "resize", tourResizeHandler));
    listeners.push(addListener(window, "scroll", tourResizeHandler, true));
  }
}

function endTour() {
  tourSuspendedAt = -1;
  const overlay = document.getElementById("tour-overlay");
  if (overlay) overlay.hidden = true;
  const taggingHelp = document.getElementById("tagging-help");
  if (taggingHelp) setShown(taggingHelp, !tourTaggingHelpWasHidden);
  tourStepIndex = -1;
  (ports as HelpPorts).viewFlags.setTourOpen(false);
  markTourDone();
}

function tourNext() {
  if (tourStepIndex < tourSteps.length - 1) { tourStepIndex++; (ports as HelpPorts).viewFlags.setTourOpen(true); renderTourStep(); }
  else endTour();
}

function tourBack() {
  if (tourStepIndex > 0) { tourStepIndex--; (ports as HelpPorts).viewFlags.setTourOpen(true); renderTourStep(); }
}

let tourReadMoreLink: HTMLElement | null = null;

export function startHelp(given: HelpPorts): HelpMount {
  ports = given;
  const guideExisted = document.getElementById("tagging-help-fullguide");
  injectTaggingHelpGuideLink();

  (function wireHelpModal() {
    const modal = document.getElementById("help-modal");
    const toc = document.getElementById("help-toc");
    const body = document.getElementById("help-body");
    if (!modal) return;

    const closeBtn = document.getElementById("help-close");
    if (closeBtn) listeners.push(addListener(closeBtn, "click", closeHelp));

    listeners.push(addListener(modal, "click", function (e) {
      if ((e.target as HTMLElement).id === "help-modal") closeHelp();
    }));

    const onAnchorClick = function (e: Event) {
      const a = (e.target as HTMLElement).closest('a[href^="#"]');
      if (!a) return;
      e.preventDefault();
      scrollHelpTo((a.getAttribute("href") as string).slice(1));
    };
    if (toc) listeners.push(addListener(toc, "click", onAnchorClick));
    if (body) listeners.push(addListener(body, "click", onAnchorClick));

    listeners.push(addListener(window, "keydown", function (e) {
      if ((e as KeyboardEvent).key === "Escape" && !modal.hidden) { e.preventDefault(); closeHelp(); }
    }));

    listeners.push(addListener(document, "focusin", function (e) {
      if (modal.hidden || modal.contains(e.target as Node | null)) return;
      e.stopPropagation();
      const target = document.getElementById("help-close");
      if (target) target.focus();
    }));
  })();

  (function wireTour() {
    const overlay = document.getElementById("tour-overlay");
    if (!overlay) return;
    listeners.push(addListener(document.getElementById("tour-next") as HTMLElement, "click", tourNext));
    listeners.push(addListener(document.getElementById("tour-back") as HTMLElement, "click", tourBack));
    listeners.push(addListener(document.getElementById("tour-skip") as HTMLElement, "click", function () { endTour(); }));
    listeners.push(addListener(window, "keydown", function (e) {
      if ((e as KeyboardEvent).key === "Escape" && !e.defaultPrevented && !overlay.hidden) {
        e.preventDefault();
        endTour();
      }
    }));
  })();
  let disposed = false;
  return {
    openHelp, startTour,
    dispose: function () {
      if (disposed) return;
      disposed = true;
      while (listeners.length) (listeners.pop() as () => void)();
      if (tourReadMoreLink) tourReadMoreLink.onclick = null;
      tourReadMoreLink = null;
      const overlay = document.getElementById("tour-overlay");
      if (overlay) overlay.hidden = true;
      const modal = document.getElementById("help-modal");
      if (modal) modal.hidden = true;
      const taggingHelp = document.getElementById("tagging-help");
      if (taggingHelp && tourStepIndex >= 0) setShown(taggingHelp, !tourTaggingHelpWasHidden);
      if (!guideExisted) {
        const guide = document.getElementById("tagging-help-fullguide");
        if (guide) guide.remove();
      }
      (ports as HelpPorts).viewFlags.setTourOpen(false);
      tourStepIndex = tourSuspendedAt = -1;
      tourResizeHandler = helpReturnFocus = null;
      ports = null;
    }
  };
}
