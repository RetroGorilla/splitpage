import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { fakePackagingPorts } from "../fakes.ts";
import type { PublishFields } from "../../../src/core/document/publish.ts";
import type { PublishSources } from "../../../src/core/production/publish-sources.ts";

const win = jsdomWindow() as unknown as Window & typeof globalThis;
const realm = globalThis as unknown as Record<string, unknown>;
realm.window = win;
realm.document = win.document;
realm.getComputedStyle = win.getComputedStyle.bind(win);
win.HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement["getContext"];
const { startPackaging } = await import("../../../src/features/packaging/mount.ts");

const picture = (ch: string) => ({ sha256: ch.repeat(64), width: 1280, height: 720, mime: "image/jpeg" });
const scene = (ref: string, start: number, length: number) => ({ ref, letter: ref, name: "Scene " + ref, start, length });
const SOURCES: PublishSources = {
  scenes: [scene("A", 0, 20), scene("B", 20, 40), scene("C", 60, 40)], total: 100, firstWords: "Hello there.",
  links: [{ ref: "l1", name: "Seal kit", url: "https://shop.example/kit", from: "Props" }],
  credits: [{ ref: "c1", role: "", name: "Sam", from: "Cast", hint: "" }, { ref: "soundm", role: "Music", name: "", from: "Music & SFX", hint: "Your note" }]
};
const packaging = (publish?: PublishFields) => ({
  thumbnails: [{ id: "K1", imageRef: picture("a"), name: "", note: "", layers: {} }, { id: "K2", imageRef: picture("b"), name: "", note: "", layers: {} }],
  titles: [{ id: "T1", text: "First title" }, { id: "T2", text: "Second title" }],
  pairs: [{ id: "P1", thumb: "K1", title: "T1" }, { id: "P2", thumb: "K2", title: "T2", ready: true }], ...(publish ? { publish } : {})
});
const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

function setup(t: TestContext, publish?: PublishFields, sources = SOURCES) {
  win.document.body.replaceChildren();
  const f = fakePackagingPorts(win, packaging(publish));
  f.publish.sources = sources;
  const mounted = startPackaging(f.ports), host = win.document.createElement("section");
  win.document.body.append(host);
  mounted.views[1]?.render(host);
  t.after(() => { mounted.dispose(); });
  const q = <E extends HTMLElement = HTMLInputElement>(selector: string, kind?: abstract new () => E): E => {
    const found = win.document.querySelector(selector);
    assert.ok(found, selector);
    if (kind) assert.ok(found instanceof kind, selector);
    return found as E;
  };
  const box = (id: string, input: string) => q('[data-id="' + id + '"] [data-input="' + input + '"]');
  const act = (name: string, within = "") => q<HTMLButtonElement>(within + ' [data-act="' + name + '"]');
  const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
    field.focus();
    field.value = value;
    field.dispatchEvent(new win.Event("input", { bubbles: true }));
  };
  const key = (field: HTMLElement, value: string): void => { field.dispatchEvent(new win.KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true })); };
  return {
    ...f, mounted, host, q, box, act, type, key,
    stored: () => f.packaging()?.publish ?? {},
    lines: () => [...win.document.querySelectorAll(".pub-line")].map(line => line.textContent),
    notes: () => [...win.document.querySelectorAll(".pub-notes li")].map(line => line.textContent),
    ids: () => [...win.document.querySelectorAll<HTMLElement>(".pub-row")].map(row => row.dataset.id),
    update: (next?: PublishFields) => { f.restore(0, packaging(next)); }
  };
}

test("the Packaging step has two views, and the second shows scenes, links and credits to pick from", (t) => {
  const s = setup(t);
  assert.deepEqual(s.mounted.views.map(view => view.label), ["Thumbnails & titles", "Publish kit"]);
  assert.deepEqual(s.ids(), ["chapter-A", "chapter-B", "chapter-C", "link-l1", "credit-c1", "credit-soundm"]);
  assert.deepEqual(s.lines(), ["0:00 Scene A", "~0:20 Scene B", "~1:00 Scene C"]);
  assert.deepEqual(s.notes(), ["2 chapter times are estimates."]);
  assert.equal(s.box("chapter-B", "at").placeholder, "~0:20");
});

