import "../../../src/test/_dom.mjs";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { DesktopVideoResult } from "../../../src/application/media/desktop-video.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { videoLinkKey } from "../../../src/core/document/gallery.ts";
import { startVideoFiles as mountVideoFiles } from "../../../src/features/gallery/video-files.ts";
import type { VideoFilePorts } from "../../../src/features/gallery/video-files-ports.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fakeDocument, fakeNotices } from "../fakes.ts";

const NO_BUNDLES = { openBundled: async () => null, bundle: async () => null, move: async () => null, cancelBundle: () => {} };

function setup(overrides: Partial<VideoFilePorts> = {}) {
  const doc = migrateRows({ rows: [{ id: "r1", imageLinks: [{ href: "https://example.com/clip" }, { name: "local.mp4", size: 5 }] }] }, fakeMigration().ports);
  const document = fakeDocument(doc);
  const notices = fakeNotices();
  const external: unknown[] = [];
  const ports: VideoFilePorts = {
    document: document.document,
    notices: notices.notices,
    desktop: { ...NO_BUNDLES, grant: () => null, opens: () => false, open: async () => null, openPath: async () => null },
    externalLinks: { available: () => false, open: (href) => { external.push(href); } },
    openShared: () => false,
    ...overrides
  };
  return { document, notices, external, doc, ports, owner: mountVideoFiles(ports) };
}

test("gallery links resolve the current row, slot and key, allow only HTTP(S), and isolate the new browser window", (t) => {
  const h = setup();
  const opened: unknown[][] = [];
  const popup = { opener: {} as unknown };
  t.mock.method(window, "open", (...args: unknown[]) => { opened.push(args); return popup as unknown as Window; });
  const link = { href: "https://example.com/clip" };
  h.owner.openGallery("missing", 0, videoLinkKey(link));
  h.owner.openGallery("r1", 99, videoLinkKey(link));
  h.owner.openGallery("r1", 0, "missing-key");
  assert.deepEqual(opened, []);
  h.owner.openGallery("r1", 0, videoLinkKey(link));
  assert.deepEqual(opened, [[link.href, "_blank", "noopener"]]);
  assert.equal(popup.opener, null);
  const row = h.doc.rows[0];
  assert.ok(row);
  const mail = { href: "mailto:test@example.com" };
  row.imageLinks = [mail];
  h.owner.openGallery("r1", 0, videoLinkKey(mail));
  assert.equal(opened.length, 1);
  h.owner.dispose();
});

test("desktop external links use the supplied capability and local files keep the original warning", () => {
  const external: unknown[] = [];
  const h = setup({ externalLinks: { available: () => true, open: (href) => { external.push(href); } } });
  h.owner.openGallery("r1", 0, videoLinkKey({ href: "https://example.com/clip" }));
  assert.deepEqual(external, ["https://example.com/clip"]);
  h.owner.openGallery("r1", 0, videoLinkKey({ name: "local.mp4", size: 5 }));
  const notice = h.notices.shown[0];
  assert.ok(notice);
  assert.match(notice.message, /video file on the computer it was added from/);
  assert.equal(notice.sticky, true);
  h.owner.dispose();
});

test("document replacement revokes URLs but keeps file grants; disposal unsubscribes and releases the owner's files", (t) => {
  const h = setup();
  const revoked: string[] = [];
  let next = 0;
  t.mock.method(URL, "createObjectURL", () => "blob:owned-" + ++next);
  t.mock.method(URL, "revokeObjectURL", (url: string) => { revoked.push(url); });
  const link = { name: "owned.mp4", size: 3 };
  h.owner.grant({ size: 3 }, link);
  assert.equal(h.owner.url(link), "blob:owned-1");
  assert.equal(h.document.listenerCount(), 1);
  h.document.replace(h.doc);
  assert.deepEqual(revoked, ["blob:owned-1"]);
  assert.equal(h.owner.has(link), true);
  assert.equal(h.owner.url(link), "blob:owned-2");
  h.owner.dispose();
  h.owner.dispose();
  assert.deepEqual(revoked, ["blob:owned-1", "blob:owned-2"]);
  assert.equal(h.document.listenerCount(), 0);
  assert.equal(h.owner.has(link), false);
  assert.equal(h.owner.url(link), null);
});

