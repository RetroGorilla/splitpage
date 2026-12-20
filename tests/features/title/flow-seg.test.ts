import { test } from "node:test";
import assert from "node:assert/strict";
import { mountFlowSeg } from "../../../src/features/title/flow-seg.ts";
import { fakeActions, fakeAnimations, fakeWorkspace } from "../fakes.ts";
import { viewHarness } from "../view-harness.ts";

function setup() {
  const h = viewHarness();
  const ws = fakeWorkspace();
  const { actions, calls } = fakeActions();
  let posts = 0;
  let counts = 0;
  const documentListeners = new Set<() => void>();
  const present = fakePresenting();
  const before = h.entries.length;
  const mounted = mountFlowSeg(h.window, {
    workspace: ws.workspace,
    actions,
    postCount: () => { counts++; return posts; },
    onDocumentChange: (listener) => { documentListeners.add(listener); return () => { documentListeners.delete(listener); }; },
    presenting: present.presenting
  });
  const pressed = (): string[] => ["btn-write", "btn-split", "btn-production", "btn-post", "btn-packaging"].filter((id) => h.el(id).getAttribute("aria-pressed") === "true");
  return {
    h, ws, calls, mounted, pressed, before, documentListeners, present,
    countCalls: (): number => counts,
    setPosts: (n: number): void => { posts = n; for (const listener of [...documentListeners]) listener(); }
  };
}

function fakePresenting() {
  let open = false;
  let closes = 0;
  const listeners = new Set<() => void>();
  const set = (value: boolean): void => { open = value; for (const listener of [...listeners]) listener(); };
  return {
    presenting: {
      isOpen: (): boolean => open,
      onChange: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      close: (): void => { closes++; set(false); }
    },
    set,
    closes: (): number => closes,
    listeners
  };
}

const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });
const quiet = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 450); });

test("the production flow segment holds Write, Split, Production, Present, Post and Packaging in order", () => {
  const h = viewHarness();
  const seg = h.document.querySelector(".flow-seg");
  assert.ok(seg);
  assert.equal(seg.getAttribute("role"), "group");
  assert.equal(seg.getAttribute("aria-label"), "Production flow");
  assert.deepEqual([...seg.querySelectorAll("button")].map((b) => b.id), ["btn-write", "btn-split", "btn-production", "btn-flow-present", "btn-post", "btn-packaging"]);
  assert.equal(h.el("btn-flow-present").querySelector("use")?.getAttribute("href"), "#i-prompter");
  assert.ok(h.document.getElementById("i-prompter"), "the Present icon is in the sprite");
  assert.equal(h.el("btn-flow-present").hasAttribute("aria-pressed"), false, "Present opens the teleprompter, it is not a step to stay on");
  assert.equal(h.el("btn-packaging").querySelector("use")?.getAttribute("href"), "#i-package");
  assert.ok(h.document.getElementById("i-package"), "the Packaging icon is in the sprite");
  assert.ok(h.el("btn-production").querySelector("#production-badge"));
  assert.ok(h.el("btn-post").querySelector("#post-badge"));
  assert.ok(h.el("btn-sidekick").querySelector("#comments-badge"));
  assert.ok(h.el("hide-shot-toggle").closest(".toolbar"), "Hide filmed beats moved out of the document meta");
  const row = h.document.querySelector(".topbar-row");
  assert.deepEqual([...(row?.children ?? [])].map((c) => c.className), ["topbar-left", "flow-seg", "toolbar"], "the segment is the row's middle column");
  assert.equal(h.document.querySelector(".toolbar")?.lastElementChild?.id, "btn-command", "Search ends the toolbar");
  for (const id of ["btn-gear", "btn-broll", "btn-comments"]) assert.ok(h.el(id).closest(".flow-legacy[hidden]"), id + " stays in the page for its hooks");
  h.window.close();
});

test("the segment shows the current step and follows the workspace and the writer", (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  assert.deepEqual(s.pressed(), ["btn-split"]);
  assert.equal(s.h.document.body.getAttribute("data-flow-step"), "split");
  s.ws.workspace.set("post");
  assert.deepEqual(s.pressed(), ["btn-post"]);
  s.ws.setWriter(true);
  assert.deepEqual(s.pressed(), ["btn-write"]);
  assert.equal(s.h.document.body.getAttribute("data-flow-step"), "write");
  s.ws.setWriter(false);
  assert.deepEqual(s.pressed(), ["btn-post"]);
});

