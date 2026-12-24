import type { PresentedProductionEntry } from "../../core/production/index.ts";
import { typedFrom } from "../common/open-boxes.ts";
import type { TextBox } from "../common/open-boxes.ts";

type Item = Pick<PresentedProductionEntry, "id" | "key" | "name">;

interface UnsentName {
  readonly over: string;
  readonly from: string;
  readonly text: string;
}

export interface UnsentNames {
  readonly revise: (item: Item | null | undefined, box: TextBox) => void;
  readonly waiting: (item: Item | null | undefined) => UnsentName | undefined;
  readonly drop: (item: Item | null | undefined) => void;
  readonly clear: () => void;
}

export function createUnsentNames(): UnsentNames {
  const held = new Map<string, UnsentName>();
  const drop = (item: Item | null | undefined): void => { if (item) held.delete(item.id || item.key); };
  return {
    revise: (item, box) => {
      if (!item) return;
      if (box.value === box.defaultValue) drop(item);
      else held.set(item.id || item.key, { over: box.defaultValue, from: typedFrom(box), text: box.value });
    },
    // why: words typed over a name the item no longer has would undo that change if saved
    waiting: item => {
      const found = item ? held.get(item.id || item.key) : undefined;
      return found && found.over === item?.name ? found : undefined;
    },
    drop,
    clear: () => { held.clear(); }
  };
}
