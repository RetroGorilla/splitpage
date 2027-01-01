import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { fakePackagingPorts } from "../fakes.ts";
import { MAX_MARKS } from "../../../src/core/document/gallery.ts";

const win = jsdomWindow() as unknown as Window & typeof globalThis;
const realm = globalThis as unknown as Record<string, unknown>;
realm.window = win;
realm.document = win.document;
realm.getComputedStyle = win.getComputedStyle.bind(win);
realm.requestAnimationFrame = (run: FrameRequestCallback) => setTimeout(() => { run(0); }, 0) as unknown as number;
realm.cancelAnimationFrame = (id: number) => { clearTimeout(id); };
const strokes: string[] = [];
const placed: { at: [number, number]; moves: [number, number][] } = { at: [0, 0], moves: [] };
win.HTMLCanvasElement.prototype.getContext = (function () {
  const target: Record<string, unknown> = { measureText: () => ({ width: 20 }) };
  return new Proxy(target, {
    get: (t, key): unknown => Reflect.get(t, key) ?? ((...args: unknown[]) => {
      if (key === "stroke" || key === "fill") strokes.push(String(key));
      if (key === "translate") placed.at = [placed.at[0] + Number(args[0]), placed.at[1] + Number(args[1])];
      if (key === "moveTo") placed.moves.push([placed.at[0] + Number(args[0]), placed.at[1] + Number(args[1])]);
      if (key === "clearRect") placed.at = [0, 0];
    }),
    set: (t, key, value): boolean => Reflect.set(t, key, value)
  });
}) as unknown as HTMLCanvasElement["getContext"];
const { startPackaging } = await import("../../../src/features/packaging/mount.ts");

const picture = (ch: string) => ({ sha256: ch.repeat(64), width: 1280, height: 720, mime: "image/jpeg" });
const pen = (x: number) => ({ kind: "pen" as const, color: "#e5383b", width: 0.01, points: [x, 0.1, 0.3, 0.3] });

function sample(extra: Record<string, unknown> = {}) {
  return {
    thumbnails: [
      { id: "K1", imageRef: picture("a"), name: "Face", note: "Wide shot", layers: { ben: { by: "Ben", rev: 1, marks: [pen(0.1)] }, cleo: { by: "Cleo", rev: 1, marks: [pen(0.2)] } }, cleared: { cleo: 1 } },
      { id: "K2", imageRef: picture("b"), name: "Before", note: "", layers: {} }
    ],
    titles: [{ id: "T1", text: "First title" }, { id: "T2", text: "x".repeat(75) }],
    pairs: [{ id: "P1", thumb: "K2", title: "T1" }],
    ...extra
  };
}

function many(n: number) {
  return { thumbnails: Array.from({ length: n }, (_, i) => ({ id: "K" + i, imageRef: picture(i.toString(16)), name: "", note: "", layers: {} })), titles: [], pairs: [] };
}

const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

function setup(t: TestContext, packaging: unknown = sample()) {
  win.document.body.replaceChildren();
  strokes.length = 0;
  const f = fakePackagingPorts(win, packaging);
  const mounted = startPackaging(f.ports);
  const host = win.document.createElement("section");
  win.document.body.append(host);
  mounted.views[0]?.render(host);
  t.after(() => { mounted.dispose(); });
  const q = <E extends Element = HTMLElement>(selector: string, kind?: abstract new () => E): E => {
    const found = win.document.querySelector(selector);
    assert.ok(found, selector);
    if (kind) assert.ok(found instanceof kind, selector);
    return found as E;
  };
  const all = (selector: string): HTMLElement[] => [...win.document.querySelectorAll<HTMLElement>(selector)];
  const fire = (target: EventTarget, type: string, init: Record<string, unknown> = {}): Event => {
    const event = new win.Event(type, { bubbles: true, cancelable: true });
    for (const [key, value] of Object.entries(init)) Object.defineProperty(event, key, { value });
    target.dispatchEvent(event);
    return event;
  };
  const key = (target: EventTarget, value: string): KeyboardEvent => {
    const event = new win.KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };
  const transfer = (files: File[] = []) => ({ types: files.length ? ["Files"] : ["text/plain"], files, effectAllowed: "", dropEffect: "", setData() {}, getData: () => "" });
  const drag = (from: Element, to: Element): void => {
    const data = transfer();
    fire(from, "dragstart", { dataTransfer: data });
    fire(to, "dragover", { dataTransfer: data });
    fire(to, "drop", { dataTransfer: data });
    fire(from, "dragend", { dataTransfer: data });
  };
  const file = (name: string, type = "image/png"): File => new win.File(["x"], name, { type });
  const tile = (id: string): HTMLElement => q(`.pk-tile[data-id="${id}"]`);
  const titleRow = (id: string): HTMLElement => q(`.pk-title[data-id="${id}"]`);
  const cardTitle = (): string => q(".pk-card-big .pk-card-title").textContent ?? "";
  const cardImage = (): string => q<HTMLImageElement>(".pk-card-big img").getAttribute("src") ?? "";
  return { f, mounted, host, q, all, fire, key, drag, file, transfer, tile, titleRow, cardTitle, cardImage };
}

test("the board shows each thumbnail as a lettered tile with its name, note, favourite and kept count", (t) => {
  const s = setup(t);
  assert.deepEqual(s.all(".pk-tile").map((el) => el.dataset.id), ["K1", "K2"]);
  assert.deepEqual(s.all(".pk-tile-letter").map((el) => el.textContent), ["A", "B"]);
  assert.equal(s.tile("K1").querySelector<HTMLInputElement>(".pk-tile-name")?.value, "Face");
  assert.equal(s.tile("K1").querySelector<HTMLTextAreaElement>(".pk-tile-note")?.value, "Wide shot");
  assert.equal(s.tile("K1").querySelector<HTMLImageElement>(".pk-tile-media img")?.getAttribute("src"), "blob:" + "a".repeat(64));
  assert.equal(s.tile("K2").querySelector(".pk-tile-kept")?.textContent, "1 kept");
  assert.equal(s.tile("K1").querySelector(".pk-tile-kept"), null);
  assert.ok(s.q(".pk-add-tile"));
  assert.equal(s.q(".pk-thumbs-section .pk-count").textContent, "2");
});

test("a board a merge pushed past ten shows every thumbnail and refuses the next add with a notice", async (t) => {
  const s = setup(t, many(12));
  assert.equal(s.all(".pk-tile").length, 12);
  assert.equal(s.all(".pk-tile-letter").at(-1)?.textContent, "L");
  const input = s.q<HTMLInputElement>(".pk-file");
  Object.defineProperty(input, "files", { configurable: true, value: [s.file("one.png")] });
  s.fire(input, "change");
  await settle();
  assert.deepEqual(s.f.compressed, []);
  assert.deepEqual(s.f.written, []);
  assert.deepEqual(s.f.notices.shown.map((n) => n.message), ["A script holds up to 10 thumbnails. Remove one to add another."]);
});

