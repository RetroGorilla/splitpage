import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mountSceneControls } from "../../../src/features/rows/scene-controls.ts";
import { createSceneView } from "../../../src/application/editing/scene-view.ts";
import { deriveDocumentNumbering } from "../../../src/core/document/numbering.ts";
import { harness, runConfined } from "../../application/session-fakes.ts";
import { fakeNotices } from "../fakes.ts";

function fixture(folded = "") {
  const h = harness();
  h.session.adopt({
    rows: ["r1", "r2", "r3", "r4"].map(id => ({ id })),
    sections: [
      { id: "s1", name: "First", firstSceneId: "r1" },
      { id: "s2", name: "Middle", firstSceneId: "r2" },
      { id: "s3", name: "Last", firstSceneId: "r4" }
    ]
  });
  document.body.innerHTML = '<div id="root"><div id="rows">' +
    '<header class="section-header" data-section-id="s1"><button class="section-grip"></button></header>' +
    (folded === "s1" || folded === "all" ? '' : '<div class="row" data-id="r1"></div>') +
    '<header class="section-header" data-section-id="s2"><button class="section-grip"></button></header>' +
    (folded === "s2" || folded === "all" ? '' : '<div class="row" data-id="r2"></div><div class="row" data-id="r3"></div>') +
    '<header class="section-header" data-section-id="s3"><button class="section-grip"></button></header>' +
    (folded === "s3" || folded === "all" ? '' : '<div class="row" data-id="r4"></div>') +
    '</div><div class="add-row-bar"><button>Add beat</button></div></div>';
  const find = (selector: string): HTMLElement => {
    const el = document.querySelector<HTMLElement>(selector);
    assert.ok(el, selector);
    return el;
  };
  const rect = (selector: string, top: number, bottom: number): void => {
    find(selector).getBoundingClientRect = () => ({ top, bottom, left: 20, right: 800, width: 780, height: bottom - top, x: 20, y: top, toJSON: () => ({}) });
  };
  rect('#rows', 100, 530);
  rect('[data-section-id="s1"]', 100, 150);
  rect('[data-section-id="s2"]', 230, 280);
  rect('[data-section-id="s3"]', 420, 470);
  for (const [id, top] of [["r1", 160], ["r2", 290], ["r3", 350], ["r4", 480]] as const) {
    if (document.querySelector('[data-id="' + id + '"]')) rect('[data-id="' + id + '"]', top, top + 50);
  }
  rect('.add-row-bar', 530, 590);
  find('[data-section-id="s1"]').style.marginTop = "27px";
  let allowed = true, stops = 0;
  const controls = mountSceneControls(window, {
    document: { current: () => h.session.read(doc => doc), numbering: () => h.session.read(doc => deriveDocumentNumbering(doc ?? { rows: [] })) },
    edits: { allowed: () => allowed, run: command => runConfined(h.session, command) },
    scenes: createSceneView(), focus: { focusedRow: () => {} },
    drag: { dragging: () => null, end: () => {} },
    ids: { id: () => "unused" }, notices: fakeNotices().notices,
    scroll: () => {}, stopScroll: () => { stops++; }
  });
  const fire = (type: string, selector: string, y = 0): MouseEvent => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 100, clientY: y });
    find(selector).dispatchEvent(event);
    return event;
  };
  return {
    h, controls, fire,
    start: (id: string) => fire("dragstart", '[data-section-id="' + id + '"] .section-grip'),
    markers: () => Array.from(document.querySelectorAll(".section-drop-before,.section-drop-after")).map(el => [
      el.getAttribute("data-section-id") ?? el.getAttribute("data-id"), el.classList.contains("section-drop-after") ? "after" : "before"
    ]),
    order: () => h.session.read(doc => doc?.rows.map(row => row.id).join(",")),
    allow: (value: boolean) => { allowed = value; },
    stops: () => stops
  };
}

for (const [name, source, selector, y, marker, order] of [
  ["above a header", "s3", '[data-section-id="s1"]', 101, ["s1", "before"], "r4,r1,r2,r3"],
  ["on a header's bottom half", "s3", '[data-section-id="s2"]', 279, ["s2", "before"], "r1,r4,r2,r3"],
  ["on the last header's bottom half", "s1", '[data-section-id="s3"]', 469, ["s3", "before"], "r2,r3,r1,r4"],
  ["on a beat's top half", "s3", '[data-id="r2"]', 291, ["s2", "before"], "r1,r4,r2,r3"],
  ["on a beat's bottom half", "s1", '[data-id="r2"]', 339, ["s3", "before"], "r2,r3,r1,r4"],
  ["in the margin above a header", "s3", '#rows', 229, ["s2", "before"], "r1,r4,r2,r3"],
  ["in the first header's collapsed margin", "s3", '#root', 99, ["s1", "before"], "r4,r1,r2,r3"],
  ["in the gap under a header", "s3", '#rows', 281, ["s2", "before"], "r1,r4,r2,r3"],
  ["in the gap between beats", "s1", '#rows', 349, ["s3", "before"], "r2,r3,r1,r4"],
  ["below the last beat", "s1", '.add-row-bar', 531, ["r4", "after"], "r2,r3,r4,r1"],
  ["over the add-beat button", "s1", '.add-row-bar button', 560, ["r4", "after"], "r2,r3,r4,r1"],
  ["in the bottom margin", "s1", '#root', 600, ["r4", "after"], "r2,r3,r4,r1"]
] as const) {
  test(`scene drag ${name} marks its landing boundary and moves the whole group`, { timeout: 5000 }, () => {
    const f = fixture();
    try {
      f.start(source);
      assert.equal(f.fire("dragover", selector, y).defaultPrevented, true);
      assert.deepEqual(f.markers(), [marker]);
      assert.equal(f.fire("drop", selector, y).defaultPrevented, true);
      assert.equal(f.order(), order);
      assert.deepEqual(f.markers(), []);
    } finally { f.controls.dispose(); }
  });
}

