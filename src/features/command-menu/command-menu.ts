import type { CommandMenuPorts } from "./ports.ts";
import type { ActionView } from "../../application/actions.ts";
import type { Exporter } from "../../application/export/registry.ts";
import { refusedBy } from "../../application/screen.ts";
import { IS_MAC, keyChipWords, keyChipsHtml } from "../common/key-chips.ts";
import { holdFocus, returnHeldFocus } from "../common/held-focus.ts";
import type { HeldFocus } from "../common/held-focus.ts";
import { setShown, whenFaded } from "../common/motion.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import { addListener } from "../common/listeners.ts";
import { fileConflictTarget, onFileConflictChoice } from "../common/dialog-focus.ts";
import { exposeTestHook } from "../common/test-hooks.ts";

type HeldPorts = Omit<CommandMenuPorts, "document">;
let ports: HeldPorts = null as unknown as HeldPorts;
const listeners: (() => void)[] = [];

type Entry = ReturnType<typeof actionEntry>;
type Result = Entry & { order: number; score?: number };

const RECENT_KEY = "splitpage-recent-commands";
const RECENT_MAX = 5;
const GROUP_ORDER = ["Recent", "Tags", "File", "Share", "Export", "View", "This document", "Help"];

function el(id: string) { return document.getElementById(id) as HTMLInputElement; }

const OWN_ACTION = "command-menu";

const LIST_BEFORE_EXPORTS = [
  "save", "save-as", "create-bundle", "autosave", "new", "open", "paste", "gdoc-import", "export"
];

const LIST_AFTER_EXPORTS = [
  "panel-production", "panel-gear", "panel-broll", "panel-comments", "write", "split", "workspace-production", "workspace-post", "workspace-packaging", "panel-beat", "present", "toggle-compact-beats",
  "history", "archived-beats", "find", "toggle-hide-shot", "toggle-rundown-min", "set-target",
  "prompter-open-in-browser",
  "settings", "help", "tour", "long-demo", "setup", "about", "tagging-help", "export-app-data", "import-app-data"
];

function listOrder() {
  return LIST_BEFORE_EXPORTS.concat(ports.exports.exporters().map(function (e) { return e.action as string; }), LIST_AFTER_EXPORTS);
}

function exportEntry(exporter: Exporter, refused: string) {
  const action = exporter.action as string;
  const why = refused || ports.exportActionReason(action);
  return {
    cmd: { id: action, group: "Export", words: "export download " + (exporter.words || ""), aliases: [] as readonly string[], run: function () { ports.runExportAction(action); } },
    view: { label: "Export as " + ports.exportActionName(action), icon: "i-export", keys: "", why: why, disabled: !!why, state: "" }
  };
}

function actionEntry(view: ActionView) {
  return {
    cmd: { id: view.id, group: view.group, words: view.words, aliases: view.aliases, run: function () { ports.actions.invoke(view.id, "command-menu"); } },
    view: {
      label: view.label,
      icon: view.icon || "i-file",
      keys: view.keys.length ? view.keys[0] : "",
      why: view.enabled ? "" : view.reason,
      disabled: !view.enabled,
      state: view.checked === null ? "" : (view.checked ? "On" : "Off")
    }
  };
}

function listRank(id: string, order: string[]) {
  const at = order.indexOf(id);
  return at === -1 ? order.length : at;
}

function listedEntries() {
  const views = ports.screen.askingFromLauncher(function () { return ports.actions.list(); });
  const exporting = views.find(function (v) { return v.id === "export"; });
  const refused = exporting && !exporting.enabled ? exporting.reason : "";
  const entries = views.filter(function (v) { return v.visible && v.id !== OWN_ACTION; }).map(actionEntry)
    .concat(ports.exports.exporters().map(function (exporter) { return exportEntry(exporter, refused); }));
  const order = listOrder();
  return entries.map(function (entry, i) { return { entry: entry, at: i }; })
    .sort(function (a, b) { return (listRank(a.entry.cmd.id, order) - listRank(b.entry.cmd.id, order)) || (a.at - b.at); })
    .map(function (x) { return x.entry; });
}

