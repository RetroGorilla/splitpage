import { FLOW_REFUSALS, SCENE_NAME_MAX } from "../../core/flow/flow.ts";

type HeadingPart = {
  readonly target: { readonly beat: string; readonly cell: string };
  readonly source: { readonly text: string };
  readonly start: number;
  readonly end: number;
};

export function headingReplacementReason(name: string): string {
  if ([...name].length > SCENE_NAME_MAX) return FLOW_REFUSALS.sceneName;
  return !name.trim() || /[\r\n]/.test(name) ? "A scene name needs text on one line." : "";
}

export function skippedHeadingMatches<Part extends HeadingPart>(groups: readonly Part[][], text: string) {
  const byHeading = new Map<string, Part[]>();
  for (const [hit] of groups) {
    if (hit?.target.cell !== "name") continue;
    const heading = byHeading.get(hit.target.beat);
    if (heading) heading.push(hit);
    else byHeading.set(hit.target.beat, [hit]);
  }
  const skipped = new Set<Part>();
  let reason = "";
  for (const heading of byHeading.values()) {
    heading.sort((a, b) => b.start - a.start);
    const original = heading[0]?.source.text ?? "";
    const replace = (name: string, { start, end }: Part) => name.slice(0, start) + text + name.slice(end);
    if (!headingReplacementReason(heading.reduce(replace, original))) continue;
    let name = original;
    for (const hit of heading) {
      const next = replace(name, hit);
      const blocked = headingReplacementReason(next);
      if (blocked) {
        reason ||= blocked;
        skipped.add(hit);
      } else name = next;
    }
  }
  return { skipped, reason };
}
