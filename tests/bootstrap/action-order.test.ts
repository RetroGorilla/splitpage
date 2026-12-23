import "../../src/test/_dom.mjs";
import "../../src/test/_preferences-started.mjs";
import "../../src/test/_location-started.mjs";
import "../../src/test/_screen-state-started.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createActionRegistry } from "../../src/application/actions.ts";
import { startActions } from "../../src/bootstrap/actions.ts";
import { wireRegistries } from "../../src/test/_registries.mjs";
import { startTestSession, unwiredSessionDeps } from "../../src/test/_session.mjs";

test("bootstrap preserves the complete action registration order when export definitions move", t => {
  t.after(startTestSession(unwiredSessionDeps().deps));
  const wired = wireRegistries();
  const registry = createActionRegistry();
  const stop = startActions(registry, new EventTarget());
  try {
    assert.equal(registry.has("recovery"), false);
    assert.equal(registry.has("share-script"), false);
    assert.equal(registry.has("sharing-and-people"), false);
    assert.equal(registry.has("join-script"), false);
    assert.equal(registry.has("leave-shared-script"), false);
    assert.deepEqual(registry.list().map((action) => action.id), [
      "toggle-hide-shot", "toggle-rundown-min", "toggle-compact-beats", "history", "find",
      "save", "save-as", "open", "export", "command-menu", "close-file-menu",
      "panel-production", "panel-gear", "panel-broll", "panel-comments", "write", "split", "workspace-production", "workspace-post", "workspace-packaging", "panel-beat", "present",
      "settings", "help", "tour", "long-demo", "create-bundle", "setup", "about",
      "tagging-help", "export-app-data", "import-app-data",
      "autosave", "new", "paste", "gdoc-import", "show-gdoc-import",
      "export-again", "set-target",
      "prompter-open-in-browser",
      "script-zoom-in", "script-zoom-out", "script-zoom-reset",
      "go-to-scene", "annotate-picture", "open-picture-link", "comment-on-selection", "tag-selection", "tag-selected-words", "archived-beats", "reveal-row"
    ]);
  } finally {
    stop();
    wired.dispose();
  }
  assert.deepEqual(registry.list(), []);
});
