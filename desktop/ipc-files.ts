"use strict";

import type { DesktopNativePath, DesktopNativeFsPromises } from "./native-inputs.d.ts";



import type { DesktopFileIpcDependencies, DesktopRegisterIpcGroup } from "./ipc-boundaries.d.ts";
import type { DesktopFileService } from "./file-service.ts";

const path: DesktopNativePath = require("node:path");
const fsp: DesktopNativeFsPromises = require("node:fs/promises");
const { readFileEntry, toBuffer, writeFileEntry }: DesktopFileService = require("./file-service.ts");

const OPEN_FOLDER_PROBE_TIMEOUT_MS = 1000;
const BUNDLE_JOB_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ZIP_NAME = /\.zip$/i;
const OPEN_EXTENSIONS = ["splitpage", "md", "html", "htm", "docx", "txt", "csv"];
const DROPPED_NAME = new RegExp("\\.(" + OPEN_EXTENSIONS.concat("markdown").join("|") + ")$", "i");

function createFileIpc({
  dialog, documentsPath, fileIds, fileKeys, tabOnFile, recents, tabOf, dialogParentFor,
  consumeTestDialogAnswer, testDialogsSeen, bundleJobs, savePicks, reservedCopyPath, mayBeCopyPath, testMode: TEST_MODE
}: DesktopFileIpcDependencies) {
  const pendingScriptSaves = new Set<string>();

  async function openDefaultPath() {
    const recent = recents.list()[0];
    return await answeringFolder([recents.lastSavedFolder(), recent ? path.dirname(recent.absPath) : undefined]) ?? documentsPath();
  }

  async function answeringFolder(folders: readonly (string | null | undefined)[]) {
    for (const folder of folders) {
      if (!folder) continue;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const stat = await Promise.race([
          fsp.stat(folder),
          new Promise<null>((resolve) => {
            timeout = setTimeout(() => resolve(null), OPEN_FOLDER_PROBE_TIMEOUT_MS);
          })
        ]);
        if (stat?.isDirectory()) return folder;
      } catch { } finally {
        clearTimeout(timeout);
      }
    }
    return undefined;
  }

  async function besideDefaultPath(besideId: unknown, suggestedName: string) {
    const beside = typeof besideId === "string" ? fileIds.pathOf(besideId) : undefined;
    const folder = typeof beside === "string" ? await answeringFolder([path.dirname(beside)]) : undefined;
    return folder ? path.join(folder, path.basename(suggestedName)) : suggestedName;
  }

  async function regularFileAt(p: unknown): Promise<boolean> {
    if (typeof p !== "string") return false;
    try { return (await fsp.lstat(p)).isFile(); } catch { return false; }
  }

  async function read(id: string, absPath: unknown) {
    const entry = await readFileEntry(id, absPath);
    if (reservedCopyPath && !fileIds.fingerprint(id)) fileIds.rememberBytes(id, entry.bytes);
    return entry;
  }

  function warnPickRefused(event: Parameters<DesktopFileIpcDependencies["dialogParentFor"]>[0], message: string, detail: string) {
    try {
      dialog.showMessageBoxSync(dialogParentFor(event), { type: "warning", buttons: ["OK"], defaultId: 0, cancelId: 0, message, detail });
    } catch { }
  }

  function registerFileIpc({ ipcHandle, ipcOn }: Parameters<DesktopRegisterIpcGroup>[0]) {
    ipcHandle("splitpage:open-file-dialog", async (event) => {
      const defaultPath = await openDefaultPath();
      if (TEST_MODE) process.stdout.write(`[splitpage-test] open-dialog ${JSON.stringify({ defaultPath })}\n`);
      const answer = consumeTestDialogAnswer();
      let chosen;
      if (answer !== undefined) {
        chosen = answer;
      } else {
        const win = dialogParentFor(event);
        const result = await dialog.showOpenDialog(win, {
          defaultPath,
          properties: ["openFile"],
          filters: [
            { name: "Scripts and documents", extensions: OPEN_EXTENSIONS }
          ]
        });
        chosen = result.canceled || !result.filePaths.length ? null : result.filePaths[0];
      }
      if (!chosen) return null;
      const id = fileIds.register(chosen);
      return await read(id, chosen);
    });

    // why: the preload reads the path off a File the system dropped, so the page cannot name one of its own
    ipcHandle("splitpage:dropped-script", async (event, filePath) => {
      if (!tabOf(event) || !path.isAbsolute(filePath) || !DROPPED_NAME.test(filePath)) return null;
      try {
        if (!(await fsp.stat(filePath)).isFile()) return null;
      } catch { return null; }
      return { id: fileIds.register(filePath), name: path.basename(filePath) };
    });

    ipcHandle("splitpage:save-file-dialog", async (event, options) => {
      const opts = options || {};
      const opening = tabOf(event);
      const openedFrom = opening ? opening.source : null;
      const asker = opening ? savePicks.ticket(opening.id) : null;
      const exportPlan = opts.bundleExport === true ? bundleJobs.exportPlanToken(event.sender, opening, opts.exportJob) : null;
      const answer = consumeTestDialogAnswer();
      let chosen;
      if (answer !== undefined) {
        chosen = answer;
      } else {
        const win = dialogParentFor(event);
        const asked: Parameters<typeof dialog.showSaveDialog>[1] = {
          defaultPath: opts.besideId && opts.suggestedName ? await besideDefaultPath(opts.besideId, opts.suggestedName) : opts.suggestedName,
          filters: Array.isArray(opts.filters) && opts.filters.length ? opts.filters : undefined
        };
        if (opts.bundleExport === true) asked.properties = ["showOverwriteConfirmation"];
        const result = await dialog.showSaveDialog(win, asked);
        chosen = result.canceled || !result.filePath ? null : result.filePath;
      }
      if (!chosen) return null;
      const me = tabOf(event);
      const id = await savePicks.claim(asker, String(chosen), opts.script === true, () => fileIds.register(chosen));
      // why: this waits for drives and gives real names, so every check that uses them comes after it
      const mayBeCopy = id !== null && typeof chosen === "string" && await mayBeCopyPath?.(chosen);
      // why: a save may write over the asking tab's own file, and an export, which keeps less than the script, may not
      if (opts.script !== true && me && tabOnFile(chosen)?.id === me.id) {
        if (asker && id !== null) savePicks.release(asker.tabId, id);
        warnPickRefused(event, `${path.basename(String(chosen))} is the file open in this tab.`,
          "An export does not keep everything, so saving it over this file would lose work. " +
          "Export under a different name.");
        return null;
      }
      // why: a save still current opens its file before it lets the pick go, so checking open files last leaves no gap;
      // a displaced save opens nothing, and claim refuses its file
      if ((typeof chosen === "string" && reservedCopyPath?.(chosen)) || mayBeCopy === "kept" || tabOnFile(chosen, me?.id)) {
        if (asker && id !== null) savePicks.release(asker.tabId, id);
        warnPickRefused(event, `${path.basename(chosen)} is already open in another tab.`,
          "Saving over it from here would leave two tabs editing one file, " +
          "and each save would overwrite the other. Close that tab first, or save this " +
          "document under a different name.");
        return null;
      }
      if (mayBeCopy) {
        if (asker) savePicks.release(asker.tabId, id);
        warnPickRefused(event, `${path.basename(chosen)} may be a file that a shared script already keeps.`,
          "That script's own file could not be reached, so this could not be checked, and saving over it " +
          "could lose work. Save this document under a different name.");
        return null;
      }
      if (id === null) {
        warnPickRefused(event, `${path.basename(chosen)} is being saved from another tab.`,
          "That tab chose this file for a save that has not finished, and saving over it from here " +
          "would let one save overwrite the other. Save this document under a different name.");
        return null;
      }
      // why: a save carries the clips of the script it captured, not of one opened while the dialog was up
      if (opts.script === true) bundleJobs.noteSaveTarget(id, me && me === opening && openedFrom ? { id: me.id, source: openedFrom } : null);
      // why: the dialog returns a name that exists only after its Replace prompt, so that answer is the user's consent
      if (exportPlan && ZIP_NAME.test(path.basename(chosen))) bundleJobs.noteExportTarget(id, exportPlan, await regularFileAt(chosen));
      if (/\.splitpage$/i.test(path.basename(chosen))) pendingScriptSaves.add(id);
      return { id, name: path.basename(chosen) };
    });

    ipcOn("splitpage:hold-save-file", (event, id) => {
      const tab = tabOf(event);
      const absPath = fileIds.pathOf(id);
      if (tab && typeof absPath === "string") savePicks.hold(tab.id, id, absPath);
    });

    ipcOn("splitpage:release-save-pick", (event, id) => {
      const tab = tabOf(event);
      if (tab) savePicks.release(tab.id, id);
    });

    ipcHandle("splitpage:read-file", async (event, id) => {
      const absPath = fileIds.pathOf(id);
      if (!absPath) throw new Error("ENOENT: unknown file id");
      return await read(id, absPath);
    });

    ipcHandle("splitpage:write-file", (event, id, data) => {
      return savePicks.whileWriting(id, async () => {
        const absPath = fileIds.pathOf(id);
        if (!absPath) throw new Error("ENOENT: unknown file id");
        const buffer = toBuffer(data);
        const prepared = await bundleJobs.prepareWrite(id, () => buffer.toString("utf8"), event.sender);
        if (prepared.refused) return { size: 0, bundleRefused: prepared.refused };
        let written;
        try {
          const checkPath = typeof absPath === "string" && reservedCopyPath ? () => {
            if (reservedCopyPath(absPath)) throw new Error("This file is kept by a shared script.");
          } : undefined;
          checkPath?.();
          written = await writeFileEntry(absPath, buffer, undefined, checkPath);
        } catch (e) {
          prepared.landed(false);
          throw e;
        }
        prepared.landed(true);
        // why: the write replaces a link at this path with a file of its own, so what the link led to is another file now
        if (typeof absPath === "string") await fileKeys.read(absPath);
        if (reservedCopyPath) fileIds.rememberBytes(id, buffer);
        if (pendingScriptSaves.delete(id)) await recents.noteSaved(absPath);
        return written;
      });
    });

    ipcHandle("splitpage:bundle-save-plan", async (event, id, names) => {
      return bundleJobs.planSave(id, names, tabOf(event));
    });

    ipcHandle("splitpage:bundle-save-choice", async (event, id, choice) => {
      return bundleJobs.chooseSave(id, choice, tabOf(event));
    });

    ipcHandle("splitpage:bundle-export-plan", async (event, job, scriptName, data, scriptId) => {
      const tab = tabOf(event);
      if (!tab || typeof job !== "string" || !BUNDLE_JOB_RE.test(job)) return { ok: false, code: "REFUSED" };
      return bundleJobs.planExport(event.sender, tab.id, job, scriptName, toBuffer(data).toString("utf8"), scriptId);
    });

    ipcHandle("splitpage:bundle-export", async (event, job, id) => {
      const tab = tabOf(event);
      if (!tab || typeof job !== "string" || !BUNDLE_JOB_RE.test(job)) return { ok: false, code: "REFUSED" };
      return bundleJobs.startExport(event.sender, tab.id, job, id);
    });

    ipcHandle("splitpage:stat-file", async (event, id) => {
      const absPath = fileIds.pathOf(id);
      if (!absPath) throw new Error("ENOENT: unknown file id");
      try {
        const stat = await fsp.stat(absPath);
        return { lastModified: Math.floor(stat.mtimeMs), size: stat.size };
      } catch (error) {
        if ((error as { readonly code?: unknown } | null)?.code === "ENOENT") return null;
        throw error;
      }
    });

    ipcHandle("splitpage:same-file", async (event, a, b) => {
      const first = fileIds.pathOf(a);
      const second = fileIds.pathOf(b);
      if (typeof first !== "string" || typeof second !== "string") return false;
      return fileKeys.same(first, second);
    });

    ipcHandle("splitpage:recents-list", async () => {
      return recents.forRenderer();
    });

    const { sharedOnComputer } = recents;
    if (sharedOnComputer) ipcHandle("splitpage:shared-scripts", async () => sharedOnComputer());

    ipcHandle("splitpage:recents-remove", async (event, fileId) => {
      if (recents.removeByFileId(fileId)) await recents.persist();
      else await recents.hideSharedRecents(fileId);
      return recents.forRenderer();
    });

    ipcHandle("splitpage:recents-clear", async () => {
      if (recents.clear()) await recents.persist();
      await recents.hideSharedRecents();
      return recents.forRenderer();
    });

    ipcHandle("splitpage:get-session-info", async () => {
      return {
        testDialogsSeen: TEST_MODE ? testDialogsSeen() : undefined
      };
    });
  }

  return { registerFileIpc };
}

export type { createFileIpc };

module.exports = { createFileIpc };
