import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FIRST_LOAD_INTERRUPTED_MESSAGE, MERGE_TOO_LARGE_MESSAGE, createCollaborationState, localWriteErrorMessage
} from "../../../src/application/collaboration/state.ts";
import type { Home } from "../../../src/application/location/document-location.ts";
import type { PreferenceName } from "../../../src/application/preferences/preferences.ts";
import { SHARED_CALM_HOLD_MS, mountSaveStatus } from "../../../src/features/title/save-status.ts";
import { createSharedBanners } from "../../../src/features/title/shared-banners.ts";
import { mountFileCopyBanner } from "../../../src/features/collaboration/file-copy-banner.ts";
import { fakeFileCopy, fakeNotices, fakeOpenBoxes, fakeSaveState } from "../fakes.ts";
import { viewHarness } from "../view-harness.ts";

const FORBIDDEN_SERVER_CLAIM = /saved\s+(to|on)\s+(the\s+)?(server|relay)/i;

function setup(isDesktop = false) {
  const h = viewHarness();
  const realm = globalThis as unknown as Record<string, unknown>;
  const prevWindow = realm.window;
  const prevDocument = realm.document;
  realm.window = h.window;
  realm.document = h.document;

  const collab = createCollaborationState();
  const save = fakeSaveState({ unsaved: false, busy: false });
  const openBoxes = fakeOpenBoxes();
  const notices = fakeNotices();
  const actions: string[] = [];

  const status = mountSaveStatus({
    saves: save.saves,
    openBoxes: openBoxes.boxes,
    autoSave: { policy: () => ({ halted: () => "", enabled: () => true }), target: () => "file" },
    place: { home: () => ({ kind: "file", handle: { name: "pilot.splitpage" } }) as Home },
    preferences: { clock: () => "24", nameOf: () => "clock" as PreferenceName },
    notices: notices.notices,
    drafts: { noteChange: () => {} },
    identity: { sync: () => {} },
    collaboration: collab
  });

  const banners = createSharedBanners(h.window, {
    collaboration: collab,
    isDesktop,
    reload: () => { actions.push("reload"); },
    exportCopy: () => { actions.push("exportCopy"); },
    leave: () => { actions.push("leave"); }
  });

  const stopCollab = collab.onChange(() => {
    status.listeners().collaboration?.();
    banners.sync();
  });

  return {
    ...h,
    collab,
    status,
    openBoxes,
    banners,
    actions,
    cleanup() {
      stopCollab();
      banners.dispose();
      status.dispose();
      realm.window = prevWindow;
      realm.document = prevDocument;
      h.window.close();
    }
  };
}

test("a browser can export before refreshing an outdated shared script", t => {
  const h = setup();
  t.after(h.cleanup);
  h.collab.enter({ localPending: true });
  h.collab.setRefusal("unsupported-version");
  assert.equal(h.el("collab-access-banner").hidden, false);
  assert.equal(h.el("collab-access-title").textContent, "Splitpage was updated");
  assert.equal(h.el("collab-access-text").textContent, "Refresh to continue syncing. Your copy on this device is still readable.");
  const refresh = h.el("collab-access-refresh");
  assert.equal(refresh.hidden, false);
  assert.equal(refresh.textContent, "Refresh");
  h.fire(h.el("collab-access-export"), "click");
  h.fire(refresh, "click");
  h.fire(h.el("collab-access-leave"), "click");
  assert.deepEqual(h.actions, ["exportCopy", "reload", "leave"]);

  h.collab.setRefusal("script-deleted");
  assert.equal(refresh.hidden, true);
  assert.equal(h.el("collab-access-title").textContent, "Access removed · local work kept");
  assert.match(h.el("collab-access-text").textContent ?? "", /deleted or is no longer available/);
});

test("a late relay update keeps the guidance to reopen the shared script", t => {
  const h = setup();
  t.after(h.cleanup);
  h.collab.enter();
  h.collab.requireReopen();
  const reopen = "Your access changed. Reopen this script to use it.";
  assert.equal(h.el("btn-save").title, reopen);
  h.collab.setRelay({ connected: false, firstSyncDone: false, pendingChangeCount: 0, serverSaved: false });
  assert.equal(h.el("btn-save").title, reopen);
  h.collab.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: true });
  assert.equal(h.el("btn-save").title, reopen);
});