test("a disposed owner ignores pending grants and native open failures without changing its replacement", async () => {
  let finishGrant: ((value: string | null) => void) | undefined;
  let finishOpen: ((value: DesktopVideoResult | null) => void) | undefined;
  const pendingGrant = new Promise<string | null>((resolve) => { finishGrant = resolve; });
  const pendingOpen = new Promise<DesktopVideoResult | null>((resolve) => { finishOpen = resolve; });
  let granting = Promise.resolve("first-token") as Promise<string | null>;
  const h = setup({ desktop: { ...NO_BUNDLES, grant: () => granting, opens: () => true, open: () => pendingOpen, openPath: async () => null } });
  const link = { name: "pending.mp4", size: 2 };
  h.owner.grant({ size: 2 }, link);
  await Promise.resolve();
  h.owner.openFile(link);
  granting = pendingGrant;
  h.owner.grant({ size: 2 }, link);
  h.owner.dispose();
  const replacement = mountVideoFiles(h.ports);
  assert.ok(finishGrant);
  assert.ok(finishOpen);
  finishGrant("late-token");
  finishOpen({ ok: false, code: "GONE" });
  await Promise.resolve();
  assert.equal(h.notices.shown.length, 0);
  assert.equal(h.owner.has(link), false);
  assert.equal(replacement.has(link), false);
  replacement.openFile(link);
  const notice = h.notices.shown[0];
  assert.ok(notice);
  assert.match(notice.message, /drop “pending.mp4” onto this beat again/);
  replacement.dispose();
});

test("with no grant this session, a link's stored path is sent to the desktop app to check and open", async () => {
  const opened: string[] = [];
  let answer: DesktopVideoResult | null = { ok: true };
  const h = setup({ desktop: { ...NO_BUNDLES, grant: () => null, opens: () => true, open: async () => null,
    openPath: async (path) => { opened.push(path); return answer; } } });
  const located = { name: "take.mp4", size: 5, location: { kind: "path" as const, path: "C:\\Videos\\take.mp4" } };
  h.owner.openFile(located);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(opened, ["C:\\Videos\\take.mp4"]);
  assert.equal(h.notices.shown.length, 0);
  answer = { ok: false, code: "GONE" };
  h.owner.openFile(located);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.notices.shown[0]?.message, "Could not open “take.mp4” — it is no longer where it was.");
  answer = { ok: false, code: "REFUSED" };
  h.owner.openFile(located);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.notices.shown[1]?.message, "Could not open “take.mp4”.");
  h.owner.openFile({ name: "nameless.mp4", size: 5 });
  assert.match(h.notices.shown[2]?.message || "", /drop “nameless.mp4” onto this beat again/);
  assert.equal(opened.length, 3);
  h.owner.dispose();
});

test("a grant from this session opens by its token before the stored path, and the browser never sends a path", async () => {
  const tokens: string[] = [];
  const paths: string[] = [];
  const located = { name: "take.mp4", size: 5, location: { kind: "path" as const, path: "/videos/take.mp4" } };
  const h = setup({ desktop: { ...NO_BUNDLES, grant: async () => "tok", opens: () => true,
    open: async (token) => { tokens.push(token); return { ok: true }; },
    openPath: async (path) => { paths.push(path); return { ok: true }; } } });
  h.owner.grant({ size: 5 }, located);
  await new Promise((resolve) => setImmediate(resolve));
  h.owner.openFile(located);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual({ tokens, paths }, { tokens: ["tok"], paths: [] });
  h.owner.dispose();
  const browser = setup({ desktop: { ...NO_BUNDLES, grant: () => null, opens: () => false, open: async () => null,
    openPath: async (path) => { paths.push(path); return { ok: true }; } } });
  browser.owner.openFile(located);
  assert.deepEqual(paths, []);
  assert.match(browser.notices.shown[0]?.message || "", /video file on the computer it was added from/);
  browser.owner.dispose();
});

