import type { DocumentRow } from "../../core/document/validated.ts";
import { clampRange, deleteRange, splitCell } from "../../core/text/edits.ts";
import { toHtml } from "../../core/text/html.ts";
import { CELL_TEXT_DERIVES } from "./cell-text.ts";
import { changeSet } from "../session/change-set.ts";
import type { ChangeSet } from "../session/change-set.ts";
import type { Plan } from "../session/document-session.ts";
import type { CellTextPorts } from "../session/ports.ts";

import type { CreatedBeatCommand } from "./rows.ts";

export interface TextCut {
  readonly kind: "text";
  readonly from: number;
  readonly to: number;
}

const SPLIT_FIELDS: readonly string[] = Object.freeze(["visualText", "audioText"]);

export function textCut(from: number, to: number): TextCut {
  return Object.freeze({ kind: "text", from: from, to: to });
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function halvesOf(at: TextCut, html: string, ports: CellTextPorts): readonly [string, string] {
  const cell = ports.cells(html);
  const cut = clampRange(cell, at.from, at.to);
  const halves = splitCell(deleteRange(cell, cut.from, cut.to), cut.from);
  return [toHtml(halves[0]), toHtml(halves[1])];
}

function splitChanges(rowId: string, field: string, createdId: string): ChangeSet {
  return changeSet({
    cells: [
      { rowId: rowId, field: field },
      { rowId: rowId, field: "updatedAt" },
      { rowId: rowId, field: "updatedBy" }
    ],
    rowsInserted: [createdId],
    derive: CELL_TEXT_DERIVES
  });
}

export function splitBeatCommand(rowId: string, field: string, at: TextCut,createdId: string, ports: CellTextPorts): CreatedBeatCommand {
  let created: string | null = null;
  return {
    name: "split-scene",
    needs: "edit",
    created: () => created,
    plan: function (doc): Plan | null {
      created = null;
      if (SPLIT_FIELDS.indexOf(field) === -1) return null;
      const row = doc.rows.find(function (r) { return r.id === rowId; });
      if (!row) return null;
      const halves = halvesOf(at, textOf(row[field]), ports);
      created = createdId;
      return {
        changes: splitChanges(rowId, field, createdId),
        apply: function (live) {
          const target = live.rows.find(function (r) { return r.id === rowId; });
          if (!target) throw new Error("scene " + rowId + " left the document before it was split");
          target[field] = halves[0];
          target.updatedAt = ports.clock.nowIso();
          target.updatedBy = ports.editor.name();
          const created: DocumentRow = {
            id: createdId, visualText: "", imageRef: null, audioText: "",
            status: "todo", updatedAt: ports.clock.nowIso(), updatedBy: ports.editor.name()
          };
          created[field] = halves[1];
          live.rows.splice(live.rows.indexOf(target) + 1, 0, created);
        }
      };
    }
  };
}
