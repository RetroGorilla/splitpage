import type { ActionDefinition, Availability } from "../../application/actions.ts";
import { EVERY_OVERLAY, OPENS_A_DIALOG, availableUnless, everyOverlayBut, firstRefusal } from "../../application/screen.ts";
import type { Blocker } from "../../application/screen.ts";
import type { AutosaveActionPorts, FileMenuActionPorts, FileMenuControls, FileMenuExportActionPorts, FileMenuExportControls } from "./ports.ts";

const UNMOUNTED: Availability = { enabled: false };

const OPENS_ONE: readonly Blocker[] = ["loading", ...OPENS_A_DIALOG];

const ON_THE_SCRIPT: readonly Blocker[] = ["loading", "dialog", "launcher", "newtab"];

export function fileMenuActions(current: () => FileMenuControls | null, ports: FileMenuActionPorts): ActionDefinition[] {
  const pageOwnsKeys = (): boolean => !ports.desktop();
  const closeFileMenu = (owner: FileMenuControls): void => {
    if (owner.fileMenuOpen()) owner.toggleFileMenu(false);
  };
  const loaded = (own: Availability = { enabled: true }, blockers: readonly Blocker[] = ["loading"]): Availability =>
    firstRefusal(availableUnless(blockers, ports.screen()), own);
  return [
    {
      id: "save",
      label: "Save",
      group: "File",
      icon: "i-save",
      keys: ["mod+s"],
      bindKeys: pageOwnsKeys,
      claimKeys: true,
      words: "store keep write disk",
      availability: source => {
        const can = ports.capability.saveDestinations();
        if (!can.allowed && !ports.openBoxes.open()) return { enabled: false, reason: can.reason };
        return current() ? firstRefusal(
          availableUnless(ON_THE_SCRIPT, ports.screen()),
          ports.saves.busyHere() && !(source === "shortcut" && ports.canQueueSave())
            ? { enabled: false, reason: "" } : { enabled: true }) : UNMOUNTED;
      },
      run: () => {
        const can = ports.capability.saveDestinations();
        if (!can.allowed) {
          if (ports.openBoxes.open()) ports.openBoxes.commit();
          else ports.notices.show(can.reason, "warn");
          return;
        }
        const owner = current();
        if (!owner) return;
        closeFileMenu(owner);
        return ports.save();
      }
    },
    {
      id: "save-as",
      label: "Save a copy…",
      group: "File",
      icon: "i-copy",
      keys: ["mod+shift+s"],
      bindKeys: pageOwnsKeys,
      claimKeys: true,
      words: "save as duplicate copy another file",
      availability: () => {
        if (ports.sharedCopy?.()) return current() ? availableUnless(ON_THE_SCRIPT, ports.screen()) : UNMOUNTED;
        const can = ports.capability.saveDestinations();
        if (!can.allowed) return { enabled: false, reason: can.reason };
        return current() ? availableUnless(ON_THE_SCRIPT, ports.screen()) : UNMOUNTED;
      },
      run: () => {
        const copy = ports.sharedCopy?.();
        if (copy) {
          const owner = current();
          if (!owner) return;
          closeFileMenu(owner);
          ports.openBoxes.commit();
          // why: a shared script shows its own writes a microtask later, and the copy holds what it shows
          return Promise.resolve().then(copy);
        }
        const can = ports.capability.saveDestinations();
        if (!can.allowed) { ports.notices.show(can.reason, "warn"); return; }
        const owner = current();
        if (!owner) return;
        closeFileMenu(owner);
        return ports.save({ saveAs: true });
      }
    },
    {
      id: "open",
      label: "Open…",
      group: "File",
      icon: "i-folder",
      keys: ["mod+o"],
      bindKeys: pageOwnsKeys,
      claimKeys: true,
      words: "load file document project md splitpage docx",
      availability: () => current() ? availableUnless(["loading", ...everyOverlayBut("newtab")], ports.screen()) : UNMOUNTED,
      run: async () => {
        const owner = current();
        if (!owner) return;
        closeFileMenu(owner);
        await ports.openFile();
      }
    },
    {
      id: "close-file-menu",
      label: "Close the file menu",
      group: "File",
      availability: () => current() ? { enabled: true, visible: false } : { enabled: false, visible: false },
      run: () => { current()?.toggleFileMenu(false); }
    },
    {
      id: "new",
      label: "New script",
      group: "File",
      icon: "i-file-plus",
      words: "blank empty create start fresh document",
      availability: () => current() ? loaded() : UNMOUNTED,
      run: () => { current()?.startNewScript(); }
    },
    {
      id: "paste",
      label: "Import: paste a script…",
      group: "File",
      icon: "i-clipboard",
      words: "import revised draft text",
      availability: () => current() ? loaded({ enabled: true }, [...OPENS_ONE, "newtab"]) : UNMOUNTED,
      run: () => { ports.openImport(); }
    },
    {
      id: "long-demo",
      label: "Open the long demo (30 beats)",
      group: "Help",
      icon: "i-file-plus",
      words: "demo example sample long thirty 30 beats scenes test try every feature",
      availability: () => current() ? { enabled: true } : UNMOUNTED,
      run: () => { current()?.openLongDemo(); }
    },
    {
      id: "create-bundle",
      label: "Create bundle…",
      group: "File",
      icon: "i-folder",
      words: "copy move linked files folder",
      availability: () => ({ ...firstRefusal(availableUnless([...OPENS_ONE, "newtab"], ports.screen()),
        { enabled: !!current() && ports.canCreateBundle() && !ports.saves.busy() }), visible: ports.desktop() }),
      run: () => {
        const owner = current();
        if (!owner) return;
        closeFileMenu(owner);
        return ports.createBundle();
      }
    }
  ];
}

export function fileMenuExportActions(current: () => FileMenuExportControls | null, ports: FileMenuExportActionPorts): ActionDefinition[] {
  return [
    {
      id: "export",
      label: "Export…",
      group: "Export",
      icon: "i-export",
      keys: ["mod+e"],
      words: "download save as format dialog",
      availability: () => current() ? availableUnless(["loading", ...EVERY_OVERLAY], ports.screen()) : { enabled: false },
      run: () => {
        const owner = current();
        if (!owner) return;
        ports.closeMenu();
        owner.openExportDialog();
      }
    },
    {
      id: "export-again",
      label: () => current()?.exportAgainItemState().label || "Export again",
      group: "Export",
      icon: "i-repeat",
      words: "export again repeat last",
      availability: (source) => {
        const owner = current();
        if (!owner) return { enabled: false, visible: false };
        const state = owner.exportAgainItemState();
        const own = state.disabled
          ? { enabled: false, reason: source === "native-menu" ? "" : state.reason }
          : { enabled: true };
        return { ...firstRefusal(availableUnless(["loading", "newtab"], ports.screen()), own), visible: false };
      },
      run: () => { current()?.exportAgain(); }
    }
  ];
}

export function autosaveActions(ports: AutosaveActionPorts): ActionDefinition[] {
  return [
    {
      id: "autosave",
      label: "Autosave",
      group: "File",
      icon: "i-autosave",
      words: "automatic save saving",
      availability: () => {
        const can = ports.capability.autosave();
        if (!can.allowed) return { enabled: false, reason: can.reason, checked: false };
        return { ...firstRefusal(availableUnless(["loading"], ports.screen()), { enabled: true }), checked: ports.autosave.on() };
      },
      run: () => {
        const can = ports.capability.autosave();
        if (!can.allowed) { ports.notices.show(can.reason, "warn"); return; }
        ports.autosave.toggle();
      }
    }
  ];
}
