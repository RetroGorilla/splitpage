import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../../../src/core/migrate.ts";
import { removeGallerySlot, rowSlots, setVideoThumbnail, videoLinkKey } from "../../../src/core/document/gallery.ts";
import type { ImageRef } from "../../../src/core/document/ports.ts";
import type { GalleryOverlayPorts } from "../../../src/features/gallery/ports.ts";
import { startGalleryOverlay as mountOverlay, announceGalleryEdit, closeGalleryOverlay, openGalleryOverlay, refreshGalleryOverlay } from "../../../src/features/gallery/overlay.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fakeActions, fakeDocument, fakeNotices, fakeOwnership, fakePreferenceChanges } from "../fakes.ts";
import { fakeFade } from "../fake-fade.ts";

const MODAL = '<div id="gallery-modal" hidden><h2 id="gallery-title"></h2><p id="gallery-summary"></p>' +
  '<button id="gallery-close"></button><div id="gallery-body"></div>' +
  '<div id="gallery-zoom" hidden><div id="gallery-zoom-stage"></div><p id="gallery-zoom-info"></p><button id="gallery-zoom-close"></button></div></div>' +
  '<div id="rows"></div>';

const standaloneMedia: GalleryOverlayPorts["sharedMedia"] = { active: () => false, request: () => null };

function setup(desktop = false, sharedMedia = standaloneMedia, links: unknown[] = [{ href: "https://example.com/clip", poster: true }]) {
  document.body.innerHTML = MODAL;
  const doc = migrateRows({ title: "Gallery", rows: [{ id: "r1", visualText: "", audioText: "", imageLinks: links }] }, fakeMigration().ports);
  const changes = fakePreferenceChanges();
  const edits: string[] = [];
  const picked: string[] = [];
  const ports: GalleryOverlayPorts = {
    document: fakeDocument(doc).document,
    notices: fakeNotices().notices,
    ownership: fakeOwnership().ownership,
    cells: { editGallery: (rowId, label) => { edits.push(rowId + ": " + label); return { changed: true, held: false }; } },
    undo: { hold: () => ({ allows: () => false, release: () => {} }), breakCoalescing: () => {}, last: () => null, undo: () => {} },
    actions: fakeActions().actions,
    changes: changes.changes,
    pickPicture: (rowId) => { picked.push(rowId); },
    render: { slotPictureHtml: () => "", badgeHtml: () => "" },
    video: { embedRefusal: () => "", playerSrc: () => null, thumbnailsAllowed: () => false, canFetchThumbnail: () => false, fetchThumbnail: () => Promise.resolve(null), hostLabel: () => "Link" },
    sessionVideos: { has: () => false, url: () => null },
    sharedMedia,
    desktop: () => desktop
  };
  return { owner: mountOverlay(ports), changes, edits, picked };
}

function press(act: string): void {
  const button = document.querySelector<HTMLElement>('#gallery-modal [data-gact="' + act + '"]');
  assert.ok(button, act + " is shown");
  button.click();
}

test("gallery overlay: opens over a scene's gallery read through the document port, and its add tile asks for a picture for that scene", () => {
  const { owner, picked } = setup();
  openGalleryOverlay("r1", 0, false);
  assert.equal(document.getElementById("gallery-modal")?.hidden, false);
  press("add");
  assert.deepEqual(picked, ["r1"]);
  closeGalleryOverlay();
  assert.equal(document.getElementById("gallery-modal")?.hidden, true);
  owner.dispose();
});

test("gallery overlay: closing stops the players at once and keeps the pictures until the fade ends", async () => {
  const { owner } = setup();
  openGalleryOverlay("r1", 0, false);
  const modal = document.getElementById("gallery-modal") as HTMLElement;
  const body = document.getElementById("gallery-body") as HTMLElement;
  const video = document.createElement("video");
  let paused = 0;
  video.pause = () => { paused++; };
  body.append(video, document.createElement("iframe"));
  const first = fakeFade(modal);
  closeGalleryOverlay();
  assert.deepEqual([modal.hidden, modal.inert, paused], [true, true, 1]);
  assert.equal(body.querySelector("video, iframe"), null);
  assert.ok(body.querySelector('[data-gact="add"]'), "the dialog keeps its size while it fades");
  openGalleryOverlay("r1", 0, false);
  await first.end();
  assert.deepEqual([modal.hidden, modal.inert], [false, false]);
  assert.ok(body.querySelector('[data-gact="add"]'), "a dialog opened again during the fade keeps its content");
  const second = fakeFade(modal);
  closeGalleryOverlay();
  await second.end();
  assert.equal(body.innerHTML, "");
  owner.dispose();
});

test("gallery overlay: a link's open button says where it opens, from the desktop port", () => {
  const title = (desktop: boolean): string | null | undefined => {
    const { owner } = setup(desktop);
    openGalleryOverlay("r1", 0, false);
    const text = document.querySelector('#gallery-modal [data-gact="open"]')?.getAttribute("title");
    closeGalleryOverlay();
    owner.dispose();
    return text;
  };
  assert.match(title(false) ?? "", / in a new tab$/);
  assert.match(title(true) ?? "", / in your web browser$/);
});