test("adding pictures compresses each one like a beat picture, stores it and adds it, stopping at the tenth", async (t) => {
  const s = setup(t, many(9));
  const input = s.q<HTMLInputElement>(".pk-file");
  Object.defineProperty(input, "files", { configurable: true, value: [s.file("Cabin shot.png"), s.file("notes.txt", "text/plain"), s.file("Two.jpg", "image/jpeg")] });
  s.fire(input, "change");
  await settle();
  await settle();
  assert.deepEqual(s.f.compressed, [["Cabin shot.png", 1280, 0.78]]);
  assert.equal(s.f.packaging()?.thumbnails.length, 10);
  assert.equal(s.f.packaging()?.thumbnails[9]?.name, "Cabin shot");
  assert.equal(s.f.pictures.persisted.length, 1, "the picture is kept the way beat pictures are");
  assert.deepEqual(s.f.notices.shown.map((n) => n.message), ["A script holds up to 10 thumbnails. Remove one to add another."]);
  assert.equal(s.all(".pk-tile").length, 10);
});

test("a picture that finishes loading after the script changed is not added", async (t) => {
  const s = setup(t, null);
  const input = s.q<HTMLInputElement>(".pk-file");
  Object.defineProperty(input, "files", { configurable: true, value: [s.file("late.png")] });
  s.fire(input, "change");
  s.f.ownership.replace();
  await settle();
  assert.equal(s.f.packaging(), undefined);
  assert.deepEqual(s.f.notices.shown.map((n) => n.message), ["The picture finished loading after the script changed, so it was not added."]);
});

for (const stage of ["queued", "compressing", "failed compression", "storing"] as const) {
  test(`a shared restore stops the whole picture batch (first file: ${stage})`, async (t) => {
    const s = setup(t, null);
    s.f.collaboration.enter();
    const { compress, pictures } = s.f.ports;
    const store = pictures.store;
    t.mock.method(s.f.ports, "compress", async (...args: Parameters<typeof compress>) => {
      const data = await compress(...args);
      if (stage === "compressing" || stage === "failed compression") s.f.restore(7, null);
      if (stage === "failed compression") throw new Error("decode failed");
      return data;
    });
    t.mock.method(pictures, "store", async (...args: Parameters<typeof store>) => {
      const stored = await store(...args);
      if (stage === "storing") {
        s.f.restore(7, null);
        s.f.collaboration.dismissRestore();
      }
      return stored;
    });
    const input = s.q<HTMLInputElement>(".pk-file");
    Object.defineProperty(input, "files", { configurable: true, value: [s.file("one.png"), s.file("two.png")] });
    s.fire(input, "change");
    if (stage === "queued") s.f.restore(7, null);
    await settle();
    assert.deepEqual(s.f.compressed.map((c) => c[0]), stage === "queued" ? [] : ["one.png"]);
    assert.equal(s.f.pictures.persisted.length, stage === "storing" ? 1 : 0);
    assert.deepEqual(s.f.written, []);
    assert.equal(s.f.packaging(), undefined);
    assert.deepEqual(s.f.notices.shown.map((n) => n.message), ["The shared script was restored, so we stopped adding pictures."]);
  });
}

test("dismissing an earlier restore while a new picture is queued lets the new batch finish", async (t) => {
  const s = setup(t, null);
  s.f.collaboration.enter();
  s.f.restore(7, null);
  s.fire(s.q(".pk-board"), "drop", { dataTransfer: s.transfer([s.file("new.png")]) });
  s.f.collaboration.dismissRestore();
  await settle();
  assert.deepEqual(s.f.packaging()?.thumbnails.map((thumb) => thumb.name), ["new"]);
  assert.deepEqual(s.f.notices.shown, []);
});

test("a picture that could not be stored is not added, says so, and the rest of the batch stops", async (t) => {
  const s = setup(t, null);
  t.mock.method(s.f.ports.pictures, "store", () => Promise.resolve(null));
  const input = s.q<HTMLInputElement>(".pk-file");
  Object.defineProperty(input, "files", { configurable: true, value: [s.file("one.png"), s.file("two.png")] });
  s.fire(input, "change");
  await settle();
  await settle();
  assert.equal(s.f.packaging(), undefined);
  assert.deepEqual(s.f.written, []);
  assert.deepEqual(s.f.compressed.map((c) => c[0]), ["one.png"]);
  assert.deepEqual(s.f.notices.shown.map((n) => n.message), ["Could not store the picture, so it was not added."]);
});

test("dropped and pasted pictures land on the board, but a paste into a text field or while hidden is left alone", async (t) => {
  const s = setup(t, null);
  s.fire(s.q(".pk-board"), "drop", { dataTransfer: s.transfer([s.file("dropped.png")]) });
  await settle();
  assert.equal(s.f.packaging()?.thumbnails.length, 1);
  const paste = (target: EventTarget): Event => s.fire(target, "paste", { clipboardData: { files: [s.file("image.png")], types: ["Files"], getData: () => "" } });
  const pasted = paste(win.document.body);
  assert.equal(pasted.defaultPrevented, true);
  await settle();
  assert.equal(s.f.packaging()?.thumbnails.length, 2);
  const titleInput = s.q<HTMLInputElement>(".pk-title-input");
  assert.equal(paste(titleInput).defaultPrevented, false);
  s.host.hidden = true;
  assert.equal(paste(win.document.body).defaultPrevented, false);
  await settle();
  assert.equal(s.f.packaging()?.thumbnails.length, 2);
  assert.equal(s.mounted.shown(), false);
});

test("thumbnails reorder by dragging one onto another's place", (t) => {
  const s = setup(t);
  s.drag(s.q(`.pk-tile[data-id="K1"] .pk-tile-media`), s.tile("K2"));
  assert.deepEqual(s.f.written, [["moveThumbnail", "K1", 1]]);
  assert.deepEqual(s.all(".pk-tile").map((el) => el.dataset.id), ["K2", "K1"]);
  assert.deepEqual(s.all(".pk-tile-letter").map((el) => el.textContent), ["A", "B"]);
});

test("names and notes are written when the field is left, not on each keystroke", (t) => {
  const s = setup(t);
  const note = s.tile("K2").querySelector<HTMLTextAreaElement>(".pk-tile-note");
  assert.ok(note);
  note.focus();
  note.value = "Reshoot with the cabin behind";
  s.fire(note, "input");
  assert.deepEqual(s.f.written, []);
  s.fire(note, "focusout");
  const name = s.tile("K2").querySelector<HTMLInputElement>(".pk-tile-name");
  assert.ok(name);
  name.value = "Before / after";
  s.fire(name, "change");
  assert.deepEqual(s.f.written, [["setThumbnailNote", "K2", "Reshoot with the cabin behind"], ["renameThumbnail", "K2", "Before / after"]]);
  assert.equal(s.f.packaging()?.thumbnails[1]?.note, "Reshoot with the cabin behind");
});

test("leaving a field nobody typed in writes nothing, also when the script already has newer words", (t) => {
  const s = setup(t);
  const { thumbnails, titles } = sample();
  Object.assign(s.f.ports.document.current() ?? {}, { packaging: sample({
    thumbnails: thumbnails.map((thumb) => ({ ...thumb, name: "Newer name", note: "Newer note" })),
    titles: titles.map((title) => ({ ...title, text: "Newer title" }))
  }) });
  s.fire(s.tile("K1").querySelector(".pk-tile-name") as Element, "change");
  s.fire(s.tile("K1").querySelector(".pk-tile-note") as Element, "focusout");
  s.fire(s.titleRow("T1").querySelector(".pk-title-text") as Element, "focusout");
  assert.deepEqual(s.f.written, []);
});

