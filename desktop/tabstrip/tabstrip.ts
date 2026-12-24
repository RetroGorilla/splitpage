"use strict";

import type { DesktopTabStripBridge, DesktopWireShellState } from "../../shared/desktop-contract.d.ts";

function tabElements(list: Element) {
  return Array.from(list.children) as HTMLElement[];
}

function startTabKeyboard(list: HTMLElement, bridge: DesktopTabStripBridge) {
  function syncTabStop(focused: EventTarget | null) {
    const els = tabElements(list);
    const stop = els.find(el => el.contains(focused as Node | null))
      || els.find(el => el.classList.contains("tab--active"))
      || els[0];
    for (const el of els) el.tabIndex = el === stop ? 0 : -1;
  }

  function tabForKey(key: string, index: number) {
    const els = tabElements(list);
    if (key === "ArrowLeft") return els[(index + els.length - 1) % els.length];
    if (key === "ArrowRight") return els[(index + 1) % els.length];
    if (key === "Home") return els[0];
    if (key === "End") return els[els.length - 1];
    return undefined;
  }

  list.addEventListener("focusin", function (e) {
    syncTabStop(e.target);
  });
  list.addEventListener("focusout", function (e) {
    syncTabStop(e.relatedTarget);
  });
  list.addEventListener("keydown", function (e) {
    const el = e.target as HTMLElement;
    const index = tabElements(list).indexOf(el);
    if (index === -1 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const next = tabForKey(e.key, index);
    if (next) next.focus();
    else if (e.key === "Enter" || e.key === " ") bridge.activateTab(el.dataset.tabId as string);
    else if (e.key === "Delete") bridge.closeTab(el.dataset.tabId as string);
    else return;
    e.preventDefault();
  });

  return syncTabStop;
}

// why: a drag or right-click fires no click, so a tab the mouse focused would take the next Delete meant for the script
function startMouseRelease(strip: HTMLElement, bridge: DesktopTabStripBridge, activeId: () => string | null) {
  let pressed: Element | null = null;

  function returnKeyboard() {
    const id = activeId();
    if (id) bridge.activateTab(id);
  }

  function control(target: EventTarget | null) {
    return (target as Element).closest?.("button, .tab") || null;
  }

  function dropFocus() {
    pressed = null;
    const focused = document.activeElement as HTMLElement | null;
    if (focused && strip.contains(focused)) focused.blur();
  }

  strip.addEventListener("mousedown", function (e) {
    pressed = control(e.target);
  });
  document.addEventListener("mouseup", function (e) {
    if (!pressed) return;
    const clicks = e.button === 0 && control(e.target) === pressed;
    dropFocus();
    if (!clicks) returnKeyboard();
  });

  return { dropFocus, returnKeyboard };
}

// why: a tap also sets :hover, so a × shown by hover appears under the finger and takes that same tap
function startPointedTab(list: HTMLElement) {
  function point(target: Element | null) {
    for (const el of tabElements(list)) el.classList.toggle("tab--pointed", el === target);
  }

  list.addEventListener("pointerover", function (e) {
    point(e.pointerType === "touch" ? null : (e.target as Element).closest(".tab"));
  });
  list.addEventListener("pointerleave", function () {
    point(null);
  });
}

// why: Windows gives a drag region to the title bar, so during a tab drag no strip is one or a drop never arrives
function startDropRegion(strip: HTMLElement) {
  const tabDrags = new BroadcastChannel("splitpage-tab-drag");
  function takeTabDrops(on: boolean) {
    strip.classList.toggle("tabstrip--dropping", on);
  }
  tabDrags.addEventListener("message", function (e) {
    takeTabDrops(e.data === true);
  });
  strip.addEventListener("mousemove", function (e) {
    if (e.buttons === 0) takeTabDrops(false);
  });
  return function announceTabDrag(on: boolean) {
    takeTabDrops(on);
    tabDrags.postMessage(on);
  };
}

(function () {
  const bridge = window.splitpageTabStrip;
  if (!bridge) {
    return;
  }

  const stripEl = document.getElementById("tabstrip");

  const tabsEl = document.createElement("div");
  tabsEl.className = "tabstrip__tabs";
  tabsEl.setAttribute("role", "tablist");
  tabsEl.setAttribute("aria-label", "Open documents");
  (stripEl as HTMLElement).appendChild(tabsEl);

  const modifier = bridge.platform === "darwin" ? "⌘" : "Ctrl+";

  const newTabBtn = document.createElement("button");
  newTabBtn.type = "button";
  newTabBtn.className = "tabstrip__new";
  newTabBtn.setAttribute("aria-label", "New tab");
  newTabBtn.title = "New tab (" + modifier + "T)";
  newTabBtn.textContent = "+";
  newTabBtn.addEventListener("click", function () {
    bridge.newTab();
  });
  (stripEl as HTMLElement).appendChild(newTabBtn);

  let draggedTabId: string | null = null;
  let droppedHere = false;

  const announceTabDrag = startDropRegion(stripEl as HTMLElement);

  function windowId() {
    return (bridge as DesktopTabStripBridge).windowId;
  }

  const syncTabStop = startTabKeyboard(tabsEl, bridge);
  startPointedTab(tabsEl);
  let shownActiveId: string | null = null;
  const release = startMouseRelease(stripEl as HTMLElement, bridge, () => shownActiveId);

  function render(state: DesktopWireShellState | null) {
    const tabs = (state && state.tabs) || [];
    const before = tabElements(tabsEl);
    const focused = document.activeElement as HTMLElement | null;
    const focusedIndex = before.findIndex(el => el.contains(focused));
    const kept = new Map<string | undefined, HTMLElement>(before.map(el => [el.dataset.tabId, el]));
    const wanted = new Set<string | undefined>(tabs.map(tab => tab.tabId));
    for (const el of before) {
      if (!wanted.has(el.dataset.tabId)) el.remove();
    }
    for (let i = 0; i < tabs.length; i++) {
      const tab = tabs[i] as DesktopWireShellState["tabs"][number];
      const existing = kept.get(tab.tabId);
      const el = existing || buildTabEl(state as DesktopWireShellState, tab);
      if (existing) updateTabEl(el, state as DesktopWireShellState, tab);
      const at = tabsEl.children[i] || null;
      if (at === el) continue;
      // why: a plain re-insert restarts the unsaved dot's animation and drops keyboard focus
      if (existing && tabsEl.moveBefore) tabsEl.moveBefore(el, at);
      else tabsEl.insertBefore(el, at);
    }
    if (focused && focusedIndex !== -1 && document.activeElement !== focused) {
      const next = focused.isConnected ? focused : tabElements(tabsEl)[Math.min(focusedIndex, tabs.length - 1)];
      if (next) next.focus();
    }
    syncTabStop(document.activeElement);
    (stripEl as HTMLElement).classList.toggle("tabstrip--behind", !!state?.behind);
    const activeId = state ? state.activeTabId : null;
    if (activeId !== shownActiveId) {
      shownActiveId = activeId;
      showActiveTab();
    }
  }

  function showActiveTab() {
    const active = tabsEl.querySelector(".tab--active");
    if (active) active.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }

  (stripEl as HTMLElement).addEventListener("wheel", function (e) {
    if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault();
    tabsEl.scrollLeft += e.deltaMode === 0 ? e.deltaY : e.deltaY * 40;
  }, { passive: false });

  if (window.ResizeObserver) new window.ResizeObserver(showActiveTab).observe(tabsEl);

  function updateTabEl(el: HTMLElement, state: DesktopWireShellState, tab: DesktopWireShellState["tabs"][number]) {
    const active = tab.tabId === state.activeTabId;
    el.classList.toggle("tab--active", active);
    el.classList.toggle("tab--crashed", !!tab.crashed);
    el.setAttribute("aria-selected", active ? "true" : "false");
    const tooltip = tab.crashed
      ? (tab.fullPathForTooltip || tab.title) + " — this tab stopped responding and was not reloaded"
      : (tab.fullPathForTooltip || tab.title) as string;
    if (el.title !== tooltip) el.title = tooltip;

    const titleEl = el.querySelector(".tab__title") as HTMLElement;
    if (titleEl.textContent !== tab.title) titleEl.textContent = tab.title;
    const closeBtn = el.querySelector(".tab__close") as HTMLElement;
    closeBtn.setAttribute("aria-label", "Close " + tab.title);
    closeBtn.title = active ? "Close tab (" + modifier + "W)" : "Close tab";

    const slot = el.querySelector(".tab__slot") as HTMLElement;
    const wanted = tab.crashed ? "tab__broken" : tab.dirty ? "tab__dot" : "";
    const shown = slot.firstElementChild;
    if ((shown ? shown.className : "") === wanted) return;
    slot.textContent = "";
    if (wanted === "tab__broken") {
      const broken = document.createElement("span");
      broken.className = "tab__broken";
      broken.textContent = "!";
      broken.setAttribute("aria-label", "stopped responding");
      slot.appendChild(broken);
    } else if (wanted === "tab__dot") {
      const dot = document.createElement("span");
      dot.className = "tab__dot";
      dot.setAttribute("aria-hidden", "true");
      slot.appendChild(dot);
    }
  }

  function buildTabEl(state: DesktopWireShellState, tab: DesktopWireShellState["tabs"][number]) {
    const el = document.createElement("div");
    el.className = "tab";
    el.setAttribute("role", "tab");
    el.dataset.tabId = tab.tabId;
    el.draggable = true;

    const titleEl = document.createElement("span");
    titleEl.className = "tab__title";
    el.appendChild(titleEl);

    const slot = document.createElement("span");
    slot.className = "tab__slot";
    el.appendChild(slot);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "tab__close";
    closeBtn.tabIndex = -1;
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      (bridge as DesktopTabStripBridge).closeTab(tab.tabId);
    });
    el.appendChild(closeBtn);
    updateTabEl(el, state, tab);

    el.addEventListener("click", function () {
      (bridge as DesktopTabStripBridge).activateTab(tab.tabId);
    });

    el.addEventListener("mousedown", function (e) {
      if (e.button === 1) e.preventDefault();
    });
    el.addEventListener("auxclick", function (e) {
      if (e.button === 1) (bridge as DesktopTabStripBridge).closeTab(tab.tabId);
    });

    el.addEventListener("contextmenu", function (e) {
      e.preventDefault();
      (bridge as DesktopTabStripBridge).openTabMenu(tab.tabId);
    });

    el.addEventListener("dragstart", function (e) {
      draggedTabId = tab.tabId;
      droppedHere = false;
      (e.dataTransfer as DataTransfer).effectAllowed = "move";
      (e.dataTransfer as DataTransfer).setData(
        "application/x-splitpage-tab",
        JSON.stringify({ tabId: tab.tabId, sourceWindowId: windowId() })
      );
      setTimeout(function () {
        if (draggedTabId === tab.tabId) announceTabDrag(true);
      }, 0);
    });

    el.addEventListener("dragend", function (e) {
      const draggedId = draggedTabId;
      draggedTabId = null;
      clearDropMarkers();
      announceTabDrag(false);
      release.dropFocus();
      if (!draggedId) return;
      if ((e.dataTransfer as DataTransfer).dropEffect !== "none") {
        if (droppedHere) release.returnKeyboard();
        return;
      }
      const outside =
        e.clientX < 0 ||
        e.clientY < 0 ||
        e.clientX > window.innerWidth ||
        e.clientY > window.innerHeight;
      if (outside) {
        (bridge as DesktopTabStripBridge).tearOffToNewWindow(draggedId, e.screenX, e.screenY);
      }
      // why: a torn-off tab takes the keyboard to its new window, which handing it back here would take away
      if (!outside || tabsEl.children.length === 1) release.returnKeyboard();
    });

    el.addEventListener("dragover", function (e) {
      if (!(e.dataTransfer as DataTransfer).types.includes("application/x-splitpage-tab")) return;
      e.preventDefault();
      (e.dataTransfer as DataTransfer).dropEffect = "move";
      markDropSide(el, e.clientX);
    });

    el.addEventListener("dragleave", function () {
      el.classList.remove("tab--drop-before", "tab--drop-after");
    });

    el.addEventListener("drop", function (e) {
      e.preventDefault();
      handleDrop(e, dropIndexForTarget(el, e.clientX));
    });

    return el;
  }

  function markDropSide(el: HTMLElement, clientX: number) {
    const rect = el.getBoundingClientRect();
    const before = clientX < rect.left + rect.width / 2;
    el.classList.toggle("tab--drop-before", before);
    el.classList.toggle("tab--drop-after", !before);
  }

  function clearDropMarkers() {
    const marked = tabsEl.querySelectorAll(".tab--drop-before, .tab--drop-after");
    for (let i = 0; i < marked.length; i++) {
      (marked[i] as Element).classList.remove("tab--drop-before", "tab--drop-after");
    }
  }

  function dropIndexForTarget(el: HTMLElement, clientX: number) {
    const pills = Array.prototype.slice.call(tabsEl.children) as Element[];
    const index = pills.indexOf(el);
    const rect = el.getBoundingClientRect();
    const before = clientX < rect.left + rect.width / 2;
    return before ? index : index + 1;
  }

  function handleDrop(e: DragEvent, dropIndex: number) {
    clearDropMarkers();
    announceTabDrag(false);
    const raw = (e.dataTransfer as DataTransfer).getData("application/x-splitpage-tab");
    if (!raw) return;
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      return;
    }
    const tabId = payload ? (payload as Record<string, unknown>).tabId : null;
    if (typeof tabId !== "string" || !tabId) return;
    if ((payload as Record<string, unknown>).sourceWindowId === windowId()) {
      droppedHere = true;
      (bridge as DesktopTabStripBridge).reorderTab(tabId, dropIndex);
    } else {
      (bridge as DesktopTabStripBridge).moveTabHere(tabId, dropIndex);
    }
  }

  function dropIndexForPoint(clientX: number) {
    const pills = tabsEl.children;
    for (let i = 0; i < pills.length; i++) {
      const rect = (pills[i] as Element).getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) return i;
    }
    return pills.length;
  }

  (stripEl as HTMLElement).addEventListener("dragover", function (e) {
    if (!(e.dataTransfer as DataTransfer).types.includes("application/x-splitpage-tab")) return;
    e.preventDefault();
    (e.dataTransfer as DataTransfer).dropEffect = "move";
  });
  (stripEl as HTMLElement).addEventListener("drop", function (e) {
    if (e.defaultPrevented) return;
    e.preventDefault();
    handleDrop(e, dropIndexForPoint(e.clientX));
  });

  bridge.onShellStateChanged(render);
  Promise.resolve(bridge.getShellState()).then(render);

  if (!navigator.windowControlsOverlay) {
    document.documentElement.style.setProperty("--titlebar-inset", bridge.platform === "win32" ? "150px" : "0px");
  }
})();

declare global {
  interface Window { splitpageTabStrip?: DesktopTabStripBridge; }
  interface Navigator { windowControlsOverlay?: object; }
}