for (const [source, target, y] of [["s1", "s2", 231], ["s2", "s3", 421], ["s2", "s2", 231]] as const) {
  test(`scene drag ${source} at ${target}:${y} marks a boundary for an unchanged order`, { timeout: 5000 }, () => {
    const f = fixture();
    try {
      f.start(source);
      f.fire("dragover", '[data-section-id="' + target + '"]', y);
      assert.deepEqual(f.markers(), [[target, "before"]]);
      f.fire("drop", '[data-section-id="' + target + '"]', y);
      assert.equal(f.order(), "r1,r2,r3,r4");
      assert.equal(f.h.log.filter(entry => entry === "undo.record").length, 0);
    } finally { f.controls.dispose(); }
  });
}

for (const folded of ["s1", "s2", "s3", "all"]) {
  test(`scene drag respects folded ${folded} when marking and moving`, { timeout: 5000 }, () => {
    const f = fixture(folded);
    try {
      f.start("s1");
      f.fire("dragover", '.add-row-bar', 531);
      assert.deepEqual(f.markers(), [[folded === "s3" || folded === "all" ? "s3" : "r4", "after"]]);
      f.fire("drop", '.add-row-bar', 531);
      assert.equal(f.order(), "r2,r3,r4,r1");
    } finally { f.controls.dispose(); }
  });
}

test("moving a folded multi-beat scene to the end keeps every beat", { timeout: 5000 }, () => {
  const f = fixture("s2");
  try {
    f.start("s2");
    f.fire("dragover", '.add-row-bar', 531);
    assert.deepEqual(f.markers(), [["r4", "after"]]);
    f.fire("drop", '.add-row-bar', 531);
    assert.equal(f.order(), "r1,r4,r2,r3");
  } finally { f.controls.dispose(); }
});

for (const y of [-1, 200]) {
  test(`a direct header drop at ${y} uses its identity without reading geometry`, { timeout: 5000 }, t => {
    const f = fixture();
    try {
      const first = document.querySelector<HTMLElement>('[data-section-id="s1"]');
      assert.ok(first);
      first.style.marginTop = "";
      const measure = t.mock.method(first, "getBoundingClientRect", () => new window.DOMRect());
      f.start("s3");
      assert.equal(f.fire("dragover", '[data-section-id="s2"] .section-grip', y).defaultPrevented, true);
      assert.deepEqual(f.markers(), [["s2", "before"]]);
      f.fire("drop", '[data-section-id="s2"] .section-grip', y);
      assert.equal(f.order(), "r1,r4,r2,r3");
      assert.equal(measure.mock.callCount(), 0);
    } finally { f.controls.dispose(); }
  });
}

test("the add-beat area means script end even when layout rectangles are empty", { timeout: 5000 }, () => {
  const f = fixture();
  try {
    for (const node of document.querySelectorAll<HTMLElement>("#rows > *")) {
      node.getBoundingClientRect = () => new window.DOMRect();
    }
    f.start("s1");
    assert.equal(f.fire("dragover", '.add-row-bar button', 200).defaultPrevented, true);
    assert.deepEqual(f.markers(), [["r4", "after"]]);
    f.fire("drop", '.add-row-bar button', 200);
    assert.equal(f.order(), "r2,r3,r4,r1");
  } finally { f.controls.dispose(); }
});

test("unmeasurable nearest boundaries do not select an arbitrary scene", { timeout: 5000 }, () => {
  const f = fixture();
  try {
    for (const node of document.querySelectorAll<HTMLElement>("#rows > *")) {
      node.getBoundingClientRect = () => new window.DOMRect();
    }
    f.start("s3");
    assert.equal(f.fire("dragover", '[data-id="r3"]', 200).defaultPrevented, false);
    assert.deepEqual(f.markers(), []);
    f.fire("drop", '[data-id="r3"]', 200);
    assert.equal(f.order(), "r1,r2,r3,r4");
  } finally { f.controls.dispose(); }
});

