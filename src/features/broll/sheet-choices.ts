import { normalizeTagName } from "../../core/document/tags.ts";
import type { BrollSheetPorts } from "./ports.ts";

function presented(ports: BrollSheetPorts, category: string): string[] {
  const entries = ports.production.entries as (doc: unknown) => ReturnType<BrollSheetPorts["production"]["entries"]>;
  return entries(ports.document.current()).filter(entry => entry.cat.id === category).map(entry => entry.name);
}

function eachOnce(names: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>(), out: string[] = [];
  for (const name of names) {
    const clean = (name ?? "").trim(), key = normalizeTagName(clean);
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out.sort((a, b) => a.localeCompare(b));
}

export function knownLocations(ports: BrollSheetPorts): string[] {
  return eachOnce([...presented(ports, "location"), ...(ports.document.current()?.brollShots ?? []).map(shot => shot.location)]);
}

export function knownProps(ports: BrollSheetPorts): string[] {
  return eachOnce(presented(ports, "prop"));
}
