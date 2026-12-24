import { SAVED_JUST_NOW_MS, savedStatusText, savedWhenText } from "../../../shared/clock.ts";
import { UNSAVED_LABEL, flowSaveStatus, saveStatus, sharedSaveStatus } from "../../application/save/status.ts";
import { exposeTestHook } from "../common/test-hooks.ts";
import type { SaveStatusPorts, SaveStatusListeners, SaveStatusMount } from "./ports.ts";
import type { SaveStatusInput, SaveStatusLine, SharedSaveStatusView } from "../../application/save/status.ts";
import type { LocalFileHandle } from "../../application/files/local-file-access.ts";

type MutableSaveStatusLine = { -readonly [K in keyof SaveStatusLine]: SaveStatusLine[K] };

let ports: SaveStatusPorts | null = null;

// why: these paint on every key, and a replaced text node makes the page's body:has() rules restyle the whole page
function setText(el: Element, text: string) {
  if (el.textContent !== text) el.textContent = text;
}

export type SaveIcon = "saved" | "server-saved" | "syncing" | "save" | "unsaved" | "offline" | "alert";

const SAVE_ICON_SYMBOL: Readonly<Record<SaveIcon, string>> = Object.freeze({
  saved: "#i-check-circle",
  "server-saved": "#i-cloud-check",
  syncing: "#i-sync",
  save: "#i-save",
  unsaved: "#i-save",
  offline: "#i-cloud-off",
  alert: "#i-alert"
});

export function sharedSaveIcon(shared: Pick<SharedSaveStatusView, "label" | "state">): SaveIcon {
  if (shared.state === "warn") return shared.label.startsWith("Offline") ? "offline" : "alert";
  if (shared.state === "ok") return shared.label === SERVER_SAVED_LABEL ? "server-saved" : "saved";
  return shared.label === UNSAVED_LABEL ? "unsaved" : "syncing";
}

export function localSaveIcon(input: Pick<SaveStatusInput, "busy" | "dirty" | "target" | "autoSaveOn">, problem: boolean, downloaded = false): SaveIcon {
  if (problem) return "alert";
  if (input.busy) return "syncing";
  if (input.dirty) return "unsaved";
  if (downloaded) return "saved";
  if (!input.target || !input.autoSaveOn) return "save";
  return "saved";
}

function paintSaveButton(btn: HTMLElement, label: string, icon: SaveIcon) {
  const labelEl = btn.querySelector(".save-btn-label");
  if (labelEl) setText(labelEl, label);
  else setText(btn, label);
  if (btn.getAttribute("data-icon") === icon) return;
  btn.setAttribute("data-icon", icon);
  const use = btn.querySelector(".save-btn-icon use");
  if (use) use.setAttribute("href", SAVE_ICON_SYMBOL[icon]);
}

function setSaveButtons(starting = false) {
  (ports as SaveStatusPorts).identity.sync();
  // why: a save that starts changes nothing a draft holds, and a join must find the stored draft current
  if (!starting) (ports as SaveStatusPorts).drafts.noteChange();
  updateSaveStatus();
}

function saveStatusListeners(): SaveStatusListeners {
  return {
    paint: function () {
      updateSaveStatus();
    },
    save: function (change) {
      if (change === "change") {
        if (!(ports as SaveStatusPorts).saves.busyHere()) setSaveButtons();
      } else if (change === "clean") {
        savedAt = downloadedAt = 0;
        flowProblem = "";
        setSaveButtons();
      } else if (change === "running") {
        setSaveButtons((ports as SaveStatusPorts).saves.busyHere());
      } else {
        updateSaveStatus();
      }
    },
    location: function (change) {
      if (change !== "writtenOut") updateSaveStatus();
    },
    preference: function (change) {
      const name = (ports as SaveStatusPorts).preferences.nameOf(change.key);
      if (name === "clock" || name === "autosave") updateSaveStatus();
    },
    collaboration: function () {
      updateSaveStatus();
    }
  };
}

function savedTitle(where: SaveStatusLine["where"]) {
  const when = savedWhenText(savedAt, Date.now(), (ports as SaveStatusPorts).preferences.clock());
  if (when) return "Last saved " + (where ? "to " + where + " " : "") + "at " + when + ".";
  return where ? "Up to date with " + where + "." : "Everything is saved.";
}

function saveStatusInput(): SaveStatusInput {
  const target = (ports as SaveStatusPorts).autoSave.target();
  const place = (ports as SaveStatusPorts).place;
  const where = place.home().kind === "file" ? ((place.home().handle && (place.home().handle as Pick<LocalFileHandle, "name">).name) as string | null | undefined) || ""
    : place.home().kind === "import" ? (place.home().name as string | null | undefined) || ""
    : "";

  const autosave = (ports as SaveStatusPorts).autoSave.policy();
  return {
    busy: (ports as SaveStatusPorts).saves.busyHere(),
    dirty: (ports as SaveStatusPorts).saves.unsaved(),
    boxOpen: (ports as SaveStatusPorts).openBoxes.open(),
    halted: autosave.halted(),
    autoSaveOn: autosave.enabled(),
    target: target,
    where: where,
    homeKind: place.home().kind
  };
}

