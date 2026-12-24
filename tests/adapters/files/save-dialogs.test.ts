import assert from "node:assert/strict";
import test from "node:test";
import { saveDialogs } from "../../../src/adapters/files/save-dialogs.ts";
import { restoreDesktop, useDesktopForTest } from "../../../src/adapters/desktop/desktop-port.ts";

const global = globalThis as unknown as { window?: unknown };

test("the desktop Save dialog is asked with the suggested type first and starts beside a file only main can name", async (t) => {
  const asked: unknown[] = [];
  const before = global.window;
  global.window = {};
  t.after(() => { global.window = before; });
  useDesktopForTest({ saveFileDialog: async (options) => { asked.push(options); return null; } });
  try {
    await saveDialogs("Demo copy.splitpage", { _desktopId: "f1" }).desktop?.();
    await saveDialogs("pilot.md", null).desktop?.();
  } finally { restoreDesktop(); }
  const markdown = { name: "Markdown script", extensions: ["md"] };
  const splitpage = { name: "Splitpage script", extensions: ["splitpage"] };
  assert.deepEqual(asked, [
    { suggestedName: "Demo copy.splitpage", besideId: "f1", filters: [splitpage, markdown], script: true },
    { suggestedName: "pilot.md", filters: [markdown, splitpage], script: true }
  ]);
});

test("the browser Save picker is asked with the suggested type first and starts in the open file's folder", async (t) => {
  const asked: { readonly types: readonly { readonly description: string }[]; readonly startIn?: object; readonly suggestedName: string }[] = [];
  const before = global.window;
  global.window = { showSaveFilePicker: async (options: typeof asked[number]) => { asked.push(options); return {}; } };
  t.after(() => { global.window = before; });
  const open = { name: "Demo.splitpage" };
  await saveDialogs("Demo copy.splitpage", open).browser?.();
  await saveDialogs("pilot.md").browser?.();
  assert.deepEqual(asked.map((o) => [o.suggestedName, o.startIn, o.types.map((type) => type.description)]), [
    ["Demo copy.splitpage", open, ["Splitpage script", "Markdown script"]],
    ["pilot.md", undefined, ["Markdown script", "Splitpage script"]]
  ]);
  assert.equal("startIn" in (asked[1] as object), false);
});
