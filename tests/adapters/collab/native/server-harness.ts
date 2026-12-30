import { COLLABORATION_SCHEMA } from "../../../../shared/collaboration-schema.ts";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { zstdCompressSync } from "node:zlib";
import { MessageType } from "@hocuspocus/provider";
import { createDecoder, readVarString, readVarUint } from "lib0/decoding";
import { createEncoder, toUint8Array, writeVarString, writeVarUint } from "lib0/encoding";
import { WebSocket } from "ws";
import { scriptAccess } from "../../../../collab-server/access.ts";
import type { CreatedScript, InvitationRole, IssuedInvitation } from "../../../../collab-server/access.ts";
import { DB_NAME, openWriter, VERSION_CHUNK_BYTES } from "../../../../collab-server/storage.ts";
import type { RelayStatusSnapshot } from "../../../../collab-server/status.ts";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { openFormat4Relay } from "../../../../src/adapters/collab/format4/relay.ts";
import { openNativeRelay } from "../../../../src/adapters/collab/native/relay.ts";
import type { NativeRelayEvent } from "../../../../src/adapters/collab/native/relay.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import type { NativeSessionSource } from "../../../../src/adapters/collab/native/editing-session.ts";
import type { PresencePeer } from "../../../../src/application/collaboration/presence.ts";
import { cells } from "./helpers.ts";
import { clientSocketFrom, RelaySignals, seedRelaySession } from "./relay-harness.ts";
import { structureScript } from "./structure-harness.ts";
import { PASSWORD_SHARE_TYPE } from "../../../../shared/link-password.ts";

export const NAME = "test-script";
export const ORIGIN = "splitpage://app";
export function removeLinkTokenSchema(db: DatabaseSync): void {
  db.exec("ALTER TABLE invitations DROP COLUMN link_token");
}

export function removeTransferSchema(db: DatabaseSync): void {
  removeLinkTokenSchema(db);
  db.exec("DROP TABLE transfer_offers; ALTER TABLE scripts DROP COLUMN editors_can_restore");
}

export function removeHostingSchema(db: DatabaseSync): void {
  removeTransferSchema(db);
  db.exec("DROP INDEX scripts_by_owner; ALTER TABLE scripts DROP COLUMN owner_account_id");
}

export function removeMembershipSchema(db: DatabaseSync): void {
  removeHostingSchema(db);
  db.exec(`DROP TABLE join_requests; DROP TABLE script_members; ALTER TABLE scripts DROP COLUMN join_policy;
    ALTER TABLE invitations DROP COLUMN approved_join; ALTER TABLE history_markers DROP COLUMN named_by`);
}

export function removeAccountSchema(db: DatabaseSync): void {
  removeMembershipSchema(db);
  db.exec(`DROP INDEX account_invitations; DROP INDEX account_grants;
    ALTER TABLE invitations DROP COLUMN account_grant;
    ALTER TABLE invitations DROP COLUMN account_device_id;
    ALTER TABLE invitations DROP COLUMN account_id;
    DROP TABLE account_enrolments;
    DROP TABLE account_devices;
    DROP TABLE accounts`);
}

