import type { BrollEntry } from "../../core/production/broll.ts";

export interface ShotLineWords {
  readonly id: string;
  readonly source: string | undefined;
  readonly name: string;
}

interface ShotLine extends ShotLineWords {
  readonly rowId: string | null;
}

export interface WaitingShotLine extends ShotLine {
  readonly rowId: string;
  readonly ordinal: number;
}

interface ShotLinesPorts {
  readonly newId: () => string;
  readonly linesIn: (rowId: string) => readonly ShotLineWords[];
  readonly storedSource: (id: string) => string | undefined;
}

export interface ShotLines {
  readonly begin: () => void;
  readonly waitingId: (rowId: string, ordinal: number, name: string) => string;
  readonly finish: (entries: readonly BrollEntry[]) => void;
  readonly waiting: (id: string) => WaitingShotLine | undefined;
  readonly settledId: (id: string) => string;
  readonly clear: () => void;
}

export function createShotLines(ports: ShotLinesPorts): ShotLines {
  let shown: readonly ShotLine[] = [];
  let waiting = new Map<string, WaitingShotLine>(), next = new Map<string, WaitingShotLine>();
  let rows = new Map<string, readonly ShotLineWords[]>();
  const settled = new Map<string, string>();

  function linesIn(rowId: string): readonly ShotLineWords[] {
    const lines = rows.get(rowId) ?? ports.linesIn(rowId);
    rows.set(rowId, lines);
    return lines;
  }

  // why: when a name went to or came from another line, the label alone cannot say which shot was meant
  function sameShot(was: ShotLine, name: string, lines: readonly ShotLineWords[]): boolean {
    if (was.name === name) return true;
    const left = lines.some(line => line.source && line.source !== was.source && line.name === was.name
      && shown.find(shot => shot.source === line.source)?.name !== line.name);
    const came = shown.some(shot => shot !== was && shot.rowId === was.rowId && shot.name === name
      && lines.find(line => shot.source ? line.source === shot.source : line.id === shot.id)?.name !== name);
    return !left && !came;
  }

  function keptShot(rowId: string, ordinal: number, name: string, lines: readonly ShotLineWords[]): WaitingShotLine | undefined {
    const source = lines[ordinal]?.source, shots = [...waiting.values()];
    const followed = source && shots.find(shot => shot.source === source);
    if (followed) return sameShot(followed, name, lines) ? followed : undefined;
    const here = shots.find(shot => shot.rowId === rowId && shot.ordinal === ordinal);
    if (here?.name !== name) return undefined;
    if (!source || !here.source) return here;
    const twin = shots.some(shot => shot !== here && shot.rowId === rowId && shot.name === name);
    return twin || lines.some(line => line.source === here.source) ? undefined : here;
  }

  function settle(now: readonly ShotLine[]): void {
    const live = new Set(now.map(shot => shot.id)), bySource = new Map<string, ShotLine | null>();
    for (const shot of now) if (shot.source) bySource.set(shot.source, bySource.has(shot.source) ? null : shot);
    for (const was of shown) {
      const line = was.source && !live.has(was.id) ? bySource.get(was.source) : null;
      if (!line || !sameShot(was, line.name, line.rowId === null ? [] : linesIn(line.rowId))) continue;
      settled.delete(line.id);
      settled.set(was.id, line.id);
    }
    shown = now;
  }

  return {
    begin: () => { next = new Map(); rows = new Map(); },
    waitingId(rowId, ordinal, name) {
      const lines = linesIn(rowId), have = keptShot(rowId, ordinal, name, lines);
      const id = have && !next.has(have.id) ? have.id : ports.newId();
      next.set(id, { id, rowId, ordinal, name, source: lines[ordinal]?.source ?? have?.source });
      return id;
    },
    finish(entries) {
      settle(entries.map(({ id, rowId, name = "" }) => next.get(id) ?? { id, rowId, name, source: ports.storedSource(id) }));
      waiting = next;
    },
    waiting: id => waiting.get(id),
    settledId(id) {
      let now = id;
      for (let to = settled.get(now); to !== undefined; to = settled.get(now)) now = to;
      return now;
    },
    clear() { shown = []; waiting = new Map(); settled.clear(); }
  };
}