function recentIds() {
  let list: unknown;
  try { list = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); } catch (e) { list = []; }
  return Array.isArray(list) ? list.filter(function (x) { return typeof x === "string"; }).slice(0, RECENT_MAX) : [];
}

function noteRecent(id: string) {
  const list = recentIds().filter(function (x) { return x !== id; });
  list.unshift(id);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX))); } catch (e) { }
}

function scoreFor(view: Entry["view"], cmd: Entry["cmd"], terms: string[]) {
  const label = view.label.toLowerCase();
  const aliases = cmd.aliases.map(function (a) { return a.toLowerCase(); });
  const labelWords = [label].concat(aliases).join(" ").split(/[^a-z0-9]+/).filter(Boolean);
  const otherWords = (cmd.words + " " + cmd.group).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  let total = 0;
  for (let i = 0; i < terms.length; i++) {
    const t = terms[i] as string;
    const one = t.length > 3 && /s$/.test(t) ? t.slice(0, -1) : t;
    let s = 0;
    if (labelWords.some(function (w) { return w.indexOf(t) === 0 || w.indexOf(one) === 0; })) s = 3;
    else if (label.indexOf(t) !== -1) s = 2;
    else if (otherWords.some(function (w) { return w.indexOf(t) === 0; })) s = 1;
    if (!s) return 0;
    total += s;
  }
  const phrase = terms.join(" ");
  if ([label].concat(aliases).some(function (name) { return name.indexOf(phrase) === 0; })) total += 2;
  return total;
}

export function commandResults(query: unknown) {
  const q = String(query || "").trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  const all: Result[] = listedEntries().map(function (entry, i) { return { cmd: entry.cmd, view: entry.view, order: i }; });
  const groupOrder = GROUP_ORDER.slice();
  all.forEach(function (it) { if (groupOrder.indexOf(it.cmd.group) === -1) groupOrder.push(it.cmd.group); });
  const groups: Record<string, Result[]> = {};
  const put = function (g: string, item: Result) { (groups[g] = groups[g] || []).push(item); };
  if (!terms.length) {
    const runnable = all.filter(function (it) { return !refusedBy("newtab", it.view.why); });
    const recent = recentIds();
    const byId: Record<string, Result> = {};
    runnable.forEach(function (it) { byId[it.cmd.id] = it; });
    recent.forEach(function (id) { if (byId[id]) put("Recent", byId[id]); });
    runnable.forEach(function (it) { if (recent.indexOf(it.cmd.id) === -1) put(it.cmd.group, it); });
  } else {
    all.forEach(function (it) {
      it.score = scoreFor(it.view, it.cmd, terms);
      if (it.score) put(it.cmd.group, it);
    });
    Object.keys(groups).forEach(function (g) {
      (groups[g] as Result[]).sort(function (a, b) { return ((b.score as number) - (a.score as number)) || (a.order - b.order); });
    });
  }
  const out = groupOrder.filter(function (g) { return groups[g]; }).map(function (g) { return { group: g, items: groups[g] as Result[] }; });
  if (terms.length) {
    const best = function (g: { items: Result[] }) { return Math.max.apply(null, g.items.map(function (it) { return it.score as number; })); };
    out.sort(function (a, b) { return best(b) - best(a) || groupOrder.indexOf(a.group) - groupOrder.indexOf(b.group); });
  }
  return out;
}

let shown: Result[] = [];
let drawn = "";
let active = -1;
let returnFocus: HeldFocus | null = null;

function labelHtml(label: string, terms: string[]) {
  const lower = label.toLowerCase();
  const marks: [number, number][] = [];
  terms.forEach(function (t) {
    let at = -1;
    const re = /[a-z0-9]+/g; let m;
    while ((m = re.exec(lower))) {
      if (m[0].indexOf(t) === 0) { at = m.index; break; }
    }
    if (at === -1 && t.length > 3 && /s$/.test(t)) {
      const one = t.slice(0, -1);
      re.lastIndex = 0;
      while ((m = re.exec(lower))) {
        if (m[0].indexOf(one) === 0) { at = m.index; t = one; break; }
      }
    }
    if (at === -1) at = lower.indexOf(t);
    if (at === -1) return;
    if (marks.some(function (r) { return at < r[1] && at + t.length > r[0]; })) return;
    marks.push([at, at + t.length]);
  });
  if (!marks.length) return escapeHtml(label);
  marks.sort(function (a, b) { return a[0] - b[0]; });
  let out = "", pos = 0;
  marks.forEach(function (r) {
    out += escapeHtml(label.slice(pos, r[0])) + "<mark>" + escapeHtml(label.slice(r[0], r[1])) + "</mark>";
    pos = r[1];
  });
  return out + escapeHtml(label.slice(pos));
}