test("a typed time shows in the preview at once, and Enter stores it and goes to the next one", (t) => {
  const s = setup(t);
  s.type(s.box("chapter-B", "at"), "1m 5s");
  assert.deepEqual(s.lines(), ["0:00 Scene A", "1:05 Scene B", "~1:45 Scene C"]);
  assert.deepEqual(s.stored(), {});
  s.key(s.box("chapter-B", "at"), "Enter");
  assert.deepEqual(s.stored(), { "chapter-B-at": 65 });
  assert.equal(win.document.activeElement, s.box("chapter-C", "at"));
  assert.equal(s.box("chapter-B", "at").value, "1:05");
  s.type(s.box("chapter-B", "at"), "");
  s.box("chapter-B", "at").blur();
  assert.deepEqual(s.stored(), {});
  assert.equal(s.box("chapter-B", "at").placeholder, "~0:20");
});

test("a time that cannot be read is marked and not stored, and Escape takes it back", (t) => {
  const s = setup(t, { "chapter-B-at": 30 }), time = s.box("chapter-B", "at");
  s.type(time, "soon");
  time.blur();
  assert.equal(time.getAttribute("aria-invalid"), "true");
  assert.deepEqual(s.stored(), { "chapter-B-at": 30 });
  time.focus();
  s.key(time, "Escape");
  assert.equal(time.value, "0:30");
  assert.equal(time.hasAttribute("aria-invalid"), false);
});

test("clearing a name goes back to the scene's own, stored or not", (t) => {
  const s = setup(t, { "chapter-B-name": "Better" }), name = s.box("chapter-B", "name");
  assert.equal(name.value, "Better");
  s.type(name, "");
  name.blur();
  assert.deepEqual([name.value, s.stored()], ["Scene B", {}]);
  s.type(name, "");
  name.blur();
  assert.equal(name.value, "Scene B");
  assert.equal(s.mounted.boxes.some(group => group.open()), false);
});

test("a chapter too short for YouTube can join the one above, and can be made a chapter again", (t) => {
  const s = setup(t, { "chapter-B-at": 30, "chapter-C-at": 34 });
  assert.match(s.q('[data-id="chapter-B"] .pub-warn').textContent ?? "", /4 seconds long/);
  s.act("join", '[data-id="chapter-B"]').click();
  assert.equal(s.stored()["chapter-B-on"], false);
  assert.match(s.q('[data-id="chapter-B"] .pub-joined').textContent ?? "", /part of “Scene A”/);
  s.box("chapter-B", "on").click();
  assert.equal(s.stored()["chapter-B-on"], true);
});

test("typing a credit name ticks it, and unticking keeps the name", (t) => {
  const s = setup(t), name = s.box("credit-soundm", "name");
  s.type(name, "“Slow” by Ona");
  assert.equal(s.box("credit-soundm", "on").checked, true);
  assert.ok(s.lines().includes("Music: “Slow” by Ona"));
  name.blur();
  assert.deepEqual(s.stored(), { "credit-soundm-name": "“Slow” by Ona", "credit-soundm-on": true });
  s.box("credit-soundm", "on").click();
  assert.deepEqual(s.stored(), { "credit-soundm-name": "“Slow” by Ona", "credit-soundm-on": false });
});

test("an added link is focused, gets its https, and removing it takes all of it away", (t) => {
  const s = setup(t);
  s.act("add-link").click();
  const id = s.ids().find(row => row?.startsWith("link-own-pb")) as string;
  assert.equal(win.document.activeElement, s.box(id, "name"));
  s.type(s.box(id, "url"), "shop.example/x");
  s.box(id, "url").blur();
  assert.ok(s.lines().includes("https://shop.example/x"));
  s.act("remove", '[data-id="' + id + '"]').click();
  assert.deepEqual(s.stored(), {});
  assert.equal(s.written.at(-1)?.[2], "Link removed");
});

test("a co-writer's change reaches the page without taking the words being typed here", (t) => {
  const s = setup(t, { "chapter-B-name": "Mid", "link-own-x-own": true, "link-own-x-name": "Mine" });
  const name = s.box("link-own-x", "name");
  s.type(name, "Mine, longer");
  s.update({ "chapter-B-name": "Theirs" });
  assert.equal(s.box("chapter-B", "name").value, "Theirs");
  assert.equal(s.box("link-own-x", "name").value, "Mine, longer");
  assert.equal(win.document.activeElement, s.box("link-own-x", "name"));
  s.box("link-own-x", "name").blur();
  assert.deepEqual(s.stored(), { "chapter-B-name": "Theirs", "link-own-x-own": true, "link-own-x-name": "Mine, longer" });
});

