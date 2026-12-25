import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as passwordPolicy from "../../shared/link-password.ts";
import * as transfer from "../../shared/collaboration-transfer.ts";
import { NOT_SCRIPT_TOKENS, PRESENT_TOKEN, SCRIPT_TOKENS } from "../../tests/adapters/collab/native/script-token-fixture.ts";

const require = createRequire(import.meta.url);
const { createRelayOwner: createOwner, createShareCreations } = require("../relay-owner.ts");
const createRelayOwner = (dir, keyStore, request, testBuild) => createOwner(dir, keyStore, passwordPolicy, request, testBuild);

function store(t) {
  const dir = mkdtempSync(join(tmpdir(), "splitpage-relay-owner-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const key = randomBytes(32);
  return {
    dir,
    secret: randomBytes(32).toString("base64url"),
    keyStore: {
      isEncryptionAvailable: () => true,
      encryptString(text) {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        const encrypted = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
        return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
      },
      decryptString(bytes) {
        const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
        decipher.setAuthTag(bytes.subarray(12, 28));
        return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString();
      }
    }
  };
}

async function serve(t, handle) {
  const server = createServer(handle);
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return "http://127.0.0.1:" + server.address().port;
}

test("the main process stores one encrypted pair, reopens it and clears it", async t => {
  const { dir, keyStore, secret } = store(t);
  const address = "https://relay.example";
  const owner = createRelayOwner(dir, keyStore);
  assert.deepEqual(owner.status(), { address: null });
  assert.equal(await owner.testConnection(), "not-configured");
  assert.equal(owner.save(address + "/", secret), "saved");
  assert.deepEqual(readdirSync(dir), ["relay-owner.enc"]);
  const bytes = readFileSync(join(dir, "relay-owner.enc"));
  assert.ok(!bytes.includes(secret) && !bytes.includes(address));
  assert.ok(JSON.parse(keyStore.decryptString(bytes)).secret === secret);
  const reopened = createRelayOwner(dir, keyStore);
  assert.deepEqual(reopened.status(), { address });
  assert.equal(reopened.clear(), true);
  assert.equal(reopened.clear(), true);
  assert.deepEqual(owner.status(), { address: null });
  assert.deepEqual(readdirSync(dir), []);
});

test("sharing management checks the guest and relay before minting an owner, and uses only owner credentials for reset and stop", async t => {
  const { dir, keyStore, secret } = store(t);
  const guestToken = randomBytes(32).toString("base64url");
  const ownerToken = randomBytes(32).toString("base64url");
  const nextGuest = randomBytes(32).toString("base64url");
  const checks = [];
  let deployedAs = "deployment";
  let revoked = false;
  const address = await serve(t, async (req, res) => {
    const token = req.headers.authorization?.slice("Bearer ".length);
    checks.push([req.method, req.url, token === secret ? "management" : token === ownerToken ? "owner" : "guest"]);
    if (req.method === "HEAD") {
      res.writeHead(token === guestToken && revoked ? 403 : 204, { "Splitpage-Deployment": deployedAs }).end();
    } else if (req.url.endsWith("/invitations")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      assert.equal(JSON.parse(body).role, "owner");
      res.writeHead(201).end(JSON.stringify({ token: ownerToken }));
    } else if (req.method === "DELETE") {
      res.writeHead(204).end();
    } else if (req.method === "GET" && req.url.endsWith("/password")) {
      res.writeHead(200).end(JSON.stringify({ required: true }));
    } else {
      res.writeHead(200).end(JSON.stringify({ token: nextGuest }));
    }
  });
  const settings = createRelayOwner(dir, keyStore, fetch, true);
  const manage = (operation, record) => settings.manageSharing(operation, "deployment/script", address, record);
  const guest = { role: "guest", token: guestToken };
  await assert.rejects(manage("promote", guest), /No management credential/);
  assert.equal(settings.save(address, secret), "saved");
  deployedAs = "different";
  await assert.rejects(manage("promote", guest), /no longer active/);
  deployedAs = "deployment";
  const owner = await manage("promote", { ...guest, guestLinkToken: guestToken });
  assert.deepEqual(owner, { role: "owner", token: ownerToken, guestLinkToken: guestToken });
  settings.clear();
  assert.deepEqual(await manage("reset", owner), { ...owner, guestLinkToken: nextGuest });
  assert.equal(await manage("stop", owner), owner);
  revoked = true;
  assert.deepEqual(await manage("check-link", owner), { role: "owner", token: ownerToken, linkPasswordRequired: true });
  assert.deepEqual(checks, [
    ["HEAD", "/api/scripts/script/link", "guest"],
    ["HEAD", "/api/scripts/script/link", "guest"],
    ["POST", "/api/scripts/script/invitations", "management"],
    ["POST", "/api/scripts/script/reset", "owner"],
    ["DELETE", "/api/scripts/script", "owner"],
    ["HEAD", "/api/scripts/script/link", "guest"],
    ["GET", "/api/scripts/script/password", "owner"]
  ]);
});

test("sharing, promoting and resetting take a relay token of either length and refuse any other", async t => {
  const { dir, keyStore, secret } = store(t);
  const address = "https://relay.example";
  const bytes = new Uint8Array([1]);
  const hash = createHash("sha256").update(bytes).digest("hex");
  let answer;
  const owner = createRelayOwner(dir, keyStore, async (input, init) => {
    const { pathname } = new URL(String(input));
    const headers = { "Splitpage-Deployment": "dep" };
    if (init.method === "HEAD" || init.method === "DELETE") return new Response(null, { status: 204, headers });
    if (pathname === "/api/scripts") {
      return Response.json({ scriptId: "script1", owner: { token: PRESENT_TOKEN }, guest: { token: answer } }, { status: 201, headers });
    }
    return Response.json({ token: answer }, { status: 201 });
  });
  assert.equal(owner.save(address, secret), "saved");
  const shares = createShareCreations(dir, owner, async () => {}, transfer);
  let attempts = 0;
  const share = () => shares.create("tab", "attempt" + ++attempts, hash, bytes, address);
  const guest = { role: "guest", token: PRESENT_TOKEN }, member = { role: "owner", token: PRESENT_TOKEN };
  const manage = (operation, record) => owner.manageSharing(operation, "dep/script1", address, record);
  for (answer of SCRIPT_TOKENS) {
    assert.deepEqual(await share(), { kind: "created", address, deployment: "dep", scriptId: "script1", owner: PRESENT_TOKEN, guest: answer });
    assert.deepEqual(await manage("promote", guest), { role: "owner", token: answer });
    assert.deepEqual(await manage("reset", member), { ...member, guestLinkToken: answer });
  }
  for (answer of NOT_SCRIPT_TOKENS) {
    assert.deepEqual(await share(), { kind: "failed" }, JSON.stringify(answer));
    await assert.rejects(manage("promote", guest), /Invalid relay invitation/, JSON.stringify(answer));
    await assert.rejects(manage("reset", member), /Invalid relay invitation/, JSON.stringify(answer));
  }
});

test("a share-creation reply is read before its deployment header is judged, and a used id says so", async t => {
  const { dir, keyStore, secret } = store(t);
  const address = "https://relay.example";
  const bytes = new Uint8Array([1]);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const complete = JSON.stringify({ scriptId: "script1", owner: { token: PRESENT_TOKEN }, guest: { token: PRESENT_TOKEN } });
  let reply;
  const owner = createRelayOwner(dir, keyStore, async () => new Response(reply.body, { status: 200, headers: reply.headers }));
  assert.equal(owner.save(address, secret), "saved");
  const shares = createShareCreations(dir, owner, async () => {}, transfer);
  let attempts = 0;
  const share = (body, headers = {}) => {
    reply = { body, headers };
    return shares.create("tab", "attempt" + ++attempts, hash, bytes, address);
  };
  const deployed = { "Splitpage-Deployment": "dep" };
  assert.deepEqual(await share("not JSON"), { kind: "unreachable" });
  assert.deepEqual(await share(complete), { kind: "failed" });
  for (const deployment of ["dep/other", "dep other", "d".repeat(65)]) {
    assert.deepEqual(await share(complete, { "Splitpage-Deployment": deployment }), { kind: "failed" }, deployment);
  }
  assert.deepEqual(await share(JSON.stringify({ scriptId: "script1" }), deployed), { kind: "already-used" });
});

test("the owner switch for naming versions writes and reads the relay permission with the owner credential", async t => {
  const { dir, keyStore } = store(t);
  const guestToken = randomBytes(32).toString("base64url");
  const ownerToken = randomBytes(32).toString("base64url");
  const checks = [];
  let editorsCanName = false;
  let relay = "v10";
  const address = await serve(t, async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const token = req.headers.authorization?.slice("Bearer ".length);
    checks.push([req.method, req.url, token === ownerToken ? "owner" : "guest", body]);
    if (req.method === "HEAD") res.writeHead(204, { "Splitpage-Deployment": "deployment" }).end();
    else if (relay === "v9") res.writeHead(200, { "Content-Type": "text/plain" }).end("Welcome to Hocuspocus!");
    else if (relay === "destroyed") res.destroy();
    else if (relay === "not-boolean") res.writeHead(200, { "Content-Type": "application/json" }).end('{"editorsCanName":"yes"}');
    else if (typeof relay === "number") res.writeHead(relay).end();
    else if (!req.url.endsWith("/permissions")) res.writeHead(404).end();
    else if (token !== ownerToken) res.writeHead(403).end();
    else if (req.method === "PUT") {
      editorsCanName = JSON.parse(body).editorsCanName;
      res.writeHead(204).end();
    } else res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ editorsCanName }));
  });
  const settings = createRelayOwner(dir, keyStore, fetch, true);
  const manage = (operation, record) => settings.manageSharing(operation, "deployment/script", address, record);
  const owner = { role: "owner", token: ownerToken, guestLinkToken: guestToken };
  await assert.rejects(manage("allow-naming", { role: "guest", token: guestToken }), /Owner membership required/);
  await assert.rejects(manage("check-naming", { role: "guest", token: guestToken }), /Owner membership required/);
  assert.equal(await manage("check-link", owner), owner);
  assert.deepEqual(await manage("check-naming", owner), { ...owner, editorsCanName: false });
  const allowed = await manage("allow-naming", owner);
  assert.deepEqual(allowed, { ...owner, editorsCanName: true });
  assert.equal(editorsCanName, true);
  assert.equal(await manage("check-naming", allowed), allowed);
  editorsCanName = false;
  assert.deepEqual(await manage("check-naming", allowed), { ...owner, editorsCanName: false });
  editorsCanName = true;
  assert.deepEqual(await manage("forbid-naming", allowed), { ...owner, editorsCanName: false });
  assert.equal(editorsCanName, false);
  const before = checks.length;
  for (const unsupported of ["v9", 404, 405, 501, 500, "not-boolean", "destroyed"]) {
    relay = unsupported;
    assert.deepEqual(await manage("check-naming", allowed), owner, String(unsupported));
    assert.equal(await manage("check-naming", owner), owner, String(unsupported));
  }
  relay = "v9";
  assert.equal(await manage("check-link", owner), owner);
  await assert.rejects(manage("allow-naming", owner), /Could not change who can name versions/);
  await assert.rejects(manage("rename-everything", owner), /Invalid sharing operation/);
  const registration = ([method, url]) => method === "PUT" && url.endsWith("/link");
  assert.deepEqual(checks.slice(0, before).filter(check => check[0] !== "HEAD" && !registration(check)), [
    ["GET", "/api/scripts/script/permissions", "owner", ""],
    ["PUT", "/api/scripts/script/permissions", "owner", '{"editorsCanName":true}'],
    ["GET", "/api/scripts/script/permissions", "owner", ""],
    ["GET", "/api/scripts/script/permissions", "owner", ""],
    ["PUT", "/api/scripts/script/permissions", "owner", '{"editorsCanName":false}']
  ]);
  assert.ok(checks.slice(before).every(check =>
    check[0] === "HEAD" ? check[1].endsWith("/link") : registration(check) || check[1].endsWith("/permissions")));
});