export async function socketAuth(t: TestContext, port: number, token: string, script = NAME, roles = false) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}?wire=1&schema=${COLLABORATION_SCHEMA}${roles ? "&roles=1" : ""}`, { origin: ORIGIN });
  t.after(() => socket.terminate());
  await once(socket, "open", { signal: t.signal });
  const encoder = createEncoder();
  writeVarString(encoder, script);
  writeVarUint(encoder, MessageType.Auth);
  writeVarUint(encoder, 0);
  writeVarString(encoder, token);
  const received = once(socket, "message", { signal: t.signal });
  socket.send(toUint8Array(encoder));
  const [message] = await received;
  const decoder = createDecoder(message as Buffer);
  assert.equal(readVarString(decoder), script);
  assert.equal(readVarUint(decoder), MessageType.Auth);
  const result = readVarUint(decoder);
  const reason = readVarString(decoder);
  return { socket, result, reason };
}

const OPTIONS = { actor: "writer", sanitize: (text: unknown) => typeof text === "string" ? text : "" };
const ENTRY = new URL("./server-process.ts", import.meta.url);

export function seedFormat4Session() {
  return openNativeSession({ kind: "state", state: documentToFormat4(structureScript({ R: "word" }), cells) }, OPTIONS);
}

export function contentHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function serverHarness(t: TestContext, timeout = 25_000) {
  const directory = mkdtempSync(join(tmpdir(), "splitpage-relay-"));
  const managementSecret = randomBytes(32).toString("base64url");
  const sensitiveValues = new Set<string>([managementSecret]);
  const invitations = new Map<string, { id: string; token: string }>();
  const seeds = new Map<string, NativeSessionSource>();
  const signal = AbortSignal.any([t.signal, AbortSignal.timeout(timeout)]);
  const changed = new RelaySignals(signal);
  const stopProcesses: (() => Promise<unknown>)[] = [];
  const copies: ReturnType<typeof openNativeRelay>[] = [];
  const WebSocketBefore = globalThis.WebSocket;
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true, writable: true, value: clientSocketFrom(ORIGIN)
  });
  t.after(async () => {
    try {
      for (const copy of copies) copy.close();
      await Promise.all(stopProcesses.map(stop => stop()));
    } finally {
      Object.defineProperty(globalThis, "WebSocket", { value: WebSocketBefore });
      rmSync(directory, { recursive: true, force: true, maxRetries: 4 });
    }
  });

  function redact(...values: (string | undefined | null)[]): void {
    for (const value of values) {
      if (typeof value === "string" && value.length > 0) sensitiveValues.add(value);
    }
  }

  function sanitizeDiagnostic(text: string): string {
    let safe = text;
    for (const value of sensitiveValues) safe = safe.replaceAll(value, "[redacted]");
    return safe;
  }

  function containsSensitive(text: string): boolean {
    for (const value of sensitiveValues) {
      if (text.includes(value)) return true;
    }
    return false;
  }

  function until<T>(read: () => T | undefined): Promise<T> {
    return changed.until(read);
  }

  function provision(name: string, target = directory, role: InvitationRole = "owner") {
    using db = openWriter(target);
    const access = scriptAccess(db);
    const exists = db.prepare("SELECT 1 FROM scripts WHERE name = ?").get(name);
    if (!exists) access.register(name, "active");
    const existing = invitations.get(name);
    if (exists && existing) return existing;
    const invitation = access.issue(name, "test invitation", role);
    redact(invitation.token);
    invitations.set(name, invitation);
    return invitation;
  }

  function launch(settings: NodeJS.ProcessEnv = {}, entry = ENTRY) {
    redact(settings.SPLITPAGE_MANAGEMENT_SECRET);
    if (entry === ENTRY) provision(NAME, settings.SPLITPAGE_DATA_DIR);
    const child = fork(fileURLToPath(entry), {
      env: {
        ...process.env,
        SPLITPAGE_DATA_DIR: directory,
        SPLITPAGE_ALLOWED_ORIGINS: ORIGIN,
        SPLITPAGE_PORT: "0",
        SPLITPAGE_STORE_DEBOUNCE_MS: "40",
        SPLITPAGE_STORE_MAX_DEBOUNCE_MS: "100",
        SPLITPAGE_BACKUP_KEEP: "2",
        SPLITPAGE_MANAGEMENT_SECRET: managementSecret,
        ...settings
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"], execArgv: []
    });
    const messages: unknown[] = [];
    let output = "", errors = "", finished = false;
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; changed.notify(); });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { errors += chunk; changed.notify(); });
    child.on("message", message => { messages.push(message); changed.notify(); });
    const exit = new Promise<{ code: number | null; exitSignal: NodeJS.Signals | null }>(resolve => {
      child.once("error", error => { errors += error.message; });
      child.once("close", (code, exitSignal) => {
        finished = true;
        resolve({ code, exitSignal });
        changed.notify();
      });
    });
    const run = {
      messages, exit, output: () => output, errors: () => errors,
      send: (message: string | { holdSyncType: number } | { streamPicture: { sha: string; base64: string } } |
        { failPictureUnlink: string | null } | {
        refuseDecode: {
          stage: "beforeHandleMessage" | "beforeSync";
          invitationId: string;
          syncType?: number;
          skipEmptyPayload?: boolean;
          detail: string;
        };
      }) => child.send(message),
      async owner(path: string, init: RequestInit = {}, secret: string | null = managementSecret) {
        redact(secret);
        const headers = new Headers(init.headers);
        if (secret !== null) headers.set("Authorization", `Bearer ${secret}`);
        return fetch(`http://127.0.0.1:${await run.port()}/api/${path}`, { ...init, headers, signal });
      },
      async createScriptWithCredentials(creationId: string, state: Uint8Array, secret = managementSecret, password?: string): Promise<CreatedScript> {
        let bytes = Buffer.from(state);
        if (password !== undefined) {
          redact(password);
          const encoded = Buffer.from(password);
          const length = Buffer.alloc(2);
          length.writeUInt16BE(encoded.length);
          bytes = Buffer.concat([length, encoded, bytes]);
        }
        const reply = await run.owner("scripts", {
          method: "POST",
          headers: { "Idempotency-Key": creationId, "Splitpage-Content-SHA256": contentHash(state),
            ...(password !== undefined && { "Content-Type": PASSWORD_SHARE_TYPE }) },
          body: bytes
        }, secret);
        assert.equal(reply.status, 200);
        const raw = await reply.text();
        assert.equal(containsSensitive(raw), false, "script creation response must not disclose prior credentials");
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          assert.fail("script creation response must be valid JSON");
        }
        const record = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
          ? parsed as Record<string, unknown>
          : null;
        const keys = record ? Object.keys(record).sort() : [];
        const scriptId = record?.scriptId;
        const hasId = typeof scriptId === "string" && /^[a-f0-9-]{36}$/.test(scriptId);
        const isIssued = (value: unknown, role: InvitationRole): value is IssuedInvitation => {
          if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
          const entry = value as Record<string, unknown>;
          return Object.keys(entry).sort().join(",") === "id,role,token" &&
            typeof entry.id === "string" && entry.id.length > 0 &&
            entry.role === role &&
            typeof entry.token === "string" && /^[a-zA-Z0-9_-]{43}$/.test(entry.token);
        };
        if (keys.join(",") === "scriptId" && hasId) {
          return { scriptId };
        }
        assert.equal(
          (password === undefined ? keys.join(",") === "guest,owner,scriptId"
            : keys.join(",") === "guest,owner,passwordRequired,scriptId" && record?.passwordRequired === true) && hasId &&
          isIssued(record?.owner, "owner") && isIssued(record?.guest, "guest"),
          true,
          "script creation response must contain scriptId and optional owner/guest credentials"
        );
        const owner = record?.owner as IssuedInvitation;
        const guest = record?.guest as IssuedInvitation;
        redact(owner.token, guest.token);
        return { scriptId: scriptId as string, owner, guest, ...(password !== undefined && { passwordRequired: true }) };
      },
      async createScript(creationId: string, state: Uint8Array, secret = managementSecret) {
        return (await run.createScriptWithCredentials(creationId, state, secret)).scriptId;
      },
      async account(displayName: string): Promise<{ accountId: string; code: string }> {
        const created = await run.owner("accounts", { method: "POST", headers: { Origin: ORIGIN }, body: JSON.stringify({ displayName }) });
        assert.equal(created.status, 201);
        const { accountId } = await created.json() as { accountId: string };
        const minted = await run.owner(`accounts/${accountId}/enrolments`, { method: "POST" });
        assert.equal(minted.status, 201);
        const { code } = await minted.json() as { code: string };
        redact(code);
        return { accountId, code };
      },
      async enrol(displayName: string): Promise<{ accountId: string; deviceId: string; displayName: string; token: string }> {
        const { code } = await run.account(displayName);
        const enrolled = await run.owner("accounts/enrol", { method: "POST", headers: { Origin: ORIGIN }, body: JSON.stringify({ code }) }, null);
        assert.equal(enrolled.status, 201);
        const device = await enrolled.json() as { accountId: string; deviceId: string; displayName: string; token: string };
        redact(device.token);
        return device;
      },
      async inviteViewer(scriptId: string): Promise<{ id: string; role: string; token: string }> {
        const issued = await run.owner(`scripts/${scriptId}/invitations`, {
          method: "POST", body: JSON.stringify({ role: "viewer", label: "Screening" })
        });
        assert.equal(issued.status, 201);
        const invitation = await issued.json() as { id: string; role: string; token: string };
        redact(invitation.token);
        return invitation;
      },
      async provision(name: string) {
        child.send(`provision:${name}`);
        const invitation = await until(() => messages.find((message): message is { name: string; id: string; token: string } =>
          !!message && typeof message === "object" && "name" in message && message.name === name &&
          "id" in message && typeof message.id === "string" && "token" in message && typeof message.token === "string"));
        redact(invitation.token);
        invitations.set(name, invitation);
      },
      async port() {
        return until(() => {
          if (finished) {
            const safeErrors = sanitizeDiagnostic(errors);
            throw new Error(safeErrors ? `Relay exited before listening. ${safeErrors}` : "Relay exited before listening.");
          }
          return messages.find((message): message is number => typeof message === "number");
        });
      },
      requestStop() {
        if (process.platform === "win32") child.send("stop");
        else child.kill("SIGTERM");
      },
      async stop(how: "clean" | "kill") {
        if (!finished) {
          if (how === "clean") run.requestStop();
          else child.kill("SIGKILL");
        }
        if (!finished) await once(child, "close", { signal: AbortSignal.timeout(5000) });
        return exit;
      }
    };
    stopProcesses.push(() => run.stop("kill"));
    return run;
  }

  function copy(port: number, source?: NativeSessionSource, name = NAME, token = invitations.get(name)?.token ?? "",
    saveJoinRecovery?: (file: string) => Promise<boolean>) {
    redact(token);
    const session = openNativeSession(source ?? seeds.get(name) ?? { kind: "empty" }, OPTIONS);
    const events: NativeRelayEvent[] = [];
    let peers: readonly PresencePeer[] = [];
    session.subscribe(() => changed.notify());
    const open = session.ydoc.getMap("meta").get("format") === 4 ? openFormat4Relay : openNativeRelay;
    const relay = open(session, {
      url: `ws://127.0.0.1:${port}`, name, token, sessionOptions: OPTIONS, ...(saveJoinRecovery && { saveJoinRecovery }),
      onEvent(event) { events.push(event); changed.notify(); },
      onPresence(next) { peers = next; changed.notify(); }
    });
    copies.push(relay);
    return {
      session, events, relay,
      peers: () => peers,
      text: () => session.document().rows[0]?.audioText,
      pending: () => relay.status().pendingChangeCount,
      close: relay.close
    };
  }

  function seed(name = NAME) {
    const session = seedRelaySession();
    const state = session.encodeState();
    session.close();
    return store(name, state);
  }

  function seedFormat4(name = NAME) {
    const session = seedFormat4Session();
    const state = store(name, session.encodeState());
    session.close();
    seeds.set(name, { kind: "state", state });
    return state;
  }

  function store(name: string, state: Uint8Array) {
    using db = openWriter(directory);
    db.prepare("INSERT INTO documents (name, state) VALUES (?, ?)").run(name, state);
    return state;
  }

  function invitation(name = NAME) {
    const result = invitations.get(name);
    assert.ok(result);
    return result;
  }

  function seedLegacyVersion(script: string, state: Uint8Array, createdAt = Date.now(), names: readonly string[] = []) {
    using db = new DatabaseSync(join(directory, DB_NAME), { timeout: 5000 });
    const compressed = zstdCompressSync(state), id = randomUUID();
    db.exec("BEGIN");
    db.prepare("INSERT INTO versions VALUES (?, ?, 1, ?, ?, ?, ?, 'published')")
      .run(id, script, createdAt, compressed.length, createHash("sha256").update(state).digest(), JSON.stringify(names));
    const chunk = db.prepare("INSERT INTO version_chunks VALUES (?, ?, ?)");
    for (let offset = 0; offset < compressed.length; offset += VERSION_CHUNK_BYTES) {
      chunk.run(id, offset / VERSION_CHUNK_BYTES, compressed.subarray(offset, offset + VERSION_CHUNK_BYTES));
    }
    db.exec("COMMIT");
    return { id, createdAt, bytes: compressed.length, names };
  }

  return { directory, launch, copy, seed, seedFormat4, seedLegacyVersion, until, provision, invitation, redact };
}

