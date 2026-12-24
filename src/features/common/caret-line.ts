export interface CaretAnchor {
  readonly left: number;
  readonly top: number;
  readonly bottom: number;
}

function linesOf(probe: Range): DOMRect[] {
  return Array.from(probe.getClientRects()).filter(rect => rect.height > 0);
}

export function besideCaret(range: Range): CaretAnchor | null {
  const node = range.startContainer;
  const at = range.startOffset;
  const probe = range.cloneRange();
  if (node.nodeType === 3) {
    if (!(node as Text).data.length) return null;
    if (at > 0) probe.setStart(node, at - 1); else probe.setEnd(node, 1);
  } else {
    const next = node.childNodes[at > 0 ? at - 1 : 0];
    if (!next) return null;
    probe.selectNode(next);
  }
  const lines = linesOf(probe);
  const box = at > 0 ? lines[lines.length - 1] : lines[0];
  return box ? { left: at > 0 ? box.right : box.left, top: box.top, bottom: box.bottom } : null;
}

function afterBreak(range: Range): CaretAnchor | null {
  const { startContainer: node, startOffset: at } = range;
  const next = node.childNodes[at];
  if (!next || node.childNodes[at - 1]?.nodeName !== "BR") return null;
  const probe = range.cloneRange();
  probe.selectNode(next);
  return linesOf(probe)[0] ?? null;
}

export function caretLine(range: Range, box: Element): CaretAnchor | null {
  const own = range.getBoundingClientRect();
  if (own.height) return own;
  const probe = range.cloneRange();
  while (box.contains(probe.startContainer)) {
    const { startContainer: node, startOffset: at } = probe;
    // why: past a line break the caret stands on the line of what follows, not on the one the break ends
    const near = afterBreak(probe) ?? besideCaret(probe);
    if (near) return near;
    const last = node.nodeType === 3 ? 0 : node.childNodes.length;
    for (let gap = 1; gap <= last; gap++) {
      for (const offset of [at - gap, at + gap]) {
        if (offset < 0 || offset > last) continue;
        probe.setStart(node, offset);
        probe.collapse(true);
        const line = besideCaret(probe);
        if (line) return line;
      }
    }
    if (node === box || !node.parentNode) return null;
    probe.setStartBefore(node);
    probe.collapse(true);
  }
  return null;
}