let savedAt = 0;
let downloadedAt = 0;
let lastViewText = "";
let flowProblem = "";
let justNowTimer: ReturnType<typeof setTimeout> | null = null;
let wasShared = false;
let lastSharedViewKey = "";

function paintWriterCollabStatus(shared: SharedSaveStatusView | null) {
  const wrBtn = document.getElementById("writer-collab-status") as HTMLButtonElement | null;
  if (!wrBtn) return;
  wrBtn.hidden = !shared;
  if (!shared) {
    wrBtn.removeAttribute("data-status");
    wrBtn.removeAttribute("data-state");
    wrBtn.removeAttribute("data-actionable");
    wrBtn.disabled = true;
    return;
  }
  const labelEl = wrBtn.querySelector(".writer-collab-label");
  if (labelEl) setText(labelEl, shared.label);
  else setText(wrBtn, shared.label);
  wrBtn.setAttribute("data-status", shared.label);
  wrBtn.setAttribute("data-state", shared.state);
  wrBtn.setAttribute("data-actionable", String(shared.actionable));
  wrBtn.disabled = !shared.actionable;
  wrBtn.setAttribute("aria-label", shared.label + (shared.actionable ? ". Open recovery options" : ""));
  wrBtn.title = shared.title + (shared.actionable ? " Click to see recovery options." : "");
}

export const SHARED_CALM_HOLD_MS = 350;
const SERVER_SAVED_LABEL = "Saved to server";
let calmTimer: ReturnType<typeof setTimeout> | null = null;
let calmHeld: { shared: SharedSaveStatusView; dirty: boolean } | null = null;

function stopCalmHold() {
  if (calmTimer) clearTimeout(calmTimer);
  calmTimer = null;
  calmHeld = null;
}

function calmTransient(shared: SharedSaveStatusView) {
  if (shared.actionable || shared.banner) return false;
  if (shared.state === "busy") return true;
  if (shared.state === "pending") return !shared.label.endsWith("uploading pictures");
  return shared.state === "ok" && shared.label !== SERVER_SAVED_LABEL;
}

function showsServerSaved() {
  return wasShared && lastSharedViewKey.startsWith(SERVER_SAVED_LABEL + "\0");
}

function syncSharedDirty(dirty: boolean) {
  const btn = document.getElementById("btn-save");
  if (btn && btn.getAttribute("data-dirty") !== String(dirty)) btn.setAttribute("data-dirty", String(dirty));
}

function paintSharedSaveStatus(shared: SharedSaveStatusView, dirty: boolean) {
  // why: a keystroke's quick local write and relay round trip would otherwise strobe three labels past a settled one
  if (showsServerSaved() && calmTransient(shared)) {
    calmHeld = { shared, dirty };
    syncSharedDirty(dirty);
    if (!calmTimer) {
      calmTimer = setTimeout(function () {
        const held = calmHeld;
        calmTimer = null;
        calmHeld = null;
        if (held && ports) paintSharedSaveStatusNow(held.shared, held.dirty);
      }, SHARED_CALM_HOLD_MS);
    }
    return;
  }
  stopCalmHold();
  paintSharedSaveStatusNow(shared, dirty);
}

function paintSharedSaveStatusNow(shared: SharedSaveStatusView, dirty: boolean) {
  const viewKey = `${shared.label}\0${shared.state}\0${shared.actionable}\0${shared.title}\0${dirty}`;
  if (wasShared && viewKey === lastSharedViewKey) {
    syncSharedDirty(dirty);
    return;
  }
  wasShared = true;
  lastSharedViewKey = viewKey;
  if (justNowTimer) {
    clearTimeout(justNowTimer);
    justNowTimer = null;
  }
  savedAt = downloadedAt = 0;
  lastViewText = shared.label;
  flowProblem = "";
  const statusEl = document.getElementById("save-status");
  if (statusEl) {
    statusEl.hidden = false;
    setText(statusEl, shared.label);
    statusEl.title = shared.title;
    statusEl.className = "save-status is-" + shared.state;
  }
  const btn = document.getElementById("btn-save") as HTMLButtonElement | null;
  if (btn) {
    paintSaveButton(btn, shared.label, sharedSaveIcon(shared));
    btn.setAttribute("data-status", shared.label);
    btn.setAttribute("data-dirty", String(dirty));
    btn.setAttribute("data-actionable", String(shared.actionable));
    btn.setAttribute("data-state", shared.state);
    btn.setAttribute("data-shared", "true");
    btn.disabled = !shared.actionable;
    btn.setAttribute("aria-label", shared.label + (shared.actionable ? ". Open recovery options" : ""));
    btn.title = shared.title + (shared.actionable ? " Click to see recovery options." : "");
  }
  paintWriterCollabStatus(shared);
}