function locatedHarness(t: { mock: { method: typeof test.mock.method } }) {
  const tokens: string[] = [];
  const paths: string[] = [];
  let next = 0;
  t.mock.method(URL, "createObjectURL", () => "blob:file-" + ++next);
  t.mock.method(URL, "revokeObjectURL", () => {});
  const h = setup({ desktop: { ...NO_BUNDLES, grant: async () => "tok-" + next, opens: () => true,
    open: async (token) => { tokens.push(token); return { ok: true }; },
    openPath: async (path) => { paths.push(path); return { ok: true }; } } });
  return { h, tokens, paths };
}

function at(path: string) {
  return { name: "take.mp4", size: 5, location: { kind: "path" as const, path } };
}

test("a file dropped from one folder never opens or plays for another script's link to a same-named file elsewhere", async (t) => {
  const { h, tokens, paths } = locatedHarness(t);
  h.owner.grant({ size: 5 }, at("C:\\Project A\\take.mp4"));
  await new Promise((resolve) => setImmediate(resolve));
  h.document.replace(h.doc);
  const other = at("D:\\Project B\\take.mp4");
  h.owner.openFile(other);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual({ tokens, paths }, { tokens: [], paths: ["D:\\Project B\\take.mp4"] });
  assert.equal(h.owner.has(other), false);
  assert.equal(h.owner.url(other), null);
  h.owner.openFile(at("C:\\Project A\\take.mp4"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(tokens, ["tok-0"]);
  assert.equal(h.owner.has(at("C:\\Project A\\take.mp4")), true);
  h.owner.dispose();
});

test("undoing a re-drop that moved a link's path opens the old path, not the file dropped since", async (t) => {
  const { h, tokens, paths } = locatedHarness(t);
  const before = at("C:\\Old\\take.mp4");
  const after = at("C:\\New\\take.mp4");
  h.owner.grant({ size: 5 }, after);
  await new Promise((resolve) => setImmediate(resolve));
  h.owner.openFile(after);
  await new Promise((resolve) => setImmediate(resolve));
  h.owner.openFile(before);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual({ tokens, paths }, { tokens: ["tok-0"], paths: ["C:\\Old\\take.mp4"] });
  assert.equal(h.owner.has(before), false);
  assert.equal(h.owner.has(after), true);
  h.owner.dispose();
});

test("a Create bundle move forgets the original's grant and preview, so an undone path link reaches main's missing-file fallback", async (t) => {
  const tokens: string[] = [];
  const paths: [string, number | undefined][] = [];
  const revoked: string[] = [];
  t.mock.method(URL, "createObjectURL", () => "blob:moved-original");
  t.mock.method(URL, "revokeObjectURL", (url: string) => { revoked.push(url); });
  const h = setup({ desktop: { ...NO_BUNDLES, grant: async () => "tok", opens: () => true,
    open: async (token) => { tokens.push(token); return { ok: false, code: "UNKNOWN" }; },
    openPath: async (path, size) => { paths.push([path, size]); return { ok: true }; } } });
  const link = at("C:\\Drops\\take.mp4");
  h.owner.grant({ size: 5 }, link);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.owner.url(link), "blob:moved-original");
  h.owner.movedPath("C:\\Elsewhere\\take.mp4");
  assert.equal(h.owner.has(link), true, "moving another path keeps this file's grant and preview");
  h.owner.movedPath("C:\\Drops\\take.mp4");
  assert.equal(h.owner.has(link), false);
  assert.deepEqual(revoked, ["blob:moved-original"]);
  h.owner.openFile(link);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(tokens, [], "the revoked token is never tried");
  assert.deepEqual(paths, [["C:\\Drops\\take.mp4", 5]]);
  h.owner.dispose();
});

test("a grant that answers after a Create bundle move cannot restore the forgotten token", async () => {
  let release: (token: string) => void = () => {};
  const tokens: string[] = [];
  const paths: string[] = [];
  const h = setup({ desktop: { ...NO_BUNDLES, grant: () => new Promise((resolve) => { release = resolve; }), opens: () => true,
    open: async (token) => { tokens.push(token); return { ok: true }; },
    openPath: async (path) => { paths.push(path); return { ok: true }; } } });
  const link = at("C:\\Drops\\take.mp4");
  h.owner.grant({ size: 5 }, link);
  h.owner.movedPath("C:\\Drops\\take.mp4");
  release("late-token");
  await new Promise((resolve) => setImmediate(resolve));
  h.owner.openFile(link);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(tokens, []);
  assert.deepEqual(paths, ["C:\\Drops\\take.mp4"]);
  assert.equal(h.owner.has(link), false);
  h.owner.dispose();
});

test("a bundled link opens by its name in the script's folder, which main resolves, and never by a path", async () => {
  const names: string[] = [];
  const paths: string[] = [];
  let answer: DesktopVideoResult | null = { ok: true };
  const h = setup({ desktop: { ...NO_BUNDLES, grant: () => null, opens: () => true, open: async () => null,
    openPath: async (path) => { paths.push(path); return { ok: true }; },
    openBundled: async (name) => { names.push(name); return answer; } } });
  const bundled = { name: "take.mp4", size: 5, location: { kind: "bundled" as const, name: "take (2).mp4" } };
  h.owner.openFile(bundled);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual({ names, paths }, { names: ["take (2).mp4"], paths: [] });
  answer = { ok: false, code: "GONE" };
  h.owner.openFile(bundled);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.notices.shown[0]?.message, "Could not open “take.mp4” — it is no longer where it was.");
  h.owner.dispose();
});

