type VisualBeat = { id: string; visualText?: string | null | undefined };

function visualParts(row: VisualBeat) {
  const keys = new Map<number, { id: string; html: string; width: number }>();
  let removed = 0;
  const text = (row.visualText ?? "").replace(/<span class="broll-key" data-broll-id="([^"]+)" contenteditable="false">([^<]*)<\/span>/g,
    (key: string, id: string, label: string, at: number) => {
      keys.set(at - removed, { id, html: key, width: label.length });
      removed += key.length - label.length;
      return label;
    });
  return { row, text, keys };
}

function sameVisual(a: ReturnType<typeof visualParts>, b: ReturnType<typeof visualParts>): boolean {
  return a.text === b.text && [...a.keys].every(([at, key]) => (b.keys.get(at)?.html ?? key.html) === key.html);
}

export function alignBrollVisuals(docs: readonly { rows: readonly VisualBeat[] }[]): void {
  const beats = new Map<string, ReturnType<typeof visualParts>[]>(), owners = new Map<string, string | null>();
  for (const { rows } of docs) for (const row of rows) {
    const parts = visualParts(row);
    const group = beats.get(row.id);
    if (group) group.push(parts); else beats.set(row.id, [parts]);
    for (const { id } of parts.keys.values()) {
      owners.set(id, !owners.has(id) || owners.get(id) === row.id ? row.id : null);
    }
  }
  for (const [rowId, parts] of beats) {
    if (parts.length < 2 || parts.every(({ row }) => row.visualText === parts[0]?.row.visualText)) continue;
    parts.forEach(own => {
      const keys = new Map(own.keys), held = new Set([...keys.values()].map(key => key.id));
      for (const other of parts) if (sameVisual(own, other)) for (const [at, key] of other.keys) {
        if (keys.has(at) || held.has(key.id) || owners.get(key.id) !== rowId) continue;
        keys.set(at, key);
        held.add(key.id);
      }
      if (keys.size === own.keys.size) return;
      let html = own.text, end = html.length;
      for (const [at, key] of [...keys].sort(([a], [b]) => b - a)) {
        if (at + key.width > end) return;
        html = html.slice(0, at) + key.html + html.slice(at + key.width);
        end = at;
      }
      own.row.visualText = html;
    });
  }
}
