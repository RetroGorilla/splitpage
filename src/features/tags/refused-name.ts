import type { PresentedProductionEntry } from "../../core/production/index.ts";

type Item = Pick<PresentedProductionEntry, "id" | "key">;

export interface RefusedName {
  readonly keep: (item: Item, text: string) => void;
  readonly text: (item: Item | null | undefined) => string | null;
  readonly item: () => PresentedProductionEntry | null;
  readonly revise: (item: Item | null | undefined, text: string, stored: string) => void;
  readonly drop: () => string;
}

export function createRefusedName(entries: () => readonly PresentedProductionEntry[], merged: (id: string) => string): RefusedName {
  let held: { readonly id: string | null; readonly key: string; readonly text: string } | null = null;

  function item(): PresentedProductionEntry | null {
    if (!held) return null;
    const { id, key } = held, now = id && merged(id);
    return entries().find(entry => now ? entry.id === now : entry.key === key) ?? null;
  }

  function textOf(of: Item | null | undefined): string | null {
    return held && of && item()?.key === of.key ? held.text : null;
  }

  return {
    keep: ({ id, key }, text) => { held = { id, key, text }; },
    text: textOf,
    item,
    revise: (of, text, stored) => { if (held && textOf(of) !== null) held = text === stored ? null : { ...held, text }; },
    drop: () => {
      const text = held?.text ?? "";
      held = null;
      return text;
    }
  };
}
