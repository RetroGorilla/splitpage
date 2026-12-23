export type TextPart = { readonly kind: "same" | "added" | "removed"; readonly text: string };

export function pushPart(parts: TextPart[], kind: TextPart["kind"], text: string): void {
  if (!text) return;
  const last = parts.at(-1);
  if (last && last.kind === kind) parts[parts.length - 1] = { kind, text: last.text + text };
  else parts.push({ kind, text });
}

export function lcsParts(before: readonly string[], after: readonly string[]): TextPart[] {
  const n = before.length, m = after.length, width = m + 1;
  const table = new Int32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = before[i] === after[j]
        ? (table[(i + 1) * width + j + 1] ?? 0) + 1
        : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const parts: TextPart[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (before[i] === after[j]) { pushPart(parts, "same", before[i] as string); i++; j++; }
    else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
      pushPart(parts, "removed", before[i] as string); i++;
    } else {
      pushPart(parts, "added", after[j] as string); j++;
    }
  }
  while (i < n) pushPart(parts, "removed", before[i++] as string);
  while (j < m) pushPart(parts, "added", after[j++] as string);
  return parts;
}