test("while presenting, Present is the current step and any other step leaves the teleprompter first", (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  s.present.set(true);
  assert.deepEqual(s.pressed(), []);
  assert.equal(s.h.el("btn-flow-present").getAttribute("aria-current"), "step");
  assert.equal(s.h.el("btn-flow-present").hasAttribute("aria-pressed"), false);
  s.h.fire(s.h.el("btn-flow-present"), "click");
  assert.equal(s.present.closes(), 0, "Present while presenting stays");
  assert.equal(s.calls.length, 0, "Present while presenting does not open it again and reset the reading place");
  s.h.fire(s.h.el("btn-split"), "click");
  assert.equal(s.present.closes(), 1);
  assert.deepEqual(s.calls.filter((call) => call.id !== "present"), [], "Split was already the workspace, so only the teleprompter closes");
  assert.deepEqual(s.pressed(), ["btn-split"]);
  assert.equal(s.h.el("btn-flow-present").hasAttribute("aria-current"), false);
  s.present.set(true);
  s.h.fire(s.h.el("btn-production"), "click");
  assert.equal(s.present.closes(), 2);
  assert.deepEqual(s.calls.filter((call) => call.id !== "present"), [{ id: "workspace-production", source: "button" }]);
  s.present.set(true);
  s.h.fire(s.h.el("btn-write"), "click");
  assert.equal(s.present.closes(), 3, "Write's own button handler runs after the teleprompter closes");
});

test("the segment stops hearing the teleprompter when it is disposed", () => {
  const s = setup();
  assert.equal(s.present.listeners.size, 1);
  s.mounted.dispose();
  assert.equal(s.present.listeners.size, 0);
  s.h.window.close();
});

test("Production and Post run their actions from the button, and the step already showing does nothing", (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  s.h.fire(s.h.el("btn-split"), "click");
  s.h.fire(s.h.el("btn-production"), "click");
  s.h.fire(s.h.el("btn-post"), "click");
  assert.deepEqual(s.calls, [{ id: "workspace-production", source: "button" }, { id: "workspace-post", source: "button" }]);
  s.ws.workspace.set("post");
  s.h.fire(s.h.el("btn-post"), "click");
  s.h.fire(s.h.el("btn-split"), "click");
  assert.deepEqual(s.calls.slice(2), [{ id: "split", source: "button" }]);
});

test("Packaging runs its action from the button, shows as the current step and glides in from the right of Post", async (t) => {
  const s = setup();
  const motion = fakeAnimations(s.h.window);
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  stageHosts(s.h);
  s.h.fire(s.h.el("btn-packaging"), "click");
  assert.deepEqual(s.calls, [{ id: "workspace-packaging", source: "button" }]);
  s.ws.workspace.set("post");
  await settle();
  motion.clear();
  s.ws.workspace.set("packaging");
  await settle();
  assert.deepEqual(s.pressed(), ["btn-packaging"]);
  assert.equal(s.h.document.body.getAttribute("data-flow-step"), "packaging");
  assert.deepEqual(motion.played.map((run) => [run.target, run.keyframes[0]?.transform]), [
    [s.h.document.querySelector("#workspace .sheet-split"), "translate3d(16px, 0, 0)"]
  ]);
  s.h.fire(s.h.el("btn-packaging"), "click");
  assert.equal(s.calls.length, 1, "the step already showing does nothing");
});

test("Present runs the present action from any step, and never shows as the current step", (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  s.h.fire(s.h.el("btn-flow-present"), "click");
  s.ws.workspace.set("post");
  s.h.fire(s.h.el("btn-flow-present"), "click");
  s.ws.setWriter(true);
  s.h.fire(s.h.el("btn-flow-present"), "click");
  assert.deepEqual(s.calls, [{ id: "present", source: "button" }, { id: "present", source: "button" }, { id: "present", source: "button" }]);
  assert.equal(s.h.el("btn-flow-present").hasAttribute("aria-pressed"), false);
});

test("from the writer every step but Write runs its action, Production included", (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  s.ws.setWriter(true);
  s.h.fire(s.h.el("btn-production"), "click");
  s.h.fire(s.h.el("btn-split"), "click");
  assert.deepEqual(s.calls, [{ id: "workspace-production", source: "button" }, { id: "split", source: "button" }]);
});

