import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { closeWorkspace } from "../bootstrap/wiring/ports/workspace.ts";
import { closeBrollPage, openBrollPanel, runBrollRefresh } from "../features/broll/panel.ts";

export const one = selector => { const el = document.querySelector(selector); assert.ok(el, selector); return el; };
export const press = async selector => { one(selector).click(); await delay(20); };

export const table = {
  async open() {
    await press("#btn-production");
    await press('#workspace .sheet-tab[data-view-id="broll"]');
  },
  box: id => document.querySelector(`#workspace .broll-sheet-notes-input[data-id="${id}"]`),
  close: closeWorkspace
};
export const places = {
  "the B-roll panel": {
    async open(id) {
      openBrollPanel();
      runBrollRefresh();
      await delay(20);
      await press(`#broll-panel [data-action="broll-expand"][data-id="${id}"]`);
    },
    box: id => document.querySelector(`#broll-panel .broll-notes-input[data-id="${id}"]`),
    close: () => closeBrollPage()
  },
  "the B-roll table": table,
  "the shot's details beside the table": {
    async open(id) {
      await table.open();
      await press(`#workspace tr.srow[data-id="${id}"] td`);
    },
    box: id => document.querySelector(`.broll-insp-notes[data-id="${id}"]`),
    close: closeWorkspace
  }
};

export async function refreshed() {
  await delay(40);
  runBrollRefresh();
  await delay(20);
}
