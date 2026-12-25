import { test } from "node:test";
import assert from "node:assert/strict";
import { mountWriterRoutes } from "../../../src/features/writer/routes.ts";
import type { WriterRoutes } from "../../../src/features/writer/routes.ts";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { recordListeners } from "../fakes.ts";

type Realm = Window & typeof globalThis;

const ROUTED: ReadonlySet<string> = new Set(["input", "paste", "copy", "cut", "keydown", "click"]);

function page() {
  const win = jsdomWindow() as unknown as Realm;
  win.document.body.innerHTML = '<div id="writer"><div class="writer-bar">' +
    '<button class="wr-fmt" data-cmd="bold" id="bold"><span id="bold-icon">B</span></button>' +
    '<button id="wr-export">Export</button><button id="wr-close">Close</button></div>' +
    '<div id="writer-doc"><div class="wr-beat" id="p1" data-id="r1" data-field="audioText" contenteditable="true">One</div></div></div>';
  const byId = (id: string): HTMLElement => win.document.getElementById(id) as HTMLElement;
  return { win, byId };
}

function harness(p: ReturnType<typeof page>) {
  const calls: string[] = [];
  const mount = (): WriterRoutes => mountWriterRoutes({
    window: p.win,
    bar: p.win.document.querySelector(".writer-bar") as Element,
    ports: {
      format: (btn) => { calls.push("format:" + btn.getAttribute("data-cmd")); }
    }
  });
  return { calls, mount };
}

function fire(p: ReturnType<typeof page>, id: string, type: string): void {
  const Ctor = type === "keydown" ? p.win.KeyboardEvent : type === "click" ? p.win.MouseEvent : p.win.Event;
  p.byId(id).dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, key: "Enter" } as KeyboardEventInit));
}

test("writer routes: the bar routes formatting only", () => {
  const p = page();
  const h = harness(p);
  h.mount();
  fire(p, "bold-icon", "click");
  fire(p, "wr-export", "click");
  fire(p, "wr-close", "click");
  assert.deepEqual(h.calls, ["format:bold"], "a click on another bar button is not the bar route's");
});

test("writer routes: dispose removes every registration, and a remount handles each event once", () => {
  const p = page();
  const doc = recordListeners([p.byId("writer-doc")], ROUTED);
  const bar = recordListeners([p.win.document.querySelector(".writer-bar") as Element], ROUTED);
  const h = harness(p);
  const first = h.mount();
  assert.equal(doc.added.length, 0);
  assert.equal(bar.added.length, 1);
  first.dispose();
  first.dispose();
  assert.equal(doc.removed.length, 0);
  assert.equal(bar.removed.length, 1);
  fire(p, "p1", "input");
  fire(p, "p1", "keydown");
  fire(p, "bold", "click");
  assert.deepEqual(h.calls, [], "nothing reaches a disposed owner");
  h.mount();
  fire(p, "p1", "input");
  fire(p, "p1", "keydown");
  fire(p, "bold", "click");
  assert.deepEqual(h.calls, ["format:bold"]);
});
