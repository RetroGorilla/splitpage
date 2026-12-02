import { createTableColumnLayouts } from "../../../application/preferences/table-column-layout.ts";
import type { TableColumnLayouts } from "../../../application/preferences/table-column-layout.ts";
import { browserPreferencePorts } from "../preferences-owner.ts";

let layouts: TableColumnLayouts | null = null;

export function tableColumnLayouts(): TableColumnLayouts {
  return layouts ??= createTableColumnLayouts(browserPreferencePorts());
}