for (const [label, status, registers, linkPasswordRequired] of [
  ["an open link", 204, true], ["a link waiting for approval", 202, true], ["a password-protected link", 428, true, true],
  ["a revoked link", 403, false, true]
]) {
  test("checking " + label + (registers ? " registers it with the owner credential" : " registers nothing") +
    " and never waits for the relay to store it", async t => {
    const { dir, keyStore } = store(t);
    const member = { role: "owner", token: "a".repeat(43), guestLinkToken: "b".repeat(43) };
    const puts = [];
    const stored = [() => new Promise(() => {}), () => Promise.reject(new Error("unreachable")),
      () => Promise.resolve(new Response(null, { status: 401 }))];
    for (const answer of stored) {
      const owner = createRelayOwner(dir, keyStore, async (input, init) => {
        const url = new URL(String(input));
        if (init.method === "PUT") {
          puts.push([url.pathname, init.headers.Authorization, JSON.parse(init.body)]);
          return answer();
        }
        if (init.method === "HEAD") return new Response(null, { status, headers: { "Splitpage-Deployment": "dep" } });
        return Response.json({ required: true });
      });
      const expected = { ...member, ...(linkPasswordRequired && { linkPasswordRequired }) };
      if (!registers) delete expected.guestLinkToken;
      assert.deepEqual(await owner.manageSharing("check-link", "dep/script1", "https://relay.example", member), expected);
    }
    assert.deepEqual(puts, registers ? Array.from(stored, () =>
      ["/api/scripts/script1/link", "Bearer " + member.token, { token: member.guestLinkToken }]) : []);
  });
}