function renderList(keep?: string) {
  const list = el("cmdk-list");
  const input = el("cmdk-input");
  const results = commandResults(input.value);
  const terms = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  shown = [];
  if (!results.length) {
    drawn = "";
    list.innerHTML = '<div class="cmdk-empty">No command matches “' + escapeHtml(input.value.trim()) + '”.</div>';
    setActive(-1);
    return;
  }
  let html = "";
  results.forEach(function (g, gi) {
    html += '<div role="group" aria-labelledby="cmdk-g-' + gi + '"><div class="cmdk-group" id="cmdk-g-' + gi + '">' + escapeHtml(g.group) + '</div>';
    g.items.forEach(function (it) {
      const n = shown.length;
      shown.push(it);
      const v = it.view;
      html += '<div class="cmdk-item" role="option" id="cmdk-opt-' + n + '" data-index="' + n + '" data-cmd="' + escapeHtml(it.cmd.id) + '"' +
        ' aria-selected="false"' + (v.disabled ? ' aria-disabled="true"' : '') + '>' +
        '<svg class="cmdk-icon" aria-hidden="true"><use href="#' + escapeHtml(v.icon) + '"/></svg>' +
        '<span class="cmdk-text"><span class="cmdk-label">' + labelHtml(v.label, terms) + '</span>' +
        (v.why ? '<span class="cmdk-why">' + escapeHtml(v.why) + '</span>' : '') + '</span>' +
        (v.state ? '<span class="cmdk-state">' + v.state + '</span>' : '') +
        (v.keys ? '<span class="cmdk-keys" aria-hidden="true">' + keyChipsHtml(v.keys) + '</span>' : '') +
      '</div>';
    });
    html += '</div>';
  });
  // why: redrawing the same rows under the pointer loses the click and scrolls back to the active row
  if (keep !== undefined && html === drawn) return;
  list.innerHTML = drawn = html;
  const kept = keep === undefined ? -1 : shown.findIndex(it => it.cmd.id === keep && !it.view.disabled);
  const first = shown.findIndex(function (it) { return !it.view.disabled; });
  setActive(kept >= 0 ? kept : Math.max(0, first));
}

function setActive(i: number) {
  const input = el("cmdk-input");
  const prev = document.querySelector("#cmdk-list .cmdk-item.is-active");
  if (prev) { prev.classList.remove("is-active"); prev.setAttribute("aria-selected", "false"); }
  active = i;
  const row = i >= 0 ? el("cmdk-opt-" + i) : null;
  if (!row) { input.removeAttribute("aria-activedescendant"); active = -1; return; }
  row.classList.add("is-active");
  row.setAttribute("aria-selected", "true");
  input.setAttribute("aria-activedescendant", row.id);
  row.scrollIntoView({ block: "nearest" });
}

function move(delta: number) {
  if (!shown.length) return;
  const n = shown.length;
  setActive(((active === -1 ? (delta > 0 ? -1 : 0) : active) + delta + n) % n);
}

export function commandMenuOpen() {
  return ports.screen.launcherShown();
}

export function openCommandMenu() {
  if (commandMenuOpen()) return false;
  if (ports.fileMenuOpen()) ports.actions.invoke("close-file-menu", "button");
  returnFocus = holdFocus(document, ports.selection);
  ports.refreshFileMenu();
  const modal = el("cmdk");
  const input = el("cmdk-input");
  input.value = "";
  setShown(modal, true);
  renderList();
  input.focus();
  return true;
}

