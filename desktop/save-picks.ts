"use strict";

import type { DesktopNativePath, DesktopNativeFsPromises } from "./native-inputs.d.ts";
import type { DesktopFileService } from "./file-service.ts";

const path: DesktopNativePath = require("node:path");
const fsp: DesktopNativeFsPromises = require("node:fs/promises");
const { pathKey }: Pick<DesktopFileService, "pathKey"> = require("./file-service.ts");

type SavePickTicket = { readonly tabId: string; readonly epoch: number };

type HeldSavePick = { readonly tabId: string; readonly keys: readonly string[] };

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
    const keys = await keysOf(absPath);
    for (const pick of held.values()) {
      if (asker && pick.tabId === asker.tabId) continue;
      if (pick.keys.some(key => keys.includes(key))) return null;
    }
    const id = mint();
    // why: a page that navigated or closed while its dialog was open can never say its save settled
    if (keep && asker && epochs.get(asker.tabId) === asker.epoch) held.set(id, { tabId: asker.tabId, keys });
    return id;
  }

  function release(tabId: string, id: string): void {
    if (held.get(id)?.tabId === tabId) held.delete(id);
  }

  function forgetTab(tabId: string): void {
    epochs.delete(tabId);
    for (const [id, pick] of held) if (pick.tabId === tabId) held.delete(id);
  }

  return { ticket, claim, release, forgetTab };
}

export type { SavePickTicket, createSavePicks };

module.exports = { createSavePicks };