test("gallery overlay: remove edits the gallery through the cells port", () => {
  const { owner, edits } = setup();
  openGalleryOverlay("r1", 0, false);
  press("remove");
  assert.deepEqual(edits, ["r1: Video removed"]);
  closeGalleryOverlay();
  owner.dispose();
});

test("gallery overlay: dispose removes its listeners and its preference subscription", () => {
  const { owner, changes, picked } = setup();
  assert.equal(changes.listenerCount(), 1);
  openGalleryOverlay("r1", 0, false);
  owner.dispose();
  assert.equal(changes.listenerCount(), 0);
  document.querySelector<HTMLElement>('#gallery-modal [data-gact="add"]')?.click();
  assert.deepEqual(picked, []);
});

const YOUTUBE = "https://www.youtube.com/watch?v=aaaaaaaaaaa";
const PICTURE: ImageRef = { sha256: "a".repeat(64), mime: "image/jpeg", width: 480, height: 270 };

function retrySetup(fetchThumbnail: (href: string) => Promise<ImageRef | null>, row: Record<string, unknown> = { imageLinks: [{ href: YOUTUBE, poster: true }] }, canFetch = true) {
  document.body.innerHTML = MODAL;
  const doc = migrateRows({ title: "Gallery", rows: [{ id: "r1", visualText: "", audioText: "", ...row }] }, fakeMigration({ [PICTURE.sha256]: PICTURE }).ports);
  const notes = fakeNotices();
  const ports: GalleryOverlayPorts = {
    document: fakeDocument(doc).document,
    notices: notes.notices,
    ownership: fakeOwnership().ownership,
    cells: { editGallery: (rowId, _label, edit) => { const row = doc.rows.find((r) => r.id === rowId); return { changed: !!row && !!edit(row), held: false }; } },
    undo: { hold: () => ({ allows: () => false, release: () => {} }), breakCoalescing: () => {}, last: () => null, undo: () => {} },
    actions: fakeActions().actions,
    changes: fakePreferenceChanges().changes,
    pickPicture: () => {},
    render: { slotPictureHtml: () => "", badgeHtml: () => "" },
    video: { embedRefusal: () => "", playerSrc: () => null, thumbnailsAllowed: () => true, canFetchThumbnail: () => canFetch, fetchThumbnail, hostLabel: () => "YouTube" },
    sessionVideos: { has: () => false, url: () => null },
    sharedMedia: standaloneMedia,
    desktop: () => false
  };
  return { owner: mountOverlay(ports), doc, shown: notes.shown };
}

function settle(): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, 0); });
}

test("a shared desktop file goes from Locate to Open and returns to Locate when the file moves", async () => {
  const link = { name: "take.mp4", size: 12, poster: true };
  let available = false;
  const calls: unknown[] = [];
  const { owner } = setup(true, {
    active: () => true,
    request: () => async (operation, files) => {
      calls.push([operation, files]);
      if (operation === "locate") available = true;
      if (operation === "open") { available = false; return { outcome: "missing" }; }
      return { outcome: "ok", available: [available] };
    }
  }, [link]);
  openGalleryOverlay("r1");
  await settle();
  assert.match(document.querySelector(".scene-gallery-preview-caption")?.textContent ?? "", /take.mp4 · 12 bytes.*Not on this device/);
  press("media-locate");
  await settle();
  press("media-open");
  await settle();
  assert.equal(document.querySelector('[data-gact="media-locate"]')?.textContent, "Locate…");
  assert.ok(document.querySelector('[data-gact="media-folder"]'));
  const identity = [{ name: "take.mp4", size: 12 }];
  assert.deepEqual(calls, ["status", "locate", "status", "open", "status"].map(action => [action, identity]));
  closeGalleryOverlay();
  owner.dispose();
});

test("a shared file with only a name offers Locate and opens the confirmed file", async () => {
  const calls: unknown[] = [];
  let found = false;
  const { owner } = setup(true, {
    active: () => true,
    request: () => async (operation, files) => {
      calls.push([operation, files]);
      if (operation === "locate") found = true;
      return { outcome: "ok", available: [found] };
    }
  }, [{ name: "take.mp4", poster: true }]);
  openGalleryOverlay("r1");
  await settle();
  assert.equal(document.querySelector('[data-gact="media-locate"]')?.textContent, "Locate…");
  press("media-locate");
  await settle();
  assert.ok(document.querySelector('[data-gact="media-open"]'));
  assert.deepEqual(calls, ["status", "locate", "status"].map(operation => [operation, [{ name: "take.mp4" }]]));
  closeGalleryOverlay();
  owner.dispose();
});

test("a failed status reply or rejected request says the device could not be checked", async () => {
  for (const reject of [false, true]) {
    const { owner } = setup(true, {
      active: () => true,
      request: () => async () => {
        if (reject) throw new Error("Could not read media bindings");
        return { outcome: "failed" };
      }
    }, [{ name: "take.mp4", size: 12, poster: true }]);
    openGalleryOverlay("r1");
    await settle();
    const status = document.querySelector("[data-media-status]")?.textContent ?? "";
    assert.match(status, /^Could not check this device/);
    assert.doesNotMatch(status, /Not on this device/);
    closeGalleryOverlay();
    owner.dispose();
  }
});