export function closeCommandMenu(restore?: boolean) {
  const modal = el("cmdk");
  if (!modal || modal.hidden) return;
  const list = el("cmdk-list");
  setShown(modal, false);
  whenFaded(modal, () => { if (modal.hidden) list.innerHTML = ""; });
  shown = [];
  active = -1;
  const back = returnFocus;
  returnFocus = null;
  if (restore === false) return;
  returnHeldFocus(document, ports.selection, back);
}

function runAt(i: number) {
  const it = shown[i];
  if (!it || it.view.disabled) return false;
  closeCommandMenu();
  noteRecent(it.cmd.id);
  it.cmd.run();
  return true;
}

export function startCommandMenu(given: CommandMenuPorts) {
  ports = given;
  const modal = el("cmdk");
  const input = el("cmdk-input");
  const list = el("cmdk-list");
  let disposed = false, refreshQueued = false;
  if (modal && input && list) {
    listeners.push(onFileConflictChoice(modal, () => { closeCommandMenu(false); }));
    const refresh = () => {
      if (refreshQueued || !commandMenuOpen()) return;
      refreshQueued = true;
      queueMicrotask(() => {
        refreshQueued = false;
        if (!disposed && commandMenuOpen()) renderList(shown[active]?.cmd.id);
      });
    };
    listeners.push(given.document.onChange(refresh), given.document.onReplaced(refresh));
    listeners.push(addListener(input, "input", () => renderList()));
    listeners.push(addListener(input, "keydown", function (e) {
      if (e.isComposing) return;
      if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
      else if (e.key === "Enter") { e.preventDefault(); runAt(active); }
      else if (e.key === "Tab") { e.preventDefault(); move(e.shiftKey ? -1 : 1); }
    }));
    listeners.push(addListener(modal, "keydown", function (e) {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeCommandMenu(); }
    }));
    listeners.push(addListener(list, "mousemove", function (e) {
      const row = (e.target as Element).closest(".cmdk-item");
      if (row && +(row.getAttribute("data-index") as string) !== active) setActive(+(row.getAttribute("data-index") as string));
    }));
    listeners.push(addListener(list, "mousedown", function (e) { e.preventDefault(); }));
    listeners.push(addListener(list, "click", function (e) {
      const row = (e.target as Element).closest(".cmdk-item");
      if (row) runAt(+(row.getAttribute("data-index") as string));
    }));
    listeners.push(addListener(modal, "mousedown", function (e) { if (e.target === modal) { e.preventDefault(); closeCommandMenu(); } }));
    const closeBtn = el("cmdk-close");
    if (closeBtn) {
      listeners.push(addListener(closeBtn, "mousedown", function (e) { e.preventDefault(); }));
      listeners.push(addListener(closeBtn, "click", function () { closeCommandMenu(); }));
    }
    listeners.push(addListener(modal, "focusout", function (e) {
      if (commandMenuOpen() && !fileConflictTarget(e.relatedTarget) && !(e.relatedTarget && modal.contains(e.relatedTarget as Node))) closeCommandMenu(false);
    }));

    const trigger = el("btn-command");
    if (trigger) {
      trigger.title = "Search or run a command (" + keyChipWords("mod+k").join(IS_MAC ? "" : "+") + ")";
      listeners.push(addListener(trigger, "click", function () { ports.actions.invoke("command-menu", "button"); }));
    }
  }

  let withdrawHook: (() => void) | null = null;
  exposeTestHook("__commandTest", () => ({
    results: function (q: unknown) {
      return commandResults(q).map(function (g) {
        return { group: g.group, items: g.items.map(function (it) { return { id: it.cmd.id, label: it.view.label, disabled: !!it.view.disabled, why: it.view.why }; }) };
      });
    },
    recent: recentIds
  }), (withdraw) => { withdrawHook = withdraw; });
  return {
    openCommandMenu: openCommandMenu,
    closeCommandMenu: closeCommandMenu,
    commandMenuOpen: commandMenuOpen,
    dispose: function () {
      if (disposed) return;
      disposed = true;
      closeCommandMenu(false);
      while (listeners.length) (listeners.pop() as () => void)();
      withdrawHook?.();
      shown = [];
      active = -1;
      returnFocus = null;
      ports = null as unknown as HeldPorts;
    }
  };
}
