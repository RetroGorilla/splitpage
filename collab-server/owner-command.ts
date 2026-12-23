import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { accountUsageKey, scriptUsageKey } from "./diagnostics.ts";
import { isScriptToken } from "../shared/link-password.ts";

const usage = "Usage: node owner-command.ts <https-origin> status | inventory | scripts | issue <script-id> <owner|guest|viewer> <label> | list <script-id> | reset <script-id> | revoke <invitation-id> | delete <script-id> | purge (<script-id> | --older-than <days>) [--dry-run] | accounts | account-create <display-name> | account-enable <account-id> | account-disable <account-id> | account-host <account-id> <max-scripts> | account-unhost <account-id> | account-enrolment <account-id> | account-devices <account-id> | account-revoke-device <account-id> <device-id>";

export interface OwnerCommandDeps {
  readonly fetch?: typeof globalThis.fetch;
  readonly stdout?: (line: string) => void;
}

export async function runOwnerCommand(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  deps: OwnerCommandDeps = {}
): Promise<void> {
  const [host, command, ...rest] = argv;
  const secret = env.SPLITPAGE_MANAGEMENT_SECRET;
  if (!secret?.trim()) throw new Error("Set SPLITPAGE_MANAGEMENT_SECRET through the owner secret store.");
  const origin = URL.parse(host ?? "");
  if (!origin || origin.protocol !== "https:" || origin.username || origin.password ||
      origin.pathname !== "/" || origin.search || origin.hash) throw new Error(usage);
  const relay: URL = origin;

  const validId = (value: string | undefined): value is string => Boolean(value && /^[a-zA-Z0-9_-]{1,128}$/.test(value));
  let path: string;
  let method: string;
  let body: string | null = null;
  let scriptId = "";
  let issuedRole: "owner" | "guest" | "viewer" | undefined;
  const headers: Record<string, string> = { Authorization: `Bearer ${secret}` };

  if (command === "accounts" || command === "account-create") {
    if (command === "accounts" ? rest.length !== 0 : rest.length !== 1 || !rest[0]?.trim()) throw new Error(usage);
    path = "/api/accounts";
    method = command === "accounts" ? "GET" : "POST";
    if (command === "account-create") body = JSON.stringify({ displayName: rest[0] });
  } else if (command === "account-host" || command === "account-unhost") {
    const [id, cap] = rest;
    const canHost = command === "account-host";
    if (!validId(id) || rest.length !== (canHost ? 2 : 1) ||
        (canHost && (!cap || !/^\d+$/.test(cap) || !Number.isSafeInteger(Number(cap))))) throw new Error(usage);
    path = `/api/accounts/${id}/hosting`;
    method = "PATCH";
    body = JSON.stringify({ canHost, maxScripts: canHost ? Number(cap) : null });
  } else if (command === "account-enable" || command === "account-disable" || command === "account-enrolment" ||
      command === "account-devices" || command === "account-revoke-device") {
    const [id, device] = rest;
    const revokeDevice = command === "account-revoke-device";
    if (!validId(id) || rest.length !== (revokeDevice ? 2 : 1) || (revokeDevice && !validId(device))) throw new Error(usage);
    path = `/api/accounts/${id}`;
    if (command === "account-enrolment") {
      path += "/enrolments";
      method = "POST";
    } else if (command === "account-devices" || revokeDevice) {
      path += revokeDevice ? `/devices/${device}` : "/devices";
      method = revokeDevice ? "DELETE" : "GET";
    } else {
      method = "PATCH";
      body = JSON.stringify({ enabled: command === "account-enable" });
    }
  } else if (command === "scripts" || command === "status" || command === "inventory") {
    if (rest.length !== 0) throw new Error(usage);
    path = command === "scripts" ? "/api/scripts" : "/api/status";
    method = "GET";
  } else if (command === "purge") {
    const args = rest.filter(option => option !== "--dry-run");
    const dryRun = args.length !== rest.length;
    const [id, days] = args;
    if (rest.length - args.length > 1) throw new Error(usage);
    if (args.length === 1 && validId(id) && id !== "--older-than") {
      body = JSON.stringify({ script: id, dryRun });
    } else if (args.length === 2 && id === "--older-than" && days && /^\d+$/.test(days) &&
        Number.isSafeInteger(Number(days))) {
      body = JSON.stringify({ olderThanDays: Number(days), dryRun });
    } else {
      throw new Error(usage);
    }
    path = "/api/purge";
    method = "POST";
    headers["Content-Type"] = "application/json";
  } else if (command === "issue") {
    const [id, role, label, ...extra] = rest;
    if (!validId(id) || (role !== "owner" && role !== "guest" && role !== "viewer") || !label?.trim() || extra.length) throw new Error(usage);
    scriptId = id;
    issuedRole = role;
    path = `/api/scripts/${id}/invitations`;
    method = "POST";
    headers["Content-Type"] = "application/json";
    body = JSON.stringify({ role, label: label.trim() });
  } else if (command === "list" || command === "reset" || command === "revoke" || command === "delete") {
    const [id, ...extra] = rest;
    if (!validId(id) || extra.length) throw new Error(usage);
    scriptId = id;
    if (command === "list") {
      path = `/api/scripts/${id}/invitations`;
      method = "GET";
    } else if (command === "reset") {
      path = `/api/scripts/${id}/reset`;
      method = "POST";
    } else if (command === "revoke") {
      path = `/api/invitations/${id}`;
      method = "DELETE";
    } else {
      path = `/api/scripts/${id}`;
      method = "DELETE";
    }
  } else {
    throw new Error(usage);
  }

  const send = deps.fetch ?? globalThis.fetch;
  if (body !== null) headers["Content-Type"] = "application/json";
  const print = deps.stdout ?? (line => { console.log(line); });
  async function request(target: string, init: RequestInit) {
    const response = await send(new URL(target, relay), {
      ...init, headers,
      redirect: "error", signal: AbortSignal.timeout(30_000)
    }).catch(() => { throw new Error("Could not contact the relay."); });
    if (!response.ok) {
      if (command === "purge" && response.status === 409) {
        const result: unknown = await response.json().catch(() => null);
        if (result && typeof result === "object" && "error" in result && typeof result.error === "string") {
          throw new Error(result.error);
        }
      }
      throw new Error(`Relay refused the command (HTTP ${response.status}).`);
    }
    return response;
  }
  const reply = await request(path, { method, body });

  if (command === "account-enrolment") {
    const result: unknown = await reply.json().catch(() => null);
    if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string" ||
        !/^ae_[A-Za-z0-9_-]{43}$/.test(result.code) || !("expiresAt" in result) || typeof result.expiresAt !== "number") {
      throw new Error("Relay did not return an enrolment code.");
    }
    const link = new URL("/?enrol", relay);
    link.hash = result.code;
    print(JSON.stringify({ code: result.code, expiresAt: result.expiresAt, link: link.href }, null, 2));
    return;
  }

  if (command === "accounts") {
    const result: unknown = await reply.json().catch(() => null);
    if (!Array.isArray(result)) throw new Error("Relay did not return an account list.");
    print(JSON.stringify(result.map((entry: { accountId?: unknown } | null) =>
      typeof entry?.accountId === "string" ? { ...entry, key: accountUsageKey(entry.accountId) } : entry), null, 2));
    return;
  }
  if (command.startsWith("account-")) {
    if (reply.status !== 204) print(JSON.stringify(await reply.json(), null, 2));
    return;
  }

  if (command === "purge") {
    const result: unknown = await reply.json().catch(() => null);
    if (!result || typeof result !== "object" || !("scripts" in result) || !Array.isArray(result.scripts) ||
        !("reclaimableBytes" in result) || typeof result.reclaimableBytes !== "number") {
      throw new Error("Relay did not return a purge report.");
    }
    print(JSON.stringify(result, null, 2));
    return;
  }

  if (command === "status" || command === "inventory") {
    const result: unknown = await reply.json().catch(() => null);
    if (!result || typeof result !== "object" || !("capacity" in result)) throw new Error("Relay did not return a status report.");
    if (command === "inventory" && (!("inventory" in result) || !result.inventory || typeof result.inventory !== "object")) {
      throw new Error("Relay did not return a storage inventory.");
    }
    print(JSON.stringify(command === "inventory" && "inventory" in result ? result.inventory : result, null, 2));
    return;
  }
  if (command === "scripts") {
    const result: unknown = await reply.json().catch(() => null);
    if (!Array.isArray(result)) throw new Error("Relay did not return a script list.");
    const status: unknown = await (await request("/api/status", { method: "GET" })).json().catch(() => null);
    const capacity = status && typeof status === "object" && "capacity" in status ? status.capacity : null;
    const listed = capacity && typeof capacity === "object" && "scripts" in capacity ? capacity.scripts : null;
    const usage = new Map<unknown, unknown>(Array.isArray(listed)
      ? listed.map((entry: { key?: unknown } | null) => [entry?.key, entry]) : []);
    print(JSON.stringify(result.map((entry: { id?: unknown }) => {
      if (typeof entry?.id !== "string") return entry;
      const key = scriptUsageKey(entry.id);
      const found = usage.get(key);
      if (!found || typeof found !== "object") return { ...entry, key };
      const bytes: Record<string, unknown> = { ...found };
      delete bytes.key;
      return { ...entry, key, usage: bytes };
    }), null, 2));
    return;
  }

  if (command === "issue" || command === "reset") {
    const result: unknown = await reply.json().catch(() => null);
    if (!result || typeof result !== "object" ||
        !("id" in result) || typeof result.id !== "string" || !result.id ||
        !("token" in result) || !isScriptToken(result.token) ||
        !("role" in result) || (result.role !== "owner" && result.role !== "guest" && result.role !== "viewer")) {
      throw new Error("Relay did not return an invitation token.");
    }
    const expectedRole = command === "reset" ? "guest" : issuedRole;
    if (result.role !== expectedRole) throw new Error("Relay returned an unexpected invitation role.");
    if (result.role === "owner") {
      print(JSON.stringify({ id: result.id, role: result.role, token: result.token }, null, 2));
    } else {
      const link = new URL("/", origin);
      link.searchParams.set("join", scriptId);
      link.hash = result.token;
      print(link.href);
    }
  } else if (command === "list") {
    const result: unknown = await reply.json().catch(() => null);
    if (!Array.isArray(result)) throw new Error("Relay did not return an invitation list.");
    print(JSON.stringify(result, null, 2));
  }
}

function isEntrypoint(entry: string | undefined): boolean {
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntrypoint(process.argv[1])) {
  await runOwnerCommand(process.argv.slice(2), process.env).catch(error => {
    console.error(error instanceof Error ? error.message : "Owner command failed.");
    process.exitCode = 1;
  });
}
