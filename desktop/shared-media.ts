"use strict";

import type * as NodeFs from "node:fs/promises";
import type * as NodePath from "node:path";
import type { SharedMediaLink, SharedMediaOperation, SharedMediaResult } from "../shared/shared-media.d.ts";
import type * as VideoPaths from "../shared/video-path.ts";
import type { LocalMediaAccess } from "./native-replica-ipc.ts";

const fs: typeof NodeFs = require("node:fs/promises");
const path: typeof NodePath = require("node:path");
const style = process.platform === "win32" ? "win32" : "posix";

interface MediaDialogs {
  readonly pick: (folder: boolean, defaultPath?: string) => Promise<string | undefined>;
  readonly confirm: (message: string, detail: string) => Promise<boolean>;
  readonly open: (file: string) => Promise<{ ok: boolean }>;
}

interface MediaBinding {
  readonly path: string;
  readonly id: string;
}

interface LocalMedia {
  readonly folder?: string;
  readonly files: Record<string, MediaBinding>;
}

function linkKey(link: SharedMediaLink): string {
  return "f:" + link.name + ":" + (link.size ?? "");
}

function createSharedMedia({ ATTACHABLE_FILE, bundledNameProblem, videoPathProblem }: typeof VideoPaths) {
  function validLink(raw: unknown): raw is SharedMediaLink {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      Object.keys(raw).some(key => key !== "name" && key !== "size")) return false;
    const { name, size } = raw as Partial<SharedMediaLink>;
    return bundledNameProblem(name) === null &&
      (size === undefined || typeof size === "number" && Number.isSafeInteger(size) && size >= 0);
  }

  function validate(op: unknown, raw: unknown): raw is SharedMediaLink[] {
    if (!Array.isArray(raw) || !raw.length || (op !== "status" && op !== "folder" && raw.length !== 1)) return false;
    return (op === "status" || op === "folder" || op === "open" || op === "locate") && raw.every(validLink);
  }

  function allowed(file: string): boolean {
    const checked = style === "win32" && /^\\\\[^\\]+\\[^\\]+\\/.test(file)
      ? "C:\\" + file.slice(2) : file;
    return videoPathProblem(checked, style, ATTACHABLE_FILE) === null;
  }

  async function inspect(file: string, direct = false) {
    if (!allowed(file)) return null;
    try {
      const parent = path.dirname(file);
      if (direct && await fs.realpath(parent) !== parent) return null;
      const entry = direct ? await fs.lstat(file, { bigint: true }) : null;
      if (entry && !entry.isFile()) return null;
      const real = await fs.realpath(file);
      if (!allowed(real) || direct && real !== file) return null;
      const info = entry ?? await fs.stat(real, { bigint: true });
      return info.isFile() ? {
        path: real, id: info.dev + ":" + info.ino, size: Number(info.size),
        stamp: info.mtimeNs + ":" + info.ctimeNs
      } : null;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      throw error;
    }
  }

  async function available(binding: MediaBinding | undefined): Promise<string | null> {
    if (!binding) return null;
    const file = await inspect(binding.path, true);
    return file?.id === binding.id ? file.path : null;
  }

  async function run(access: LocalMediaAccess, dialogs: MediaDialogs, op: SharedMediaOperation,
    links: readonly SharedMediaLink[]): Promise<SharedMediaResult> {
    const bytes = await access.readMedia();
    const state = bytes ? JSON.parse(bytes.toString("utf8")) as LocalMedia : { files: {} };
    const first = links[0] as SharedMediaLink;
    const find = (link: SharedMediaLink) => available(state.files[linkKey(link)]);
    const save = () => access.writeMedia(Buffer.from(JSON.stringify(state)));
    if (!access.active()) return { outcome: "failed" };
    if (op === "status") return { outcome: "ok", available: await Promise.all(links.map(async link => !!await find(link))) };
    if (op === "open") {
      const file = await find(first);
      if (!file) return { outcome: "missing" };
      return { outcome: access.active() && (await dialogs.open(file)).ok ? "ok" : "failed" };
    }
    const picked = await dialogs.pick(op === "folder", state.folder);
    if (!picked || !access.active()) return { outcome: "cancelled" };
    if (op === "locate") {
      const file = await inspect(picked);
      if (!file || !access.active()) return { outcome: "failed" };
      const different = path.basename(picked) !== first.name || first.size !== undefined && file.size !== first.size;
      const action = state.files[linkKey(first)] ? "Replace this file on this device?" : "Link this file on this device?";
      const recordedSize = first.size === undefined ? "size unknown" : first.size + " bytes";
      const detail = "Recorded file: " + first.name + " (" + recordedSize + ")\nChosen file: " + picked +
        " (" + file.size + " bytes)\n\n" + (different ? "The file name or size differs from the recorded link. " : "") +
        "Verify that this is the file you want to open from this script.";
      if (!await dialogs.confirm(action, detail) || !access.active()) return { outcome: "cancelled" };
      const verified = await inspect(picked);
      if (verified?.path !== file.path || verified?.id !== file.id || verified.stamp !== file.stamp) return { outcome: "missing" };
      state.files[linkKey(first)] = { path: file.path, id: file.id };
      await save();
      return { outcome: "ok" };
    }

    const folder = await fs.realpath(picked);
    if (!(await fs.stat(folder)).isDirectory()) return { outcome: "failed" };
    async function match(link: SharedMediaLink) {
      const candidate = await inspect(path.join(folder, link.name), true);
      return candidate && candidate.size === link.size ? candidate : null;
    }
    const matches = new Map<string, { link: SharedMediaLink; file: NonNullable<Awaited<ReturnType<typeof match>>> }>();
    for (const link of links) {
      if (!access.active()) return { outcome: "cancelled" };
      if (link.size === undefined) continue;
      const key = linkKey(link);
      if (matches.has(key) || await find(link)) continue;
      const file = await match(link);
      if (file) matches.set(key, { link, file });
    }
    if (!access.active()) return { outcome: "cancelled" };
    const names = [...matches.values()].map(({ link }) => link.name + " (" + link.size + " bytes)");
    const perDialog = 8;
    for (let from = 0; from < names.length; from += perDialog) {
      const through = Math.min(from + perDialog, names.length);
      const message = names.length <= perDialog
        ? "Link " + names.length + " matching " + (names.length === 1 ? "file?" : "files?")
        : "Confirm matching files " + (from + 1) + "–" + through + " of " + names.length;
      const note = "Check that this folder contains the files for this script." +
        (names.length > perDialog ? " Splitpage links the files after you confirm every group." : "");
      if (!await dialogs.confirm(message, folder + "\n\n" + names.slice(from, through).join("\n") + "\n\n" + note) ||
        !access.active()) return { outcome: "cancelled" };
    }
    let matched = 0;
    for (const [key, { link, file }] of matches) {
      const verified = await match(link);
      if (verified?.path !== file.path || verified?.id !== file.id || verified.stamp !== file.stamp) continue;
      state.files[key] = { path: file.path, id: file.id };
      matched++;
    }
    await access.writeMedia(Buffer.from(JSON.stringify({ ...state, folder })));
    return { outcome: matched ? "ok" : "no-matches", matched };
  }

  return { validate, run };
}

export type { createSharedMedia };
module.exports = { createSharedMedia };