test("gallery overlay: Retry thumbnail says nothing wrong when an automatic fetch added the thumbnail while it ran", async () => {
  let release: ((rec: ImageRef | null) => void) | null = null;
  const { owner, doc, shown } = retrySetup(() => new Promise((resolve) => { release = resolve; }));
  openGalleryOverlay("r1", 0, false);
  press("retry-thumb");
  const key = videoLinkKey({ href: YOUTUBE, poster: true });
  assert.equal(doc.rows[0] && setVideoThumbnail(doc.rows[0], key, PICTURE), true);
  (release as ((rec: ImageRef | null) => void) | null)?.(PICTURE);
  await settle();
  assert.deepEqual(shown, []);
  closeGalleryOverlay();
  owner.dispose();
});

const ANNOTATED: ImageRef = { sha256: "b".repeat(64), mime: "image/png", width: 480, height: 270 };

function heldSetup(row: Record<string, unknown>) {
  document.body.innerHTML = MODAL;
  const doc = migrateRows({ title: "Gallery", rows: [{ id: "r1", visualText: "", audioText: "", ...row }] },
    fakeMigration({ [PICTURE.sha256]: PICTURE, [ANNOTATED.sha256]: ANNOTATED }).ports);
  const notes = fakeNotices();
  const edits: string[] = [];
  const ports: GalleryOverlayPorts = {
    document: fakeDocument(doc).document,
    notices: notes.notices,
    ownership: fakeOwnership().ownership,
    cells: { editGallery: (rowId, label) => { edits.push(rowId + ": " + label); return { changed: false, held: true }; } },
    undo: { hold: () => ({ allows: () => false, release: () => {} }), breakCoalescing: () => {}, last: () => null, undo: () => {} },
    actions: fakeActions().actions,
    changes: fakePreferenceChanges().changes,
    pickPicture: () => {},
    render: { slotPictureHtml: () => "", badgeHtml: () => "" },
    video: { embedRefusal: () => "", playerSrc: () => null, thumbnailsAllowed: () => true, canFetchThumbnail: () => true, fetchThumbnail: () => Promise.resolve(PICTURE), hostLabel: () => "YouTube" },
    sessionVideos: { has: () => false, url: () => null },
    sharedMedia: standaloneMedia,
    desktop: () => false
  };
  return { owner: mountOverlay(ports), shown: notes.shown, edits };
}

test("gallery overlay: a Retry thumbnail the shared session holds adds no warning to the session's refusal", async () => {
  const { owner, shown, edits } = heldSetup({ imageLinks: [{ href: YOUTUBE, poster: true }] });
  openGalleryOverlay("r1", 0, false);
  press("retry-thumb");
  await settle();
  assert.deepEqual([edits, shown.map((n) => n.message)], [["r1: Thumbnail added"], []]);
  closeGalleryOverlay();
  owner.dispose();
});

test("gallery overlay: a Remove annotations the shared session holds adds no warning to the session's refusal", () => {
  const marks = [{ kind: "pen", color: "#e5383b", width: 0.01, points: [0.1, 0.1, 0.2, 0.2] }];
  const { owner, shown, edits } = heldSetup({ imageRef: ANNOTATED, imageAnnotation: { imageRef: PICTURE, marks } });
  openGalleryOverlay("r1", 0, false);
  press("unannotate");
  assert.deepEqual([edits, shown.map((n) => n.message)], [["r1: Annotations removed"], []]);
  closeGalleryOverlay();
  owner.dispose();
});

test("gallery overlay: Retry thumbnail still says it could not get one when none arrived", async () => {
  const { owner, shown } = retrySetup(() => Promise.resolve(null));
  openGalleryOverlay("r1", 0, false);
  press("retry-thumb");
  await settle();
  assert.equal(shown.length, 1);
  assert.match(shown[0]?.message ?? "", /Could not get this video/);
  closeGalleryOverlay();
  owner.dispose();
});

test("gallery overlay: a Dropbox link offers Retry thumbnail only where one can be fetched, and never a player", () => {
  const row = { imageLinks: [{ href: "https://www.dropbox.com/scl/fi/abcdefghij0123456789a/take.mp4?rlkey=klmnopqrst0123456789b", poster: true }] };
  for (const canFetch of [true, false]) {
    const { owner } = retrySetup(() => Promise.resolve(null), row, canFetch);
    openGalleryOverlay("r1", 0, false);
    assert.equal(!!document.querySelector('#gallery-modal [data-gact="retry-thumb"]'), canFetch);
    assert.equal(document.querySelector('#gallery-modal [data-gact="play"]'), null);
    closeGalleryOverlay();
    owner.dispose();
  }
});

