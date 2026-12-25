import { STATE_FIELDS as FIELD_POLICIES } from "../document/fields.ts";
import type { StateField } from "../document/fields.ts";

// why: an unfrozen copy, so a test can add a probe field and see opening, merging and saving all read it
export const STATE_FIELDS: StateField[] = FIELD_POLICIES.map(f => Object.assign({}, f));
