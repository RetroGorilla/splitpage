const ROWS = "tr.srow, .sheet-quiet-row, .prep-beat, .shoot-loc, .ov-row, .ov-att > li";
const ROW_KEYS = ["data-key", "data-id", "data-shoot-key", "data-ov-row", "data-ov-attention"] as const;
const PRESSABLE = "button:not([disabled])";
const TYPED_IN = "textarea, input:not([type=checkbox])";
const PASSING = new Set(["data-unsaved", "data-group"]);

function rowKey(row: Element | null): string | null {
  if (!row) return null;
  for (const name of ROW_KEYS) {
    const value = row.getAttribute(name);
    if (value !== null) return value;
  }
  return row.querySelector("[data-beat-toggle]")?.getAttribute("data-beat-toggle") ?? null;
}

function identity(el: Element): string {
  const data = Array.from(el.attributes).filter((at) => at.name.startsWith("data-") && !PASSING.has(at.name));
  return JSON.stringify([el.tagName, el.classList[0] ?? "", el.getAttribute("name"), data.map((at) => [at.name, at.value])]);
}

function trail(el: Element, root: Element): string[] {
  const found: string[] = [];
  for (let at = el.parentElement; at && at !== root; at = at.parentElement) {
    const group = at.getAttribute("data-group");
    found.push(group === null ? identity(at) : identity(at) + group);
  }
  return found;
}

function matches(root: Element, name: string, row: string | null): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>("*"))
    .filter((el) => identity(el) === name && rowKey(el.closest(ROWS)) === row);
}

function take(el: HTMLElement | null | undefined): boolean {
  if (!el) return false;
  el.focus({ preventScroll: true });
  return el.ownerDocument.activeElement === el;
}

function holdCaret(held: HTMLElement): (el: HTMLElement) => void {
  const { selectionStart, selectionEnd, selectionDirection } = held as HTMLTextAreaElement;
  return (el) => {
    if (el === held || typeof selectionStart !== "number") return;
    (el as HTMLTextAreaElement).setSelectionRange(selectionStart, selectionEnd, selectionDirection);
  };
}

export function holdListFocus(roots: readonly HTMLElement[], fallback: HTMLElement, sameView = true): (() => void) | null {
  const document = fallback.ownerDocument;
  const held = document.activeElement as HTMLElement | null;
  const root = roots.find((each) => each.contains(held));
  if (!held || !root) return null;
  if (!sameView) return () => { if (document.activeElement === document.body) take(fallback); };
  const name = identity(held);
  const path = trail(held, root);
  const inRow = held.closest(ROWS);
  const rows = Array.from(root.querySelectorAll(ROWS));
  const keys = rows.map(rowKey);
  const at = inRow ? rows.indexOf(inRow) : -1;
  const key = rowKey(inRow);
  const twin = matches(root, name, key).indexOf(held);
  const typing = held.matches(TYPED_IN);
  const returnCaret = holdCaret(held);
  const shared = (el: Element): number => trail(el, root).filter((step) => path.includes(step)).length;

  const neighbour = (): boolean => {
    const now = Array.from(root.querySelectorAll<HTMLElement>(ROWS));
    for (let step = 0; at >= 0 && step < keys.length; step++) {
      for (const near of [keys[at + step], keys[at - step]]) {
        const row = near === undefined ? undefined : now.find((el) => rowKey(el) === near);
        if (row && (row.hasAttribute("tabindex") ? take(row) : take(row.querySelector<HTMLElement>(PRESSABLE)))) return true;
      }
    }
    return false;
  };

  return () => {
    if (document.activeElement !== document.body) return;
    if (root.contains(held) && take(held)) return;
    const found = matches(root, name, key);
    const best = found.map((el, i) => ({ el, score: shared(el), far: Math.abs(i - twin) }))
      .sort((a, b) => b.score - a.score || a.far - b.far)[0];
    if (best && take(best.el)) returnCaret(best.el);
    else if (typing || !neighbour()) take(fallback);
  };
}