test("gallery overlay: Retry thumbnail on a second link to the same video with a start time shares the first one's thumbnail", async () => {
  const timed = "https://youtu.be/aaaaaaaaaaa?t=90";
  const { owner, doc, shown } = retrySetup(() => Promise.resolve(PICTURE),
    { imageRef: PICTURE, imageLinks: [{ href: YOUTUBE, poster: true }], moreImages: [{ links: [{ href: timed, poster: true }] }] });
  openGalleryOverlay("r1", 1, false);
  press("retry-thumb");
  await settle();
  assert.deepEqual(shown, []);
  const more = doc.rows[0]?.["moreImages"] as { imageRef?: ImageRef }[];
  assert.equal(more[0]?.imageRef?.sha256, PICTURE.sha256);
  closeGalleryOverlay();
  owner.dispose();
});

test("gallery overlay: Retry thumbnail gives a video a thumbnail that is already a picture in the gallery, with no warning", async () => {
  const { owner, doc, shown } = retrySetup(() => Promise.resolve(PICTURE),
    { imageRef: PICTURE, moreImages: [{ links: [{ href: YOUTUBE, poster: true }] }] });
  openGalleryOverlay("r1", 1, false);
  press("retry-thumb");
  await settle();
  assert.deepEqual(shown, []);
  const more = doc.rows[0]?.["moreImages"] as { imageRef?: ImageRef }[];
  assert.equal(more[0]?.imageRef?.sha256, PICTURE.sha256);
  closeGalleryOverlay();
  owner.dispose();
});

const STILLS: ImageRef[] = ["1", "2", "3", "4", "5"].map((c) => ({ sha256: c.repeat(64), mime: "image/png", width: 40, height: 30 }));
const VIDEO = (n: number) => ({ links: [{ href: "https://vimeo.com/" + n, poster: true }] });

function mixedSetup() {
  document.body.innerHTML = MODAL;
  const doc = migrateRows({ title: "Gallery", rows: [{ id: "r1", visualText: "", audioText: "", imageRef: STILLS[0],
    moreImages: [{ imageRef: STILLS[1] }, VIDEO(2), { imageRef: STILLS[2] }, VIDEO(4), { imageRef: STILLS[3] }, VIDEO(6), { imageRef: STILLS[4] }] }] },
  fakeMigration(Object.fromEntries(STILLS.map((p) => [p.sha256, p]))).ports);
  const row = doc.rows[0] as unknown as Record<string, unknown>;
  const edits: string[] = [];
  const ports: GalleryOverlayPorts = {
    document: fakeDocument(doc).document,
    notices: fakeNotices().notices,
    ownership: fakeOwnership().ownership,
    cells: { editGallery: (_rowId, label, edit) => {
      const changed = !!edit(row as unknown as Parameters<typeof edit>[0]);
      if (changed) edits.push(label);
      return { changed, held: false };
    } },
    undo: { hold: () => ({ allows: () => false, release: () => {} }), breakCoalescing: () => {}, last: () => null, undo: () => {} },
    actions: fakeActions().actions,
    changes: fakePreferenceChanges().changes,
    pickPicture: () => {},
    render: { slotPictureHtml: () => "", badgeHtml: () => "" },
    video: { embedRefusal: () => "", playerSrc: () => null, thumbnailsAllowed: () => false, canFetchThumbnail: () => true, fetchThumbnail: () => Promise.resolve(null), hostLabel: () => "Vimeo" },
    sessionVideos: { has: () => false, url: () => null },
    sharedMedia: standaloneMedia,
    desktop: () => false
  };
  return { owner: mountOverlay(ports), row, edits };
}

function videoOrder(row: Record<string, unknown>): string[] {
  return ((row.moreImages ?? []) as { links?: { href?: string }[] }[]).flatMap((item) => (item.links ?? []).map((link) => link.href?.slice(-1) ?? ""));
}

test("an open gallery keeps the selected and dragged pictures when an earlier picture is removed", () => {
  const selected = mixedSetup();
  openGalleryOverlay("r1", 5);
  removeGallerySlot(selected.row, 1);
  refreshGalleryOverlay();
  press("remove");
  const remaining = rowSlots(selected.row).flatMap(slot => slot.ref ? [slot.ref.sha256] : []);
  closeGalleryOverlay();
  selected.owner.dispose();

  const dragged = mixedSetup();
  openGalleryOverlay("r1");
  document.querySelector('#gallery-modal [data-slot="5"]')?.dispatchEvent(new window.Event("dragstart", { bubbles: true }));
  removeGallerySlot(dragged.row, 1);
  document.querySelector('#gallery-modal [data-slot="3"]')?.dispatchEvent(new window.Event("drop", { bubbles: true, cancelable: true }));
  const order = rowSlots(dragged.row).flatMap(slot => slot.ref ? [slot.ref.sha256] : []);
  closeGalleryOverlay();
  dragged.owner.dispose();

  assert.deepEqual(remaining, [STILLS[0]?.sha256, STILLS[2]?.sha256, STILLS[4]?.sha256]);
  assert.deepEqual(order, [STILLS[0]?.sha256, STILLS[3]?.sha256, STILLS[2]?.sha256, STILLS[4]?.sha256]);
});

