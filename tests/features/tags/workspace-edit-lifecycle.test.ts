import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { createWorkspace } from "../../../src/application/workspace.ts";
import { createWorkspaceScreen } from "../../../src/bootstrap/wiring/workspace-screen.ts";
import type { WorkspaceScope } from "../../../src/features/common/workspace-scope.ts";
import { createPostSheetViews } from "../../../src/features/tags/post-sheet.ts";
import { createProductionSheetViews } from "../../../src/features/tags/sheet.ts";
import type { TagSheetViewSet } from "../../../src/features/tags/sheet-table.ts";
import type { WorkspaceKind, WorkspaceShellHandle } from "../../../src/features/workspace/ports.ts";
import { createWorkspaceShell } from "../../../src/features/workspace/shell.ts";
import { beatScope, click, rowKeys, sheetFixture } from "./sheet-support.ts";

function mountWorkspace(t: TestContext, h: ReturnType<typeof sheetFixture>, set: TagSheetViewSet, kind: WorkspaceKind,
  viewId: string, getScope: () => WorkspaceScope | null = () => null) {
  const host = h.win.document.createElement("section");
  h.win.document.body.append(host);
  const workspace = createWorkspace({ writerOpen: () => false, onWriterChange: () => () => {}, readView: () => viewId, saveView() {} });
  let shell: WorkspaceShellHandle | undefined;
  const screen = createWorkspaceScreen({
    host, workspace, document: h.document.document, views: () => set.views, scopeChanged() {}, closeFind() {},
    keepScriptPlace: () => () => {}, panels: { closeAll() {} }, writer: { isOpen: () => false, close() {} }, exportCsv() {}, print() {},
    shell: ports => {
      shell = createWorkspaceShell({ ...ports, getScope });
      return shell;
    }
  });
  t.after(() => { screen.dispose(); workspace.dispose(); set.dispose(); h.win.close(); });
  assert.ok(shell);
  screen.open(kind, viewId);
  return { host, shell };
}

function productionForm(t: TestContext, id: string) {
  const h = sheetFixture();
  const { host, shell } = mountWorkspace(t, h, createProductionSheetViews(h.ports), "production", id);
  click(host.querySelector('[data-add="start"]'));
  const input = host.querySelector<HTMLInputElement>('[data-add-form] input[name="name"]');
  assert.ok(input);
  assert.equal(h.win.document.activeElement, input);
  input.value = "Outgoing name";
  input.dispatchEvent(new h.win.Event("input", { bubbles: true }));
  return { h, host, input, shell };
}

function sharedSwitch(h: ReturnType<typeof sheetFixture>, shell: WorkspaceShellHandle) {
  h.document.switchSession({ ...structuredClone(h.doc), docId: "d" + "9".repeat(32) }, () => { shell.render(); });
  shell.render();
}

function postForm(t: TestContext) {
  const h = sheetFixture();
  const { host, shell } = mountWorkspace(t, h, createPostSheetViews(h.ports), "post", "vfx");
  click(host.querySelector('[data-add="start"]'));
  const input = host.querySelector<HTMLInputElement>('[data-add-form] input[name="name"]');
  assert.ok(input);
  input.value = "Lower third";
  input.dispatchEvent(new h.win.Event("input", { bubbles: true }));
  return { h, host, shell };
}

for (const id of ["people", "packing"]) {
  test(`${id} keeps its typed text and open form through a shared session switch of the same script`, { timeout: 5000 }, t => {
    const { h, host, shell } = productionForm(t, id);
    sharedSwitch(h, shell);
    const input = host.querySelector<HTMLInputElement>('[data-add-form] input[name="name"]');
    assert.equal(input?.value, "Outgoing name");
    host.querySelector("[data-add-form]")?.dispatchEvent(new h.win.Event("submit", { bubbles: true, cancelable: true }));
    assert.deepEqual(h.calls, [id === "people" ? ["person", "Outgoing name"] : ["add", "gear", "Outgoing name", ""]]);
  });

  test(`${id} still clears its draft when another script replaces it after a shared session switch`, { timeout: 5000 }, t => {
    const { h, host, shell } = productionForm(t, id);
    sharedSwitch(h, shell);
    h.document.replace({ ...structuredClone(h.doc), title: "Another script" });
    assert.equal(host.querySelector("[data-add-form]"), null);
  });
}