test("leaving a note by pressing a button on the tile writes the note and still runs that button", (t) => {
  const s = setup(t);
  const tile = s.tile("K2");
  const note = tile.querySelector<HTMLTextAreaElement>(".pk-tile-note");
  const star = tile.querySelector<HTMLButtonElement>('[data-act="favourite"]');
  const remove = s.tile("K1").querySelector<HTMLButtonElement>('[data-act="remove"]');
  assert.ok(note && star && remove);
  note.focus();
  note.value = "Brighter sky";
  s.fire(note, "focusout");
  star.click();
  assert.equal(star.isConnected, true, "the pressed button is the one still on screen");
  assert.equal(s.tile("K2"), tile);
  const name = s.tile("K1").querySelector<HTMLInputElement>(".pk-tile-name");
  assert.ok(name);
  name.value = "Face close";
  s.fire(name, "change");
  remove.click();
  assert.deepEqual(s.f.written, [["setThumbnailNote", "K2", "Brighter sky"], ["setFavourite", "K2", true], ["renameThumbnail", "K1", "Face close"], ["removeThumbnail", "K1"]]);
  assert.deepEqual(s.all(".pk-tile").map((el) => el.dataset.id), ["K2"]);
  assert.deepEqual(s.all(".pk-tile-letter").map((el) => el.textContent), ["A"], "the tile that stays is lettered again");
});

test("leaving a title by pressing another title's remove button writes the edit and still removes", (t) => {
  const s = setup(t);
  const text = s.titleRow("T1").querySelector<HTMLTextAreaElement>(".pk-title-text");
  const remove = s.titleRow("T2").querySelector<HTMLButtonElement>('[data-act="remove"]');
  assert.ok(text && remove);
  text.focus();
  text.value = "Better first title";
  s.fire(text, "focusout");
  remove.click();
  assert.deepEqual(s.f.written, [["editTitle", "T1", "Better first title"], ["removeTitle", "T2"]]);
  assert.deepEqual(s.all(".pk-title").map((el) => el.dataset.id), ["T1"]);
});

test("leaving a title by pressing a kept pair's remove button or the Keep button writes the edit and still runs that button", (t) => {
  const s = setup(t);
  const text = s.titleRow("T1").querySelector<HTMLTextAreaElement>(".pk-title-text");
  const removePair = s.q('.pk-pair[data-id="P1"] [data-act="remove"]');
  const keepLabel = s.q(".pk-keep").lastChild;
  assert.ok(text && keepLabel);
  text.focus();
  text.value = "Better first title";
  s.fire(text, "focusout");
  removePair.click();
  assert.equal(keepLabel.isConnected, true, "the Keep button's label stays the node that was pressed");
  assert.deepEqual(s.f.written, [["editTitle", "T1", "Better first title"], ["removePair", "P1"]]);
  assert.deepEqual(s.all(".pk-pair").map((el) => el.dataset.id), []);
  assert.equal(s.q(".pk-pairs .pk-empty").textContent, "Keep a pair you like to compare it later.");
});

test("favourite and remove act on their own thumbnail", (t) => {
  const s = setup(t);
  const star = s.tile("K2").querySelector<HTMLButtonElement>('[data-act="favourite"]');
  assert.equal(star?.getAttribute("aria-pressed"), "false");
  star?.click();
  assert.equal(s.tile("K2").querySelector('[data-act="favourite"]')?.getAttribute("aria-pressed"), "true");
  s.tile("K1").querySelector<HTMLButtonElement>('[data-act="remove"]')?.click();
  assert.deepEqual(s.f.written, [["setFavourite", "K2", true], ["removeThumbnail", "K1"]]);
  assert.deepEqual(s.all(".pk-tile").map((el) => el.dataset.id), ["K2"]);
  assert.equal(s.cardImage(), "blob:" + "b".repeat(64), "the preview moves on to a thumbnail that is still there");
});

test("tiles draw every layer still showing over the picture, and the switch hides the overlay", (t) => {
  t.mock.method(win.HTMLElement.prototype, "getBoundingClientRect", () => new win.DOMRect(0, 0, 320, 180));
  const s = setup(t);
  assert.equal(strokes.length, 1, "Ben's layer is drawn and Cleo's cleared layer is not");
  assert.equal(s.tile("K1").querySelector(".pk-tile-marked")?.getAttribute("title"), "Marked up by Ben");
  const toggle = s.q(".pk-marks-switch");
  assert.equal(toggle.getAttribute("aria-checked"), "true");
  toggle.click();
  assert.equal(toggle.getAttribute("aria-checked"), "false");
  assert.equal(s.q(".pk-board").classList.contains("is-marks-hidden"), true);
  assert.deepEqual(s.f.written, [], "showing or hiding markup is view state, not a document change");
});

test("tile marks land on the same spot of a square or portrait picture that the tile crops to fill", (t) => {
  t.mock.method(win.HTMLElement.prototype, "getBoundingClientRect", () => new win.DOMRect(0, 0, 320, 180));
  const shaped = (ch: string, width: number, height: number, points: number[]) => ({
    id: "K" + ch, imageRef: { ...picture(ch), width, height }, name: "", note: "",
    layers: { ada: { by: "Ada", rev: 1, marks: [{ kind: "pen", color: "#e5383b", width: 0.01, points }] } }
  });
  placed.moves.length = 0;
  setup(t, { thumbnails: [shaped("a", 1000, 1000, [0.5, 0.25, 0.6, 0.6]), shaped("b", 720, 1280, [0.25, 0.4, 0.6, 0.6])], titles: [], pairs: [] });
  const round = (p: [number, number] | undefined) => p?.map((n) => Math.round(n * 10) / 10);
  assert.deepEqual(round(placed.moves[0]), [160, 10], "a square picture: 320 wide, 70 cropped off the top");
  assert.deepEqual(round(placed.moves[1]), [80, 33.1], "a portrait picture: 320 wide, 194.4 cropped off the top");
});

test("the preview shows the chosen thumbnail and title as feed cards with the read time, never with marks", (t) => {
  const s = setup(t);
  assert.equal(s.cardImage(), "blob:" + "a".repeat(64));
  assert.equal(s.cardTitle(), "First title");
  assert.equal(s.q(".pk-card-small .pk-card-title").textContent, "First title");
  assert.deepEqual(s.all(".pk-dur").map((el) => el.textContent), ["8:42", "8:42"]);
  assert.equal(s.q(".pk-rail").querySelector("canvas"), null, "no mark overlay anywhere in the preview");
  s.q('[data-feed="light"]').click();
  assert.equal(s.q(".pk-feed").dataset.feed, "light");
  assert.equal(s.q('[data-feed="light"]').getAttribute("aria-pressed"), "true");
  s.q(`.pk-tile[data-id="K2"] .pk-tile-media`).click();
  assert.equal(s.cardImage(), "blob:" + "b".repeat(64));
  assert.deepEqual(s.f.written, []);
});