function keydown(key: string, shiftKey = false): void {
  (document.activeElement ?? document.getElementById("gallery-modal"))?.dispatchEvent(new window.KeyboardEvent("keydown", { key, shiftKey, bubbles: true }));
}

test("gallery overlay: removing an item selects the one before it in the shown list, or the next when it was the first, in both views (#1894)", () => {
  const removeThenSelected = (videosOnly: boolean, slot: number): string | undefined => {
    const { owner } = mixedSetup();
    openGalleryOverlay("r1", slot, videosOnly);
    press("remove");
    const picked = document.querySelector("#gallery-modal .scene-gallery-grid-tile.is-selected")?.getAttribute("aria-label") ?? undefined;
    closeGalleryOverlay();
    owner.dispose();
    return picked;
  };
  assert.match(removeThenSelected(false, 3) ?? "", /^Video 3: .*2$/, "all items: the item before");
  assert.match(removeThenSelected(false, 0) ?? "", /^Picture 1$/, "all items: the new first when the first went");
  assert.match(removeThenSelected(true, 4) ?? "", /^Video 3: .*2$/, "videos only: the video before");
  assert.match(removeThenSelected(true, 6) ?? "", /^Video 5: .*4$/, "videos only: the video before the last");
  assert.match(removeThenSelected(true, 2) ?? "", /^Video 4: .*4$/, "videos only: the next video when the first went");
});

test("gallery overlay: in the videos-only view Shift+arrow moves a video past its neighbour as a drag onto it does, one edit each (#1894)", () => {
  const dragged = mixedSetup();
  openGalleryOverlay("r1", 2, true);
  const from = document.querySelector('#gallery-modal [data-slot="2"]');
  const onto = document.querySelector('#gallery-modal [data-slot="4"]');
  from?.dispatchEvent(new window.Event("dragstart", { bubbles: true }));
  onto?.dispatchEvent(new window.Event("drop", { bubbles: true, cancelable: true }));
  const afterDrag = JSON.stringify(dragged.row.moreImages);
  assert.deepEqual(videoOrder(dragged.row), ["4", "2", "6"]);
  closeGalleryOverlay();
  dragged.owner.dispose();

  const { owner, row, edits } = mixedSetup();
  openGalleryOverlay("r1", 2, true);
  document.querySelector<HTMLElement>("#gallery-modal .scene-gallery-grid-tile.is-selected")?.focus();
  keydown("ArrowRight", true);
  assert.equal(JSON.stringify(row.moreImages), afterDrag, "Shift+Right is the drag onto the next video");
  assert.equal(edits.length, 1);
  assert.equal(document.querySelector("#gallery-modal .scene-gallery-grid-tile.is-selected")?.getAttribute("data-slot"), "4", "the moved video stays selected");
  keydown("ArrowRight", true);
  assert.deepEqual(videoOrder(row), ["4", "6", "2"]);
  keydown("ArrowRight", true);
  assert.deepEqual([videoOrder(row), edits.length], [["4", "6", "2"], 2], "nothing past the last video");
  keydown("ArrowLeft", true);
  keydown("ArrowLeft", true);
  assert.deepEqual([videoOrder(row), edits.length], [["2", "4", "6"], 4]);
  keydown("ArrowLeft", true);
  assert.deepEqual([videoOrder(row), edits.length], [["2", "4", "6"], 4], "nothing before the first video");
  closeGalleryOverlay();
  owner.dispose();
});

const PICTURES: ImageRef[] = ["1", "2", "3", "4"].map((c) => ({ sha256: c.repeat(64), mime: "image/png", width: 40, height: 30 }));

function undoableSetup(videosOnly = false) {
  document.body.innerHTML = MODAL + '<div id="toast-host"><button class="toast-action">Undo</button></div>';
  const doc = migrateRows({ title: "Gallery", rows: [{ id: "r1", visualText: "", audioText: "", imageRef: PICTURES[0],
    moreImages: [{ imageRef: PICTURES[1] }, { links: [{ href: "https://vimeo.com/2", poster: true }] }, { imageRef: PICTURES[2] },
      { links: [{ href: "https://vimeo.com/4", poster: true }] }, { imageRef: PICTURES[3] }] }] },
  fakeMigration(Object.fromEntries(PICTURES.map((p) => [p.sha256, p]))).ports);
  const row = doc.rows[0] as unknown as Record<string, unknown>;
  const entries: { readonly before: string }[] = [];
  const notes = fakeNotices();
  const ports: GalleryOverlayPorts = {
    document: fakeDocument(doc).document,
    notices: notes.notices,
    ownership: fakeOwnership().ownership,
    cells: { editGallery: (_rowId, label, edit) => {
      const before = entries[entries.length - 1];
      const saved = JSON.stringify(row);
      const changed = !!edit(row as unknown as Parameters<typeof edit>[0]);
      if (changed) entries.push({ before: saved });
      announceGalleryEdit(label, before);
      return { changed, held: false };
    } },
    undo: { hold: () => ({ allows: () => false, release: () => {} }), breakCoalescing: () => {}, last: () => entries[entries.length - 1] ?? null, undo: () => {
      const entry = entries.pop();
      if (!entry) return;
      for (const key of Object.keys(row)) Reflect.deleteProperty(row, key);
      Object.assign(row, JSON.parse(entry.before));
    } },
    actions: fakeActions().actions,
    changes: fakePreferenceChanges().changes,
    pickPicture: () => {},
    render: { slotPictureHtml: () => "", badgeHtml: () => "" },
    video: { embedRefusal: () => "", playerSrc: () => null, thumbnailsAllowed: () => false, canFetchThumbnail: () => true, fetchThumbnail: () => Promise.resolve(null), hostLabel: () => "Vimeo" },
    sessionVideos: { has: () => false, url: () => null },
    sharedMedia: standaloneMedia,
    desktop: () => false
  };
  const owner = mountOverlay(ports);
  openGalleryOverlay("r1", videosOnly ? 2 : 0, videosOnly);
  function clickToastAction(index = notes.shown.length - 1): void {
    const toast = notes.shown[index];
    assert.ok(toast?.action, "the toast has an action");
    document.querySelector<HTMLElement>("#toast-host .toast-action")?.focus();
    toast.action();
  }
  return { owner, shown: notes.shown, row, clickToastAction };
}

