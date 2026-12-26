"use strict";

import type { App } from "electron";
import type { DesktopNativePath } from "./native-inputs.d.ts";

const path: DesktopNativePath = require("node:path");

const FILE_LANDING_BUDGET_MS = 5000;

type SecondInstance = (event: unknown, argv: string[], cwd: string) => void;

type StartDetached = (file: string, args: readonly string[], options: { detached: boolean; stdio: "ignore" }) => {
  on: (event: "error", listener: () => void) => unknown;
  unref: () => void;
};

const WHEN_GONE = 'while kill -0 "$0" 2>/dev/null; do /bin/sleep 0.1; done; exec "$@"';

const isUri = (arg: string) => /^\s*[a-z][a-z0-9+.-]+:/i.test(arg);
const isLink = (arg: string) => isUri(arg) && !/^file:/i.test(arg);

function createQuitFiles(app: Pick<App, "on" | "quit" | "relaunch" | "isPackaged">, filesLanding: () => Promise<unknown> | null, spawn: StartDetached) {
  let wait: "none" | "waiting" | "over" = "none";
  const launches: string[][] = [];
  let checking: { mayStop: () => boolean } | null = null;
  let installing = false;
  let secondStart: (() => void) | null = null;

  // why: a check that was called off may still wait for a drive when the next quit starts one of its own
  function startCheck(mayStop: () => boolean) {
    const check = checking = { mayStop };
    const wanted = () => checking === check;
    const end = () => {
      if (!wanted()) return false;
      checking = null;
      return true;
    };
    return { wanted, end };
  }

  function callOffCheck(): void {
    if (checking?.mayStop()) checking = null;
  }

  function hold(event: { preventDefault: () => void }): boolean {
    const landing = wait === "none" ? filesLanding() : null;
    if (wait !== "waiting" && !landing) return false;
    event.preventDefault();
    if (!landing) return true;
    wait = "waiting";
    let timer: ReturnType<typeof setTimeout> | undefined;
    // why: a write to a drive that went away may never settle, and it must not keep the app from closing
    const outOfTime = new Promise<void>((resolve) => { timer = setTimeout(resolve, FILE_LANDING_BUDGET_MS); });
    void Promise.race([landing, outOfTime]).then(() => {
      clearTimeout(timer);
      wait = "over";
      app.quit();
    });
    return true;
  }

  function onSecondInstance(open: SecondInstance): void {
    app.on("second-instance", (event, argv, cwd) => {
      if (wait === "none" && !installing) { open(event, argv, cwd); return; }
      // why: the windows are gone, so what a second start hands over is opened by the app started after this one
      const asked = argv.slice(app.isPackaged ? 1 : 2).filter((arg) => !arg.startsWith("-"));
      const args = asked.map(arg => isUri(arg) ? arg : path.resolve(cwd, arg));
      const last = launches.at(-1);
      // why: the receiver rejects multiple links in one launch, but separate launches can each carry a link
      if (!last || (args.some(isLink) && last.some(isLink))) launches.push(args);
      else last.push(...args);
      secondStart?.();
    });
  }

  const handover = {
    onSecondStart(then: () => void): void { secondStart = then; },
    files: (): string[] => [...(launches[0] ?? [])],
    // why: with no installer this quit is the last one, so the files have to be passed on now
    noInstaller(): void { relaunch(false); },
    // why: what arrived after the new copy was given its files is still owed to one
    started(passed?: number): void {
      if (passed === undefined) { launches.length = 0; return; }
      const first = launches[0];
      if (first && first.length > passed) first.splice(0, passed);
      else launches.shift();
    }
  };

  function relaunch(updating: boolean): void {
    // why: the files stay until the installer has started, and nothing more may be opened in this process
    if (updating) { installing = true; return; }
    for (const args of launches.splice(0)) startAgain(process.argv.slice(1, app.isPackaged ? 1 : 2).concat(args));
  }

  function startAgain(args: string[]): void {
    const image = app.isPackaged ? process.env.APPIMAGE : undefined;
    if (!image) { app.relaunch({ args }); return; }
    // why: app.relaunch starts from the program inside an AppImage's mount, which is gone before it can start anything
    const waiter = spawn("/bin/sh", ["-c", WHEN_GONE, String(process.pid), image, ...args], { detached: true, stdio: "ignore" });
    waiter.on("error", () => {});
    waiter.unref();
  }

  return { hold, onSecondInstance, handover, relaunch, startCheck, callOffCheck, checking: () => !!checking, waiting: () => wait === "waiting" };
}

export type { createQuitFiles };

module.exports = { createQuitFiles };