test("titles are added with Enter, edited in place on Enter or leaving, counted, and removed", (t) => {
  const s = setup(t);
  const input = s.q<HTMLInputElement>(".pk-title-input");
  input.value = "  Off grid at last ";
  s.key(input, "Enter");
  assert.equal(input.value, "");
  assert.deepEqual(s.all(".pk-title-text").map((el) => (el as HTMLTextAreaElement).value), ["First title", "x".repeat(75), "Off grid at last"]);
  assert.equal(s.cardTitle(), "Off grid at last", "a new title goes straight into the preview");
  assert.equal(s.titleRow("T2").querySelector(".pk-chars")?.classList.contains("is-long"), true);
  assert.equal(s.titleRow("T1").querySelector(".pk-chars")?.textContent, "11");
  const text = s.titleRow("T1").querySelector<HTMLTextAreaElement>(".pk-title-text");
  assert.ok(text);
  text.focus();
  text.value = "A much better first title";
  s.fire(text, "input");
  assert.equal(s.titleRow("T1").querySelector(".pk-chars")?.textContent, "25");
  s.key(text, "Enter");
  const other = s.titleRow("T2").querySelector<HTMLTextAreaElement>(".pk-title-text");
  assert.ok(other);
  other.value = "Short";
  s.fire(other, "focusout");
  s.titleRow("T1").querySelector<HTMLButtonElement>('[data-act="remove"]')?.click();
  assert.deepEqual(s.f.written, [["addTitle", "Off grid at last"], ["editTitle", "T1", "A much better first title"], ["editTitle", "T2", "Short"], ["removeTitle", "T1"]]);
  assert.equal(s.titleRow("T2").querySelector(".pk-chars")?.classList.contains("is-long"), false);
});

test("Escape restores the title count, warning and tooltip without saving", (t) => {
  const s = setup(t, sample({ titles: [{ id: "T1", text: "Hello" }] }));
  const text = s.q<HTMLTextAreaElement>(".pk-title-text");
  const chars = s.q(".pk-chars");
  const tooltip = chars.title;
  text.focus();
  typeInto(s, text, "x".repeat(90));
  assert.equal(chars.textContent, "90");
  assert.equal(chars.classList.contains("is-long"), true);
  assert.notEqual(chars.title, tooltip);
  s.key(text, "Escape");
  assert.equal(text.value, "Hello");
  assert.equal(chars.textContent, "5");
  assert.equal(chars.classList.contains("is-long"), false);
  assert.equal(chars.title, tooltip);
  assert.deepEqual(s.f.written, []);
});

test("a blank title edit is not written and the old text comes back", (t) => {
  const s = setup(t);
  const text = s.titleRow("T1").querySelector<HTMLTextAreaElement>(".pk-title-text");
  assert.ok(text);
  text.value = "   ";
  s.fire(text, "focusout");
  assert.deepEqual(s.f.written, []);
  assert.equal(s.titleRow("T1").querySelector<HTMLTextAreaElement>(".pk-title-text")?.value, "First title");
});

test("titles reorder by dragging, and a title dropped on a thumbnail tries that pair in the preview", (t) => {
  const s = setup(t);
  s.drag(s.titleRow("T2"), s.titleRow("T1"));
  assert.deepEqual(s.f.written, [["moveTitle", "T2", 0]]);
  s.drag(s.titleRow("T1"), s.tile("K2"));
  assert.equal(s.cardImage(), "blob:" + "b".repeat(64));
  assert.equal(s.cardTitle(), "First title");
  assert.equal(s.f.written.length, 1, "trying a pair writes nothing");
});

test("titles sit in the left board above thumbnails, and dropping a thumbnail on titles does not reorder thumbnails", (t) => {
  const s = setup(t);
  const board = s.q(".pk-board");
  const thumbs = s.q(".pk-thumbs-section");
  const titles = s.q(".pk-titles-section");
  assert.equal(board.contains(thumbs), true);
  assert.equal(board.contains(titles), true);
  assert.equal(s.q(".pk-rail").contains(titles), false);
  assert.ok(titles.compareDocumentPosition(thumbs) & win.Node.DOCUMENT_POSITION_FOLLOWING);
  s.drag(s.q(`.pk-tile[data-id="K1"] .pk-tile-media`), s.titleRow("T1"));
  assert.deepEqual(s.f.written, []);
  assert.deepEqual(s.all(".pk-tile").map((el) => el.dataset.id), ["K1", "K2"]);
});

test("a kept pair shows its thumbnail and is ticked ready for approval, filtered and copied as a list", async (t) => {
  const s = setup(t, sample({ pairs: [{ id: "P1", thumb: "K2", title: "T1" }, { id: "P2", thumb: "K1", title: "T2" }] }));
  assert.deepEqual(s.all(".pk-pair-thumb").map((img) => img.getAttribute("src")), ["blob:" + "b".repeat(64), "blob:" + "a".repeat(64)]);
  const copy = s.q<HTMLButtonElement>('[data-act="copy-ready"]');
  assert.equal(copy.disabled, true);
  s.q('.pk-pair[data-id="P1"] [data-act="ready"]').click();
  assert.deepEqual(s.f.written, [["setPairReady", "P1", true]]);
  assert.equal(s.q('.pk-pair[data-id="P1"] [data-act="ready"]').getAttribute("aria-pressed"), "true");
  assert.equal(s.q('.pk-pair[data-id="P1"]').classList.contains("is-ready"), true);
  assert.equal(s.q('[data-filter="ready"]').textContent, "Ready for approval 1");
  assert.equal(copy.disabled, false);
  s.q('[data-filter="ready"]').click();
  assert.deepEqual(s.all(".pk-pair").map((el) => el.dataset.id), ["P1"]);
  copy.click();
  await settle();
  assert.deepEqual(s.f.copied, ["B1 | First title | Thumbnail: Before"]);
  assert.equal(s.f.notices.shown.at(-1)?.message, "Copied 1 pair ready for approval.");
  s.f.clipboardFails();
  copy.click();
  await settle();
  assert.deepEqual([s.f.notices.shown.at(-1)?.message, s.f.notices.shown.at(-1)?.kind], ["Could not reach the clipboard.", "warn"]);
  s.q('.pk-pair[data-id="P1"] [data-act="ready"]').click();
  assert.deepEqual(s.f.written.at(-1), ["setPairReady", "P1", false]);
  assert.deepEqual(s.all(".pk-pair").map((el) => el.dataset.id), []);
  assert.equal(s.q(".pk-pairs .pk-empty").textContent, "No pairs are ready for approval yet. Tick a kept pair to mark it.");
  s.q('[data-filter="all"]').click();
  assert.deepEqual(s.all(".pk-pair").map((el) => el.dataset.id), ["P1", "P2"]);
});

function latePicture(t: TestContext) {
  win.document.body.replaceChildren();
  const f = fakePackagingPorts(win, sample());
  const arrived = new Set<string>();
  let deliver: () => void = () => {};
  const mounted = startPackaging({ ...f.ports, pictures: { ...f.ports.pictures,
    urlFor: (sha: string) => (arrived.has(sha) ? "blob:" + sha : null),
    ensureBytes: (shas: readonly string[]) => new Promise((resolve) => { deliver = () => { shas.forEach((sha) => arrived.add(sha)); resolve([]); }; }) } });
  const host = win.document.createElement("section");
  win.document.body.append(host);
  mounted.views[0]?.render(host);
  t.after(() => { mounted.dispose(); });
  const thumb = () => win.document.querySelector<HTMLImageElement>('.pk-pair[data-id="P1"] .pk-pair-thumb');
  return { mounted, host, thumb, deliver: (): void => { deliver(); } };
}

test("a kept pair's thumbnail fills in when its picture arrives after the tab opened", async (t) => {
  const { thumb, deliver } = latePicture(t);
  assert.equal(thumb()?.hidden, true);
  deliver();
  await settle();
  assert.equal(thumb()?.getAttribute("src"), "blob:" + "b".repeat(64));
  assert.equal(thumb()?.hidden, false);
});

