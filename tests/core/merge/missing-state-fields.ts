import type { StateField } from "../../../src/core/document/fields.ts";
import { STATE_FIELDS } from "../../../src/core/merge/state-fields.ts";

export function missingStateFields(s: unknown, fields: readonly StateField[] = STATE_FIELDS): string[] {
  return fields.filter(function (f) {
    return f.def && (!s || !(f.key in (s as object)));
  }).map(function (f) { return f.key; });
}
