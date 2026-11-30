"use strict";

import type * as NodePath from "node:path";
import type { DESKTOP_HANDOFF_SCHEME, DEV_DESKTOP_HANDOFF_SCHEME } from "../shared/shared-script.ts";

const nativePath: typeof NodePath = require("node:path");
const path = nativePath.posix;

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
  writeFile: (file: string, text: string) => Promise<void>;
  runXdgMime: (args: string[]) => void;
}

interface HandoffEntryFs {
  mkdir: (dir: string, options: { recursive: true }) => Promise<unknown>;
  writeFile: (file: string, text: string, options: { mode: number; flag: "wx" }) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
  rm: (file: string, options: { force: true }) => Promise<void>;
}

function plainText(value: string | undefined): value is string {
  return !!value && [...value].every(c => c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) !== 0x7f);
}

function desktopEntryArgument(value: string): string {
  const quoted = `"${value.replace(/["`$\\]/g, c => `\\${c}`)}"`;
  return quoted.replace(/\\/g, "\\\\").replace(/%/g, "%%");
}

function linuxLaunchCommand({ app, execPath, appDir, env }: HandoffRegistrationOptions): string[] {
  if (!app.isPackaged) return [execPath, appDir];
  return env.APPIMAGE !== undefined ? [env.APPIMAGE] : [execPath];
}

async function writeHandoffEntry(fs: HandoffEntryFs, file: string, text: string, suffix: string): Promise<void> {
  await fs.mkdir(nativePath.dirname(file), { recursive: true });
  const pending = `${file}.${suffix}.new`;
  try {
    await fs.writeFile(pending, text, { mode: 0o644, flag: "wx" });
    await fs.rename(pending, file);
  } finally {
    await fs.rm(pending, { force: true });
  }
}

async function registerLinuxHandoffScheme(options: HandoffRegistrationOptions): Promise<void> {
  const { scheme, productName, env, home, writeFile, runXdgMime } = options;
  const command = linuxLaunchCommand(options);
  const [launcher] = command;
  if (!plainText(productName) || !command.every(plainText) || !launcher || !path.isAbsolute(launcher) || /[%=]/.test(launcher)) return;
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
  try { await writeFile(path.join(dataHome, "applications", fileName), text); }
  catch { return; }
  runXdgMime(["default", fileName, `x-scheme-handler/${scheme}`]);
}

async function registerHandoffScheme(options: HandoffRegistrationOptions): Promise<void> {
  const { platform, app, scheme, execPath, appDir } = options;
  if (platform === "linux") await registerLinuxHandoffScheme(options);
  else if (platform === "win32" || platform === "darwin") {
    if (app.isPackaged) app.setAsDefaultProtocolClient(scheme);
    else app.setAsDefaultProtocolClient(scheme, execPath, [appDir]);
  }
}

export type { registerHandoffScheme, writeHandoffEntry, HandoffRegistrationOptions };

module.exports = { registerHandoffScheme, writeHandoffEntry };
