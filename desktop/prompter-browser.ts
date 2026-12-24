"use strict";

import type { DesktopNativePath, DesktopNativeFsPromises } from "./native-inputs.d.ts";
import type { Shell } from "electron";
import type { DesktopIpcResult } from "../shared/desktop-contract.d.ts";
import type { DesktopMainTab } from "./main-types.d.ts";
import type * as ChromiumBrowsers from "./chromium-browsers.ts";
import type * as PrompterShare from "./prompter-share.ts";
import type * as VoiceComposition from "./voice-composition.ts";

const path: DesktopNativePath = require("node:path");
const fsp: DesktopNativeFsPromises = require("node:fs/promises");
const { findChromiumBrowsers, launchChromiumBrowser, chromiumBrowserName }: { findChromiumBrowsers: typeof ChromiumBrowsers.findChromiumBrowsers; launchChromiumBrowser: typeof ChromiumBrowsers.launchChromiumBrowser; chromiumBrowserName: typeof ChromiumBrowsers.chromiumBrowserName } = require("./chromium-browsers.ts");
const { isShareableName, MAX_SCRIPT_BYTES }: { isShareableName: typeof PrompterShare.isShareableName; MAX_SCRIPT_BYTES: typeof PrompterShare.MAX_SCRIPT_BYTES } = require("./prompter-share.ts");

function createPrompterBrowser({ tabs, voice, shell, testMode, testChromiumLaunches }: {
  tabs: { has: (tabId: string) => boolean };
  voice: Pick<ReturnType<typeof VoiceComposition.createVoiceComposition>, "prompterRelaysVoice" | "prompterShareInstance">;
  shell: Pick<Shell, "openExternal">;
  testMode: boolean;
  testChromiumLaunches: { browser: string; url: string }[];
}) {
  async function pickChromiumBrowser() {
    if (testMode && process.env.SPLITPAGE_TEST_CHROMIUM) {
      const id = process.env.SPLITPAGE_TEST_CHROMIUM;
      const name = chromiumBrowserName(id);
      return name ? { id, name, path: "(test)" } : null;
    }
    try {
      const found = await findChromiumBrowsers();
      return found[0] || null;
    } catch {
      return null;
    }
  }

  return async function openPrompterInBrowser(tab: DesktopMainTab | null, opts?: { chromium: boolean }): Promise<DesktopIpcResult<"splitpage:prompter-open-in-browser">> {
    if (!tab) return { ok: false, code: "NO_TAB" };
    if (tab.dirty) return { ok: false, code: "UNSAVED_CHANGES" };
    const chromium = !!(opts && opts.chromium);
    let browser = null;
    if (chromium) {
      browser = await pickChromiumBrowser();
      if (!browser) return { ok: false, code: "NO_CHROMIUM" };
      if (!tabs.has(tab.id)) return { ok: false, code: "NO_TAB" };
      if (tab.dirty) return { ok: false, code: "UNSAVED_CHANGES" };
    }
    const source = tab.source || { kind: "blank" };
    let url;
    const relay = !chromium && voice.prompterRelaysVoice();
    if (source.kind === "file") {
      const absPath = source.absPath;
      if (!isShareableName(absPath)) return { ok: false, code: "NOT_A_PROJECT" };
      let text;
      try {
        const st = await fsp.stat(absPath);
        if (!st.isFile()) return { ok: false, code: "READ_FAILED" };
        if (st.size > MAX_SCRIPT_BYTES) return { ok: false, code: "TOO_LARGE" };
        text = await fsp.readFile(absPath, "utf8");
      } catch {
        return { ok: false, code: "READ_FAILED" };
      }
      if (!tabs.has(tab.id)) return { ok: false, code: "NO_TAB" };
      if (tab.dirty) return { ok: false, code: "UNSAVED_CHANGES" };
      try {
        url = await voice.prompterShareInstance().publish(tab.id, path.basename(absPath), text, { voice: relay });
      } catch (err) {
        if (testMode) process.stderr.write(`[splitpage] prompter share failed: ${err && (err as Error).stack || err}\n`);
        return { ok: false, code: "SERVE_FAILED" };
      }
    } else {
      return { ok: false, code: source.kind === "shared" ? "SHARED_SCRIPT" : "NOT_SAVED" };
    }
    if (browser) {
      try {
        if (testMode) testChromiumLaunches.push({ browser: browser.id, url });
        else await launchChromiumBrowser(browser, url);
      } catch {
        return { ok: false, code: "OPEN_FAILED" };
      }
      return { ok: true, kind: source.kind, voice: "browser", browser: browser.name };
    }
    try {
      await shell.openExternal(url);
    } catch {
      return { ok: false, code: "OPEN_FAILED" };
    }
    return { ok: true, kind: source.kind, voice: relay ? "relay" : "browser" };
  };
}

export type { createPrompterBrowser };

module.exports = { createPrompterBrowser };