function focusedTile(): string | null {
  const active = document.activeElement;
  const modal = document.getElementById("gallery-modal");
  return active && modal?.contains(active) && active.classList.contains("scene-gallery-grid-tile") ? active.getAttribute("data-slot") : null;
}

function selectedTile(): string | null | undefined {
  return document.querySelector("#gallery-modal .scene-gallery-grid-tile.is-selected")?.getAttribute("data-slot");
}

test("gallery overlay: a toast's Undo used with the gallery open puts focus back on the tile the undo restored (#1894)", () => {
  const { owner, shown, clickToastAction } = undoableSetup();
  document.querySelector<HTMLElement>('#gallery-modal [data-slot="3"]')?.click();
  press("remove");
  assert.equal(shown[shown.length - 1]?.message, "Picture removed");
  clickToastAction();
  assert.equal(focusedTile(), "3", "focus is on the restored tile inside the dialog");
  assert.equal(selectedTile(), "3");
  document.activeElement?.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  assert.equal(selectedTile(), "4", "the arrow keys work straight away");
  closeGalleryOverlay();
  owner.dispose();
});

test("gallery overlay: a toast's Undo that finds a later edit still returns focus to the current tile (#1894)", () => {
  const { owner, shown, clickToastAction } = undoableSetup();
  document.querySelector<HTMLElement>('#gallery-modal [data-slot="1"]')?.click();
  press("remove");
  const removed = shown.length - 1;
  document.querySelector<HTMLElement>('#gallery-modal [data-slot="2"]')?.click();
  press("cover");
  assert.equal(shown[shown.length - 1]?.message, "Made the cover");
  clickToastAction(removed);
  assert.match(shown[shown.length - 1]?.message ?? "", /^Something else has changed since/);
  assert.equal(focusedTile(), selectedTile());
  assert.notEqual(focusedTile(), null);
  closeGalleryOverlay();
  owner.dispose();
});

const ORIGINALS: ImageRef[] = ["1", "2", "3", "4"].map((c) => ({ sha256: c.repeat(64), mime: "image/png", width: 40, height: 30 }));
const FLATS: ImageRef[] = ["a", "b", "c", "d"].map((c) => ({ sha256: c.repeat(64), mime: "image/png", width: 40, height: 30 }));
const MARKS = [{ kind: "pen", color: "#e5383b", width: 0.01, points: [0.1, 0.1, 0.2, 0.2] }];

function annotatedSetup(refreshOnEdit = false) {
  document.body.innerHTML = MODAL;
  const known = Object.fromEntries([...ORIGINALS, ...FLATS].map((p) => [p.sha256, p]));
  const doc = migrateRows({ title: "Gallery", rows: [{ id: "r1", visualText: "", audioText: "",
    imageRef: FLATS[0], imageAnnotation: { imageRef: ORIGINALS[0], marks: MARKS },
    moreImages: [1, 2, 3].map((i) => ({ imageRef: FLATS[i], annotation: { imageRef: ORIGINALS[i], marks: MARKS } })) }] },
  fakeMigration(known).ports);
  const row = doc.rows[0] as unknown as Record<string, unknown>;
  const notes = fakeNotices();
  const edits: string[] = [];
  const ports: GalleryOverlayPorts = {
    document: fakeDocument(doc).document,
    notices: notes.notices,
    ownership: fakeOwnership().ownership,
    cells: { editGallery: (_rowId, label, edit) => {
      const changed = !!edit(row as unknown as Parameters<typeof edit>[0]);
      if (changed) edits.push(label);
      if (changed && refreshOnEdit) refreshGalleryOverlay();
      return { changed, held: false };
    } },
    undo: { hold: () => ({ allows: () => false, release: () => {} }), breakCoalescing: () => {}, last: () => null, undo: () => {} },
    actions: fakeActions().actions,
    changes: fakePreferenceChanges().changes,
    pickPicture: () => {},
    render: { slotPictureHtml: () => "", badgeHtml: () => "" },
    video: { embedRefusal: () => "", playerSrc: () => null, thumbnailsAllowed: () => false, canFetchThumbnail: () => false, fetchThumbnail: () => Promise.resolve(null), hostLabel: () => "Link" },
    sessionVideos: { has: () => false, url: () => null },
    sharedMedia: standaloneMedia,
    desktop: () => false
  };
  return { owner: mountOverlay(ports), row, edits, shown: notes.shown };
}

