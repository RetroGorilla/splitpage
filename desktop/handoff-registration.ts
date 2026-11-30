"use strict";

import type * as NodePath from "node:path";
import type { DESKTOP_HANDOFF_SCHEME, DEV_DESKTOP_HANDOFF_SCHEME } from "../shared/shared-script.ts";

const path: typeof NodePath.posix = require("node:path").posix;

interface HandoffRegistrationOptions {
  platform: string;
  app: {
    isPackaged: boolean;
    setAsDefaultProtocolClient: (protocol: string, path?: string, args?: string[]) => boolean;
  };
  scheme: typeof DESKTOP_HANDOFF_SCHEME | typeof DEV_DESKTOP_HANDOFF_SCHEME;
  productName: string;
  execPath: string;
  appDir: string;
  env: Readonly<Record<string, string | undefined>>;
  home: string;
  writeFile: (file: string, text: string) => void;
  runXdgMime: (args: string[]) => void;
}

function plainText(value: string | undefined): value is string {
  return !!value && [...value].every(c => c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) !== 0x7f);
}

function desktopEntryArgument(value: string): string {
  const quoted = `"${value.replace(/["`$\\]/g, c => `\\${c}`)}"`;
  return quoted.replace(/\\/g, "\\\\").replace(/%/g, "%%");
}

function linuxLaunchCommand({ app, execPath, appDir, env }: HandoffRegistrationOptions): string[] {
  if (env.APPIMAGE !== undefined) return [env.APPIMAGE];
  return app.isPackaged ? [execPath] : [execPath, appDir];
}

function registerLinuxHandoffScheme(options: HandoffRegistrationOptions): void {
  const { scheme, productName, env, home, writeFile, runXdgMime } = options;
  const command = linuxLaunchCommand(options);
  const [launcher] = command;
  if (!plainText(productName) || !command.every(plainText) || !launcher || !path.isAbsolute(launcher)) return;
  const dataHome = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(home, ".local", "share");
  const fileName = `${scheme}-handoff.desktop`;
  const text = [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${productName}`,
    `Exec=${command.map(desktopEntryArgument).join(" ")} %u`,
    "Terminal=false",
    "NoDisplay=true",
    `MimeType=x-scheme-handler/${scheme};`,
    ""
  ].join("\n");
  try { writeFile(path.join(dataHome, "applications", fileName), text); }
  catch { return; }
  runXdgMime(["default", fileName, `x-scheme-handler/${scheme}`]);
}

function registerHandoffScheme(options: HandoffRegistrationOptions): void {
  const { platform, app, scheme, execPath, appDir } = options;
  if (platform === "linux") registerLinuxHandoffScheme(options);
  else if (platform === "win32" || platform === "darwin") {
    if (app.isPackaged) app.setAsDefaultProtocolClient(scheme);
    else app.setAsDefaultProtocolClient(scheme, execPath, [appDir]);
  }
}

export type { registerHandoffScheme, HandoffRegistrationOptions };

module.exports = { registerHandoffScheme };
