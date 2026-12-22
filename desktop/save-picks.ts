"use strict";

import type { FileKeys } from "./file-service.ts";

type SavePickTicket = { readonly tabId: string; readonly epoch: number };

type HeldSavePick = { tabId: string | null; readonly keys: readonly string[]; writes: number };

function createSavePicks(fileKeys: Pick<FileKeys, "known" | "read">) {
  const held = new Map<string, HeldSavePick>();
  const epochs = new Map<string, number>();
  let minted = 0;

  function ticket(tabId: string): SavePickTicket {
    let epoch = epochs.get(tabId);
    if (epoch === undefined) {
      epoch = ++minted;
      epochs.set(tabId, epoch);
    }
    return { tabId, epoch };
  }

  async function claim(asker: SavePickTicket | null, absPath: string, keep: boolean, mint: () => string): Promise<string | null> {
    // why: a displaced save can land and let its file go during the wait, and this dialog's Replace answer never saw it
    const before = [...held.values()];
    const keys = await fileKeys.read(absPath);
    for (const pick of [...before, ...held.values()]) {
      if (asker && pick.tabId === asker.tabId) continue;
      if (pick.keys.some(key => keys.includes(key))) return null;
    }
    const id = mint();
    // why: a page that navigated or closed while its dialog was open can never say its save settled
    if (keep && asker && epochs.get(asker.tabId) === asker.epoch) held.set(id, { tabId: asker.tabId, keys, writes: 0 });
    return id;
  }

  function hold(tabId: string, id: string, absPath: string): void {
    const pick = held.get(id);
    // why: a reloaded page can save its file again under the same id while the write of the page before still runs
    if (pick) pick.tabId = tabId;
    else held.set(id, { tabId, keys: fileKeys.known(absPath), writes: 0 });
  }

  function savingTab(absPath: string, openingTabId: string | undefined): { readonly tabId: string | null } | null {
    const keys = fileKeys.known(absPath);
    for (const { tabId, keys: theirs } of held.values()) {
      if ((tabId === null || tabId !== openingTabId) && theirs.some(key => keys.includes(key))) return { tabId };
    }
    return null;
  }

  async function whileWriting<T>(id: string, write: () => Promise<T>): Promise<T> {
    const pick = held.get(id);
    if (!pick) return write();
    pick.writes++;
    try {
      return await write();
    } finally {
      pick.writes--;
      if (pick.tabId === null) letGo(id, pick);
    }
  }

  function letGo(id: string, pick: HeldSavePick): void {
    // why: a write outlives the tab that asked for it, and would overwrite what another tab saved there meanwhile
    if (pick.writes) pick.tabId = null;
    else held.delete(id);
  }

  function release(tabId: string, id: string): void {
    const pick = held.get(id);
    if (pick?.tabId === tabId) letGo(id, pick);
  }

  function forgetTab(tabId: string): void {
    epochs.delete(tabId);
    for (const [id, pick] of held) if (pick.tabId === tabId) letGo(id, pick);
  }

  return { ticket, claim, hold, savingTab, whileWriting, release, forgetTab };
}

export type { SavePickTicket, createSavePicks };

module.exports = { createSavePicks };