test("the Post add form keeps its typed text and stays open through a shared session switch of the same script", { timeout: 5000 }, t => {
  const { h, host, shell } = postForm(t);
  sharedSwitch(h, shell);
  assert.equal(host.querySelector<HTMLInputElement>('[data-add-form] input[name="name"]')?.value, "Lower third");
});

test("the Post add form still clears when another script replaces the document", { timeout: 5000 }, t => {
  const { h, host } = postForm(t);
  h.document.replace({ ...structuredClone(h.doc), docId: "d" + "8".repeat(32), title: "Another script" });
  assert.equal(host.querySelector("[data-add-form]"), null);
});

for (const id of ["people", "packing"]) {
  test(`${id} cannot submit an outgoing draft after a same-ID replacement`, { timeout: 5000 }, t => {
    const { h, host } = productionForm(t, id);
    h.document.replace({ ...structuredClone(h.doc), title: "Replacement" });
    const form = host.querySelector<HTMLFormElement>("[data-add-form]");
    form?.dispatchEvent(new h.win.Event("submit", { bubbles: true, cancelable: true }));
    assert.deepEqual(h.calls, []);
    assert.equal(form, null);
  });

  test(`${id} keeps focus and selection when another list edit repaints the sheet`, { timeout: 5000 }, t => {
    const { h, host, input } = productionForm(t, id);
    input.setSelectionRange(1, 6, "backward");
    const status = host.querySelector("[data-status-key]");
    assert.ok(status);
    click(status);
    assert.equal(status.isConnected, false);
    assert.equal(input.value, "Outgoing name");
    assert.deepEqual([input.selectionStart, input.selectionEnd, input.selectionDirection], [1, 6, "backward"]);
    assert.equal(h.win.document.activeElement, input);
  });
}

function assets(t: TestContext) {
  const h = sheetFixture();
  let doc = h.doc;
  let scope: WorkspaceScope | null = null;
  const set = createPostSheetViews({
    ...h.ports,
    document: { ...h.ports.document, current: () => doc },
    writers: {
      ...h.writers,
      setPath: (key, path) => {
        assert.equal(key, "sound boom");
        doc = { ...doc, productionTags: doc.productionTags.map(tag => tag?.name === "Boom" ? { ...tag, path } : tag) };
        shell.render();
      }
    }
  });
  const { shell, host } = mountWorkspace(t, h, set, "post", "assets", () => scope);
  return { h, shell, host,
    clearPath() {
      const box = host.querySelector<HTMLInputElement>('.tag-insp [data-field="path"]');
      assert.ok(box);
      box.focus();
      box.value = "";
      box.dispatchEvent(new h.win.Event("input", { bubbles: true }));
    },
    setScope(next: WorkspaceScope) { scope = next; shell.render(); },
    replace() {
      doc = { ...structuredClone(doc), title: "Replacement" };
      h.document.replace(doc);
    }
  };
}

test("a retained pathless asset and its inspector are dismissed on a same-ID replacement", { timeout: 5000 }, t => {
  const { shell, host, clearPath, replace } = assets(t);
  shell.openInspector("sound boom");
  clearPath();
  assert.equal(shell.inspectedId(), "sound boom");
  assert.ok(rowKeys(host).includes("sound boom"));
  replace();
  assert.equal(shell.inspectedId(), null);
  assert.deepEqual(rowKeys(host), ["vfx explosion"]);
});

test("an inspected asset stays visible after its path stops matching the search and the scope excludes it", { timeout: 5000 }, t => {
  const { h, shell, host, clearPath, setScope } = assets(t);
  const search = host.querySelector<HTMLInputElement>('input[aria-label="Search workspace"]');
  assert.ok(search);
  search.value = "boom.wav";
  search.dispatchEvent(new h.win.Event("input", { bubbles: true }));
  assert.deepEqual(rowKeys(host), ["sound boom"]);
  shell.openInspector("sound boom");
  clearPath();
  assert.deepEqual(rowKeys(host), ["sound boom"]);
  setScope(beatScope("Beat A.3", "r3"));
  assert.deepEqual(rowKeys(host), ["sound boom"]);
  assert.equal(shell.inspectedId(), "sound boom");
  shell.closeInspector();
  assert.deepEqual(rowKeys(host), []);
});
