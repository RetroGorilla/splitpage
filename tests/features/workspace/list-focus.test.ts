import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { registryKey } from "../../../src/core/document/tags.ts";
import type { WorkspaceScope } from "../../../src/features/common/workspace-scope.ts";
import { createPostSheetViews } from "../../../src/features/tags/post-sheet.ts";
import { createProductionSheetViews } from "../../../src/features/tags/sheet.ts";
import type { WorkspaceView } from "../../../src/features/workspace/ports.ts";
import { createWorkspaceShell } from "../../../src/features/workspace/shell.ts";
import { beatScope, sheetFixture } from "../tags/sheet-support.ts";

function fixture(t: TestContext, kind: "production" | "post" = "production", viewId = "items") {
  const h = sheetFixture();
  const set = kind === "production" ? createProductionSheetViews(h.ports) : createPostSheetViews(h.ports);
  const { document } = h.win;
  const host = document.createElement("section");
  document.body.append(host);
  let scope: WorkspaceScope | null = null;
  const shell = createWorkspaceShell({
    host,
    getKind: () => kind,
    getViewId: () => viewId,
    setViewId: () => {},
    getViews: () => set.views,
    getScope: () => scope
  });
  t.after(() => { shell.dispose(); set.dispose(); h.win.close(); });
  const find = (selector: string): HTMLElement => {
    const found = host.querySelector<HTMLElement>(selector);
    assert.ok(found, selector);
    return found;
  };
  const row = (key: string): string => 'tr.srow[data-key="' + key + '"]';
  return {
    h, shell, host, document, find, row,
    focus: (selector: string): HTMLElement => { const el = find(selector); el.focus(); assert.equal(document.activeElement, el); return el; },
    narrow: (next: WorkspaceScope | null): void => { scope = next; shell.render(); },
    select: (): void => { [...host.querySelectorAll("button")].find((b) => b.textContent === "Select")?.click(); }
  };
}

const hat = registryKey("prop", "Hat"), beach = registryKey("location", "Beach"), ada = registryKey("cast", "Ada");

test("a redraw returns focus to the same control of the same row", (t) => {
  const f = fixture(t);
  for (const selector of [f.row(beach) + " [data-status-key]", f.row(ada)]) {
    const before = f.focus(selector);
    f.shell.render();
    assert.notEqual(f.find(selector), before, "the row was rebuilt");
    assert.equal(f.document.activeElement, f.find(selector), selector);
  }
});

test("a row picked in Select mode keeps the keyboard, on its row or its checkbox", (t) => {
  const f = fixture(t);
  f.select();
  const press = (el: HTMLElement): void => {
    el.dispatchEvent(new (f.h.win as Window & typeof globalThis).KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
  };
  press(f.focus(f.row(hat)));
  assert.equal(f.document.activeElement, f.find(f.row(hat)));
  assert.equal(f.find(f.row(hat)).getAttribute("aria-selected"), "true");
  press(f.document.activeElement as HTMLElement);
  assert.equal(f.find(f.row(hat)).getAttribute("aria-selected"), "false", "the second Space acts too");
  f.focus(f.row(beach) + " [data-select-key]").click();
  assert.equal(f.document.activeElement, f.find(f.row(beach) + " [data-select-key]"));
});

test("when the focused row goes, focus moves to the nearest row left, and to the list when none is", (t) => {
  const f = fixture(t);
  f.focus(f.row(ada) + " [data-status-key]");
  f.narrow(beatScope("Beat 1", "r1"));
  assert.equal(f.document.activeElement, f.find(f.row(beach)));
  f.narrow(null);
  f.focus(f.row(hat));
  f.narrow(beatScope("Beat 3", "r3"));
  assert.equal(f.document.activeElement, f.find(f.row(registryKey("gear", "Drone"))));
  f.narrow(beatScope("Beat 4", "r4"));
  assert.equal(f.document.activeElement, f.find(".sheet-list"));
});

test("a redraw takes no focus the list did not have", (t) => {
  const f = fixture(t);
  f.shell.render();
  assert.equal(f.document.activeElement, f.document.body);
  const search = f.focus("input[type=search]");
  f.shell.render();
  assert.equal(f.document.activeElement, search);
});

test("the bulk bar keeps the keyboard, and leaving Select leaves it on the list", (t) => {
  const f = fixture(t);
  f.select();
  f.focus(f.row(hat)).click();
  f.focus('[data-bulk="have"]');
  f.shell.render();
  assert.equal(f.document.activeElement, f.find('[data-bulk="have"]'));
  f.focus('[data-bulk="done"]').click();
  assert.equal(f.document.activeElement, f.find(".sheet-list"));
});

test("Post sheets return focus the same way", (t) => {
  const f = fixture(t, "post", "all");
  const status = 'tr.srow[data-key="' + registryKey("sound", "Boom") + '"] [data-status-key]';
  f.focus(status);
  f.shell.render();
  assert.equal(f.document.activeElement, f.find(status));
});

test("Prep keeps a status button that stands under two beats on the beat it was under", (t) => {
  const f = fixture(t, "production", "prep");
  for (const toggle of f.host.querySelectorAll<HTMLButtonElement>("[data-beat-toggle]")) f.find('[data-beat-toggle="' + toggle.dataset["beatToggle"] + '"]').click();
  f.shell.render();
  const under = (beat: string): string => '.prep-beat:has([data-beat-toggle="' + beat + '"]) [data-status-key="' + beach + '"]';
  f.focus(under("r2"));
  f.shell.render();
  assert.equal(f.document.activeElement, f.find(under("r2")));
});

test("a box the view rebuilds without restoring it keeps its caret and selection", (t) => {
  const f = fixture(t);
  const view: WorkspaceView = {
    id: "boxes",
    label: "Boxes",
    render: (list) => {
      const box = f.document.createElement("textarea");
      box.value = "Wide lens";
      list.append(box);
    }
  };
  const host = f.document.createElement("section");
  f.document.body.append(host);
  const shell = createWorkspaceShell({ host, getKind: () => "production", getViewId: () => "boxes", setViewId: () => {}, getViews: () => [view] });
  t.after(() => { shell.dispose(); });
  const before = host.querySelector("textarea") as HTMLTextAreaElement;
  before.focus();
  before.setSelectionRange(2, 6, "backward");
  shell.render();
  const box = host.querySelector("textarea") as HTMLTextAreaElement;
  assert.notEqual(box, before);
  assert.equal(f.document.activeElement, box);
  assert.deepEqual([box.selectionStart, box.selectionEnd, box.selectionDirection], [2, 6, "backward"]);
});