test("bundling sends main this session's grant for the dropped file, waiting for it, and keeps the preview for the copy", async (t) => {
  t.mock.method(URL, "createObjectURL", () => "blob:copy");
  let finishGrant: ((value: string | null) => void) | undefined;
  const granted = new Promise<string | null>((resolve) => { finishGrant = resolve; });
  const calls: [string, string][] = [];
  const h = setup({ desktop: { ...NO_BUNDLES, grant: () => granted, opens: () => true, open: async () => null, openPath: async () => null,
    bundle: async (token, job, onProgress) => { calls.push([token, job]); onProgress({ done: 5, total: 5 }); return { ok: true, name: "take (2).mp4" }; } } });
  const dropped = at("C:\\Drops\\take.mp4");
  const file = { size: 5 };
  h.owner.grant(file, dropped);
  const seen: unknown[] = [];
  const pending = h.owner.bundle(dropped, "bundle1", (p) => { seen.push(p); });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [], "it waits for the grant");
  assert.ok(finishGrant);
  finishGrant("tok");
  assert.deepEqual(await pending, { ok: true, name: "take (2).mp4" });
  assert.deepEqual(calls, [["tok", "bundle1"]]);
  assert.deepEqual(seen, [{ done: 5, total: 5 }]);
  const copy = { name: "take.mp4", size: 5, location: { kind: "bundled" as const, name: "take (2).mp4" } };
  assert.equal(h.owner.has(copy), true, "the in-app player keeps playing the copy this session");
  assert.deepEqual(await h.owner.bundle(at("C:\\Elsewhere\\take.mp4"), "bundle2", () => {}), { ok: false, code: "UNKNOWN" },
    "a file never dropped this session is never sent");
  assert.equal(calls.length, 1);
  h.owner.dispose();
  assert.deepEqual(await h.owner.bundle(dropped, "bundle3", () => {}), { ok: false, code: "UNAVAILABLE" });
});

