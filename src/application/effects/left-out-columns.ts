import { truncateForPreview } from "../../core/document/text-policy.ts";

const SHOWN = 4;

export function leftOutNotice(names: readonly string[]): string {
  const all = [...new Set(names)];
  if (!all.length) return "";
  const more = all.length - SHOWN;
  return (all.length === 1 ? "Left out column: " : "Left out columns: ") +
    all.slice(0, SHOWN).map(name => "“" + truncateForPreview(name, 30) + "”").join(", ") +
    (more > 0 ? " and " + more + " more." : ".");
}