export type RelayRun = ReturnType<ReturnType<typeof serverHarness>["launch"]>;

export async function status(run: RelayRun, secret?: string): Promise<RelayStatusSnapshot> {
  const response = await run.owner("status", {}, secret);
  assert.equal(response.status, 200);
  return await response.json() as RelayStatusSnapshot;
}

export function makePng(tag: string): { bytes: Buffer<ArrayBuffer>; sha: string } {
  const header = Buffer.from("89504e470d0a1a0a0000000d494844520000000100000001", "hex");
  const bytes = Buffer.concat([header, Buffer.from(tag, "utf8")]);
  return { bytes, sha: contentHash(bytes) };
}

export function storedState(directory: string, name = NAME) {
  using db = new DatabaseSync(join(directory, DB_NAME), { readOnly: true });
  const state = db.prepare("SELECT state FROM documents WHERE name = ?").get(name)?.state;
  assert.ok(state instanceof Uint8Array);
  return state;
}

export function storedText(directory: string, name = NAME) {
  const session = openNativeSession({ kind: "state", state: storedState(directory, name) }, OPTIONS);
  try {
    return session.document().rows[0]?.audioText;
  } finally {
    session.close();
  }
}

export function appendText(session: ReturnType<typeof openNativeSession>, text: string, at: number): void {
  const anchor = session.commands.anchorText({ beat: "R", cell: "narration" }, at);
  assert.equal(anchor.kind, "anchored");
  assert.equal(session.commands.typeText(anchor.range, text, {}).kind, "written");
}