test("desktop keeps the app update guidance without Refresh", t => {
  const h = setup(true);
  t.after(h.cleanup);
  h.collab.enter();
  h.collab.setRefusal("unsupported-version");
  assert.equal(h.el("collab-access-banner").hidden, false);
  assert.equal(h.el("collab-access-text").textContent,
    "This shared script needs a newer version of Splitpage to sync. Your copy on this device is still readable — export a copy before leaving.");
  assert.equal(h.document.getElementById("collab-access-refresh"), null);
});

test("words still in an open box count as unsaved in a shared script, and a failure on this device comes first", t => {
  const h = setup();
  t.after(h.cleanup);
  h.collab.enter();
  const read = () => ["data-status", "data-dirty", "data-state", "data-actionable"].map(name => h.el("btn-save").getAttribute(name));
  h.openBoxes.state.open = true;
  h.status.listeners().save("change");
  assert.deepEqual(read(), ["Unsaved changes", "true", "pending", "false"]);
  assert.equal(h.el("btn-save").title, "The words in an open box are not in the script yet. Leave the box or press Save to add them.");
  h.collab.setLocalWriteError({ reason: "failed", message: "disk full" });
  assert.equal(read()[0], "Could not save on this device");
  h.collab.setLocalWriteError(null);
  h.openBoxes.state.open = false;
  h.status.listeners().save("change");
  assert.notEqual(read()[0], "Unsaved changes");
  assert.equal(read()[1], "false");
});

test("a file copy banner mounted after the title stays actionable in Writer", async t => {
  Reflect.set(globalThis, "SPLITPAGE_COLLAB_UI", true);
  const h = setup();
  const copy = fakeFileCopy();
  const overwrite = t.mock.fn(async () => {});
  const dispose = mountFileCopyBanner({
    ...copy.reads, overwrite, retry: async () => {}, saveAs: async () => {}, stop: async () => {}
  });
  try {
    h.collab.enter();
    const writer = h.el("writer");
    writer.hidden = false;
    h.banners.sync();
    copy.set({ file: { name: "Pilot.splitpage", docId: "d" + "a".repeat(32), missing: 0 }, problem: "changed" });
    const banner = h.el("file-copy-banner");
    assert.equal(banner.hidden, false);
    assert.equal(banner.closest("#writer-banners")?.parentElement, writer);
    banner.querySelector<HTMLButtonElement>("button:not([hidden])")?.click();
    await Promise.resolve();
    assert.equal(overwrite.mock.callCount(), 1);
    writer.hidden = true;
    h.banners.sync();
    assert.equal(h.el("root").contains(banner), true);
  } finally {
    dispose();
    h.cleanup();
    Reflect.deleteProperty(globalThis, "SPLITPAGE_COLLAB_UI");
  }
});

test("shared save status mirrors every state on #btn-save, #save-status, and #writer-collab-status", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = setup();
  try {
    const btn = h.document.getElementById("btn-save") as HTMLButtonElement;
    const line = h.el("save-status");
    const wrBtn = h.document.getElementById("writer-collab-status") as HTMLButtonElement;

    h.status.refresh();
    assert.equal(wrBtn.hidden, true);
    assert.equal(btn.hasAttribute("data-shared"), false);

    const cases: { run: () => void; label: string; state: string; actionable: boolean; heldAfterServerSave?: true }[] = [
      {
        run: () => h.collab.enter({ localPending: true, relay: { connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false } }),
        label: "Saving on this device…", state: "busy", actionable: false
      },
      {
        run: () => h.collab.setLocalPending(false),
        label: "Saved on this device", state: "ok", actionable: false
      },
      {
        run: () => h.collab.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: true }),
        label: "Saved to server", state: "ok", actionable: false
      },
      {
        run: () => h.collab.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 2, serverSaved: false }),
        label: "Saved on this device · syncing", state: "pending", actionable: false, heldAfterServerSave: true
      },
      {
        run: () => {
          h.collab.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false });
          h.collab.setPictures({ checking: 0, uploading: 1, downloading: 0 });
        },
        label: "Saved on this device · uploading pictures", state: "pending", actionable: false
      },
      {
        run: () => {
          h.collab.setPictures({ checking: 0, uploading: 0, downloading: 0 });
          h.collab.setRelay({ connected: false, firstSyncDone: false, pendingChangeCount: 0, serverSaved: false });
        },
        label: "Offline · saved on this device", state: "warn", actionable: false
      },
      {
        run: () => h.collab.setLocalWriteError({ reason: "quota", message: localWriteErrorMessage("quota"), code: "quota" }),
        label: "Could not save on this device", state: "warn", actionable: true
      },
      {
        run: () => {
          h.collab.setLocalWriteError(null);
          h.collab.setMergeTooLarge(MERGE_TOO_LARGE_MESSAGE);
        },
        label: "Too large to sync · local work kept", state: "warn", actionable: true
      },
      {
        run: () => {
          h.collab.enter({ relay: { connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false } });
          h.collab.setRefusal("access-removed");
        },
        label: "Access removed · local work kept", state: "warn", actionable: true
      }
    ];

    for (const c of cases) {
      c.run();
      if (c.heldAfterServerSave) {
        assert.equal(btn.textContent, "Saved to server");
        t.mock.timers.tick(SHARED_CALM_HOLD_MS);
      }
      assert.equal(btn.textContent, c.label);
      assert.equal(btn.getAttribute("data-status"), c.label);
      assert.equal(btn.getAttribute("data-state"), c.state);
      assert.equal(btn.getAttribute("data-actionable"), String(c.actionable));
      assert.equal(btn.getAttribute("data-shared"), "true");
      assert.equal(btn.disabled, !c.actionable);
      assert.equal(line.textContent, c.label);
      assert.equal(line.className, "save-status is-" + c.state);
      assert.equal(wrBtn.hidden, false);
      assert.equal(wrBtn.querySelector(".writer-collab-label")?.textContent, c.label);
      assert.equal(wrBtn.getAttribute("data-state"), c.state);
      assert.equal(wrBtn.getAttribute("data-actionable"), String(c.actionable));
      assert.equal(wrBtn.disabled, !c.actionable);
      const claimsServerSave = FORBIDDEN_SERVER_CLAIM.test(btn.textContent ?? "");
      assert.equal(claimsServerSave, c.label === "Saved to server");
      if (claimsServerSave) assert.equal(h.collab.snapshot().relay.serverSaved, true);
      assert.equal(FORBIDDEN_SERVER_CLAIM.test(btn.title), false);
    }

    h.collab.leave();
    assert.equal(wrBtn.hidden, true);
    assert.equal(btn.hasAttribute("data-shared"), false);
  } finally {
    h.cleanup();
  }
});