test("the Production side panel opening or closing leaves the workspace step alone", async (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  const panel = s.h.el("production-panel");
  panel.hidden = false;
  await settle();
  assert.equal(s.ws.workspace.stored(), "split");
  assert.deepEqual(s.pressed(), ["btn-split"]);
  s.ws.workspace.set("post");
  panel.hidden = true;
  await settle();
  assert.equal(s.ws.workspace.stored(), "post");
  assert.deepEqual(s.pressed(), ["btn-post"]);
  assert.deepEqual(s.ws.sets, ["post"]);
});

test("the Post badge counts post items once edits settle, and hides at zero", async (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  const badge = s.h.el("post-badge");
  assert.equal(badge.hidden, true);
  const counted = s.countCalls();
  for (let i = 0; i < 20; i++) s.setPosts(3);
  assert.equal(s.countCalls(), counted, "no count runs on the keystroke itself");
  await quiet();
  assert.equal(s.countCalls(), counted + 1, "a burst of edits counts once");
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, "3");
  s.setPosts(120);
  await quiet();
  assert.equal(badge.textContent, "99+");
  s.setPosts(0);
  await quiet();
  assert.equal(badge.hidden, true);
});

test("dispose removes the segment's listeners and subscriptions", async (t) => {
  const s = setup();
  t.after(() => { s.h.window.close(); });
  assert.ok(s.h.entries.length > s.before);
  s.mounted.dispose();
  s.mounted.dispose();
  assert.equal(s.h.entries.length, s.before);
  assert.equal(s.ws.listenerCount(), 0);
  assert.equal(s.documentListeners.size, 0);
  assert.equal(s.h.document.body.hasAttribute("data-flow-step"), false);
  s.h.el("production-panel").hidden = false;
  await settle();
  assert.deepEqual(s.ws.sets, []);
});

function layOut(h: ReturnType<typeof viewHarness>, widths: Record<string, number>): void {
  let left = 3;
  for (const id of ["btn-write", "btn-split", "btn-production", "btn-post"]) {
    const x = left;
    const button = h.el(id);
    Object.defineProperty(button, "offsetWidth", { configurable: true, get: () => widths[id] ?? 0 });
    Object.defineProperty(button, "offsetLeft", { configurable: true, get: () => x });
    Object.defineProperty(button, "offsetTop", { configurable: true, get: () => 3 });
    Object.defineProperty(button, "offsetHeight", { configurable: true, get: () => 28 });
    left += (widths[id] ?? 0) + 2;
  }
}

function stageHosts(h: ReturnType<typeof viewHarness>): void {
  h.el("workspace").innerHTML = '<div class="sheet"><div class="sheet-bar"><div class="sheet-tabs"></div></div><div class="sheet-split"><div class="sheet-list"></div></div></div>';
}

function observers(window: Window) {
  const made: { callback: () => void; observed: Element[]; disconnected: boolean }[] = [];
  Object.defineProperty(window, "ResizeObserver", { configurable: true, writable: true, value: class {
    private readonly entry: { callback: () => void; observed: Element[]; disconnected: boolean };
    constructor(callback: () => void) { this.entry = { callback, observed: [], disconnected: false }; made.push(this.entry); }
    observe(target: Element): void { this.entry.observed.push(target); }
    disconnect(): void { this.entry.disconnected = true; }
  } });
  return made;
}

function classTrail(pill: Element): { seen: () => string[]; stop: () => void } {
  const window = pill.ownerDocument.defaultView as Window & typeof globalThis;
  const values: string[] = [];
  const watcher = new window.MutationObserver((records) => { for (const record of records) values.push(record.oldValue ?? ""); });
  watcher.observe(pill, { attributes: true, attributeFilter: ["class"], attributeOldValue: true });
  return { seen: () => { values.push(...watcher.takeRecords().map((record) => record.oldValue ?? "")); return values.splice(0); }, stop: () => { watcher.disconnect(); } };
}

test("the sliding pill sits behind the steps and only appears once the steps have a measured layout", (t) => {
  const s = setup();
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  const seg = s.h.document.querySelector(".flow-seg");
  const pill = seg?.querySelector(".flow-seg-pill");
  assert.ok(seg && pill instanceof s.h.window.HTMLElement);
  assert.equal(pill.getAttribute("aria-hidden"), "true");
  assert.equal(seg.firstElementChild, pill, "the pill paints first, behind the step buttons");
  assert.equal(seg.classList.contains("has-pill"), false, "without layout the pressed button keeps its own background");
  layOut(s.h, { "btn-write": 60, "btn-split": 50, "btn-production": 90, "btn-post": 55 });
  s.mounted.refresh();
  assert.equal(seg.classList.contains("has-pill"), true);
  assert.equal(pill.style.transform, "translate3d(65px, 0px, 0px)");
  assert.equal(pill.style.width, "50px");
  assert.equal(pill.style.top, "3px");
  assert.equal(pill.style.height, "28px");
});