test("invalid addresses, invalid secrets and unavailable storage leave the previous relay intact", async t => {
  const { dir, keyStore, secret } = store(t);
  const address = "https://relay.example";
  const owner = createRelayOwner(dir, keyStore, () => { throw new Error(secret); });
  assert.equal(owner.save(address, secret), "saved");
  for (const invalid of ["bad", "ftp://relay.example", "http://relay.example", "https://relay.example/admin",
    "https://relay.example/#fragment", "https://relay.example/?query", "https://name@relay.example", "https://relay.example\\path"]) {
    assert.equal(owner.save(invalid, secret), "invalid-address");
  }
  for (const invalid of ["", " ", " extra", "extra ", "two\r\nlines"]) {
    assert.equal(owner.save(address, invalid), "invalid-secret");
  }
  const insecure = createRelayOwner(dir, { ...keyStore, getSelectedStorageBackend: () => "basic_text" });
  assert.equal(insecure.save(address, secret), "key-store-unavailable");
  const broken = createRelayOwner(dir, { ...keyStore, encryptString: () => { throw new Error(secret); } });
  assert.equal(broken.save("https://second.example", secret), "save-failed");
  assert.equal(await owner.testConnection(), "unreachable");
  assert.deepEqual(owner.status(), { address });
  assert.deepEqual(readdirSync(dir), ["relay-owner.enc"]);
});