test("a shared thumbnail fills in when its download finishes after the tab asked for it", async (t) => {
  win.document.body.replaceChildren();
  const f = fakePackagingPorts(win, sample());
  const arrived = new Set<string>();
  const listeners = new Set<() => void>();
  const mounted = startPackaging({ ...f.ports, pictures: { ...f.ports.pictures,
    urlFor: (sha: string) => (arrived.has(sha) ? "blob:" + sha : null),
    ensureBytes: (shas: readonly string[]) => Promise.resolve([...shas]),
    onArrived: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } } });
  const host = win.document.createElement("section");
  win.document.body.append(host);
  mounted.views[0]?.render(host);
  t.after(() => { mounted.dispose(); });
  const src = (selector: string) => win.document.querySelector(selector)?.getAttribute("src") ?? null;
  const tile = '.pk-tile[data-id="K2"] img', pair = '.pk-pair[data-id="P1"] .pk-pair-thumb';
  await settle();
  assert.deepEqual([src(tile), src(pair)], [null, null]);
  arrived.add("b".repeat(64));
  for (const announce of listeners) announce();
  assert.deepEqual([src(tile), src(pair)], ["blob:" + "b".repeat(64), "blob:" + "b".repeat(64)]);
  mounted.dispose();
  assert.equal(listeners.size, 0);
});

test("a kept pair's thumbnail that arrived while the tab was hidden shows when it opens again", async (t) => {
  const { mounted, host, thumb, deliver } = latePicture(t);
  host.hidden = true;
  deliver();
  await settle();
  assert.equal(thumb()?.hidden, true, "nothing drawn while hidden");
  host.hidden = false;
  mounted.views[0]?.render(host);
  await settle();
  assert.equal(thumb()?.getAttribute("src"), "blob:" + "b".repeat(64));
  assert.equal(thumb()?.hidden, false);
});

test("keeping the pair in the preview lists it by letter and number, and a kept pair loads back or goes", (t) => {
  const s = setup(t);
  assert.deepEqual(s.all(".pk-pair-id").map((el) => el.textContent), ["B1"]);
  const keep = s.q<HTMLButtonElement>(".pk-keep");
  assert.equal(keep.disabled, false);
  keep.click();
  assert.deepEqual(s.f.written, [["addPair", "K1", "T1"]]);
  assert.deepEqual(s.all(".pk-pair-id").map((el) => el.textContent), ["B1", "A1"]);
  assert.equal(s.q<HTMLButtonElement>(".pk-keep").disabled, true);
  assert.equal(s.q(".pk-keep").textContent, "Already kept");
  s.q('.pk-pair[data-id="P1"]').click();
  assert.equal(s.cardImage(), "blob:" + "b".repeat(64));
  s.q('.pk-pair[data-id="P1"] [data-act="remove"]').click();
  assert.deepEqual(s.f.written.at(-1), ["removePair", "P1"]);
  assert.deepEqual(s.all(".pk-pair-id").map((el) => el.textContent), ["A1"]);
});

test("Shuffle tries another thumbnail and title", (t) => {
  const s = setup(t);
  s.q(".pk-shuffle").click();
  assert.equal(s.cardImage(), "blob:" + "b".repeat(64));
  assert.equal(s.cardTitle(), "x".repeat(75));
});

function frame(s: ReturnType<typeof setup>, t: TestContext): HTMLElement {
  const stage = s.q(".pk-markup .annotate-stage");
  const box = s.q(".pk-markup .annotate-frame");
  t.mock.method(stage, "getBoundingClientRect", () => new win.DOMRect(0, 0, 148, 148));
  t.mock.method(box, "getBoundingClientRect", () => new win.DOMRect(0, 0, 100, 100));
  const img = s.q<HTMLImageElement>(".pk-markup .annotate-img");
  Object.defineProperties(img, { naturalWidth: { value: 100 }, naturalHeight: { value: 100 } });
  img.dispatchEvent(new win.Event("load"));
  return box;
}

function pointer(target: HTMLElement, type: string, x: number): void {
  const event = new win.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: x });
  Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "pen" } });
  target.dispatchEvent(event);
}

test("markup saves the person's marks as their own layer and never touches the picture", async (t) => {
  const s = setup(t);
  s.tile("K2").querySelector<HTMLButtonElement>('[data-act="markup"]')?.click();
  const modal = s.q(".pk-markup");
  assert.equal(modal.hidden, false);
  assert.equal(s.q(".pk-markup .annotate-title").textContent, "Mark up thumbnail B");
  await settle();
  const box = frame(s, t);
  pointer(box, "pointerdown", 10);
  pointer(box, "pointermove", 40);
  pointer(box, "pointerup", 60);
  const note = s.q<HTMLTextAreaElement>(".pk-markup-note");
  note.value = "Text too small";
  s.q('.pk-markup [data-aact="done"]').click();
  assert.equal(modal.hidden, true);
  assert.deepEqual(s.f.written, [["saveMarkup", "K2", "Ada", 1, "Text too small"]], "marks and note are one write, so one undo step");
  const saved = s.f.packaging()?.thumbnails[1];
  assert.deepEqual(saved?.imageRef, picture("b"), "the picture itself is unchanged");
  assert.deepEqual(Object.keys(saved?.layers ?? {}), ["ada"]);
  assert.equal(saved?.layers["ada"]?.by, "Ada");
});

test("an untouched layer follows incoming marks and erasures without making them local edits", async (t) => {
  const s = setup(t);
  const note = await openMarkup(s, t, "K2");
  const clear = s.q<HTMLButtonElement>('.pk-markup [data-aact="clear"]');
  typeInto(s, note, "Crop here");
  s.f.ports.writers.saveMarkup("K2", "ADA", [pen(0.2)], null);
  assert.equal(clear.disabled, false);
  assert.equal(s.q<HTMLButtonElement>('.pk-markup [data-aact="undo"]').disabled, true);
  s.f.ports.writers.saveMarkup("K2", "Ada", [], null);
  assert.equal(clear.disabled, true);
  s.q('.pk-markup [data-aact="done"]').click();
  assert.deepEqual(s.f.written.at(-1), ["saveMarkup", "K2", "Ada", null, "Crop here"]);
  assert.deepEqual(s.f.notices.shown, []);
});

test("a stroke in progress survives a peer edit, and a refused Done retries against the latest layer", async (t) => {
  const s = setup(t);
  const note = await openMarkup(s, t, "K2");
  const box = s.q(".pk-markup .annotate-frame");
  const done = s.q('.pk-markup [data-aact="done"]');
  const save = s.f.ports.writers.saveMarkup;
  save("K2", "Ada", [pen(0.2), pen(0.2), pen(0.5)], null);
  pointer(box, "pointerdown", 10);
  save("K2", "Ada", [pen(0.2), pen(0.2), pen(0.7)], null);
  pointer(box, "pointerup", 60);
  typeInto(s, note, "Keep me");
  s.f.refuse(true);
  done.click();
  assert.equal(s.q(".pk-markup").hidden, false);
  assert.equal(s.f.notices.shown.length, 0);
  s.f.refuse(false);
  save("K2", "Ada", [pen(0.2), pen(0.2), pen(0.8)], null);
  done.click();
  const thumb = s.f.packaging()?.thumbnails[1];
  assert.equal(thumb?.note, "Keep me");
  assert.deepEqual(thumb?.layers.ada?.marks, [pen(0.2), pen(0.2), pen(0.8),
    { kind: "pen", color: "#e5383b", width: 0.008, points: [0.1, 0.1, 0.6, 0.6] }]);
  assert.match(s.f.notices.shown.at(-1)?.message ?? "", /combined/);
});