test("a move sends main only this session's grant; once moved, the token and the dropped file are forgotten and the old path opens through main with its size", async () => {
  const moves: [string, string][] = [];
  const opens: string[] = [];
  const paths: [string, number | undefined][] = [];
  const h = setup({ desktop: { ...NO_BUNDLES, grant: async () => "tok", opens: () => true,
    open: async (token) => { opens.push(token); return { ok: true }; },
    openPath: async (p, size) => { paths.push([p, size]); return { ok: true }; },
    move: async (token, job) => { moves.push([token, job]); return { ok: true, name: "take.mp4", outcome: "moved" }; } } });
  const dropped = at("C:\\Drops\\take.mp4");
  h.owner.grant({ size: 5 }, dropped);
  assert.deepEqual(await h.owner.move(at("C:\\Elsewhere\\take.mp4"), "bundle1", () => {}), { ok: false, code: "UNKNOWN" }, "a path never dropped is never sent");
  assert.deepEqual(moves, []);
  assert.deepEqual(await h.owner.move(dropped, "bundle2", () => {}), { ok: true, name: "take.mp4", outcome: "moved" });
  assert.deepEqual(moves, [["tok", "bundle2"]]);
  assert.equal(h.owner.has(dropped), false, "the dropped file is gone from where it was");
  assert.equal(h.owner.has({ name: "take.mp4", size: 5, location: { kind: "bundled", name: "take.mp4" } }), false);
  h.owner.openFile(dropped);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(opens, [], "the moved file's token is not used again");
  assert.deepEqual(paths, [["C:\\Drops\\take.mp4", 5]], "main gets the stored path and the link's size for its fallback");
  h.owner.dispose();
});

test("a move that kept the original keeps its token and the preview for the copy", async (t) => {
  t.mock.method(URL, "createObjectURL", () => "blob:copy");
  const opens: string[] = [];
  const h = setup({ desktop: { ...NO_BUNDLES, grant: async () => "tok", opens: () => true,
    open: async (token) => { opens.push(token); return { ok: true }; }, openPath: async () => null,
    move: async () => ({ ok: true, name: "take (2).mp4", outcome: "kept" }) } });
  const dropped = at("C:\\Drops\\take.mp4");
  h.owner.grant({ size: 5 }, dropped);
  assert.deepEqual(await h.owner.move(dropped, "bundle1", () => {}), { ok: true, name: "take (2).mp4", outcome: "kept" });
  assert.equal(h.owner.has({ name: "take.mp4", size: 5, location: { kind: "bundled", name: "take (2).mp4" } }), true);
  h.owner.openFile(dropped);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(opens, ["tok"]);
  h.owner.dispose();
});

function clips(t: TestContext) {
  const h = setup();
  const files = new Map<string, Blob>();
  t.mock.method(URL, "createObjectURL", (blob: Blob) => {
    const name = "blob:" + files.size;
    files.set(name, blob);
    return name;
  });
  t.mock.method(URL, "revokeObjectURL", () => {});
  const link = { name: "take.mp4", size: 4, poster: true };
  const file = (words: string) => new File([words], link.name, { lastModified: 100 });
  const drop = (blob: File, rowId: string, posterSha?: string) => h.owner.record(blob, link, { rowId, posterSha });
  const plays = (rowId: string, posterSha?: string, duration?: number) => {
    const url = h.owner.url(duration ? { ...link, duration } : link, { rowId, posterSha });
    return url ? files.get(url) : null;
  };
  return { h, link, file, drop, plays };
}

test("a browser clip follows its first frame to another beat and never to a clip with a different one", (t) => {
  const c = clips(t);
  const red = c.file("red!"), blue = c.file("blue");
  c.drop(red, "r1", "a");
  c.drop(blue, "r2", "b");
  assert.equal(c.plays("r1", "a"), red);
  assert.equal(c.plays("r2", "b"), blue);
  assert.equal(c.plays("r9", "a"), red, "moved, split or duplicated onto another beat");
  assert.equal(c.plays("r2", "a"), red, "swapped onto the other clip's beat");
  assert.equal(c.plays("r9", "c"), null, "a saved clip with another first frame");
  assert.equal(c.plays("r9"), null);
  assert.equal(c.plays("r1", "c"), red, "the beat it was dropped on, after its thumbnail is replaced");
  c.h.owner.dispose();
});

