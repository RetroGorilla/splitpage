import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import test from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { sharedHistoryHttp } from "../../../../src/adapters/collab/native/version-http.ts";

const TIMING = { headerMs: 300, stallMs: 300 };
const VERSION = "01234567-89ab-cdef-0123-456789abcdef";

async function relay(t: TestContext, answer: (response: ServerResponse) => Promise<void>) {
  const server = createServer((_request, response) => { void answer(response).catch(() => response.destroy()); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return sharedHistoryHttp(`http://127.0.0.1:${address.port}`, "script", "owner", TIMING);
}

test("a history download that keeps sending outlasts the header and stall deadlines", async t => {
  const chunks = 12;
  const http = await relay(t, async response => {
    response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": chunks });
    for (let index = 0; index < chunks; index++) {
      await delay(100);
      response.write(Uint8Array.of(index));
    }
    response.end();
  });
  const started = performance.now();
  for (const read of [() => http.read(1, t.signal), () => http.readLegacy(VERSION, t.signal)]) {
    assert.deepEqual([...await read()], Array.from({ length: chunks }, (_, index) => index));
  }
  assert.ok(performance.now() - started > 4 * TIMING.stallMs);
});

test("a history download stops when the relay sends no headers or stops sending the body", async t => {
  const silent = await relay(t, () => delay(5_000, undefined, { signal: t.signal }));
  await assert.rejects(silent.read(1, t.signal), { message: "The relay did not answer." });
  const stalled = await relay(t, async response => {
    response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": 4 });
    response.write(Uint8Array.of(1));
    await delay(5_000, undefined, { signal: t.signal });
  });
  const started = performance.now();
  await assert.rejects(stalled.readLegacy(VERSION, t.signal));
  assert.ok(performance.now() - started < 10 * TIMING.stallMs);
});
