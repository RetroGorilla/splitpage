"use strict";

import type { App } from "electron";
import type { DesktopNativePath } from "./native-inputs.d.ts";

const path: DesktopNativePath = require("node:path");

const FILE_LANDING_BUDGET_MS = 5000;

type SecondInstance = (event: unknown, argv: string[], cwd: string) => void;

function createQuitFiles(app: Pick<App, "on" | "quit" | "relaunch" | "isPackaged">, filesLanding: () => Promise<unknown> | null) {
  let wait: "none" | "waiting" | "over" = "none";
  let handed: string[] | null = null;
  let checking: { mayStop: () => boolean } | null = null;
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
      if (wait === "none" && !secondStart) { open(event, argv, cwd); return; }
      // why: the windows are gone, so what a second start hands over is opened by the app started after this one
      const asked = argv.slice(app.isPackaged ? 1 : 2).filter((arg) => !arg.startsWith("-"));
      handed = (handed ?? []).concat(asked.map((arg) => /^[a-z][a-z0-9+.-]+:/i.test(arg) ? arg : path.resolve(cwd, arg)));
      secondStart?.();
    });
  }

  function takeSecondStart(then: () => void): void {
    secondStart = then;
  }

  function relaunch(updating: boolean): void {
    if (handed && !updating) {
      // why: the program an AppImage runs is inside a mount that goes away with this process
      const image = app.isPackaged ? process.env.APPIMAGE : undefined;
      app.relaunch({ args: process.argv.slice(1, app.isPackaged ? 1 : 2).concat(handed), ...(image ? { execPath: image } : {}) });
    }
    handed = null;
  }

  return { hold, onSecondInstance, takeSecondStart, relaunch, startCheck, callOffCheck, checking: () => !!checking, waiting: () => wait === "waiting" };
}

export type { createQuitFiles };

module.exports = { createQuitFiles };