test("dropping a browser file again keeps it playable", (t) => {
  const c = clips(t);
  const first = c.file("red!"), again = c.file("red!");
  c.drop(first, "r1", "a");
  c.drop(again, "r1", "a");
  assert.equal(c.plays("r1", "a"), again);
  c.drop(c.file("red!"), "r2");
  assert.ok(c.plays("r9", "c"), "one file on two beats is one file, with or without its first frame");
  c.h.owner.dispose();
});

test("browser clips that nothing saved tells apart stay on their own beats", (t) => {
  const c = clips(t);
  const red = c.file("red!"), blue = new File(["blue"], c.link.name, { lastModified: 200 });
  c.drop(red, "r1", "black");
  c.drop(blue, "r2", "black");
  assert.equal(c.plays("r1", "black"), red);
  assert.equal(c.plays("r2", "black"), blue);
  assert.equal(c.plays("r9", "black"), blue, "moved to another beat: the latest with that first frame");
  c.h.owner.dispose();
  const bare = clips(t);
  const green = bare.file("red!"), grey = new File(["blue"], bare.link.name, { lastModified: 200 });
  bare.drop(green, "r1");
  bare.drop(grey, "r2");
  assert.equal(bare.plays("r1"), green);
  assert.equal(bare.plays("r2"), grey);
  assert.equal(bare.plays("r9"), null, "without a first frame, only the beat each was dropped on");
  bare.h.owner.dispose();
});

test("one file dropped on two beats plays its latest drop on both, as its first may have moved on disk", (t) => {
  const c = clips(t);
  const downloads = c.file("red!"), project = c.file("red!");
  c.drop(downloads, "r2", "a");
  c.drop(project, "r3", "a");
  assert.equal(c.plays("r2", "a"), project);
  assert.equal(c.plays("r3", "a"), project);
  c.drop(c.file("blue"), "r4", "b");
  assert.equal(c.plays("r2", "a"), project, "beside a different clip with the same name and size");
  c.h.owner.dispose();
});

test("a video dropped again on a beat with its own thumbnail is still the one file on its other beats", (t) => {
  const c = clips(t);
  const old = c.file("red!"), again = c.file("red!");
  c.drop(old, "r1", "a");
  c.drop(old, "r2", "a");
  const thumbnail = "c".repeat(64);
  const imageRef = { sha256: thumbnail, mime: "image/jpeg", bytes: 1, width: 1, height: 1 };
  c.h.document.edit(migrateRows({ rows: [{ id: "r1", imageRef, imageLinks: [c.link] }] }, fakeMigration().ports));
  c.drop(again, "r1", "a");
  assert.equal(c.plays("r1", thumbnail), again);
  assert.equal(c.plays("r2", "a"), again);
  assert.equal(c.plays("r9"), again, "a link with no first frame");
  c.h.owner.dispose();
});

test("a changed file dropped again on its beat replaces the earlier one under the first frame the link keeps", (t) => {
  const c = clips(t);
  const old = c.file("red!"), changed = new File(["blue"], c.link.name, { lastModified: 200 });
  const other = new File(["grey"], c.link.name, { lastModified: 300 });
  c.drop(other, "r2", "c");
  const kept = "a".repeat(64);
  const imageRef = { sha256: kept, mime: "image/jpeg", bytes: 1, width: 1, height: 1 };
  c.drop(old, "r1", kept);
  c.h.document.edit(migrateRows({ rows: [{ id: "r1", imageRef, imageLinks: [{ ...c.link, duration: 3 }] }] }, fakeMigration().ports));
  c.h.owner.record(changed, { ...c.link, duration: 7 }, { rowId: "r1", posterSha: "b" });
  assert.equal(c.plays("r1", kept, 3), changed);
  assert.equal(c.plays("r2", "c"), other);
  c.h.owner.dispose();
});

