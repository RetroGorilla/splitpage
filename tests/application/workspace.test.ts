import { test } from "node:test";
import assert from "node:assert/strict";
import { WORKSPACE_DEFAULT_VIEWS, WORKSPACE_IDS, createWorkspace, isWorkspaceId } from "../../src/application/workspace.ts";
import type { WorkspaceChange, WorkspaceId } from "../../src/application/workspace.ts";

function setup() {
  let writer = false;
  const writerListeners = new Set<() => void>();
  const saved = new Map<WorkspaceId, string>();
  const workspace = createWorkspace({
    writerOpen: () => writer,
    onWriterChange: (listener) => { writerListeners.add(listener); return () => { writerListeners.delete(listener); }; },
    readView: (of) => saved.get(of) ?? null,
    saveView: (of, view) => { saved.set(of, view); }
  });
  const changes: WorkspaceChange[] = [];
  workspace.onChange((change) => { changes.push(change); });
  return {
    workspace, changes, saved, writerListeners,
    setWriter: (open: boolean): void => { writer = open; for (const listener of [...writerListeners]) listener(); }
  };
}

test("the workspace starts in Split and announces each change once", () => {
  const { workspace, changes } = setup();
  assert.equal(workspace.current(), "split");
  workspace.set("production");
  workspace.set("production");
  workspace.set("post");
  assert.equal(workspace.stored(), "post");
  assert.deepEqual(changes, [{ step: "production", stored: "production" }, { step: "post", stored: "post" }]);
});

test("Write is derived from the open writer and never stored", () => {
  const { workspace, changes, setWriter } = setup();
  workspace.set("production");
  setWriter(true);
  assert.equal(workspace.current(), "write");
  assert.equal(workspace.stored(), "production");
  setWriter(true);
  setWriter(false);
  assert.equal(workspace.current(), "production");
  assert.deepEqual(changes.map((change) => change.step), ["production", "write", "production"]);
});

test("a stored workspace announces even while the writer is open", () => {
  const { workspace, changes, setWriter } = setup();
  setWriter(true);
  workspace.set("post");
  assert.deepEqual(changes.at(-1), { step: "write", stored: "post" });
});

test("each workspace remembers its own sub-view through its ports and falls back to the default", () => {
  const { workspace, saved } = setup();
  assert.equal(workspace.view("production"), WORKSPACE_DEFAULT_VIEWS.production);
  assert.equal(workspace.view("post"), WORKSPACE_DEFAULT_VIEWS.post);
  workspace.setView("production", "broll");
  assert.equal(saved.get("production"), "broll");
  assert.equal(workspace.view("production"), "broll");
  assert.equal(workspace.view("post"), "all");
  assert.throws(() => { workspace.setView("production", ""); }, TypeError);
});

test("an unknown workspace is refused", () => {
  const { workspace } = setup();
  assert.throws(() => { workspace.set("write" as WorkspaceId); }, TypeError);
  assert.equal(isWorkspaceId("split"), true);
  assert.equal(isWorkspaceId("write"), false);
  assert.equal(Object.isFrozen(WORKSPACE_DEFAULT_VIEWS), true);
});

test("Packaging is the fifth step, after Post, with its one board view", () => {
  const { workspace, changes } = setup();
  assert.deepEqual(WORKSPACE_IDS, ["split", "production", "post", "packaging"]);
  assert.equal(isWorkspaceId("packaging"), true);
  workspace.set("packaging");
  assert.deepEqual(changes, [{ step: "packaging", stored: "packaging" }]);
  assert.equal(workspace.view("packaging"), "board");
});

test("dispose stops hearing the writer and drops listeners", () => {
  const { workspace, changes, writerListeners, setWriter } = setup();
  workspace.dispose();
  assert.equal(writerListeners.size, 0);
  setWriter(true);
  workspace.set("post");
  assert.deepEqual(changes, []);
});
