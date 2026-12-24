import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareProjectPictures } from "../../../src/adapters/formats/project-pictures.ts";
import { createImageIngestion, decodeImageDataUrl } from "../../../src/core/document/media.ts";
import { image } from "../../../src/test/golden-helpers.mjs";

test("prepared pictures match the synchronous decoder for each exact spelling", async t => {
  const url = image("png", 29, 2).dataUrl;
  const alternate = url.replace("base64,", "base64, \n");
  const damaged = url.replace(/.$/, "?");
  const raw = { rows: [{ visualImage: url }, { visualText: `<img src='${alternate}'>` }, { visualImage: damaged }] };
  for (const fallback of [false, true]) await t.test(fallback ? "without Web Crypto" : "with Web Crypto", async st => {
    if (fallback) st.mock.getter(globalThis, "crypto", () => undefined);
    const prepared = await prepareProjectPictures(raw, [url], () => true);
    assert.deepEqual([...prepared.keys()].sort(), [url, alternate].sort());
    for (const found of [url, alternate]) assert.deepEqual(prepared.get(found), decodeImageDataUrl(found));
    const ingestion = createImageIngestion(() => null, value => prepared.get(value));
    assert.deepEqual(ingestion.fromDataUrl(url), decodeImageDataUrl(url)?.ref);
    assert.equal(ingestion.fromDataUrl(damaged), null);
    const unprepared = image("gif", 29, 3).dataUrl;
    assert.deepEqual(ingestion.fromDataUrl(unprepared), decodeImageDataUrl(unprepared)?.ref);
  });
});

test("a stopped read discards staged pictures", async () => {
  const one = image("png", 29, 2).dataUrl;
  const two = image("png", 29, 3).dataUrl;
  let times = 0;
  const prepared = await prepareProjectPictures({}, [one, two], () => ++times < 3);
  assert.equal(prepared.size, 0);
});

test("a rejected browser digest still yields when synchronous verification exceeds its turn", async t => {
  const urls = [image("png", 29, 2).dataUrl, image("png", 29, 3).dataUrl];
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const timer = t.mock.method(globalThis, "setTimeout");
  t.mock.method(crypto.subtle, "digest", async () => {
    now += 25;
    throw new Error("Digest unavailable");
  });
  const prepared = await prepareProjectPictures({}, urls, () => true);
  assert.equal(timer.mock.callCount(), 1);
  for (const url of urls) assert.deepEqual(prepared.get(url), decodeImageDataUrl(url));
});
