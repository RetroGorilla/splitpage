import test from "node:test";
import assert from "node:assert/strict";
import { readBuiltCss, cssRules } from "../../tools/css-colours.mjs";

const rules = cssRules(readBuiltCss().css);

function declared(selector, property, context) {
  return rules.filter(rule => rule.selector.replace(/\/\*[\s\S]*?\*\//g, "").split(/,(?![^(]*\))/).map(part => part.trim()).includes(selector) &&
    (context === undefined || rule.context.join(" ") === context))
    .flatMap(rule => rule.declarations.filter(d => d.property === property).map(d => d.value));
}

test("the writer hides the page's own scroll bar, so only the writer's scroller shows one", () => {
  assert.deepEqual(declared("html:has(> body.writer-flow-open)", "overflow"), ["hidden"]);
});

test("the top bar's row makes up for the page's scroll bar whenever the page shows none", () => {
  assert.deepEqual(declared(".topbar-row", "padding-right", "@media (min-width: 761px)"),
    ["calc(var(--space-20) + max(0px, var(--scrollbar-size, 0px) - (100vw - 100%)))"]);
  assert.deepEqual(declared("body.panel-open .topbar-row", "padding-right", "@media (min-width: 761px)"),
    ["calc(20px + var(--scrollbar-size, 0px))"]);});

test("the page's scroll bar starts below the sticky top bar, behind a blank top button as tall as the bar", () => {
  const selector = "body::-webkit-scrollbar-button:vertical:start:decrement";
  assert.deepEqual(declared(selector, "display"), ["block"]);
  assert.deepEqual(declared(selector, "height"), ["var(--topbar-height, 0px)"]);
  assert.deepEqual(declared(selector, "background"), ["transparent"]);
  assert.deepEqual(declared("::-webkit-scrollbar-button", "display"), ["none"], "every other scroll bar keeps no buttons");
});

test("entering or leaving Production and Post never slides the top bar's row or the page's padding", () => {
  assert.deepEqual(declared("body.ws-sheet .topbar-row", "transition"), ["none"]);
  assert.deepEqual(declared("body.ws-leaving :is(#root, .topbar-row)", "transition"), ["none"]);
});