test("owner HTTP sends a bearer on GET /api/status, answers 401, and masks response content", async t => {
  const { dir, keyStore, secret } = store(t);
  const seen = [];
  const address = await serve(t, (req, res) => {
    const matches = req.headers.authorization === "Bearer " + secret;
    seen.push([req.method, req.url, matches, req.headers.cookie]);
    res.writeHead(matches ? 200 : 401).end(secret);
  });
  const owner = createRelayOwner(dir, keyStore, fetch, true);
  assert.equal(owner.save(address, secret), "saved");
  assert.equal(await owner.testConnection(), "connected");
  assert.equal(owner.save(address, randomBytes(32).toString("base64url")), "saved");
  assert.equal(await owner.testConnection(), "wrong-secret");
  assert.deepEqual(seen, [["GET", "/api/status", true, undefined], ["GET", "/api/status", false, undefined]]);
});

test("the main client refuses cross-origin paths and follows no redirects", async t => {
  const { dir, keyStore, secret } = store(t);
  let forwarded = 0;
  const other = await serve(t, (_req, res) => { forwarded++; res.end(); });
  const address = await serve(t, (_req, res) => res.writeHead(302, { Location: other + "/api/status" }).end());
  const owner = createRelayOwner(dir, keyStore, fetch, true);
  assert.equal(owner.save(address, secret), "saved");
  assert.equal(await owner.testConnection(), "unreachable");
  assert.deepEqual(await owner.ownerRequest(other + "/api/status", { method: "GET" }), { kind: "unreachable" });
  assert.equal(forwarded, 0);
});