function slotState(row: Record<string, unknown>): { sha: string | undefined; marked: boolean }[] {
  return rowSlots(row).map((slot) => ({ sha: slot.ref?.sha256, marked: !!slot.annotation }));
}

test("Remove annotations follows the selected picture when an earlier picture is removed before redraw (#2416)", () => {
  for (const refreshOnEdit of [false, true]) {
    const { owner, row, edits, shown } = annotatedSetup(refreshOnEdit);
    openGalleryOverlay("r1", 1);
    removeGallerySlot(row, 0);
    press("unannotate");
    assert.deepEqual(slotState(row), [
      { sha: ORIGINALS[1]?.sha256, marked: false },
      { sha: FLATS[2]?.sha256, marked: true },
      { sha: FLATS[3]?.sha256, marked: true }
    ]);
    assert.deepEqual(edits, ["Annotations removed"]);
    assert.deepEqual(shown, []);
    assert.equal(selectedTile(), "0");
    closeGalleryOverlay();
    owner.dispose();
  }
});

test("Remove annotations does nothing when the selected picture is removed before redraw (#2416)", () => {
  const { owner, row, edits, shown } = annotatedSetup();
  openGalleryOverlay("r1", 1);
  removeGallerySlot(row, 1);
  press("unannotate");
  assert.deepEqual(slotState(row), [
    { sha: FLATS[0]?.sha256, marked: true },
    { sha: FLATS[2]?.sha256, marked: true },
    { sha: FLATS[3]?.sha256, marked: true }
  ]);
  assert.deepEqual(edits, []);
  assert.deepEqual(shown, []);
  closeGalleryOverlay();
  owner.dispose();
});

test("Shift+Left and Shift+Right follow the selected picture when an earlier picture is removed before redraw (#2416)", () => {
  const left = annotatedSetup();
  openGalleryOverlay("r1", 1);
  removeGallerySlot(left.row, 0);
  keydown("ArrowLeft", true);
  assert.deepEqual(slotState(left.row), [
    { sha: FLATS[1]?.sha256, marked: true },
    { sha: FLATS[2]?.sha256, marked: true },
    { sha: FLATS[3]?.sha256, marked: true }
  ]);
  assert.deepEqual(left.edits, []);
  closeGalleryOverlay();
  left.owner.dispose();

  const right = annotatedSetup();
  openGalleryOverlay("r1", 1);
  removeGallerySlot(right.row, 0);
  keydown("ArrowRight", true);
  assert.deepEqual(slotState(right.row), [
    { sha: FLATS[2]?.sha256, marked: true },
    { sha: FLATS[1]?.sha256, marked: true },
    { sha: FLATS[3]?.sha256, marked: true }
  ]);
  assert.deepEqual(right.edits, ["Moved to 2"]);
  assert.equal(selectedTile(), "1");
  closeGalleryOverlay();
  right.owner.dispose();
});

test("Shift+Left and Shift+Right do nothing when the selected picture is removed before redraw (#2416)", () => {
  for (const key of ["ArrowLeft", "ArrowRight"]) {
    const { owner, row, edits } = annotatedSetup();
    openGalleryOverlay("r1", 1);
    removeGallerySlot(row, 1);
    keydown(key, true);
    assert.deepEqual(slotState(row), [
      { sha: FLATS[0]?.sha256, marked: true },
      { sha: FLATS[2]?.sha256, marked: true },
      { sha: FLATS[3]?.sha256, marked: true }
    ]);
    assert.deepEqual(edits, []);
    closeGalleryOverlay();
    owner.dispose();
  }
});

