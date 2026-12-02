export interface WorkspaceScope {
  readonly kind: "beat" | "scene";
  readonly id: string;
  readonly label: string;
  readonly rowIds: ReadonlySet<string>;
}

export function inWorkspaceScope(scope: WorkspaceScope | null | undefined, rowIds: Iterable<string | null>): boolean {
  if (!scope) return true;
  for (const rowId of rowIds) if (rowId !== null && scope.rowIds.has(rowId)) return true;
  return false;
}

export function mentionsInScope(scope: WorkspaceScope | null | undefined, item: { readonly mentions: readonly { readonly rowId: string }[] }): boolean {
  return inWorkspaceScope(scope, item.mentions.map(mention => mention.rowId));
}

export function scopeEmptyText(scope: WorkspaceScope, noun: string): string {
  return "No " + noun + " needed for " + scope.label + ".";
}
