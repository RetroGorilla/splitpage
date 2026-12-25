import { projectSharedGroupGallery } from "./gallery.ts";

export function projectSharedJoinStatus(statuses: readonly unknown[]): string {
  return statuses.includes("shot") ? "shot" : statuses.includes("ready") ? "ready" : "todo";
}

export function projectSharedJoinedFields(root: Readonly<Record<string, unknown>>, members: readonly Readonly<Record<string, unknown>>[],
  gallery: readonly { readonly key: string; readonly fields: Readonly<Record<string, unknown>> }[]) {
  const row: Record<string, unknown> = { ...root, status: projectSharedJoinStatus(members.map(member => member.status)) };
  return projectSharedGroupGallery(row, members, gallery);
}
