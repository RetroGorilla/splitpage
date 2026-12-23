import { desktopPort } from "../../../adapters/desktop/desktop-port.ts";
import type { DesktopPort } from "../../../adapters/desktop/desktop-port.ts";
import type { NoticeKind } from "../../../application/effects/ports.ts";
import { notices } from "./effects.ts";

interface AssetFilesDependencies {
  readonly desktop: () => Partial<Pick<DesktopPort, "pickAssetPath" | "revealPath" | "openExternal">> | null;
  readonly writeClipboard: (text: string) => Promise<void>;
  readonly openWindow: (url: string, target: string, features: string) => void;
  readonly showNotice: (message: string, kind: NoticeKind) => void;
}

export function createAssetFilesPort(deps: AssetFilesDependencies) {
  async function copyPath(path: string): Promise<void> {
    try {
      await deps.writeClipboard(path);
    } catch {
      deps.showNotice("Copy the path to open it from your file manager", "warn");
      return;
    }
    deps.showNotice("Path copied — open it from your file manager", "ok");
  }

  return {
    files: {
      canPick: (): boolean => typeof deps.desktop()?.pickAssetPath === "function",
      pick(): Promise<string | null> {
        const desktop = deps.desktop();
        return typeof desktop?.pickAssetPath === "function" ? desktop.pickAssetPath() : Promise.resolve(null);
      },
      async reveal(path: string): Promise<void> {
        const raw = path.trim();
        const trimmed = raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
        if (!trimmed) return;
        const desktop = deps.desktop();
        if (typeof desktop?.revealPath !== "function") return copyPath(trimmed);

        let result: Awaited<ReturnType<DesktopPort["revealPath"]>>;
        try {
          result = await desktop.revealPath(trimmed);
        } catch {
          result = { ok: false, code: "OPEN_FAILED" };
        }
        if (result.ok) return;
        switch (result.code) {
          case "UNAVAILABLE": return copyPath(trimmed);
          case "GONE": deps.showNotice("File not found", "warn"); break;
          case "REFUSED": deps.showNotice("Cannot open that path", "warn"); break;
          default: deps.showNotice("Could not open in file manager", "warn"); break;
        }
      }
    },
    links: {
      open(url: string): void {
        const trimmed = url.trim();
        if (!/^https?:\/\//i.test(trimmed)) return;
        const desktop = deps.desktop();
        if (typeof desktop?.openExternal === "function") desktop.openExternal(trimmed);
        else deps.openWindow(trimmed, "_blank", "noopener,noreferrer");
      }
    }
  };
}

export function assetFilesPort(): ReturnType<typeof createAssetFilesPort> {
  return createAssetFilesPort({
    desktop: desktopPort,
    writeClipboard: (text) => navigator.clipboard.writeText(text),
    openWindow: (url, target, features) => window.open(url, target, features),
    showNotice: notices.show
  });
}
