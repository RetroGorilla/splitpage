import { escapeHtml } from "../../core/document/text-policy.ts";
import type { BrollEntry } from "../../core/production/broll.ts";

export interface CutsClamp {
  readonly html: (entry: BrollEntry, group: string) => string;
  readonly toggle: (button: Element) => void;
  readonly watch: (table: Element) => void;
  readonly unwatch: () => void;
  readonly rename: (settle: (id: string) => string) => void;
  readonly reset: () => void;
}

const MORE = "Show all";
const LESS = "Show less";

function button(open: boolean): string {
  return '<button type="button" class="broll-cuts-more" aria-expanded="' + open + '">' + (open ? LESS : MORE) + '</button>';
}

export function createCutsClamp(): CutsClamp {
  const open = new Set<string>();
  const clipped = new Map<string, { readonly text: string; readonly clipped: boolean }>();
  let widths = "";
  let root: Element | null = null;
  let frame = 0;
  let resize: ResizeObserver | null = null;

  const keyOf = (group: string, id: string): string => group + "\n" + id;

  function cellKey(el: Element): { readonly id: string; readonly key: string } {
    const row = el.closest("tr.srow");
    const id = row?.getAttribute("data-id") ?? "";
    return { id, key: keyOf(row?.getAttribute("data-group") ?? "", id) };
  }

  function measure(): void {
    frame = 0;
    if (!root?.isConnected) return;
    const texts = Array.from(root.querySelectorAll<HTMLElement>(".broll-cuts-text"))
      .filter(el => clipped.get(cellKey(el).id)?.text !== el.textContent);
    const opened = texts.filter(el => el.classList.contains("is-open"));
    for (const el of opened) el.classList.remove("is-open");
    const sizes = texts.map(el => ({ el, shown: el.clientHeight, full: el.scrollHeight }));
    for (const el of opened) el.classList.add("is-open");
    for (const { el, shown, full } of sizes) {
      // why: a sheet that is not on screen measures nothing, which would be remembered as a text that fits
      if (!shown) continue;
      const hides = full > shown + 1, { id, key } = cellKey(el);
      clipped.set(id, { text: el.textContent ?? "", clipped: hides });
      const more = el.parentElement?.querySelector(".broll-cuts-more");
      if (hides && !more) el.insertAdjacentHTML("afterend", button(open.has(key)));
      else if (!hides && more) { more.remove(); el.classList.remove("is-open"); open.delete(key); }
    }
  }

  function schedule(): void {
    const view = root?.ownerDocument.defaultView;
    if (frame || typeof view?.requestAnimationFrame !== "function") return;
    // why: a second frame comes after the first paint, so the measuring never forces a layout of its own
    frame = view.requestAnimationFrame(() => { frame = view.requestAnimationFrame(measure); });
  }

  function remeasure(): void {
    clipped.clear();
    schedule();
  }

  function unwatch(): void {
    resize?.disconnect();
    resize = null;
    root?.ownerDocument.fonts?.removeEventListener("loadingdone", remeasure);
    root?.ownerDocument.defaultView?.cancelAnimationFrame?.(frame);
    frame = 0;
    root = null;
  }

  return {
    html(entry, group) {
      if (!entry.audioRef) return "";
      const known = clipped.get(entry.id);
      const hides = known?.text === entry.audioRef && known.clipped;
      const shown = open.has(keyOf(group, entry.id));
      return '<div class="broll-cuts-text' + (shown ? ' is-open' : '') + '">' + escapeHtml(entry.audioRef) + '</div>' +
        (hides ? button(shown) : "");
    },
    toggle(el) {
      const { key } = cellKey(el);
      const show = !open.has(key);
      if (show) open.add(key); else open.delete(key);
      el.parentElement?.querySelector(".broll-cuts-text")?.classList.toggle("is-open", show);
      el.setAttribute("aria-expanded", String(show));
      el.textContent = show ? LESS : MORE;
    },
    watch(table) {
      unwatch();
      root = table;
      const doc = table.ownerDocument, view = doc.defaultView;
      const head = table.querySelector('th[data-col-id="cuts"]');
      if (head && view?.ResizeObserver) {
        const seen = new Map<Element, number>();
        resize = new view.ResizeObserver(entries => {
          for (const { target, contentRect } of entries) seen.set(target, Math.round(contentRect.width));
          const next = [seen.get(head), seen.get(table)].join(" ");
          if (next === widths) return;
          const first = !widths;
          widths = next;
          if (!first) remeasure();
        });
        resize.observe(head);
        resize.observe(table);
      }
      doc.fonts?.addEventListener("loadingdone", remeasure);
      schedule();
    },
    unwatch,
    rename(settle) {
      for (const key of [...open]) {
        const [group = "", id = ""] = key.split("\n");
        if (settle(id) !== id) { open.delete(key); open.add(keyOf(group, settle(id))); }
      }
    },
    reset() {
      unwatch();
      open.clear();
      clipped.clear();
      widths = "";
    }
  };
}
