import assert from "node:assert/strict";
import test from "node:test";
import { holdListPlace } from "../../../src/features/common/keep-place.ts";

const HEIGHT = 100;
const VIEW = 300;

interface FakeItem {
  readonly key: string;
  readonly getAttribute: (name: string) => string | null;
  readonly getBoundingClientRect: () => { top: number; bottom: number };
}

function list(keys: string[], scrollTop: number) {
  const made = new Map<string, FakeItem>();
  const scroller = {
    keys,
    scrollTop,
    getBoundingClientRect: () => ({ top: 0, bottom: VIEW }),
    scrollBy(_x: number, y: number): void { this.scrollTop += y; },
    querySelectorAll(): FakeItem[] { return this.keys.map(item); }
  };
  function topOf(key: string): number { return scroller.keys.indexOf(key) * HEIGHT - scroller.scrollTop; }
  function item(key: string): FakeItem {
    const found = made.get(key);
    if (found) return found;
    const built: FakeItem = {
      key,
      getAttribute: name => name === "data-id" ? key : null,
      getBoundingClientRect: () => ({ top: topOf(key), bottom: topOf(key) + HEIGHT })
    };
    made.set(key, built);
    return built;
  }
  return { scroller, element: scroller as unknown as HTMLElement, topOf };
}

const names = ["a", "b", "c", "d", "e", "f", "g", "h"];

test("the first item in view stays put when items above it go and come", () => {
  const { scroller, element, topOf } = list([...names], 300);
  const restore = holdListPlace(element, ".item", null);
  scroller.keys = ["new", "new2", "new3", ...names.filter(name => name !== "a")];
  restore();
  assert.equal(topOf("d"), 0);
});

test("the nearest remaining item stays put when the first one in view is deleted", () => {
  const { scroller, element, topOf } = list([...names], 300);
  const restore = holdListPlace(element, ".item", null);
  scroller.keys = names.filter(name => name !== "b" && name !== "d");
  restore();
  assert.equal(topOf("e"), 100);
});

test("the line being read stays put, also when it moves inside its item", () => {
  const { scroller, element, topOf } = list([...names], 300);
  let inside = 40;
  const read = element.querySelectorAll(".item")[4] as unknown as Element;
  const watched = { item: read, top: (item: Element) => item.getBoundingClientRect().top + inside };
  const restore = holdListPlace(element, ".item", watched);
  scroller.keys = names.filter(name => name !== "a");
  inside = 70;
  restore();
  assert.equal(topOf("e") + inside, 140);
});

test("at the very top with nothing being read, what arrives above comes into view", () => {
  const { scroller, element } = list([...names], 0);
  const restore = holdListPlace(element, ".item", null);
  scroller.keys = ["new", ...names];
  restore();
  assert.equal(scroller.scrollTop, 0);
});