test("Clear all removes the marks seen locally and leaves a co-writer's new stroke", async (t) => {
  const s = setup(t);
  const save = s.f.ports.writers.saveMarkup;
  save("K2", "Ada", [pen(0.2)], null);
  await openMarkup(s, t, "K2");
  s.q('.pk-markup [data-aact="clear"]').click();
  save("K2", "Ada", [pen(0.2), pen(0.7)], null);
  s.q('.pk-markup [data-aact="done"]').click();
  assert.deepEqual(s.f.packaging()?.thumbnails[1]?.layers.ada?.marks, [pen(0.7)]);
});

test("identical additions need no duplicate stroke or write", async (t) => {
  const s = setup(t);
  await openMarkup(s, t, "K2");
  const box = s.q(".pk-markup .annotate-frame");
  pointer(box, "pointerdown", 10);
  pointer(box, "pointerup", 60);
  s.f.ports.writers.saveMarkup("K2", "Ada", [{ kind: "pen", color: "#e5383b", width: 0.008, points: [0.1, 0.1, 0.6, 0.6] }], null);
  s.q('.pk-markup [data-aact="done"]').click();
  assert.equal(s.q(".pk-markup").hidden, true);
  assert.equal(s.f.written.length, 1);
});

test("a text mark being typed survives a peer edit and an overfull layer never truncates either edit", async (t) => {
  const s = setup(t);
  await openMarkup(s, t, "K2");
  s.q('.pk-markup [data-tool="text"]').click();
  const box = s.q(".pk-markup .annotate-frame");
  pointer(box, "pointerdown", 10);
  pointer(box, "pointerup", 10);
  typeInto(s, s.q<HTMLTextAreaElement>(".pk-markup .annotate-textbox"), "Keep me");
  const full = Array.from({ length: MAX_MARKS }, () => pen(0.2));
  const save = s.f.ports.writers.saveMarkup;
  save("K2", "Ada", full, null);
  const done = s.q('.pk-markup [data-aact="done"]');
  done.click();
  assert.equal(s.q(".pk-markup").hidden, false);
  assert.equal(s.f.written.length, 1);
  assert.match(s.f.notices.shown.at(-1)?.message ?? "", /limit/);
  save("K2", "Ada", full.slice(1), null);
  done.click();
  const marks = s.f.packaging()?.thumbnails[1]?.layers.ada?.marks;
  assert.deepEqual(marks?.slice(0, -1), full.slice(1));
  const label = marks?.at(-1);
  assert.ok(label?.kind === "text");
  assert.equal(label.text, "Keep me");
});

test("markup opens on the person's own layer and Cancel with no edits just closes", async (t) => {
  const s = setup(t, sample({
    thumbnails: [{ id: "K1", imageRef: picture("a"), name: "", note: "", layers: { ada: { by: "Ada", rev: 2, marks: [pen(0.1), pen(0.4)] }, ben: { by: "Ben", rev: 1, marks: [pen(0.2)] } } }]
  }));
  await openMarkup(s, t, "K1");
  const cancel = s.q('.pk-markup [data-aact="cancel"]');
  cancel.click();
  assert.equal(s.q(".pk-markup").hidden, true);
  assert.equal(cancel.textContent, "Cancel");
  assert.deepEqual(s.f.written, []);
});

test("Cancel after drawing asks once before discarding, and Escape does the same", async (t) => {
  const s = setup(t);
  s.tile("K1").querySelector<HTMLButtonElement>('[data-act="markup"]')?.click();
  await settle();
  const box = frame(s, t);
  pointer(box, "pointerdown", 20);
  pointer(box, "pointerup", 30);
  s.key(win.document.body, "Escape");
  assert.equal(s.q('.pk-markup [data-aact="cancel"]').textContent, "Discard changes?");
  assert.equal(s.q(".pk-markup").hidden, false);
  s.q('.pk-markup [data-aact="cancel"]').click();
  assert.equal(s.q(".pk-markup").hidden, true);
  assert.deepEqual(s.f.written, []);
});

test("a thumbnail removed while it is being marked up closes the editor with a notice", async (t) => {
  const s = setup(t);
  await openMarkup(s, t, "K1");
  s.f.ports.writers.removeThumbnail("K1");
  assert.equal(s.q(".pk-markup").hidden, true);
  assert.deepEqual(s.f.notices.shown.map((n) => n.message), ["This thumbnail was removed while you were marking it up, so your marks weren’t saved."]);
});

test("a script replaced while a thumbnail is being marked up closes the editor and writes nothing into the new one", async (t) => {
  const s = setup(t);
  s.tile("K1").querySelector<HTMLButtonElement>('[data-act="markup"]')?.click();
  await settle();
  const box = frame(s, t);
  pointer(box, "pointerdown", 10);
  pointer(box, "pointerup", 40);
  s.q<HTMLTextAreaElement>(".pk-markup-note").value = "Old script's note";
  s.f.replace(sample());
  s.q('.pk-markup [data-aact="done"]').click();
  assert.equal(s.q(".pk-markup").hidden, true);
  assert.deepEqual(s.f.written, []);
  assert.deepEqual(s.f.notices.shown.map((n) => n.message), ["The script was replaced while you were marking it up, so your marks and your note weren’t saved."]);
});

test("a shared version restore while a thumbnail is being marked up closes the editor and keeps the restored layer", async (t) => {
  const s = setup(t);
  s.f.collaboration.enter();
  s.tile("K1").querySelector<HTMLButtonElement>('[data-act="markup"]')?.click();
  await settle();
  const box = frame(s, t);
  pointer(box, "pointerdown", 10);
  pointer(box, "pointerup", 40);
  const restored = sample({ thumbnails: [{ id: "K1", imageRef: picture("a"), name: "Face", note: "Restored note", layers: { ada: { by: "Ada", rev: 4, marks: [pen(0.5)] } } }] });
  s.f.restore(7, restored);
  s.q('.pk-markup [data-aact="done"]').click();
  assert.equal(s.q(".pk-markup").hidden, true);
  assert.deepEqual(s.f.written, []);
  assert.equal(s.f.packaging()?.thumbnails[0]?.layers["ada"]?.rev, 4, "the restored layer is left as restored");
  assert.deepEqual(s.f.notices.shown.map((n) => n.message), ["The shared script was restored to an earlier version while you were marking it up, so your marks weren’t saved."]);
});

test("an earlier restore leaves an open markup alone when it is dismissed, and a later one still closes it", async (t) => {
  const s = setup(t);
  s.f.collaboration.enter();
  s.f.collaboration.noteRestore(7);
  s.tile("K1").querySelector<HTMLButtonElement>('[data-act="markup"]')?.click();
  await settle();
  s.f.collaboration.setLocalPending(true);
  s.f.collaboration.dismissRestore();
  assert.equal(s.q(".pk-markup").hidden, false);
  assert.deepEqual(s.f.notices.shown, []);
  s.f.collaboration.noteRestore(9);
  assert.equal(s.q(".pk-markup").hidden, true);
  assert.equal(s.f.notices.shown.length, 1);
  s.tile("K1").querySelector<HTMLButtonElement>('[data-act="markup"]')?.click();
  s.f.collaboration.leave();
  assert.equal(s.q(".pk-markup").hidden, false);
  assert.equal(s.f.notices.shown.length, 1);
});

