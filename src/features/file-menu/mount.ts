import type { LocalFileHandle } from "../../application/files/local-file-access.ts";
import type { NoticeKind, NoticePort } from "../../application/effects/ports.ts";
import type { BuiltLocalFile } from "../../application/save/import-saving-ports.ts";
import type { CapabilityPort } from "../../application/session/ports.ts";
import type { DocumentEntryAdmission, DocumentOpeningActivity } from "../../application/transitions/ports.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";
import { mountConflictKeys } from "./conflict-keys.ts";
import { fileConflictTarget, onFileConflictChoice } from "../common/dialog-focus.ts";

export type ResumeHandle = Partial<Pick<LocalFileHandle, "name" | "requestPermission">>;

export interface SaveRecoveryPorts {
  readonly entry: DocumentEntryAdmission;
  readonly opening: Pick<DocumentOpeningActivity, "track">;
  readonly hideResumeBanner: () => void;
  readonly resumeFromHandle: (handle: ResumeHandle, permitted: () => boolean) => Promise<boolean>;
  readonly showToast: (message: string, kind: NoticeKind) => void;
  readonly saveDoc: () => void;
  readonly exportAs: (format: string) => void;
  readonly pendingHandle: () => ResumeHandle | null;
  readonly capture: () => () => boolean;
}

export function mountSaveRecovery(mount: { window: Window; ports: SaveRecoveryPorts }): { dispose: () => void } {
  const { window, ports } = mount;
  const document = window.document;
  const life = createViewLifetime(window);
  const element = (id: string): HTMLInputElement => document.getElementById(id) as HTMLInputElement;
  life.listen(element("resume-continue"), "click", function () {
    const handle = ports.pendingHandle();
    if (!handle) { ports.hideResumeBanner(); return; }
    if (ports.entry.before()) return;
    const owns = ports.capture();
    const pending = () => life.active() && ports.pendingHandle() === handle;
    const permitted = () => pending() && owns();
    return ports.opening.track(async () => {
      try {
        const perm = await (handle.requestPermission as NonNullable<ResumeHandle["requestPermission"]>)({ mode: "readwrite" });
        if (perm !== "granted" || !permitted()) return;
        if (await ports.resumeFromHandle(handle, permitted) && pending()) ports.hideResumeBanner();
      } catch (e) {
        if (permitted()) ports.showToast("Could not reopen that file.", "error");
      }
    });
  });
  life.listen(element("resume-dismiss"), "click", ports.hideResumeBanner);

  life.listen(element("save-error-dismiss"), "click", function () {
    element("save-error-banner").hidden = true;
  });
  life.listen(element("save-error-retry"), "click", function () {
    element("save-error-banner").hidden = true;
    ports.saveDoc();
  });
  life.listen(element("save-error-export"), "click", function () {
    ports.exportAs("md");
  });
  return { dispose: life.dispose };
}

export interface ConflictsPorts {
  readonly capability: Pick<CapabilityPort, "saveDestinations">;
  readonly notices: Pick<NoticePort, "show">;
  readonly closeFileConflict: () => void;
  readonly reloadProjectFromDisk: () => void;
  readonly reloadFileFromDisk: () => void;
  readonly saveDoc: (options: { force?: boolean; saveAs?: boolean }) => void;
  readonly openMergeReview: () => void;
  readonly cancelMergeReview: () => void;
  readonly confirmFileMerge: () => void;
  readonly importHome: () => { name: string; format: string } | null;
  readonly buildFileData: (format: string, name: string) => Promise<Pick<BuiltLocalFile, "data" | "warnings">>;
  readonly deliverFile: (name: string, data: unknown, options: { savedMsg: string }) => Promise<boolean>;
  readonly conflict: () => { kind: string } | null;
  readonly capture: () => () => boolean;
}