test("the pill glides when the step changes and snaps without a transition when the layout shifts", async (t) => {
  const h = viewHarness();
  const made = observers(h.window);
  fakeAnimations(h.window);
  const ws = fakeWorkspace();
  const { actions } = fakeActions();
  const widths: Record<string, number> = { "btn-write": 60, "btn-split": 50, "btn-production": 90, "btn-post": 55 };
  layOut(h, widths);
  const mounted = mountFlowSeg(h.window, { workspace: ws.workspace, actions, postCount: () => 0, onDocumentChange: () => () => {}, presenting: fakePresenting().presenting });
  t.after(() => { mounted.dispose(); h.window.close(); });
  const pill = h.document.querySelector<HTMLElement>(".flow-seg-pill");
  assert.ok(pill);
  assert.equal(made.length, 1);
  assert.equal(made[0]?.observed[0], h.document.querySelector(".flow-seg"));
  const trail = classTrail(pill);
  t.after(trail.stop);
  ws.workspace.set("post");
  await settle();
  assert.equal(pill.style.transform, "translate3d(209px, 0px, 0px)");
  assert.equal(pill.style.width, "55px");
  assert.ok(trail.seen().every((value) => !value.includes("is-snapping")), "a step change keeps the transition so the pill glides");
  widths["btn-production"] = 120;
  layOut(h, widths);
  made[0]?.callback();
  assert.equal(pill.style.transform, "translate3d(239px, 0px, 0px)");
  assert.ok(trail.seen().some((value) => value.includes("is-snapping")), "a resize moves the pill without a transition");
  made[0]?.callback();
  assert.deepEqual(trail.seen(), [], "an unchanged layout leaves the pill alone");
});

test("each step change glides the entering view in from the side its step sits on", async (t) => {
  const s = setup();
  const motion = fakeAnimations(s.h.window);
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  stageHosts(s.h);
  const q = (selector: string): Element | null => s.h.document.querySelector(selector);
  const step = async (change: () => void): Promise<{ target: Element; shift: string | undefined; opacity: unknown; duration: unknown }[]> => {
    motion.clear();
    change();
    await settle();
    return motion.played.map((run) => ({ target: run.target, shift: run.keyframes[0]?.transform as string | undefined, opacity: run.keyframes[0]?.opacity, duration: run.options.duration }));
  };
  assert.deepEqual(await step(() => { s.ws.setWriter(true); }), [
    { target: q("#writer .writer-scroll"), shift: "translate3d(-16px, 0, 0)", opacity: 0.6, duration: 210 }
  ]);
  assert.deepEqual(await step(() => { s.ws.setWriter(false); }), [
    { target: q("#rows"), shift: "translate3d(16px, 0, 0)", opacity: 0.6, duration: 210 },
    { target: q(".col-head"), shift: "translate3d(16px, 0, 0)", opacity: 0.6, duration: 210 }
  ]);
  assert.deepEqual(await step(() => { s.ws.workspace.set("production"); }), [
    { target: q("#workspace .sheet-split"), shift: "translate3d(16px, 0, 0)", opacity: 0.6, duration: 210 },
    { target: q("#workspace .sheet-tabs"), shift: undefined, opacity: 0.6, duration: 160 }
  ]);
  assert.deepEqual(await step(() => { s.ws.workspace.set("post"); }), [
    { target: q("#workspace .sheet-split"), shift: "translate3d(16px, 0, 0)", opacity: 0.6, duration: 210 },
    { target: q("#workspace .sheet-tabs"), shift: undefined, opacity: 0.6, duration: 160 }
  ]);
  assert.deepEqual((await step(() => { s.ws.setWriter(true); })).map((run) => run.shift), ["translate3d(-16px, 0, 0)"]);
  for (const run of motion.played) {
    assert.equal(run.options.easing, "cubic-bezier(0.16, 1, 0.3, 1)");
    assert.equal(run.options.fill, undefined, "no fill, so nothing holds a transform once the glide ends");
    assert.equal(run.keyframes.at(-1)?.opacity, 1);
  }
});

