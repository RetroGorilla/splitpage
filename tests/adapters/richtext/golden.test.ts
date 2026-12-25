import { test } from "node:test";
import assert from "node:assert/strict";
import { readGoldenText, image } from "../../../src/test/golden-helpers.mjs";
import { adapterWith, fakePorts } from "./fakes.ts";
import type { PortCall } from "./fakes.ts";

const DOM_GLOBALS = ["window", "document", "DOMParser", "Node", "Element", "HTMLElement"].filter((name) => name in globalThis);

type RichtextGolden = { cases: Record<string, { input: unknown }> };

const GOLDEN = JSON.parse(readGoldenText("richtext", "richtext-golden.json")) as RichtextGolden;
const KNOWN = image("png", 7, 5);

const ports = fakePorts([KNOWN.record]);
const rt = adapterWith(ports);

function callsDuring(run: () => void): PortCall[] {
  const from = ports.log.length;
  run();
  return ports.log.slice(from);
}

function runCase(input: unknown) {
  let sanitized = "";
  const sanitizeCalls = callsDuring(() => { sanitized = rt.sanitize(input); });
  const decodeCalls = callsDuring(() => { rt.decode(input, { onMedia: () => {} }); });
  const readerCalls = callsDuring(() => {
    rt.htmlToMarkdown(sanitized);
    rt.htmlToMarkdown(input);
    rt.storedHtmlFromDom(input);
  });
  return { sanitized, sanitizeCalls, decodeCalls, readerCalls };
}

const results = Object.entries(GOLDEN.cases).map(([name, c]) => [name, runCase(c.input)] as const);

test("no DOM global exists in this process: the adapter has only the parser it was given", () => {
  assert.deepEqual(DOM_GLOBALS, []);
});

test("INV-10: the sanitiser's output is its own fixed point over the corpus", () => {
  for (const [name, r] of results) {
    const calls = callsDuring(() => { assert.equal(rt.sanitize(r.sanitized), r.sanitized, name); });
    assert.ok(calls.every((c) => c[0] === "known"), name + ": stored output only looks pictures up");
  }
});

test("decoding sanitises once, asking the ports what sanitising asks, in the same order", () => {
  for (const [name, r] of results) {
    assert.deepEqual(r.decodeCalls, r.sanitizeCalls, name);
  }
});

test("Markdown and stored-form reads use neither port", () => {
  for (const [name, r] of results) {
    assert.deepEqual(r.readerCalls, [], name);
  }
});
