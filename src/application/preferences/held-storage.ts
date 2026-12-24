import type { KeyValueStorage } from "../recovery/conflict-stash.ts";

export interface HeldStorage {
  readonly read: (key: string) => string | null;
  readonly put: (key: string, value: string | null) => boolean;
  readonly choose: (key: string, value: string | null) => void;
}

export function createHeldStorage(storage: () => KeyValueStorage | null | undefined): HeldStorage {
  // why: a choice the browser cannot store still holds in this tab, until the stored value changes under it
  const unstored = new Map<string, { readonly value: string | null; readonly over: string | null }>();

  function stored(key: string): string | null {
    try {
      const found = storage();
      if (!found) return null;
      const value = found.getItem(key);
      return typeof value === "string" ? value : null;
    } catch (e) { return null; }
  }

  function read(key: string): string | null {
    const found = stored(key), held = unstored.get(key);
    if (!held) return found;
    if (held.over === found) return held.value;
    unstored.delete(key);
    return found;
  }

  function put(key: string, value: string | null): boolean {
    try {
      const found = storage();
      if (!found) return false;
      if (value === null) found.removeItem(key);
      else found.setItem(key, value);
      unstored.delete(key);
      return true;
    } catch (e) { return false; }
  }

  function choose(key: string, value: string | null): void {
    if (!put(key, value)) unstored.set(key, { value, over: stored(key) });
  }

  return Object.freeze({ read, put, choose });
}