test("addresses blocked for sharing are refused before a relay request, including saved settings", async t => {
  const { dir, keyStore, secret } = store(t);
  const bytes = Uint8Array.of(1);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const requests = [];
  const request = (url, init) => {
    requests.push([url.href, init.method]);
    return Promise.resolve(new Response(null, { status: 403 }));
  };
  for (const testBuild of [false, true]) {
    const owner = createRelayOwner(dir, keyStore, request, testBuild);
    const shares = createShareCreations(dir, owner, async () => {}, transfer);
    const allowed = testBuild ? ["https://relay.example", "http://127.0.0.1:8765", "http://127.0.0.1:80"] : ["https://relay.example"];
    for (const address of allowed) {
      assert.equal(owner.save(address, secret), "saved");
      assert.deepEqual(owner.status(), { address });
    }
    const blocked = ["http://relay.example:8765", "http://localhost:8765", "http://[::1]:8765", "http://127.0.0.1"];
    if (!testBuild) blocked.push("http://127.0.0.1:8765");
    for (const address of blocked) {
      assert.equal(owner.save(address, secret), "invalid-address");
      assert.deepEqual(await shares.create("tab", "attempt", hash, bytes, address), { kind: "not-configured" });
    }
    for (const address of blocked) {
      writeFileSync(join(dir, "relay-owner.enc"), keyStore.encryptString(JSON.stringify({ address, secret })));
      assert.deepEqual(owner.status(), { address: null });
      assert.deepEqual(await shares.create("tab", "attempt", hash, bytes, address), { kind: "not-configured" });
    }
  }
  assert.deepEqual(requests, []);
});

for (const [label, membership, guestStatus, passwordStatus, expected] of [
  ["an owner without a guest link", { role: "owner", token: "a".repeat(43), editorsCanName: true }, 200, 200,
    { role: "owner", token: "a".repeat(43), editorsCanName: true, linkPasswordRequired: true }],
  ["an owner whose guest link was revoked", { role: "owner", token: "a".repeat(43), guestLinkToken: "b".repeat(43), editorsCanName: false },
    403, 200, { role: "owner", token: "a".repeat(43), editorsCanName: false, linkPasswordRequired: true }],
  ["an owner on a relay without link passwords",
    { role: "owner", token: "a".repeat(43), guestLinkToken: "b".repeat(43), linkPasswordRequired: true, editorsCanName: true }, 403, 404,
    { role: "owner", token: "a".repeat(43), editorsCanName: true }]
]) {
  test("checking the link for " + label + " keeps who can name versions", async t => {
    const { dir, keyStore } = store(t);
    const request = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/link")) return new Response(null, { status: guestStatus, headers: { "Splitpage-Deployment": "dep" } });
      if (url.pathname.endsWith("/password")) {
        return passwordStatus === 200 ? Response.json({ required: true }) : new Response(null, { status: passwordStatus });
      }
      return new Response(null, { status: 404 });
    };
    const owner = createRelayOwner(dir, keyStore, request);
    assert.deepEqual(await owner.manageSharing("check-link", "dep/script1", "https://relay.example", membership), expected);
  });
}