test("save failure, access removed, and merge-too-large banners open, dismiss, re-open, and stay visible inside Writer", () => {
  const h = setup();
  try {
    const writer = h.el("writer");
    const writerScroll = h.el("writer-scroll");
    const saveErrorBanner = h.el("save-error-banner");
    const accessBanner = h.el("collab-access-banner");
    const sizeBanner = h.el("collab-size-banner");
    const wrStatus = h.el("writer-collab-status");

    h.collab.enter({ relay: { connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false } });

    writer.hidden = false;
    h.banners.sync();
    h.collab.setLocalWriteError({ reason: "quota", message: localWriteErrorMessage("quota"), code: "quota" });
    assert.equal(saveErrorBanner.hidden, false);
    assert.equal(writer.contains(saveErrorBanner), true);
    assert.equal(saveErrorBanner.closest("#writer-banners")?.nextElementSibling, writerScroll);
    assert.match(h.el("save-error-text").textContent ?? "", /storage space/i);

    saveErrorBanner.hidden = true;
    h.fire(wrStatus, "click");
    assert.equal(saveErrorBanner.hidden, false);
    assert.equal(writer.contains(saveErrorBanner), true);

    h.collab.setLocalWriteError(null);
    assert.equal(saveErrorBanner.hidden, true);

    h.collab.setRefusal("invitation-revoked");
    assert.equal(accessBanner.hidden, false);
    assert.equal(writer.contains(accessBanner), true);
    h.fire(h.el("collab-access-dismiss"), "click");
    assert.equal(accessBanner.hidden, true);
    h.banners.openRecovery();
    assert.equal(accessBanner.hidden, false);
    h.fire(h.el("collab-access-export"), "click");
    h.fire(h.el("collab-access-leave"), "click");
    assert.deepEqual(h.actions, ["exportCopy", "leave"]);

    h.actions.length = 0;
    h.collab.enter({ relay: { connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false } });
    assert.equal(accessBanner.hidden, true);
    h.collab.setMergeTooLarge(MERGE_TOO_LARGE_MESSAGE);
    assert.equal(sizeBanner.hidden, false);
    assert.equal(writer.contains(sizeBanner), true);
    assert.equal(h.el("collab-size-text").textContent, MERGE_TOO_LARGE_MESSAGE);
    h.fire(h.el("collab-size-export"), "click");
    h.fire(h.el("collab-size-leave"), "click");
    assert.deepEqual(h.actions, ["exportCopy", "leave"]);

    writer.hidden = true;
    h.banners.sync();
    assert.equal(writer.contains(sizeBanner), false);
    assert.equal(h.el("root").contains(sizeBanner), true);

    h.actions.length = 0;
    h.collab.enter({ relay: { connected: true, firstSyncDone: false, pendingChangeCount: 0, serverSaved: false } });
    assert.equal(accessBanner.hidden, true);
    h.collab.setConnectionProblem(FIRST_LOAD_INTERRUPTED_MESSAGE);
    assert.equal(accessBanner.hidden, false);
    assert.equal(sizeBanner.hidden, true);
    assert.equal(h.el("collab-access-title").textContent, "Offline · local work kept");
    assert.equal(h.el("collab-access-text").textContent, FIRST_LOAD_INTERRUPTED_MESSAGE);
    h.fire(h.el("collab-access-dismiss"), "click");
    assert.equal(accessBanner.hidden, true);
    h.banners.openRecovery();
    assert.equal(accessBanner.hidden, false);
    h.fire(h.el("collab-access-export"), "click");
    assert.deepEqual(h.actions, ["exportCopy"]);

    h.collab.leave();
    assert.equal(sizeBanner.hidden, true);
    assert.equal(accessBanner.hidden, true);
    assert.equal(saveErrorBanner.hidden, true);
  } finally {
    h.cleanup();
  }
});

