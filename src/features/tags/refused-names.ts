import type { PresentedProductionEntry } from "../../core/production/index.ts";
import { sameName, whenStored } from "../common/open-boxes.ts";
import { createTypedDrafts } from "../common/typed-drafts.ts";
import type { TypedDraft } from "../common/typed-drafts.ts";
import type { TagSheetPorts } from "./ports.ts";

type Item = Pick<PresentedProductionEntry, "id" | "key">;

export interface RefusedNames {
  readonly text: (item: Item | null | undefined) => string | null;
  readonly items: (except?: string | null) => readonly PresentedProductionEntry[];
  readonly write: (item: Item, text: string, written: (key: string) => void, typedOver?: string, merge?: boolean) => string;
  readonly from: (item: Item | null | undefined) => string | undefined;
  readonly writeAll: (except: string | null) => void;
  readonly revise: (item: Item | null | undefined, text: string, stored: string) => void;
  readonly drop: (item: Item | null | undefined) => void;
  readonly removed: (record: string) => boolean;
  readonly clear: () => void;
}

const BOX = "item-name", NAME_MAX = 80;

export function createRefusedNames(ports: Pick<TagSheetPorts, "mergedTagId" | "removedInspector" | "mergedName" | "writers">,
  entries: () => readonly PresentedProductionEntry[]): RefusedNames {
  const itemOf = (record: string): PresentedProductionEntry | null => {
    const id = ports.mergedTagId?.(record) ?? record;
    return entries().find(entry => entry.id === id || entry.key === record) ?? null;
  };
  const drafts = createTypedDrafts([BOX], draft => { ports.removedInspector?.(draft.text); }, undefined,
    { box: BOX, max: NAME_MAX, stored: record => itemOf(record)?.name ?? null });

  function heldFor(item: Item | null | undefined): readonly TypedDraft[] {
    return item ? drafts.held().filter(draft => itemOf(draft.record)?.key === item.key) : [];
  }

  function drop(item: Item | null | undefined): void {
    for (const { record } of heldFor(item)) drafts.drop(BOX, record);
  }

  // why: opening another view closes the workspace with refused names still in it, and only X gives one up
  function items(except: string | null = null): readonly PresentedProductionEntry[] {
    const found = drafts.held().flatMap(draft => itemOf(draft.record) ?? []).filter(item => item.key !== except);
    return [...new Map(found.map(item => [item.key, item])).values()];
  }

  function from(item: Item | null | undefined): string | undefined {
    return heldFor(item).map(draft => drafts.from(BOX, draft.record)).find(base => base !== null) ?? undefined;
  }

  function write(item: Item, text: string, written: (key: string) => void, typedOver?: string, merge = false): string {
    const named = (key: string) => entries().find(entry => entry.key === key) ?? null;
    for (const draft of heldFor(item)) if (draft.text !== text) ports.mergedName?.(draft.text);
    const since = typedOver ?? from(item);
    drop(item);
    // why: an earlier deletion that was undone must not keep the next one quiet
    drafts.drop(BOX, item.id || item.key);
    const before = since ?? named(item.key)?.name;
    const next = ports.writers.rename(item.key, text, merge, since) ?? item.key;
    const stored = (): boolean => next === item.key ? sameName(named(item.key)?.name ?? "", text) : !!named(next);
    if (!stored()) drafts.submit(BOX, item.id || item.key, text, () => "kept", false, before);
    whenStored(stored, done => {
      if (!done) return;
      drop(named(next));
      written(next);
    });
    return next;
  }

  return {
    text: item => heldFor(item)[0]?.text ?? null,
    items,
    from,
    write,
    writeAll: except => { for (const item of items(except)) write(item, heldFor(item)[0]?.text ?? "", () => {}); },
    revise: (item, text, stored) => { for (const { record } of heldFor(item)) drafts.revise(BOX, record, text, stored); },
    drop,
    removed: record => {
      const told = drafts.orphans().some(draft => draft.record === record);
      drafts.drop(BOX, record);
      return told;
    },
    clear: () => { drafts.clear(); }
  };
}
