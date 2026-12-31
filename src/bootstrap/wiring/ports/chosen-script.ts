const CHOSEN = "splitpage-tab-chosen-script";

let chosen: string | null | undefined;

export function chooseForReload(key: string): boolean {
  try { sessionStorage.setItem(CHOSEN, key); return true; } catch { return false; }
}

// why: one load opens the choice; a later refresh goes back to whatever script the tab holds by then
export function chosenScript(): string | null {
  if (chosen === undefined) {
    try {
      chosen = sessionStorage.getItem(CHOSEN);
      sessionStorage.removeItem(CHOSEN);
    } catch { chosen = null; }
  }
  return chosen;
}
