"use strict";

                                                                                                       

(function () {
  const bridge = window.splitpageTabStrip;
  if (!bridge) {
    return;
  }

  const stripEl = document.getElementById("tabstrip");

  const tabsEl = document.createElement("div");
  tabsEl.className = "tabstrip__tabs";
  (stripEl               ).appendChild(tabsEl);

  const newTabBtn = document.createElement("button");
  newTabBtn.type = "button";
  newTabBtn.className = "tabstrip__new";
  newTabBtn.setAttribute("aria-label", "New tab");
  newTabBtn.textContent = "+";
  newTabBtn.addEventListener("click", function () {
    bridge.newTab();
  });
  (stripEl               ).appendChild(newTabBtn);

  let draggedTabId                = null;

  // why: Windows gives a drag region to the title bar, so during a tab drag no strip is one or a drop never arrives
  const tabDrags = new BroadcastChannel("splitpage-tab-drag");
  function takeTabDrops(on         ) {
    (stripEl               ).classList.toggle("tabstrip--dropping", on);
  }
  function announceTabDrag(on         ) {
    takeTabDrops(on);
    tabDrags.postMessage(on);
  }
  tabDrags.addEventListener("message", function (e) {
    takeTabDrops(e.data === true);
  });
  (stripEl               ).addEventListener("mousemove", function (e) {
    if (e.buttons === 0) takeTabDrops(false);
  });

  function windowId() {
    return (bridge                         ).windowId;
  }

  function render(state                              ) {
    const tabs = (state && state.tabs) || [];
    const current = tabsEl.children;
    let sameTabs = current.length === tabs.length;
    for (let i = 0; sameTabs && i < tabs.length; i++) {
      sameTabs = (current[i]               ).dataset.tabId === (tabs[i]                                         ).tabId;
    }
    if (sameTabs) {
      for (let i = 0; i < tabs.length; i++) {
        updateTabEl(current[i]               , state                         , tabs[i]                                         );
      }
      return;
    }
    tabsEl.textContent = "";
    for (let i = 0; i < tabs.length; i++) {
      tabsEl.appendChild(buildTabEl(state                         , tabs[i]                                         ));
    }
  }

  function updateTabEl(el             , state                       , tab                                       ) {
    const active = tab.tabId === state.activeTabId;
    el.classList.toggle("tab--active", active);
    el.classList.toggle("tab--crashed", !!tab.crashed);
    el.setAttribute("aria-selected", active ? "true" : "false");
    const tooltip = tab.crashed
      ? (tab.fullPathForTooltip || tab.title) + " — this tab stopped responding and was not reloaded"
      : (tab.fullPathForTooltip || tab.title)          ;
    if (el.title !== tooltip) el.title = tooltip;

    const titleEl = el.querySelector(".tab__title")               ;
    if (titleEl.textContent !== tab.title) titleEl.textContent = tab.title;
    const closeBtn = el.querySelector(".tab__close")               ;
    closeBtn.setAttribute("aria-label", "Close " + tab.title);

    const slot = el.querySelector(".tab__slot")               ;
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

  function buildTabEl(state                       , tab                                       ) {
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
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      (bridge                         ).closeTab(tab.tabId);
    });
    el.appendChild(closeBtn);
    updateTabEl(el, state, tab);

    el.addEventListener("click", function () {
      (bridge                         ).activateTab(tab.tabId);
    });

    el.addEventListener("mousedown", function (e) {
      if (e.button === 1) e.preventDefault();
    });
    el.addEventListener("auxclick", function (e) {
      if (e.button === 1) (bridge                         ).closeTab(tab.tabId);
    });

    el.addEventListener("dragstart", function (e) {
      draggedTabId = tab.tabId;
      (e.dataTransfer                ).effectAllowed = "move";
      (e.dataTransfer                ).setData(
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
      if (!draggedId) return;
      if ((e.dataTransfer                ).dropEffect !== "none") return;
      const outside =
        e.clientX < 0 ||
        e.clientY < 0 ||
        e.clientX > window.innerWidth ||
        e.clientY > window.innerHeight;
      if (outside) {
        (bridge                         ).tearOffToNewWindow(draggedId, e.screenX, e.screenY);
      }
    });

    el.addEventListener("dragover", function (e) {
      e.preventDefault();
      (e.dataTransfer                ).dropEffect = "move";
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

  function markDropSide(el             , clientX        ) {
    const rect = el.getBoundingClientRect();
    const before = clientX < rect.left + rect.width / 2;
    el.classList.toggle("tab--drop-before", before);
    el.classList.toggle("tab--drop-after", !before);
  }

  function clearDropMarkers() {
    const marked = tabsEl.querySelectorAll(".tab--drop-before, .tab--drop-after");
    for (let i = 0; i < marked.length; i++) {
      (marked[i]           ).classList.remove("tab--drop-before", "tab--drop-after");
    }
  }

  function dropIndexForTarget(el             , clientX        ) {
    const pills = Array.prototype.slice.call(tabsEl.children)             ;
    const index = pills.indexOf(el);
    const rect = el.getBoundingClientRect();
    const before = clientX < rect.left + rect.width / 2;
    return before ? index : index + 1;
  }

  function handleDrop(e           , dropIndex        ) {
    clearDropMarkers();
    announceTabDrag(false);
    const raw = (e.dataTransfer                ).getData("application/x-splitpage-tab");
    if (!raw) return;
    let payload         ;
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      return;
    }
    const tabId = payload ? (payload                           ).tabId : null;
    if (typeof tabId !== "string" || !tabId) return;
    if ((payload                           ).sourceWindowId === windowId()) {
      (bridge                         ).reorderTab(tabId, dropIndex);
    } else {
      (bridge                         ).moveTabHere(tabId, dropIndex);
    }
  }

  function dropIndexForPoint(clientX        ) {
    const pills = tabsEl.children;
    for (let i = 0; i < pills.length; i++) {
      const rect = (pills[i]           ).getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) return i;
    }
    return pills.length;
  }

  (stripEl               ).addEventListener("dragover", function (e) {
    if (!(e.dataTransfer                ).types.includes("application/x-splitpage-tab")) return;
    e.preventDefault();
    (e.dataTransfer                ).dropEffect = "move";
  });
  (stripEl               ).addEventListener("drop", function (e) {
    if (e.defaultPrevented) return;
    e.preventDefault();
    handleDrop(e, dropIndexForPoint(e.clientX));
  });

  bridge.onShellStateChanged(render);
  Promise.resolve(bridge.getShellState()).then(render);

  function applyTitlebarInset() {
    const overlay = navigator.windowControlsOverlay;
    if (!overlay || !overlay.getTitlebarAreaRect) return;
    const rect = overlay.getTitlebarAreaRect();
    if (!rect || !rect.width) return;
    const inset = Math.max(0, window.innerWidth - (rect.x + rect.width));
    document.documentElement.style.setProperty("--titlebar-inset", inset + "px");
  }

  if (navigator.windowControlsOverlay) {
    navigator.windowControlsOverlay.addEventListener("geometrychange", applyTitlebarInset);
    applyTitlebarInset();
  } else if (bridge.platform === "win32") {
    document.documentElement.style.setProperty("--titlebar-inset", "150px");
  } else {
    document.documentElement.style.setProperty("--titlebar-inset", "0px");
  }
})();

                                                                             
                                             
 

                
                                                                 
                                                                      
 
