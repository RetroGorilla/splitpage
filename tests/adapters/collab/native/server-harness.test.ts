import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { WebSocket } from "ws";
import { serverHarness } from "./server-harness.ts";

const timeout = 10_000;

async function silentPort(t: TestContext) {
  const server = createServer();
  const open: Socket[] = [];
  server.on("connection", socket => {
    open.push(socket);
    socket.on("error", () => undefined);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    for (const socket of open) socket.destroy();
    server.close();
  });
  return { port: (server.address() as AddressInfo).port, connected: once(server, "connection", { signal: t.signal }) };
}

test("closing a copy whose client is still connecting raises nothing (#2342)", { timeout }, async t => {
  const { port, connected } = await silentPort(t);
  const kit = serverHarness(t);
  const copy = kit.copy(port);
  const [socket] = await connected as [Socket];
  const gone = once(socket, "close", { signal: t.signal });
  copy.close();
  await gone;
});

test("a client that closed while connecting still raises any other error (#2342)", { timeout }, async t => {
  const { port, connected } = await silentPort(t);
  serverHarness(t);
  const client = new globalThis.WebSocket(`ws://127.0.0.1:${port}`) as unknown as WebSocket;
  await connected;
  const gone = new Promise<void>(resolve => { client.once("close", () => { resolve(); }); });
  client.close();
  assert.throws(() => client.emit("error", new Error("other")), /^Error: other$/);
  const heard: string[] = [];
  client.once("error", error => { heard.push(error.message); });
  client.emit("error", new Error("heard"));
  assert.deepEqual(heard, ["heard"], "an error someone listens for is left to them");
  await gone;
});