test("leaving Present glides the next step in from Present's side, once its ground lifts, and lights no other step", async (t) => {
  const s = setup();
  const motion = fakeAnimations(s.h.window);
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  stageHosts(s.h);
  s.h.el("btn-production").addEventListener("click", () => { s.ws.workspace.set("production"); });
  s.h.el("btn-post").addEventListener("click", () => { s.ws.workspace.set("post"); });
  for (const [id, shift] of [["btn-production", "translate3d(-16px, 0, 0)"], ["btn-post", "translate3d(16px, 0, 0)"]] as const) {
    s.present.set(true);
    motion.clear();
    const lit: string[][] = [];
    const stop = s.present.presenting.onChange(() => { lit.push(s.pressed()); });
    s.h.fire(s.h.el(id), "click");
    stop();
    await settle();
    assert.deepEqual(lit, [[id]], "the step behind Present stays unlit while Present closes");
    assert.deepEqual(s.pressed(), [id]);
    const run = motion.live().find((entry) => entry.target.classList.contains("sheet-split"));
    assert.equal(run?.keyframes[0]?.transform, shift);
    assert.deepEqual(run?.options, { duration: 320, easing: "cubic-bezier(0.16, 1, 0.3, 1)", delay: 80, fill: "backwards" });
  }
  s.present.set(true);
  motion.clear();
  s.h.fire(s.h.el("btn-write"), "click");
  await settle();
  assert.deepEqual(s.pressed(), ["btn-post"], "a step that refuses to open gives the mark back to the current one");
});

test("rapid switches settle as one glide, and a new switch cancels the glide still running", async (t) => {
  const s = setup();
  const motion = fakeAnimations(s.h.window);
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  stageHosts(s.h);
  s.ws.workspace.set("production");
  s.ws.workspace.set("post");
  await settle();
  assert.equal(motion.played.length, 2, "production then post in one task glides once, into Post");
  assert.equal(motion.played[0]?.keyframes[0]?.transform, "translate3d(16px, 0, 0)");
  const toPost = motion.played[0];
  s.ws.workspace.set("split");
  await settle();
  assert.equal(toPost?.cancelled, true, "leaving Post cancels its glide");
  assert.deepEqual(motion.shifts(motion.live()), ["translate3d(-16px, 0, 0)", "translate3d(-16px, 0, 0)"]);
  motion.clear();
  s.ws.workspace.set("post");
  s.ws.workspace.set("split");
  await settle();
  assert.deepEqual(motion.played, [], "a round trip inside one task is no step change");
});

test("mounting, badge counts and document edits never animate the stage", async (t) => {
  const s = setup();
  const motion = fakeAnimations(s.h.window);
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  stageHosts(s.h);
  await settle();
  s.setPosts(4);
  s.mounted.refresh();
  await quiet();
  assert.deepEqual(motion.played, []);
});

test("with reduced motion a step change only settles opacity, with no sideways travel", async (t) => {
  const s = setup();
  const motion = fakeAnimations(s.h.window, true);
  t.after(() => { s.mounted.dispose(); s.h.window.close(); });
  stageHosts(s.h);
  s.ws.workspace.set("production");
  await settle();
  s.ws.workspace.set("post");
  await settle();
  s.ws.setWriter(true);
  await settle();
  assert.equal(motion.played.length, 5);
  for (const run of motion.played) {
    assert.equal(run.keyframes.some((frame) => "transform" in frame), false);
    assert.equal(run.keyframes[0]?.opacity, 0.7);
    assert.equal(run.options.duration, 100);
    assert.equal(run.options.easing, "ease-out");
  }
});

test("dispose removes the pill, disconnects its observer and drops a step change still queued", async (t) => {
  const h = viewHarness();
  const made = observers(h.window);
  const motion = fakeAnimations(h.window);
  t.after(() => { h.window.close(); });
  const ws = fakeWorkspace();
  const { actions } = fakeActions();
  const mounted = mountFlowSeg(h.window, { workspace: ws.workspace, actions, postCount: () => 0, onDocumentChange: () => () => {}, presenting: fakePresenting().presenting });
  stageHosts(h);
  ws.workspace.set("production");
  mounted.dispose();
  await settle();
  assert.deepEqual(motion.played, []);
  assert.equal(h.document.querySelector(".flow-seg-pill"), null);
  assert.equal(h.document.querySelector(".flow-seg")?.classList.contains("has-pill"), false);
  assert.equal(made[0]?.disconnected, true);
  assert.equal(ws.listenerCount(), 0);
});