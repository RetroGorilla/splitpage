import { beatPos, caretAt, flowOf, headingPos, isCollapsed } from "../../core/flow/flow.ts";
import type { FlowDoc, FlowPos, FlowRange, FlowRow } from "../../core/flow/flow.ts";
import type { Run } from "../../core/text/runs.ts";
import { editorKeys, resolveSelection, takeSnapshot } from "../../core/text/selection.ts";

export interface FlowKeys {
  readonly order: readonly string[];
  readonly keys: (id: string) => readonly string[] | null;
}

export function flowPosKey(pos: FlowPos): string {
  return pos.kind === "beat" ? "beat:" + pos.rowId : "heading:" + pos.sceneId;
}

export function flowDocKeys(doc: FlowDoc, cellOf: (row: FlowRow) => readonly Run[]): FlowKeys {
  const held = new Map(flowOf(doc).flatMap(block => block.kind === "heading"
    ? [["heading:" + block.scene.id, block.scene.name.split("")]] as [string, readonly string[]][]
    : block.beats.map(row => ["beat:" + row.id, editorKeys(cellOf(row))] as [string, readonly string[]])));
  return { order: [...held.keys()], keys: id => held.get(id) ?? null };
}

export function mapFlowRange(range: FlowRange, before: FlowKeys, after: FlowKeys, epoch: number): FlowRange | null {
  const world = { epoch, order: after.order, keys: after.keys };
  const resolve = (pos: FlowPos, inside: -1 | 0 | 1): FlowPos | null => {
    const id = flowPosKey(pos), keys = before.keys(id);
    if (!keys) return null;
    if (inside === -1 && !pos.offset) return after.keys(id) ? pos : null;
    const snapshot = takeSnapshot({ epoch, rowId: id, field: "audioText", anchor: pos.offset, head: pos.offset + inside,
      affinity: pos.offset > 0 ? "backward" : "forward" }, keys, before.order);
    const mapped = resolveSelection(snapshot, world);
    if (!mapped || snapshot.selection.anchor !== snapshot.selection.head && mapped.anchor === mapped.head) return null;
    return mapped.rowId.startsWith("beat:") ? beatPos(mapped.rowId.slice(5), mapped.anchor) : headingPos(mapped.rowId.slice(8), mapped.anchor);
  };
  if (!isCollapsed(range)) {
    const order = before.order;
    const backward = (order.indexOf(flowPosKey(range.anchor)) - order.indexOf(flowPosKey(range.head)) || range.anchor.offset - range.head.offset) > 0;
    const anchor = resolve(range.anchor, backward ? -1 : 1), head = resolve(range.head, backward ? 1 : -1);
    if (anchor && head) return { anchor, head };
    if ([range.anchor, range.head].every(pos => {
      const keys = before.keys(flowPosKey(pos)), now = after.keys(flowPosKey(pos));
      return !!now && pos.offset >= 0 && pos.offset <= now.length && (!keys || keys.length === now.length);
    })) return range;
  }
  // why: an end whose own letter is gone marks no words any more, and guessing would let the next key hit others
  const caret = resolve(range.head, 0);
  return caret && caretAt(caret);
}