test("a scene drop uses the boundary shown by its last marker", { timeout: 5000 }, () => {
  const f = fixture();
  try {
    f.start("s3");
    f.fire("dragover", '[data-section-id="s1"]', 101);
    assert.deepEqual(f.markers(), [["s1", "before"]]);
    f.fire("drop", '[data-section-id="s2"]', 231);
    assert.equal(f.order(), "r4,r1,r2,r3");
    assert.deepEqual(f.markers(), []);
  } finally { f.controls.dispose(); }
});

test("a scene drop cannot use a marker that a repaint detached", { timeout: 5000 }, () => {
  const f = fixture();
  try {
    f.start("s3");
    f.fire("dragover", '[data-section-id="s1"]', 101);
    document.querySelector('[data-section-id="s1"]')?.remove();
    f.fire("drop", '[data-section-id="s2"]', 231);
    assert.equal(f.order(), "r1,r2,r3,r4");
    assert.deepEqual(f.markers(), []);
  } finally { f.controls.dispose(); }
});

for (const change of ["scroll", "layout", "outside"]) {
  test(`a stationary scene pointer refreshes after ${change} and releases its animation frame`, { timeout: 5000 }, () => {
    const originalRequest = window.requestAnimationFrame, originalCancel = window.cancelAnimationFrame;
    const originalHit = document.elementFromPoint;
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0, hit: Element | null = null;
    window.requestAnimationFrame = run => { frames.set(++serial, run); return serial; };
    window.cancelAnimationFrame = id => { frames.delete(id); };
    document.elementFromPoint = () => hit;
    const f = fixture();
    try {
      f.start("s1");
      hit = document.querySelector('[data-id="r3"]');
      f.fire("dragover", '[data-id="r3"]', 349);
      assert.deepEqual(f.markers(), [["s3", "before"]]);
      assert.equal(frames.size, 1);
      if (change === "scroll") hit = document.querySelector('[data-section-id="s2"]');
      else if (change === "outside") hit = null;
      else {
        const last = document.querySelector<HTMLElement>('[data-section-id="s3"]');
        assert.ok(last);
        last.getBoundingClientRect = () => new window.DOMRect(20, 800, 780, 50);
      }
      const due = Array.from(frames.values());
      frames.clear();
      due.forEach(run => run(0));
      assert.deepEqual(f.markers(), change === "outside" ? [] : [["s2", "before"]]);
      assert.equal(frames.size, 1);
      f.controls.reset();
      assert.equal(frames.size, 0);
      assert.deepEqual(f.markers(), []);
    } finally {
      f.controls.dispose();
      window.requestAnimationFrame = originalRequest;
      window.cancelAnimationFrame = originalCancel;
      document.elementFromPoint = originalHit;
    }
  });
}

test("leaving valid scene targets or losing permission clears the marker and stops scrolling", { timeout: 5000 }, () => {
  const f = fixture();
  try {
    f.start("s3");
    f.fire("dragover", '[data-section-id="s1"]', 101);
    assert.equal(f.markers().length, 1);
    document.body.dispatchEvent(new window.MouseEvent("dragover", { bubbles: true, cancelable: true }));
    assert.deepEqual(f.markers(), []);
    assert.equal(f.stops(), 1);
    f.fire("dragover", '[data-section-id="s1"]', 101);
    f.allow(false);
    assert.equal(f.fire("dragover", '[data-section-id="s1"]', 101).defaultPrevented, false);
    assert.deepEqual(f.markers(), []);
    assert.equal(f.stops(), 2);
  } finally { f.controls.dispose(); }
});

test("automatic first header stays unavailable and opening beats have no boundary above them", { timeout: 5000 }, () => {
  const f = fixture();
  try {
    f.h.session.adopt({ rows: [{ id: "r0" }, { id: "r1" }, { id: "r2" }, { id: "r3" }, { id: "r4" }], sections: [
      { id: "s1", name: "First", firstSceneId: "r1" }, { id: "s2", name: "Middle", firstSceneId: "r2" }, { id: "s3", name: "Last", firstSceneId: "r4" }
    ] });
    const automatic = document.createElement("header");
    automatic.className = "section-header";
    automatic.setAttribute("data-section-id", "");
    document.getElementById("rows")?.prepend(automatic);
    f.start("s3");
    assert.equal(f.fire("dragover", '[data-section-id=""]', 80).defaultPrevented, false);
    assert.deepEqual(f.markers(), []);
    f.fire("drop", '[data-section-id=""]', 80);
    assert.equal(f.order(), "r0,r1,r2,r3,r4");
    f.start("s3");
    f.fire("dragover", '#rows', 99);
    assert.deepEqual(f.markers(), [["s1", "before"]]);
    f.fire("drop", '#rows', 99);
    assert.equal(f.order(), "r0,r4,r1,r2,r3");
  } finally { f.controls.dispose(); }
});
