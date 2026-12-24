import type { DocumentShape } from "../../../core/document/validated.ts";
import { brollInCell, brollLineKey, planBrollAnchorsInState } from "../../../core/production/broll.ts";
import { nativeRegistryProduction } from "./registry-projection.ts";

interface ShotLineReader {
  readonly rows: () => Parameters<typeof nativeRegistryProduction>[0];
  readonly document: () => DocumentShape;
}

interface UnmarkedShotLine {
  readonly id: string;
  readonly rowId: string;
  readonly ordinal: number;
  readonly name: string;
}

export function nativeUnmarkedShots(reader: ShotLineReader): Readonly<Record<string, string>> {
  const { readers } = nativeRegistryProduction(reader.rows());
  return planBrollAnchorsInState(reader.document(), readers, { id: () => "", docId: () => "" });
}

export function nativeUnmarkedShotLines(reader: ShotLineReader, ids: readonly string[]): readonly UnmarkedShotLine[] {
  const shots = nativeUnmarkedShots(reader), wanted = new Set(ids);
  return reader.rows().flatMap(row => brollInCell(row.visual).flatMap(({ name }, ordinal) => {
    const id = shots[brollLineKey(row.id, ordinal)];
    return id && wanted.has(id) ? [{ id, rowId: row.id, ordinal, name }] : [];
  }));
}
