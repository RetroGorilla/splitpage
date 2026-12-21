import { captureExportDocument } from "../../../src/bootstrap/wiring/export-capture.ts";
import "../../../src/test/_dom.mjs";
import "../../../src/test/_screen-state-started.mjs";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { commandResults } from "../../../src/features/command-menu/command-menu.ts";
import { appActions } from "../../../src/bootstrap/wiring/ports/actions.ts";
import { wireRegistries } from "../../../src/test/_registries.mjs";
import { mountFileMenuExportFeature, stopFileMenuExportFeature } from "../../../src/bootstrap/wiring/file-menu-export.ts";

import { mountCommandMenuFeature, stopCommandMenuFeature } from "../../../src/bootstrap/wiring/command-menu.ts";
import { helpActions } from "../../../src/features/help/actions.ts";
import { fakeScreen } from "../fakes.ts";
import { availableUnless } from "../../../src/application/screen.ts";

const wired = wireRegistries();
mountFileMenuExportFeature(captureExportDocument);
mountCommandMenuFeature();
after(() => {
  stopCommandMenuFeature();
  stopFileMenuExportFeature();
  wired.dispose();
});

interface Listed {
  readonly group: string;
  readonly id: string;
  readonly label: string;
  readonly why: string;
}

interface ResultItem {
  readonly cmd: { readonly id: string };
  readonly view: { readonly label: string; readonly why: string };
}

interface ResultGroup {
  readonly group: string;
  readonly items: readonly ResultItem[];
}

function results(query: string): readonly ResultGroup[] {
  return commandResults(query);
}

function listed(query: string): Listed[] {
  return results(query).flatMap((g) => g.items.map((it) => ({ group: g.group, id: it.cmd.id, label: it.view.label, why: it.view.why })));
}

test("an action registered anywhere is listed under its group, with no change to the command menu", () => {
  const off = appActions.register({ id: "test-zebra", label: "Zebra stripes", group: "View", icon: "i-panel", words: "stripes", run: () => {} });
  try {
    assert.deepEqual(listed("zebra"), [{ group: "View", id: "test-zebra", label: "Zebra stripes", why: "" }]);
    assert.deepEqual(listed("stripes").map((l) => l.id), ["test-zebra"]);
  } finally {
    off();
  }
  assert.deepEqual(listed("zebra"), []);
});

test("a group the command menu does not know yet is listed after the ones it does", () => {
  const offs = [
    appActions.register({ id: "test-herd", label: "Herd zebras", group: "Zebras", run: () => {} }),
    appActions.register({ id: "test-guide", label: "Zebra guide", group: "Help", run: () => {} })
  ];
  try {
    assert.deepEqual(results("").map((g) => g.group), ["Export", "Help", "Zebras"]);
  } finally {
    for (const off of offs) off();
  }
});

test("an alias counts as the label, so the user guide comes first for help", () => {
  const offs = [
    ...helpActions(() => ({ openHelp: () => {}, startTour: () => {} }), { screen: fakeScreen().screen, desktop: () => false })
      .map((definition) => appActions.register(definition)),
    appActions.register({ id: "test-tagging", label: "Tagging reference", group: "Tags", words: "tags reference help", run: () => {} }),
    appActions.register({ id: "test-settings", label: "Settings", group: "Help", run: () => {} })
  ];
  try {
    const help = results("help");
    assert.equal(help[0]?.group, "Help");
    assert.equal(help[0]?.items[0]?.cmd.id, "help");
    assert.equal(help[0]?.items[0]?.view.label, "User guide");
    assert.deepEqual(help.map((g) => g.group), ["Help", "Tags"]);
    assert.equal(results("user guide")[0]?.items[0]?.cmd.id, "help");
  } finally {
    for (const off of offs) off();
  }
});

test("what an action shows is read each time the menu lists, never kept from the first time", () => {
  let label = "Zebra stripes";
  let enabled = true;
  const off = appActions.register({
    id: "test-zebra", label: () => label, group: "View", run: () => {},
    availability: () => (enabled ? { enabled: true } : { enabled: false, reason: "No zebras here" })
  });
  try {
    assert.deepEqual(listed("zebra"), [{ group: "View", id: "test-zebra", label: "Zebra stripes", why: "" }]);
    label = "Zebra spots";
    enabled = false;
    assert.deepEqual(listed("zebra"), [{ group: "View", id: "test-zebra", label: "Zebra spots", why: "No zebras here" }]);
  } finally {
    off();
  }
});

test("over the New Tab page an empty search lists only what can run there; a search still shows why the rest cannot", () => {
  const overNewTab = fakeScreen({ newtab: true, prompter: true }).screen;
  const offs = [
    appActions.register({ id: "test-zebra-open", label: "Open zebra", group: "File", run: () => {} }),
    appActions.register({ id: "test-zebra-blocked", label: "Zebra stripes", group: "View", run: () => {}, availability: () => availableUnless(["newtab"], overNewTab()) }),
    appActions.register({ id: "test-zebra-behind", label: "Zebra prompter", group: "View", run: () => {}, availability: () => availableUnless(["prompter", "newtab"], overNewTab()) }),
    appActions.register({ id: "test-zebra-other", label: "Zebra spots", group: "View", run: () => {}, availability: () => ({ enabled: false, reason: "No zebras here" }) })
  ];
  try {
    const idle = listed("").map((l) => l.id).filter((id) => id.startsWith("test-zebra"));
    assert.deepEqual(idle, ["test-zebra-open", "test-zebra-other"]);
    const blocked = availableUnless(["newtab"], overNewTab()).reason;
    assert.deepEqual(listed("zebra").map((l) => [l.id, l.why]).sort(), [
      ["test-zebra-behind", blocked],
      ["test-zebra-blocked", blocked],
      ["test-zebra-open", ""],
      ["test-zebra-other", "No zebras here"]
    ]);
  } finally {
    for (const off of offs) off();
  }
});

test("the command menu does not list itself, nor an action that asks not to be listed", () => {
  const offs = [
    appActions.register({ id: "command-menu", label: "Search commands… zebra", group: "File", run: () => {} }),
    appActions.register({ id: "test-hidden", label: "Hidden zebra", group: "View", availability: () => ({ enabled: true, visible: false }), run: () => {} })
  ];
  try {
    assert.deepEqual(listed("zebra"), []);
  } finally {
    for (const off of offs) off();
  }
});