test("markup Done writes nothing once the document it was opened on is no longer the one held", async (t) => {
  const s = setup(t);
  s.tile("K1").querySelector<HTMLButtonElement>('[data-act="markup"]')?.click();
  await settle();
  const box = frame(s, t);
  pointer(box, "pointerdown", 10);
  pointer(box, "pointerup", 40);
  s.f.ownership.replace();
  s.q('.pk-markup [data-aact="done"]').click();
  assert.equal(s.q(".pk-markup").hidden, true);
  assert.deepEqual(s.f.written, []);
  assert.deepEqual(s.f.notices.shown.map((n) => n.message), ["The script was replaced while you were marking it up, so your marks weren’t saved."]);
});

function undownloaded(t: TestContext, shared = true, lookup?: Promise<string[]>) {
  win.document.body.replaceChildren();
  const f = fakePackagingPorts(win, sample());
  if (shared) f.collaboration.enter();
  const arrived = new Set<string>();
  const listeners = new Set<() => void>();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const mounted = startPackaging({ ...f.ports, pictures: { ...f.ports.pictures,
    urlFor: (sha: string) => (arrived.has(sha) ? "blob:" + sha : null),
    ensureBytes: (shas: readonly string[]) => lookup ?? Promise.resolve(shas.filter((sha) => !arrived.has(sha))),
    onArrived: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } } });
  const host = win.document.createElement("section");
  win.document.body.append(host);
  mounted.views[0]?.render(host);
  t.after(() => { mounted.dispose(); });
  const q = (selector: string): HTMLElement => {
    const found = win.document.querySelector<HTMLElement>(selector);
    assert.ok(found, selector);
    return found;
  };
  const note = (): HTMLTextAreaElement => q(".pk-markup-note") as HTMLTextAreaElement;
  const done = (): HTMLButtonElement => q('.pk-markup [data-aact="done"]') as HTMLButtonElement;
  const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  return {
    f, listeners, q, note, done, flush,
    open: async (): Promise<void> => { q('.pk-tile[data-id="K2"] [data-act="markup"]').click(); await flush(); },
    arrive: (): void => { arrived.add("b".repeat(64)); for (const announce of [...listeners]) announce(); },
    modal: () => q(".pk-markup"),
    src: () => q(".pk-markup .annotate-img").getAttribute("src"),
    messages: () => f.notices.shown.map((n) => n.message)
  };
}

const UNAVAILABLE = "This thumbnail’s picture isn’t available here, so it can’t be marked up right now.";

test("markup on a shared picture that is still downloading waits for it and then loads it", async (t) => {
  const s = undownloaded(t);
  const before = s.listeners.size;
  await s.open();
  assert.equal(s.modal().hidden, false);
  assert.deepEqual(s.messages(), []);
  assert.equal(s.done().disabled, true);
  assert.equal(s.note().readOnly, true, "nothing can be typed that a give-up would lose");
  s.f.pictures.pictures.internDataUrl("data:image/jpeg;base64,AQ==");
  for (const announce of s.listeners) announce();
  assert.equal(s.src(), null, "another picture's arrival is not this one");
  s.arrive();
  assert.equal(s.src(), "blob:" + "b".repeat(64));
  assert.equal(s.listeners.size, before, "the wait ends once the picture is here");
  t.mock.timers.tick(60_000);
  assert.equal(s.modal().hidden, false);
  assert.deepEqual(s.messages(), []);
  assert.equal(s.note().readOnly, true, "the image could still fail to load");
  s.q(".pk-markup .annotate-img").dispatchEvent(new win.Event("load"));
  assert.equal(s.note().readOnly, false);
  assert.equal(s.done().disabled, false);
});

test("markup keeps the note read-only from a slow lookup until the download times out", async (t) => {
  const lookup = Promise.withResolvers<string[]>();
  const s = undownloaded(t, true, lookup.promise);
  const before = s.listeners.size;
  await s.open();
  assert.equal(s.note().readOnly, true, "the initial lookup is still pending");
  lookup.resolve([picture("b").sha256]);
  await s.flush();
  t.mock.timers.tick(29_999);
  assert.equal(s.modal().hidden, false);
  assert.equal(s.note().readOnly, true);
  t.mock.timers.tick(1);
  assert.equal(s.modal().hidden, true);
  assert.deepEqual(s.messages(), [UNAVAILABLE]);
  assert.equal(s.listeners.size, before);
  assert.deepEqual(s.f.written, []);
});

test("markup protects the note when a local image fails and allows editing after a successful retry", async (t) => {
  const s = setup(t);
  s.tile("K1").querySelector<HTMLButtonElement>('[data-act="markup"]')?.click();
  await settle();
  const note = s.q<HTMLTextAreaElement>(".pk-markup-note");
  assert.equal(note.readOnly, true);
  s.fire(s.q(".pk-markup .annotate-img"), "error");
  assert.equal(s.q(".pk-markup").hidden, true);
  assert.equal(note.readOnly, true);
  assert.deepEqual(s.f.written, []);
  assert.equal(s.f.notices.shown[0]?.message, "This thumbnail’s picture couldn’t be opened for marking up.");
  const reopened = await openMarkup(s, t, "K1");
  assert.equal(reopened.value, "Wide shot");
  assert.equal(reopened.readOnly, false);
  typeInto(s, reopened, "Frame this closer");
  s.q('.pk-markup [data-aact="done"]').click();
  assert.equal(noteOf(s), "Frame this closer");
});

test("markup does not wait for a picture that nothing can download", async (t) => {
  const s = undownloaded(t, false);
  await s.open();
  assert.equal(s.modal().hidden, true);
  assert.deepEqual(s.messages(), [UNAVAILABLE]);
});

test("closing the markup window while it waits for the picture stops the wait", async (t) => {
  const s = undownloaded(t);
  const before = s.listeners.size;
  await s.open();
  s.q('.pk-markup [data-aact="cancel"]').click();
  assert.equal(s.modal().hidden, true);
  assert.equal(s.listeners.size, before);
  s.arrive();
  t.mock.timers.tick(60_000);
  assert.equal(s.src(), null);
  assert.deepEqual(s.messages(), []);
});

test("a paste while the markup editor is open is left to the editor", (t) => {
  const s = setup(t);
  s.tile("K1").querySelector<HTMLButtonElement>('[data-act="markup"]')?.click();
  const event = s.fire(win.document.body, "paste", { clipboardData: { files: [s.file("image.png")], types: ["Files"], getData: () => "" } });
  assert.equal(event.defaultPrevented, false);
  assert.equal(s.mounted.markupOpen(), true);
});

test("a refused write keeps what was typed and changes nothing", (t) => {
  const s = setup(t);
  s.f.refuse(true);
  const input = s.q<HTMLInputElement>(".pk-title-input");
  input.value = "Kept text";
  s.key(input, "Enter");
  assert.equal(input.value, "Kept text");
  assert.equal(s.all(".pk-title").length, 2);
});

test("a replaced script resets the selection, and dispose removes every listener and the editor", (t) => {
  const s = setup(t);
  s.q(`.pk-tile[data-id="K2"] .pk-tile-media`).click();
  s.f.replace(sample());
  assert.equal(s.cardImage(), "blob:" + "a".repeat(64));
  s.mounted.dispose();
  s.mounted.dispose();
  assert.equal(s.f.listenerCount(), 0);
  assert.equal(win.document.querySelector(".pk-markup"), null);
  assert.equal(s.host.querySelector(".pk"), null);
});

