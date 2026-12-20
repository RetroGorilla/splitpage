// why: a path on this computer can name its user, clients and drives, and nobody sent the document can open it
export function sendableAssetPath(path: string): string {
  const bare = path.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
  if (!/^(?:[\\/~]|[a-z]:|file:)/i.test(bare)) return path;
  return bare.replace(/^[a-z]:/i, "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
}
