const ESCAPED_NAME_RE = /^(?:\\[\\`*_[\]<>#|]|[^\\`*_[\]<>#|])+$/;

export function escapeMarkdownName(name: string): string {
  return name.replace(/[\r\n]+/g, " ").replace(/([\\`*_[\]<>#|])/g, "\\$1");
}

export function exportedTitle(file: string, heading: string): string | null {
  const title = heading.trim();
  if (!/<!-- CommonMark (?:table )?sha256:/.test(file) || !ESCAPED_NAME_RE.test(title)) return null;
  return title.replace(/\\([\\`*_[\]<>#|])/g, "$1");
}
