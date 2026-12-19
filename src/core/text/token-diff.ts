export interface DiffOp {
  op: "same" | "del" | "add";
  text: string;
}

export const MERGE_DIFF_TOKEN_CAP = 600;

export function mergeDiffTokenize(s: unknown): string[] {
  return String(s == null ? "" : s).split(/(\s+)/).filter(function (t) { return t !== ""; });
}

export function mergeDiffOps(a: readonly string[], b: readonly string[]): DiffOp[] | null {
  const n = a.length, m = b.length;
  if (n > MERGE_DIFF_TOKEN_CAP || m > MERGE_DIFF_TOKEN_CAP) return null;
  const w = m + 1;
  const lcs = new Int32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = a[i] === b[j]
        ? (lcs[(i + 1) * w + j + 1] as number) + 1
        : Math.max(lcs[(i + 1) * w + j] as number, lcs[i * w + j + 1] as number);
    }
  }
  const out: DiffOp[] = [];
  let x = 0, y = 0;
  while (x < n && y < m) {
    if (a[x] === b[y]) { out.push({ op: "same", text: a[x] as string }); x++; y++; }
    else if ((lcs[(x + 1) * w + y] as number) >= (lcs[x * w + y + 1] as number)) { out.push({ op: "del", text: a[x] as string }); x++; }
    else { out.push({ op: "add", text: b[y] as string }); y++; }
  }
  while (x < n) out.push({ op: "del", text: a[x++] as string });
  while (y < m) out.push({ op: "add", text: b[y++] as string });
  return out;
}
