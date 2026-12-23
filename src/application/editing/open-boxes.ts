import type { AutoSaveTiming } from "../save/autosave.ts";
import type { TimerPort } from "../session/ports.ts";

export type WriteOpenBoxes = () => boolean;

export const WORDS_LEFT_IN_BOX = "Some words you typed are still in a box and could not be written into the script. Finish or clear that box, then try again.";

export interface OpenBoxGroup {
  readonly open: () => boolean;
  readonly commit: () => void;
  readonly pause?: () => void;
}

export interface OpenBoxesPorts {
  readonly timers: Pick<TimerPort, "start" | "stop">;
  readonly timing: () => Readonly<AutoSaveTiming>;
  readonly changed: () => void;
  readonly paused: () => void;
  readonly report: (error: unknown) => void;
}

export interface OpenBoxes {
  readonly add: (group: OpenBoxGroup) => () => void;
  readonly open: () => boolean;
  readonly shown: () => boolean;
  readonly typed: () => void;
  readonly check: () => void;
  readonly commit: () => void;
  readonly rest: () => void;
}

export function createOpenBoxes(ports: OpenBoxesPorts): OpenBoxes {
  const groups = new Set<OpenBoxGroup>();
  let told = false;
  let writing = false;
  let idle: unknown = null;
  let max: unknown = null;

  function rest(): void {
    if (idle !== null) ports.timers.stop(idle);
    if (max !== null) ports.timers.stop(max);
    idle = max = null;
  }

  function open(): boolean {
    for (const group of groups) if (group.open()) return true;
    return false;
  }

  function check(): void {
    const now = open();
    if (!now) rest();
    if (now === told) return;
    told = now;
    ports.changed();
  }

  function each(run: (group: OpenBoxGroup) => void): void {
    if (writing) return;
    writing = true;
    rest();
    for (const group of [...groups]) {
      // why: one box that cannot be written must not stop the save of all the others
      try { run(group); } catch (error) { ports.report(error); }
    }
    writing = false;
    check();
  }

  function pause(): void {
    each(group => { if (group.open()) group.pause?.(); });
    ports.paused();
  }

  return Object.freeze({
    add: (group: OpenBoxGroup) => {
      groups.add(group);
      return () => { groups.delete(group); };
    },
    open,
    shown: () => told,
    typed: () => {
      check();
      if (!told) return;
      if (idle !== null) ports.timers.stop(idle);
      idle = ports.timers.start(pause, ports.timing().idle);
      if (max === null) max = ports.timers.start(pause, ports.timing().max);
    },
    check,
    commit: () => { each(group => { if (group.open()) group.commit(); }); },
    rest
  });
}