test("words typed on a row whose source went away stay on the page", (t) => {
  const s = setup(t), name = s.box("link-l1", "name"), kept = () => [...win.document.querySelectorAll<HTMLTextAreaElement>(".pk-lost .typed-unsaved-text")].map(box => box.value);
  s.type(name, "My new label");
  s.publish.sources = { ...SOURCES, links: [] };
  s.update({});
  assert.equal(s.ids().includes("link-l1"), false);
  assert.deepEqual(kept(), ["My new label"]);
  assert.deepEqual(s.stored(), {});
  s.publish.sources = SOURCES;
  s.update({});
  s.type(s.box("link-l1", "name"), "Second label");
  s.publish.sources = { ...SOURCES, links: [] };
  s.update({});
  assert.deepEqual(kept(), ["My new label", "Second label"]);
  s.type(s.box("chapter-C", "at"), "1:30");
  s.publish.sources = { ...SOURCES, links: [], scenes: SOURCES.scenes.slice(0, 2) };
  s.update({});
  assert.deepEqual(kept().sort(), ["1:30", "My new label", "Second label"]);
  s.q<HTMLButtonElement>('.pk-lost [data-action="typed-unsaved-dismiss"]').click();
  assert.equal(kept().length, 2);
  s.replace(undefined);
  assert.deepEqual(kept(), []);
});

test("pasted markers fill the chapter times", (t) => {
  const s = setup(t);
  s.act("paste").click();
  const marks = s.q<HTMLTextAreaElement>(".pub-paste textarea");
  assert.equal(win.document.activeElement, marks);
  s.type(marks, "01:00:25:00 B\n01:01:10:00 C");
  assert.match(s.q(".pub-paste-foot p").textContent ?? "", /every chapter after the first\. The timeline starts at one hour/);
  s.act("fill").click();
  assert.deepEqual(s.stored(), { "chapter-B-at": 25, "chapter-C-at": 70 });
  assert.equal(s.q(".pub-paste").hidden, true);
});

test("the opening can start from the first beat, and the usual ending follows its switch", (t) => {
  const s = setup(t, { ending: "Bye" }), ending = s.q<HTMLTextAreaElement>('[data-input="ending"]');
  s.act("first-beat").click();
  assert.equal(s.stored()["opening"], "Hello there.");
  assert.equal(s.act("first-beat").hidden, true);
  assert.equal(s.act("usual").getAttribute("aria-checked"), "false");
  s.act("usual").click();
  assert.equal(s.publish.ending, "Bye");
  s.type(ending, "See you");
  ending.blur();
  assert.deepEqual([s.stored()["ending"], s.publish.ending, s.act("usual").getAttribute("aria-checked")], ["See you", "See you", "true"]);
  s.act("usual").click();
  assert.equal(s.publish.ending, null);
});

test("the pair marked ready is shown first, and its title, picture and the description are handed over", async (t) => {
  const s = setup(t, { opening: "Hi", "chapter-B-at": 20, "chapter-C-at": 60 });
  assert.equal(s.q(".pub-out p").textContent, "Second title");
  assert.deepEqual(s.notes(), ["Ready to publish."]);
  s.act("copy-title").click();
  s.act("copy-thumbnail").click();
  s.act("copy-description").click();
  await settle();
  assert.deepEqual(s.copied, ["Second title", "Hi\n\n0:00 Scene A\n0:20 Scene B\n1:00 Scene C"]);
  assert.deepEqual(s.publish.saved, [[picture("b").sha256, "thumbnail-B2"]]);
  assert.equal(s.act("copy-description").textContent, "Description copied");
  s.type(s.q<HTMLTextAreaElement>('[data-input="opening"]'), "Hi again");
  assert.equal(s.act("copy-description").textContent, "Copy the new description");
  assert.deepEqual(s.notes(), ["You changed the description after copying it."]);
  s.q('[data-pair="P1"]').click();
  assert.equal(s.q(".pub-out p").textContent, "First title");
});

test("a line of the preview goes to the box it comes from", (t) => {
  const s = setup(t);
  s.q('.pub-line[data-to="chapter-B"]').click();
  assert.equal(win.document.activeElement, s.box("chapter-B", "at"));
  assert.ok(s.q('.pub-line[data-to="chapter-B"]').classList.contains("is-lit"));
});

test("another script starts clean, and a script with no scenes says where chapters come from", (t) => {
  const s = setup(t, { opening: "Hi" });
  s.type(s.q<HTMLTextAreaElement>('[data-input="opening"]'), "Typed");
  s.publish.sources = { ...SOURCES, scenes: [], links: [], credits: [], total: 0 };
  s.replace(undefined);
  assert.equal(s.q<HTMLTextAreaElement>('[data-input="opening"]').value, "");
  assert.deepEqual([s.ids(), s.lines()], [[], []]);
  assert.match(s.q('[data-sec="chapters"] .pk-hint').textContent ?? "", /Name your scenes in Split/);
  assert.equal(s.act("paste").hidden, true);
  assert.equal(s.q<HTMLButtonElement>('[data-act="copy-description"]').disabled, true);
});
