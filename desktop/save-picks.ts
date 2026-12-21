"use strict";

import type { DesktopNativePath, DesktopNativeFsPromises } from "./native-inputs.d.ts";
import type { DesktopFileService } from "./file-service.ts";

const path: DesktopNativePath = require("node:path");
const fsp: DesktopNativeFsPromises = require("node:fs/promises");
const { pathKey }: Pick<DesktopFileService, "pathKey"> = require("./file-service.ts");

type SavePickTicket = { readonly tabId: string; readonly epoch: number };

type HeldSavePick = { tabId: string | null; readonly keys: readonly string[]; writes: number };

async function realPathOf(given: string): Promise<string> {
  try { return await fsp.realpath(given); } catch { }
  try { return path.join(await fsp.realpath(path.dirname(given)), path.basename(given)); } catch { }
  return given;
}

async function keysOf(absPath: string): Promise<string[]> {
  const given = path.resolve(absPath);
  return [...new Set([pathKey(given), pathKey(await realPathOf(given))])];
}

function createSavePicks() {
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
    const keys = await keysOf(absPath);
    for (const pick of [...before, ...held.values()]) {
      if (asker && pick.tabId === asker.tabId) continue;
      if (pick.keys.some(key => keys.includes(key))) return null;
    }
    const id = mint();
    // why: a page that navigated or closed while its dialog was open can never say its save settled
    if (keep && asker && epochs.get(asker.tabId) === asker.epoch) held.set(id, { tabId: asker.tabId, keys, writes: 0 });
    return id;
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

  return { ticket, claim, whileWriting, release, forgetTab };
}

export type { SavePickTicket, createSavePicks };

module.exports = { createSavePicks };