function pictureSetup(sharedMedia = standaloneMedia, links: unknown[] = []) {
  document.body.innerHTML = MODAL;
  const big: ImageRef[] = ["1", "2"].map((c) => ({ sha256: c.repeat(64), mime: "image/png", width: 3000, height: 2000 }));
  const pictures = links.length ? { imageLinks: links } : { imageRef: big[0], moreImages: [{ imageRef: big[1] }] };
  const doc = migrateRows({ title: "Gallery", rows: [{ id: "r1", visualText: "", audioText: "", ...pictures }] },
  fakeMigration(Object.fromEntries(big.map((p) => [p.sha256, p]))).ports);
  const ports: GalleryOverlayPorts = {
    document: fakeDocument(doc).document,
    notices: fakeNotices().notices,
    ownership: fakeOwnership().ownership,
    cells: { editGallery: () => ({ changed: true, held: false }) },
    undo: { hold: () => ({ allows: () => false, release: () => {} }), breakCoalescing: () => {}, last: () => null, undo: () => {} },
    actions: fakeActions().actions,
    changes: fakePreferenceChanges().changes,
    pickPicture: () => {},
    render: { slotPictureHtml: (slot) => slot.ref ? '<img data-sha="' + slot.ref.sha256 + '">' : "", badgeHtml: () => "" },
    video: { embedRefusal: () => "", playerSrc: () => null, thumbnailsAllowed: () => false, canFetchThumbnail: () => false, fetchThumbnail: () => Promise.resolve(null), hostLabel: () => "Link" },
    sessionVideos: { has: () => false, url: () => null },
    sharedMedia,
    desktop: () => false
  };
  return { owner: mountOverlay(ports), row: doc.rows[0] as unknown as Record<string, unknown> };
}

const buttonFor = (act: string) => document.querySelector<HTMLButtonElement>('#gallery-modal [data-gact="' + act + '"]');

test("a redraw with nothing new keeps the picture window's buttons and their focus", () => {
  const { owner } = pictureSetup();
  openGalleryOverlay("r1", 1);
  const before = ["next", "cover", "remove", "all"].map(buttonFor);
  before[1]?.focus();
  refreshGalleryOverlay();
  assert.deepEqual(["next", "cover", "remove", "all"].map(buttonFor), before);
  assert.equal(document.activeElement, before[1]);
  closeGalleryOverlay();
  openGalleryOverlay("r1", 1);
  assert.ok(buttonFor("next"), "a reopened window is drawn again");
  closeGalleryOverlay();
  owner.dispose();
});

test("a redraw with nothing new still checks a shared file again, and keeps its buttons while the answer is the same", async () => {
  let available = false, asked = 0;
  const media: GalleryOverlayPorts["sharedMedia"] = {
    active: () => true,
    request: () => (() => { asked++; return Promise.resolve({ outcome: "ok", available: [available] }); }) as unknown as ReturnType<GalleryOverlayPorts["sharedMedia"]["request"]>
  };
  const { owner } = pictureSetup(media, [{ name: "take.mp4", size: 4 }]);
  openGalleryOverlay("r1", 0);
  await Promise.resolve();
  await Promise.resolve();
  const locate = buttonFor("media-locate");
  assert.ok(locate);
  refreshGalleryOverlay();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(asked, 2);
  assert.equal(buttonFor("media-locate"), locate);
  available = true;
  refreshGalleryOverlay();
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(buttonFor("media-open"));
  closeGalleryOverlay();
  owner.dispose();
});

test("an older shared-file check that answers last does not replace the newer controls", async () => {
  const answers: ((available: boolean) => void)[] = [];
  const media: GalleryOverlayPorts["sharedMedia"] = {
    active: () => true,
    request: () => (() => new Promise((done) => { answers.push((found) => done({ outcome: "ok", available: [found] })); })) as unknown as ReturnType<GalleryOverlayPorts["sharedMedia"]["request"]>
  };
  const { owner } = pictureSetup(media, [{ name: "take.mp4", size: 4 }]);
  openGalleryOverlay("r1", 0);
  refreshGalleryOverlay();
  assert.equal(answers.length, 2);
  answers[1]?.(true);
  await settle();
  answers[0]?.(false);
  await settle();
  assert.ok(buttonFor("media-open"));
  closeGalleryOverlay();
  owner.dispose();
});

test("a redraw keeps a full-size picture at full size and lets a drag go on", () => {
  const { owner, row } = pictureSetup();
  openGalleryOverlay("r1", 1);
  document.querySelector<HTMLElement>(".scene-gallery-preview-pic")?.click();
  const stage = document.getElementById("gallery-zoom-stage") as HTMLElement;
  const img = stage.querySelector("img") as HTMLImageElement;
  img.dispatchEvent(new window.Event("load"));
  img.dispatchEvent(new window.MouseEvent("click", { bubbles: true, clientX: 500, clientY: 300 }));
  assert.ok(stage.classList.contains("can-zoom-out"));
  const full = img.style.transform;
  refreshGalleryOverlay();
  assert.equal(stage.querySelector("img"), img);
  assert.equal(img.style.transform, full);
  assert.ok(stage.classList.contains("can-zoom-out"));
  const pointer = (type: string, x: number) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: x });
    Object.defineProperty(event, "pointerId", { value: 3 });
    img.dispatchEvent(event);
  };
  pointer("pointerdown", 300);
  refreshGalleryOverlay();
  pointer("pointermove", 340);
  assert.ok(stage.classList.contains("is-dragging"));
  assert.notEqual(img.style.transform, full);
  pointer("pointerup", 340);
  removeGallerySlot(row, 1);
  refreshGalleryOverlay();
  assert.equal(stage.querySelector("img")?.getAttribute("data-sha"), "1".repeat(64), "another picture is painted fresh");
  assert.ok(stage.classList.contains("can-zoom-in"));
  closeGalleryOverlay();
  owner.dispose();
});
