import { productionReaders } from "../../../src/bootstrap/document-ports.ts";
import { cellOf } from "../../../src/bootstrap/richtext.ts";
import type { RundownPorts } from "../../../src/features/rundown/ports.ts";
import { fakeActions, fakePreferenceChanges } from "../fakes.ts";

export function fakeRundownPorts(document: RundownPorts["document"], overrides: Partial<RundownPorts> = {}): RundownPorts {
  return {
    document,
    text: { cellOf, productionReaders, cacheSeal: ((value: unknown) => value) as RundownPorts["text"]["cacheSeal"] },
    rowDrag: { dragging: () => null, end: () => {} },
    cells: { moveRow: () => {} },
    actions: fakeActions().actions,
    minimized: { rundownMin: () => false, setRundownMin: () => {} },
    changes: fakePreferenceChanges().changes,
    ...overrides
  };
}