function updateSaveStatus() {
  const collab = (ports as SaveStatusPorts).collaboration.snapshot();
  if (collab.active) {
    const boxOpen = (ports as SaveStatusPorts).openBoxes.open();
    paintSharedSaveStatus(sharedSaveStatus(collab, boxOpen), boxOpen || collab.localPending || collab.localWriteError !== null);
    return;
  }
  stopCalmHold();
  if (wasShared) {
    wasShared = false;
    lastSharedViewKey = "";
    paintWriterCollabStatus(null);
  }
  const input = saveStatusInput();
  const line = saveStatus(input).line;
  const view = line ? Object.assign({}, line) : null;
  const text = view ? view.text : "";
  if (text === "Saved" && lastViewText === "Saving…") savedAt = Date.now();
  else if (text !== "Saved") savedAt = 0;
  lastViewText = text;
  if (text === "Saved") (view as MutableSaveStatusLine).title = savedTitle((view as MutableSaveStatusLine).where);
  ["save-status"].forEach(function (id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.hidden = !view;
    if (!view) { setText(el, ""); el.removeAttribute("title"); return; }
    setText(el, view.text);
    el.title = view.title;
    el.className = "save-status is-" + view.cls;
  });
  const btn = document.getElementById("btn-save") as HTMLButtonElement | null;
  if (btn) {
    if (btn.hasAttribute("data-shared")) btn.removeAttribute("data-shared");
    if (!input.busy && !input.dirty) flowProblem = "";
    if (input.halted) flowProblem = input.halted;
    if (input.dirty) downloadedAt = 0;
    const flow = flowSaveStatus({ ...input, halted: input.halted || flowProblem });
    // why: a download leaves no file to save into, so only the landing itself can say the script is saved
    const downloaded = downloadedAt > 0 && !input.busy && !input.target && !flow.problem;
    const label = downloaded || flow.text === "Saved" ? savedStatusText(savedAt || downloadedAt, Date.now()) : flow.text;
    paintSaveButton(btn, label, localSaveIcon(input, flow.problem, downloaded));
    btn.setAttribute("data-status", label);
    btn.setAttribute("data-dirty", String(input.dirty));
    btn.setAttribute("data-actionable", String(flow.actionable));
    btn.setAttribute("data-state", flow.problem ? "warn" : flow.actionable && !downloaded ? "pending" : input.busy ? "busy" : "ok");
    btn.disabled = !flow.actionable;
    btn.setAttribute("aria-label", label + (flow.actionable ? ". Save now" : ""));
    btn.title = (flow.problem ? flowProblem : view?.title || (input.target || downloaded ? "Everything is saved." : "Save to choose where this script is kept."))
      + (flow.actionable ? " Click to save now." : "");
  }
  if ((savedAt || downloadedAt) && !justNowTimer) {
    const left = (savedAt || downloadedAt) + SAVED_JUST_NOW_MS - Date.now();
    if (left > 0) {
      justNowTimer = setTimeout(function () {
        justNowTimer = null;
        if (savedAt || downloadedAt) updateSaveStatus();
      }, left + 50);
    }
  }
}

let activeMount: SaveStatusMount | null = null;

export function mountSaveStatus(nextPorts: SaveStatusPorts) {
  ports = nextPorts;
  const mine = nextPorts;
  function onOwnerCleared(e: Event) {
    const n = ((e as CustomEvent<{ count?: number }>).detail && (e as CustomEvent<{ count?: number }>).detail.count) || 0;
    if (n) mine.notices.show("That person is no longer on the crew, so " + (n === 1 ? "1 item is" : n + " items are") + " now unassigned.", "warn");
  }
  const listening = typeof document !== "undefined" && !!document.addEventListener;
  if (listening) document.addEventListener("undo-owner-cleared", onOwnerCleared);
  let withdrawHook: (() => void) | null = null;
  exposeTestHook("__saveStatusTest", function () { return { refresh: updateSaveStatus }; }, function (withdraw) { withdrawHook = withdraw; });
  let disposed = false;
  const mounted = {
    refresh: updateSaveStatus,
    downloaded: function () {
      downloadedAt = Date.now();
      updateSaveStatus();
    },
    listeners: saveStatusListeners,
    dispose: function () {
      if (disposed) return;
      disposed = true;
      if (listening) document.removeEventListener("undo-owner-cleared", onOwnerCleared);
      if (withdrawHook) withdrawHook();
      if (activeMount !== mounted) return;
      activeMount = null;
      if (justNowTimer) clearTimeout(justNowTimer);
      justNowTimer = null;
      stopCalmHold();
      savedAt = downloadedAt = 0;
      lastViewText = "";
      flowProblem = "";
      wasShared = false;
      lastSharedViewKey = "";
      ports = null;
    }
  };
  activeMount = mounted;
  return mounted;
}