test("dismissing a banner in Writer puts focus on the Shared button, not on the status in Writer's hidden bar", () => {
  Reflect.set(globalThis, "SPLITPAGE_COLLAB_UI", true);
  const h = setup();
  try {
    const pill = h.document.createElement("button");
    pill.id = "shared-pill";
    h.document.body.append(pill);
    h.collab.enter({ relay: { connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false } });
    h.el("writer").hidden = false;
    h.banners.sync();
    h.collab.setRefusal("invitation-revoked");
    const dismiss = h.el("collab-access-dismiss");
    dismiss.focus();
    h.fire(dismiss, "click");
    assert.equal(h.document.activeElement, pill);
  } finally {
    h.cleanup();
    Reflect.deleteProperty(globalThis, "SPLITPAGE_COLLAB_UI");
  }
});

test("entering shared mode hides any stale standalone save-error banner and derived view deduplicates unchanged repaints", () => {
  const h = setup();
  try {
    const saveErrorBanner = h.el("save-error-banner");
    const btn = h.document.getElementById("btn-save") as HTMLButtonElement;
    saveErrorBanner.hidden = false;
    h.el("save-error-text").textContent = "Stale standalone failure";

    h.collab.enter({ relay: { connected: true, firstSyncDone: true, pendingChangeCount: 1, serverSaved: false } });
    assert.equal(saveErrorBanner.hidden, true);
    assert.equal(btn.textContent, "Saved on this device · syncing");

    let mutations = 0;
    const origSetAttribute = btn.setAttribute.bind(btn);
    btn.setAttribute = (...args: [string, string]) => { mutations++; origSetAttribute(...args); };
    h.collab.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 2, serverSaved: false });
    h.collab.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 3, serverSaved: false });
    assert.equal(mutations, 0);
  } finally {
    h.cleanup();
  }
});

const SERVER_SAVED = { connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: true };

function shownLabels(h: ReturnType<typeof setup>) {
  return [
    h.el("btn-save").textContent,
    h.el("btn-save").getAttribute("data-status"),
    h.el("save-status").textContent,
    h.el("writer-collab-status").querySelector(".writer-collab-label")?.textContent
  ];
}

function assertShown(h: ReturnType<typeof setup>, label: string) {
  assert.deepEqual(shownLabels(h), [label, label, label, label]);
}

test("a keystroke's quick local save and relay sync keeps Saved to server on screen, with the dirty mark live", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = setup();
  try {
    const btn = h.el("btn-save");
    h.collab.enter({ relay: SERVER_SAVED });
    assertShown(h, "Saved to server");
    assert.equal(btn.getAttribute("data-state"), "ok");
    const painted: string[] = [];
    const origSetAttribute = btn.setAttribute.bind(btn);
    btn.setAttribute = (name: string, value: string) => { if (name === "data-status") painted.push(value); origSetAttribute(name, value); };

    h.collab.setLocalPending(true);
    assertShown(h, "Saved to server");
    assert.equal(btn.getAttribute("data-dirty"), "true");
    t.mock.timers.tick(100);
    h.collab.setLocalPending(false);
    h.collab.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 1, serverSaved: false });
    assertShown(h, "Saved to server");
    assert.equal(btn.getAttribute("data-dirty"), "false");
    t.mock.timers.tick(100);
    h.collab.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false });
    assertShown(h, "Saved to server");
    t.mock.timers.tick(100);
    h.collab.setRelay(SERVER_SAVED);
    t.mock.timers.tick(SHARED_CALM_HOLD_MS * 3);
    assertShown(h, "Saved to server");
    assert.equal(btn.getAttribute("data-state"), "ok");
    assert.equal(btn.getAttribute("data-dirty"), "false");
    assert.deepEqual(painted, []);

    h.collab.setLocalPending(true);
    h.status.dispose();
    t.mock.timers.tick(SHARED_CALM_HOLD_MS * 3);
    assert.deepEqual(painted, []);
    assert.equal(btn.textContent, "Saved to server");
  } finally {
    h.cleanup();
  }
});