export function mountConflicts(mount: { window: Window; ports: ConflictsPorts }): { dispose: () => void } {
  const { window, ports } = mount;
  const document = window.document;
  const life = createViewLifetime(window);
  const element = (id: string): HTMLInputElement => document.getElementById(id) as HTMLInputElement;
  life.listen(element("file-conflict-close"), "click", ports.closeFileConflict);
  life.listen(element("file-conflict-cancel"), "click", ports.closeFileConflict);
  life.listen(element("file-conflict-reload"), "click", function () {
    keys.choose();
    const kind = ports.conflict()?.kind;
    if (kind === "project") ports.reloadProjectFromDisk();
    else if (kind === "import") ports.reloadFileFromDisk();
  });
  life.listen(element("file-conflict-overwrite"), "click", function () {
    const can = ports.capability.saveDestinations();
    if (!can.allowed) { ports.notices.show(can.reason, "warn"); return; }
    const ctx = ports.conflict();
    keys.choose();
    ports.closeFileConflict();
    if (ctx && ctx.kind === "project") ports.saveDoc({ force: true });
  });
  life.listen(element("file-conflict-merge"), "click", function () {
    keys.choose();
    ports.openMergeReview();
  });
  life.listen(element("merge-review-close"), "click", ports.cancelMergeReview);
  life.listen(element("merge-review-cancel"), "click", ports.cancelMergeReview);
  life.listen(element("merge-review-confirm"), "click", ports.confirmFileMerge);
  const keys = mountConflictKeys(window as Window & typeof globalThis, {
    cancel: (review) => { if (review) ports.cancelMergeReview(); else ports.closeFileConflict(); },
    capture: ports.capture
  });
  life.release(keys.dispose);
  life.listen(window, "keydown", keys.keydown, true);

  life.listen(element("file-conflict-copy"), "click", function () {
    const can = ports.capability.saveDestinations();
    if (!can.allowed) { ports.notices.show(can.reason, "warn"); return; }
    const ctx = ports.conflict();
    keys.choose();
    ports.closeFileConflict();
    if (ctx && ctx.kind !== "import") { ports.saveDoc({ saveAs: true }); return; }
    const imported = ports.importHome();
    if (!imported) return;
    const base = imported.name.replace(/\.[^.]+$/, "");
    const ext = (/\.([^.]+)$/.exec(imported.name) || ["", "md"])[1];
    const owns = ports.capture();
    void ports.buildFileData(imported.format, base + " (copy)").then(async function (built) {
      if (!life.active() || !owns()) return;
      const saved = await ports.deliverFile(base + " (copy)." + ext, built.data, { savedMsg: "Saved a separate copy" });
      if (saved) built.warnings.forEach(function (warning) { ports.notices.show(warning, "warn"); });
    });
  });
  return { dispose: life.dispose };
}

export interface SavePorts {
  readonly saveFromButton: () => void;
  readonly updateSaveStatus: () => void;
}

export function mountSave(mount: { window: Window; ports: SavePorts }): { dispose: () => void } {
  const { window, ports } = mount;
  const document = window.document;
  const life = createViewLifetime(window);
  const element = (id: string): HTMLInputElement => document.getElementById(id) as HTMLInputElement;
  life.listen(element("btn-save"), "click", ports.saveFromButton);
  life.listen(element("btn-save"), "mouseenter", ports.updateSaveStatus);
  life.listen(element("btn-save"), "focus", ports.updateSaveStatus);
  return { dispose: life.dispose };
}

export interface FileMenuPorts {
  readonly toggleFileMenu: (open?: boolean, options?: { focusFirst?: boolean; returnFocus?: boolean }) => void;
  readonly toggleSubmenu: (id: string | null, open?: boolean, focusFirst?: boolean) => void;
  readonly handleFileMenuAction: (action: string | null) => void;
  readonly openProjectFile: (file: File, handle: null) => void;
}

export function mountFileMenu(mount: { window: Window; ports: FileMenuPorts }): { dispose: () => void } {
  const { window, ports } = mount;
  const document = window.document;
  const life = createViewLifetime(window);
  const element = (id: string): HTMLInputElement => document.getElementById(id) as HTMLInputElement;
  const menu = document.getElementById("file-menu");
  if (menu) life.release(onFileConflictChoice(menu, () => { if (!menu.hidden) ports.toggleFileMenu(false); }));
  life.listen(element("btn-file"), "click", function (e) {
    e.stopPropagation();
    ports.toggleFileMenu(undefined, { focusFirst: e.detail === 0 });
  });
  life.listen(element("file-menu"), "click", function (e) {
    const parent = e.target.closest(".mi-parent");
    if (parent) { ports.toggleSubmenu(parent.getAttribute("data-submenu"), undefined, e.detail === 0); return; }
    const item = e.target.closest<HTMLButtonElement>("[data-file-action]");
    if (item && !item.disabled) ports.handleFileMenuAction(item.getAttribute("data-file-action"));
  });
  life.listen(element("file-menu-close"), "click", function (e) {
    e.stopPropagation();
    ports.toggleFileMenu(false);
  });
  life.listen(element("file-menu-backdrop"), "click", function () {
    ports.toggleFileMenu(false);
  });
  life.listen(document, "click", function (e) {
    if (!e.target.closest(".menu-wrap") && !fileConflictTarget(e.target)) ports.toggleFileMenu(false);
  });
  life.listen(window, "keydown", function (e) {
    if (e.key === "Escape" && !element("file-menu").hidden && !element("file-conflict-modal").contains(document.activeElement)) {
      ports.toggleFileMenu(false, { returnFocus: true });
    }
  });
  life.listen(element("open-file-input"), "change", function (e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (file) ports.openProjectFile(file, null);
  });
  return { dispose: life.dispose };
}
