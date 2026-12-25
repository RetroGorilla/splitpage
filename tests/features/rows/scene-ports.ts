import { createSceneView } from "../../../src/application/editing/scene-view.ts";
import { deriveDocumentNumbering } from "../../../src/core/document/numbering.ts";
import type { SceneControlsPorts } from "../../../src/features/rows/scene-controls.ts";
import { runConfined } from "../../application/session-fakes.ts";
import { fakeNotices } from "../fakes.ts";

export function sceneControlsPorts(session: Parameters<typeof runConfined>[0]): SceneControlsPorts {
  return {
    document: { current: () => session.read(doc => doc), numbering: () => session.read(doc => deriveDocumentNumbering(doc ?? { rows: [] })) },
    edits: { allowed: () => true, run: command => runConfined(session, command) },
    scenes: createSceneView(),
    focus: { focusedRow: () => {} },
    drag: { dragging: () => null, end: () => {} },
    ids: { id: () => "created" },
    notices: fakeNotices().notices,
    clipboard: { copyText: async () => true },
    scroll: () => {},
    stopScroll: () => {}
  };
}