test("leaving shared mode during a held keystroke drops the hold", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = setup();
  try {
    h.collab.enter({ relay: SERVER_SAVED });
    h.collab.setLocalPending(true);
    h.collab.leave();
    const local = h.el("btn-save").textContent;
    assert.notEqual(local, "Saved to server");
    t.mock.timers.tick(SHARED_CALM_HOLD_MS * 3);
    assert.equal(h.el("btn-save").textContent, local);
    assert.equal(h.el("btn-save").hasAttribute("data-shared"), false);
    assert.equal(h.el("writer-collab-status").hidden, true);
  } finally {
    h.cleanup();
  }
});

test("a save or sync slower than the hold shows Saving on this device and syncing", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = setup();
  try {
    const btn = h.el("btn-save");
    h.collab.enter({ relay: SERVER_SAVED });
    h.collab.setLocalPending(true);
    t.mock.timers.tick(SHARED_CALM_HOLD_MS - 1);
    assertShown(h, "Saved to server");
    t.mock.timers.tick(1);
    assertShown(h, "Saving on this device…");
    assert.equal(btn.getAttribute("data-state"), "busy");
    assert.equal(btn.getAttribute("data-dirty"), "true");

    h.collab.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 1, serverSaved: false });
    h.collab.setLocalPending(false);
    assertShown(h, "Saved on this device · syncing");
    assert.equal(btn.getAttribute("data-state"), "pending");
    h.collab.setRelay(SERVER_SAVED);
    assertShown(h, "Saved to server");

    h.collab.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 2, serverSaved: false });
    assertShown(h, "Saved to server");
    t.mock.timers.tick(SHARED_CALM_HOLD_MS);
    assertShown(h, "Saved on this device · syncing");
  } finally {
    h.cleanup();
  }
});

test("errors, offline, picture uploads and actionable states paint at once, even during a hold", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = setup();
  try {
    const btn = h.el("btn-save");
    const immediate: { run: () => void; label: string; state: string; actionable: boolean }[] = [
      {
        run: () => h.collab.setRelay({ connected: false, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false }),
        label: "Offline · saved on this device", state: "warn", actionable: false
      },
      {
        run: () => h.collab.setLocalWriteError({ reason: "quota", message: localWriteErrorMessage("quota"), code: "quota" }),
        label: "Could not save on this device", state: "warn", actionable: true
      },
      {
        run: () => {
          h.collab.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false });
          h.collab.setPictures({ checking: 0, uploading: 1, downloading: 0 });
        },
        label: "Saved on this device · uploading pictures", state: "pending", actionable: false
      },
      {
        run: () => h.collab.setMergeTooLarge(MERGE_TOO_LARGE_MESSAGE),
        label: "Too large to sync · local work kept", state: "warn", actionable: true
      },
      {
        run: () => h.collab.setRefusal("access-removed"),
        label: "Access removed · local work kept", state: "warn", actionable: true
      },
      {
        run: () => h.collab.setConnectionProblem(FIRST_LOAD_INTERRUPTED_MESSAGE),
        label: "Offline · local work kept", state: "warn", actionable: true
      }
    ];
    for (const duringHold of [false, true]) {
      for (const c of immediate) {
        h.collab.enter({ relay: SERVER_SAVED });
        assertShown(h, "Saved to server");
        if (duringHold) {
          h.collab.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 1, serverSaved: false });
          assertShown(h, "Saved to server");
        }
        c.run();
        assertShown(h, c.label);
        assert.equal(btn.getAttribute("data-state"), c.state);
        assert.equal(btn.getAttribute("data-actionable"), String(c.actionable));
        t.mock.timers.tick(SHARED_CALM_HOLD_MS * 3);
        assertShown(h, c.label);
        h.collab.leave();
      }
    }
  } finally {
    h.cleanup();
  }
});
