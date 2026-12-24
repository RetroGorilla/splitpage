"use strict";

import type * as Electron from "electron";

interface ContextMenusDependencies {
  Menu: Pick<typeof Electron.Menu, "buildFromTemplate">;
  testMode: boolean;
}

type PageMenuContents = Pick<Electron.WebContents, "cut" | "copy" | "paste" | "selectAll" | "replaceMisspelling" | "send"> & {
  session: Pick<Electron.Session, "addWordToSpellCheckerDictionary">;
};

function emptySpace(params: Electron.ContextMenuParams): boolean {
  // why: a script cell is editable but is not a form control, and its blank part is empty space too
  const textBox = params.isEditable && params.formControlType !== "none";
  return !textBox && !params.misspelledWord && !params.selectionText && !params.linkURL && params.mediaType === "none";
}

function emptySpaceTemplate(contents: PageMenuContents, flags: Partial<Electron.EditFlags>): Electron.MenuItemConstructorOptions[] {
  // why: the page already takes these keys itself, so the accelerators only label the lines
  const line = (label: string, accelerator: string, click: () => void, enabled = true) =>
    ({ label, accelerator, registerAccelerator: false, enabled, click });
  return [
    line("Paste", "CmdOrCtrl+V", () => contents.paste(), !!flags.canPaste),
    line("Find…", "CmdOrCtrl+F", () => contents.send("splitpage:menu-command", "find")),
    line("Command menu…", "CmdOrCtrl+K", () => contents.send("splitpage:menu-command", "command-menu")),
    { type: "separator" },
    line("Select all", "CmdOrCtrl+A", () => contents.selectAll(), !!flags.canSelectAll)
  ];
}

function pageMenuTemplate(contents: PageMenuContents, params: Electron.ContextMenuParams): Electron.MenuItemConstructorOptions[] {
  const flags: Partial<Electron.EditFlags> = params.editFlags || {};
  if (emptySpace(params)) return emptySpaceTemplate(contents, flags);
  const template: Electron.MenuItemConstructorOptions[] = [];
  if (params.misspelledWord) {
    const suggestions = params.dictionarySuggestions || [];
    if (suggestions.length) {
      suggestions.forEach((s) => {
        template.push({ label: s, click: () => contents.replaceMisspelling(s) });
      });
    } else {
      template.push({ label: "No spelling suggestions", enabled: false });
    }
    template.push({ type: "separator" });
    template.push({
      label: "Add to dictionary",
      click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord)
    });
    template.push({ type: "separator" });
  }
  if (flags.canCut) template.push({ label: "Cut", click: () => contents.cut() });
  if (flags.canCopy) template.push({ label: "Copy", click: () => contents.copy() });
  if (flags.canPaste) template.push({ label: "Paste", click: () => contents.paste() });
  if (flags.canSelectAll) template.push({ label: "Select all", click: () => contents.selectAll() });
  return template;
}

function createContextMenus({ Menu, testMode }: ContextMenusDependencies) {
  let shown: Electron.MenuItemConstructorOptions[] = [];

  function popup(template: Electron.MenuItemConstructorOptions[], window: Electron.BrowserWindow | undefined): void {
    if (!template.length) return;
    // why: a native menu blocks until someone picks from it, which a test run has nobody to do
    if (testMode) shown = template;
    else Menu.buildFromTemplate(template).popup(window ? { window } : {});
  }

  return { popup, lastShown: () => shown };
}

export type { createContextMenus, pageMenuTemplate };

module.exports = { createContextMenus, pageMenuTemplate };
