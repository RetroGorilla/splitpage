import { makeDesktopHandle } from "../desktop/desktop-handle.ts";
import { desktopPort, runningOnDesktop } from "../desktop/desktop-port.ts";
import type { DesktopPort } from "../desktop/desktop-port.ts";
import type { FileHandle, SaveDialogs } from "./file-target.ts";

interface SavePickerOptions {
  readonly suggestedName: string;
  readonly startIn?: object;
  readonly types: readonly { readonly description: string; readonly accept: Readonly<Record<string, readonly string[]>> }[];
}

interface SavePickerWindow {
  readonly showSaveFilePicker: (options: SavePickerOptions) => Promise<FileHandle>;
}

const SCRIPT_TYPES = [
  { description: "Markdown script", extension: "md", mime: "text/markdown" },
  { description: "Splitpage script", extension: "splitpage", mime: "application/json" }
] as const;

export function saveDialogs(suggestedName: string, beside?: object | null): SaveDialogs<FileHandle> {
  const types = suggestedName.endsWith(".splitpage") ? [SCRIPT_TYPES[1], SCRIPT_TYPES[0]] : SCRIPT_TYPES;
  return {
    desktop: runningOnDesktop() ? function () {
      const besideId = (beside as { readonly _desktopId?: string } | null | undefined)?._desktopId;
      return (desktopPort() as DesktopPort).saveFileDialog({
        suggestedName,
        ...(besideId && { besideId }),
        filters: types.map(function (type) { return { name: type.description, extensions: [type.extension] }; }),
        script: true
      }).then(function (picked) { return picked ? makeDesktopHandle(picked) : null; });
    } : null,
    browser: (window as unknown as Partial<SavePickerWindow>).showSaveFilePicker ? function () {
      return (window as unknown as SavePickerWindow).showSaveFilePicker({
        suggestedName,
        ...(beside && { startIn: beside }),
        types: types.map(function (type) { return { description: type.description, accept: { [type.mime]: ["." + type.extension] } }; })
      });
    } : null
  };
}
