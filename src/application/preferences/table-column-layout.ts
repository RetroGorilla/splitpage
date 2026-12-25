import type { KeyValueStorage } from "../recovery/conflict-stash.ts";

export const TABLE_COLUMN_LAYOUTS_KEY = "splitpage-table-column-layouts";
export const TABLE_COLUMN_WIDTH_MAX = 1200;

export interface TableColumnDef {
  readonly id: string;
  readonly label: string;
  readonly defaultWidth: number;
  readonly minWidth: number;
}

export interface TableColumnLayout {
  readonly order: readonly string[];
  readonly widths: Readonly<Record<string, number>>;
}

export interface TableColumnLayoutPorts {
  readonly storage: () => KeyValueStorage | null | undefined;
  readonly announce?: (change: { readonly key: typeof TABLE_COLUMN_LAYOUTS_KEY; readonly value: string | null }) => void;
}

export interface TableColumnLayouts {
  readonly read: (tableId: string, defs: readonly TableColumnDef[]) => TableColumnLayout;
  readonly write: (tableId: string, layout: TableColumnLayout, defs: readonly TableColumnDef[]) => TableColumnLayout;
  readonly reset: (tableId: string, defs: readonly TableColumnDef[]) => TableColumnLayout;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function setOwn<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  });
}

export function parseAppDataTableColumnLayouts(value: string): Record<string, Partial<TableColumnLayout>> | null {
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    return null;
  }
  if (!isPlainRecord(raw)) return null;

  const layouts: Record<string, Partial<TableColumnLayout>> = {};
  for (const [tableId, entry] of Object.entries(raw)) {
    if (!isPlainRecord(entry)) continue;
    const order = Array.isArray(entry["order"])
      ? entry["order"].filter((item): item is string => typeof item === "string")
      : [];
    const widths: Record<string, number> = {};
    if (isPlainRecord(entry["widths"])) {
      for (const [columnId, width] of Object.entries(entry["widths"])) {
        if (typeof width === "number" && Number.isFinite(width) && width > 0 && width <= TABLE_COLUMN_WIDTH_MAX) {
          setOwn(widths, columnId, width);
        }
      }
    }
    const hasWidths = Object.keys(widths).length > 0;
    if (order.length || hasWidths) {
      setOwn(layouts, tableId, { ...(order.length ? { order } : {}), ...(hasWidths ? { widths } : {}) });
    }
  }
  return Object.keys(layouts).length ? layouts : null;
}

function copyRecord<T>(source: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(source)) {
    setOwn(out, k, v);
  }
  return out;
}

function omitKey(map: Record<string, unknown>, keyToDrop: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(map)) {
    if (k !== keyToDrop) setOwn(out, k, v);
  }
  return out;
}

export function clampTableColumnWidth(width: unknown, def: TableColumnDef): number {
  const min = Math.max(1, Math.round(def.minWidth));
  const max = Math.max(min, TABLE_COLUMN_WIDTH_MAX);
  const fallback = Math.max(min, Math.min(max, Math.round(def.defaultWidth)));
  if (typeof width !== "number" || !Number.isFinite(width)) return fallback;
  return Math.max(min, Math.min(max, Math.round(width)));
}

export function defaultTableColumnLayout(defs: readonly TableColumnDef[]): TableColumnLayout {
  const order: string[] = [];
  const widths: Record<string, number> = {};
  for (const def of defs) {
    order.push(def.id);
    setOwn(widths, def.id, clampTableColumnWidth(def.defaultWidth, def));
  }
  return { order, widths };
}

export function normalizeTableColumnLayout(raw: unknown, defs: readonly TableColumnDef[]): TableColumnLayout {
  const defMap = new Map<string, TableColumnDef>();
  for (const def of defs) defMap.set(def.id, def);

  const seen = new Set<string>();
  const order: string[] = [];
  if (isPlainRecord(raw) && Array.isArray(raw["order"])) {
    for (const item of raw["order"]) {
      if (typeof item !== "string" || !defMap.has(item) || seen.has(item)) continue;
      seen.add(item);
      order.push(item);
    }
  }
  for (const def of defs) {
    if (!seen.has(def.id)) {
      seen.add(def.id);
      order.push(def.id);
    }
  }

  const rawWidths = isPlainRecord(raw) && isPlainRecord(raw["widths"]) ? raw["widths"] : null;
  const widths: Record<string, number> = {};
  for (const def of defs) {
    const candidate = rawWidths && Object.prototype.hasOwnProperty.call(rawWidths, def.id)
      ? rawWidths[def.id]
      : undefined;
    setOwn(widths, def.id, clampTableColumnWidth(candidate, def));
  }

  return { order, widths };
}

export function isTableColumnLayoutCustom(layout: TableColumnLayout, defs: readonly TableColumnDef[]): boolean {
  if (layout.order.length !== defs.length) return true;
  for (let i = 0; i < defs.length; i++) {
    const def = defs[i];
    if (!def || layout.order[i] !== def.id) return true;
    const expected = clampTableColumnWidth(def.defaultWidth, def);
    const actual = Object.prototype.hasOwnProperty.call(layout.widths, def.id) ? layout.widths[def.id] : undefined;
    if (actual !== expected) return true;
  }
  return false;
}

export function createTableColumnLayouts(ports: TableColumnLayoutPorts): TableColumnLayouts {
  function readMap(): Record<string, unknown> {
    try {
      const raw = ports.storage()?.getItem(TABLE_COLUMN_LAYOUTS_KEY);
      if (typeof raw !== "string" || !raw) return {};
      const parsed: unknown = JSON.parse(raw);
      return isPlainRecord(parsed) ? copyRecord(parsed) : {};
    } catch {
      return {};
    }
  }

  function writeMap(map: Record<string, unknown>): void {
    const keys = Object.keys(map);
    const value = keys.length ? JSON.stringify(map) : null;
    try {
      const found = ports.storage();
      if (found) {
        if (value === null) found.removeItem(TABLE_COLUMN_LAYOUTS_KEY);
        else found.setItem(TABLE_COLUMN_LAYOUTS_KEY, value);
      }
    } catch { }
    try {
      ports.announce?.({ key: TABLE_COLUMN_LAYOUTS_KEY, value });
    } catch { }
  }

  return Object.freeze({
    read(tableId: string, defs: readonly TableColumnDef[]): TableColumnLayout {
      const map = readMap();
      const entry = Object.prototype.hasOwnProperty.call(map, tableId) ? map[tableId] : undefined;
      return normalizeTableColumnLayout(entry, defs);
    },
    write(tableId: string, layout: TableColumnLayout, defs: readonly TableColumnDef[]): TableColumnLayout {
      const normalized = normalizeTableColumnLayout(layout, defs);
      let map = readMap();
      if (isTableColumnLayoutCustom(normalized, defs)) {
        setOwn(map, tableId, { order: [...normalized.order], widths: copyRecord(normalized.widths) });
      } else {
        map = omitKey(map, tableId);
      }
      writeMap(map);
      return normalized;
    },
    reset(tableId: string, defs: readonly TableColumnDef[]): TableColumnLayout {
      const map = readMap();
      if (Object.prototype.hasOwnProperty.call(map, tableId)) {
        writeMap(omitKey(map, tableId));
      }
      return defaultTableColumnLayout(defs);
    }
  });
}