async function openMarkup(s: ReturnType<typeof setup>, t: TestContext, id: string): Promise<HTMLTextAreaElement> {
  s.tile(id).querySelector<HTMLButtonElement>('[data-act="markup"]')?.click();
  await settle();
  frame(s, t);
  return s.q<HTMLTextAreaElement>(".pk-markup-note");
}

const noteOf = (s: ReturnType<typeof setup>): string | undefined => s.f.packaging()?.thumbnails[0]?.note;

function typeInto(s: ReturnType<typeof setup>, box: HTMLTextAreaElement, text: string): void {
  box.value = text;
  s.fire(box, "input");
}

test("an untouched markup Notes box shows a co-writer's newer note, and Done leaves it alone", async (t) => {
  const s = setup(t);
  const note = await openMarkup(s, t, "K1");
  s.f.ports.writers.setThumbnailNote("K1", "Ben: reshoot it");
  assert.equal(note.value, "Ben: reshoot it");
  s.q('.pk-markup [data-aact="done"]').click();
  assert.equal(noteOf(s), "Ben: reshoot it");
  assert.equal(s.q(".pk-markup").hidden, true);
});

test("words typed in the markup Notes box and a co-writer's newer note are both kept", async (t) => {
  const s = setup(t);
  const note = await openMarkup(s, t, "K1");
  s.f.ports.writers.setThumbnailNote("K1", "Ben: reshoot it");
  typeInto(s, note, "Wide shot, closer");
  s.f.ports.writers.setThumbnailNote("K1", "Ben: reshoot it at dusk");
  s.q('.pk-markup [data-aact="done"]').click();
  assert.equal(noteOf(s), "Wide shot, closer\n\nBen: reshoot it at dusk");
  assert.match(s.f.notices.shown.at(-1)?.message ?? "", /both notes were kept/);
});

test("a co-writer's note saved after words were typed in the markup window is kept too", async (t) => {
  const s = setup(t);
  const note = await openMarkup(s, t, "K1");
  typeInto(s, note, "Mine");
  s.f.ports.writers.setThumbnailNote("K1", "Ben: reshoot it");
  assert.equal(note.value, "Mine");
  s.q('.pk-markup [data-aact="done"]').click();
  assert.equal(noteOf(s), "Mine\n\nBen: reshoot it");
});

test("two notes too long together are both put in the box, and nothing is written until it is shortened", async (t) => {
  const s = setup(t);
  const note = await openMarkup(s, t, "K1");
  typeInto(s, note, "m".repeat(1500));
  s.f.ports.writers.setThumbnailNote("K1", "b".repeat(1500));
  s.q('.pk-markup [data-aact="done"]').click();
  assert.equal(noteOf(s), "b".repeat(1500));
  assert.equal(s.q(".pk-markup").hidden, false);
  assert.equal(note.value, "m".repeat(1500) + "\n\n" + "b".repeat(1500));
  assert.match(s.f.notices.shown.at(-1)?.message ?? "", /too long/);
  s.q('.pk-markup [data-aact="done"]').click();
  assert.equal(noteOf(s), "b".repeat(1500));
  typeInto(s, note, "shortened");
  s.q('.pk-markup [data-aact="done"]').click();
  assert.equal(noteOf(s), "shortened");
});

const openGroups = (s: ReturnType<typeof setup>): string[] => s.mounted.boxes.filter((g) => g.open()).flatMap((g) => g.names());

test("a note already joined into the box is not added a second time", async (t) => {
  const s = setup(t);
  const note = await openMarkup(s, t, "K1");
  const m = "m".repeat(1500), b = "b".repeat(1500), c = "c".repeat(1500);
  typeInto(s, note, m);
  for (const theirs of [b, c, b]) {
    s.f.ports.writers.setThumbnailNote("K1", theirs);
    s.q('.pk-markup [data-aact="done"]').click();
    if (theirs === c) assert.equal(note.value, m + "\n\n" + c);
  }
  assert.equal(note.value, m + "\n\n" + b);
});

test("a markup note too long to write counts as words left in a box, and is named when the script is replaced", async (t) => {
  const s = setup(t);
  const note = await openMarkup(s, t, "K1");
  typeInto(s, note, "m".repeat(1500));
  assert.deepEqual(openGroups(s), []);
  s.f.ports.writers.setThumbnailNote("K1", "b".repeat(1500));
  s.q('.pk-markup [data-aact="done"]').click();
  assert.deepEqual(openGroups(s), ["the notes on thumbnail A in Packaging"]);
  s.f.replace(sample());
  assert.deepEqual(openGroups(s), []);
  assert.equal(s.f.notices.shown.at(-1)?.message, "The script was replaced while you were marking it up, so your marks and your note weren’t saved.");
});

for (const place of ["markup window", "tile"]) test("a refused write in the " + place + " does not claim both notes were kept", async (t) => {
  const s = setup(t);
  const note = place === "tile" ? s.q<HTMLTextAreaElement>('.pk-tile[data-id="K1"] .pk-tile-note') : await openMarkup(s, t, "K1");
  const write = () => { if (place === "tile") s.fire(note, "change"); else s.q('.pk-markup [data-aact="done"]').click(); };
  const kept = () => s.f.notices.shown.filter((n) => /both notes were kept/.test(n.message)).length;
  note.focus();
  typeInto(s, note, "Mine");
  s.f.ports.writers.setThumbnailNote("K1", "Ben: reshoot it");
  s.f.refuse(true);
  write();
  assert.equal(noteOf(s), "Ben: reshoot it");
  assert.equal(kept(), 0);
  s.f.refuse(false);
  write();
  assert.equal(noteOf(s), "Mine\n\nBen: reshoot it");
  assert.equal(kept(), 1);
});

test("Done closes at once when the writer cleared their own note while a co-writer saved one", async (t) => {
  const s = setup(t);
  const note = await openMarkup(s, t, "K1");
  typeInto(s, note, "");
  s.f.ports.writers.setThumbnailNote("K1", "Ben: reshoot it");
  s.q('.pk-markup [data-aact="done"]').click();
  assert.equal(s.q(".pk-markup").hidden, true);
  assert.equal(noteOf(s), "Ben: reshoot it");
  assert.deepEqual(s.f.written.filter((w) => w[0] === "saveMarkup"), []);
});

test("Cancel in the markup window closes at once when only a co-writer changed the note", async (t) => {
  const s = setup(t);
  await openMarkup(s, t, "K1");
  s.f.ports.writers.setThumbnailNote("K1", "Ben: reshoot it");
  s.q('.pk-markup [data-aact="cancel"]').click();
  assert.equal(s.q(".pk-markup").hidden, true);
});

test("words typed in a tile's note and a co-writer's newer note are both kept", (t) => {
  const s = setup(t);
  const note = s.q<HTMLTextAreaElement>('.pk-tile[data-id="K1"] .pk-tile-note');
  note.focus();
  typeInto(s, note, "Wide shot, closer");
  s.f.ports.writers.setThumbnailNote("K1", "Ben: reshoot it");
  s.fire(note, "focusout");
  assert.equal(noteOf(s), "Wide shot, closer\n\nBen: reshoot it");
  assert.match(s.f.notices.shown.at(-1)?.message ?? "", /both notes were kept/);
  s.fire(note, "change");
  assert.equal(noteOf(s), "Wide shot, closer\n\nBen: reshoot it");
});