test("clips stay on their beats when Save As gives the script a new id", (t) => {
  const c = clips(t);
  const red = c.file("red!"), blue = new File(["blue"], c.link.name, { lastModified: 200 });
  c.h.document.edit({ ...c.h.doc, docId: "before" });
  c.drop(red, "r1");
  c.drop(blue, "r2");
  c.h.document.edit({ ...c.h.doc, docId: "after" });
  assert.equal(c.plays("r1"), red);
  assert.equal(c.plays("r2"), blue);
  c.h.owner.dispose();
});

test("the only file of a name and size plays wherever its pathless link is", (t) => {
  const c = clips(t);
  const red = c.file("red!");
  c.drop(red, "r1");
  assert.equal(c.plays("r9"), red, "moved without a first frame");
  c.drop(red, "r1", "a");
  assert.equal(c.plays("r9", "c"), red, "moved after its thumbnail was replaced");
  c.h.owner.dispose();
});

function stored(t: TestContext, desktop: boolean) {
  const h = setup({ desktop: { ...NO_BUNDLES, grant: () => null, opens: () => desktop, open: async () => null, openPath: async () => null } });
  const files = new Map<string, Blob>();
  t.mock.method(URL, "createObjectURL", (blob: Blob) => {
    const name = "blob:" + files.size;
    files.set(name, blob);
    return name;
  });
  t.mock.method(URL, "revokeObjectURL", () => {});
  const plain = { name: "take.mp4", size: 4, poster: true };
  const here = { ...plain, location: { kind: "path" as const, path: "C:\\A\\take.mp4" } };
  const there = { ...plain, location: { kind: "path" as const, path: "C:\\B\\take.mp4" } };
  const beside = { ...plain, location: { kind: "bundled" as const, name: "take.mp4" } };
  h.document.edit(migrateRows({ rows: [{ id: "r1", imageLinks: [here] }, { id: "r2", imageLinks: [there] },
    { id: "r3", imageLinks: [beside] }, { id: "r4", imageLinks: [plain] }] }, fakeMigration().ports));
  const file = (words: string) => new File([words], plain.name, { lastModified: 100 });
  const drop = (blob: File, rowId: string) => h.owner.record(blob, plain, { rowId });
  const plays = (link: typeof here | typeof beside | typeof plain, rowId: string) => {
    const scope = { rowId };
    const url = h.owner.url(link, scope);
    assert.equal(h.owner.has(link, scope), !!url);
    return url ? files.get(url) : null;
  };
  return { h, plain, here, there, beside, file, drop, plays };
}

test("in the browser, a file dropped again on a beat plays for the link there that names where it is", (t) => {
  const c = stored(t, false);
  const red = c.file("red!"), blue = c.file("blue"), grey = c.file("grey");
  c.drop(red, "r1");
  assert.equal(c.plays(c.here, "r1"), red);
  assert.equal(c.plays(c.here, "r9"), red, "the same place on a moved or duplicated beat");
  assert.equal(c.plays(c.there, "r2"), null, "a namesake in another folder");
  assert.equal(c.plays(c.beside, "r3"), null);
  c.drop(blue, "r2");
  c.drop(grey, "r3");
  assert.equal(c.plays(c.here, "r1"), red);
  assert.equal(c.plays(c.there, "r2"), blue);
  assert.equal(c.plays(c.beside, "r3"), grey, "a copy beside the script");
  c.h.owner.dispose();
});

test("in the browser, a drop for a link with no location never plays for one that names where its file is", (t) => {
  const c = stored(t, false);
  const red = c.file("red!");
  c.drop(red, "r4");
  assert.equal(c.plays(c.plain, "r4"), red);
  assert.equal(c.plays(c.here, "r1"), null);
  c.h.owner.dispose();
});

test("in the desktop app, a drop without a path does not play for a link that names where its file is", (t) => {
  const c = stored(t, true);
  c.drop(c.file("red!"), "r1");
  assert.equal(c.plays(c.here, "r1"), null);
  c.h.owner.dispose();
});
