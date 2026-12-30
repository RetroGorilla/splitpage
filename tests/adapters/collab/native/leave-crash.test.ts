import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const CHILD = fileURLToPath(new URL("./leave-crash-process.mjs", import.meta.url));

interface Settings {
  readonly format?: 1 | 2 | 3 | 4;
  readonly killAt?: string;
  readonly typing?: true;
  readonly refuse?: string;
  readonly hang?: true;
  readonly draftDelay?: number;
  readonly eraseDelay?: number;
  readonly stateRefused?: true;
  readonly replace?: true;
  readonly waitMs?: number;
  readonly thenJoin?: true;
}
interface Left {
  readonly killed?: string;
  readonly outcome?: { readonly ok: boolean; readonly reason?: string };
  readonly joined?: { readonly ok: boolean };
  readonly ms?: number;
  readonly shared?: boolean;
  readonly notices?: readonly string[];
}
interface Found {
  readonly launch: string;
  readonly source: string;
  readonly listed: boolean;
  readonly copy: { readonly words: boolean; readonly role?: string } | null;
  readonly joinedCopy?: { readonly words: boolean; readonly role?: string };
  readonly onScreen: boolean;
  readonly shared: boolean;
}

function run(settings: Settings & { readonly phase: string; readonly directory: string }): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CHILD, JSON.stringify(settings)], { stdio: ["ignore", "pipe", "pipe"], timeout: 40_000 });
    let out = "", errors = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => { out += text; });
    child.stderr.setEncoding("utf8").on("data", (text: string) => { errors += text; });
    child.on("error", reject);
    child.on("close", () => {
      const line = out.split("\n").findLast(each => each.startsWith("REPORT "));
      if (line) resolve(JSON.parse(line.slice(7)));
      else reject(new Error("The app process reported nothing.\n" + errors.slice(-4000)));
    });
  });
}

async function leaveAndRestart(settings: Settings, phase = "leave"): Promise<{ left: Left; found: Found }> {
  const directory = await mkdtemp(join(tmpdir(), "splitpage-leave-crash-"));
  try {
    const left = await run({ ...settings, phase, directory }) as Left;
    const found = await run({ phase: "restart", directory }) as Found;
    return { left, found };
  } finally { await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}

const STAYED = "You left the shared script. Its shared copy could not be removed and is still in Recent.";
const COPY = { words: true, role: "owner" };
const STILL_SHARED = { launch: "open-shared", source: "shared", listed: true, copy: COPY };
const DRAFT_AND_COPY = { launch: "restore-draft", source: "blank", listed: true, copy: COPY, onScreen: true, shared: false };
const DRAFT_ONLY = { ...DRAFT_AND_COPY, listed: false, copy: null };
const NOTHING_KEPT = { source: "blank", listed: false, copy: null };
const COPY_IN_RECENT = { launch: "blank", source: "blank", listed: true, copy: COPY, onScreen: false, shared: false };

describe("leaving a shared script on the desktop", { concurrency: 3 }, () => {
  for (const [killAt, expected, what] of [
    ["before-leave", STILL_SHARED, "the shared copy"],
    ["draft-not-written", STILL_SHARED, "the shared copy"],
    ["draft-half-written", STILL_SHARED, "the shared copy"],
    ["draft-written", DRAFT_AND_COPY, "the ordinary script, with the shared copy only in Recent"],
    ["before-erase", DRAFT_AND_COPY, "the ordinary script, with the shared copy only in Recent"],
    ["copy-erased", { ...DRAFT_ONLY, listed: true }, "the ordinary script"]
  ] as const) {
    test(`a crash at "${killAt}" leaves the next start ${what}`, { timeout: 90_000 }, async () => {
      const { left, found } = await leaveAndRestart({ killAt });
      assert.equal(left.killed, killAt);
      assert.deepEqual({ ...found, ...expected }, found);
    });
  }

  for (const [name, settings] of [
    ["a crash right after Leave", {}],
    ["a crash right after leaving with typing going on", { typing: true }],
    ["a crash right after leaving an older read-only copy", { format: 3 }]
  ] as const) {
    test(`${name} restores the ordinary script`, { timeout: 90_000 }, async () => {
      const { left, found } = await leaveAndRestart(settings);
      assert.deepEqual(left.outcome, { ok: true });
      assert.deepEqual(found, DRAFT_ONLY);
    });
  }

  test("an older read-only copy survives a crash before its draft is written", { timeout: 90_000 }, async () => {
    const { left, found } = await leaveAndRestart({ format: 1, killAt: "draft-not-written" });
    assert.equal(left.killed, "draft-not-written");
    assert.deepEqual({ ...found, ...STILL_SHARED }, found);
  });

  for (const [refuse, reason] of [["ENOSPC", "this disk is full"], ["EPERM", "this computer would not let Splitpage write it"]] as const) {
    test(`a draft refused with ${refuse} keeps the shared copy and says so`, { timeout: 90_000 }, async () => {
      const { left, found } = await leaveAndRestart({ refuse });
      assert.deepEqual(left.outcome, { ok: false, reason: "shared-copy-erase-failed" });
      assert.equal(left.shared, false, "the script on screen is the ordinary one");
      assert.ok(left.notices?.some(notice => notice.includes("Crash recovery is paused") && notice.includes(reason)), JSON.stringify(left.notices));
      assert.ok(left.notices?.some(notice => notice.includes(STAYED)), JSON.stringify(left.notices));
      assert.deepEqual(found, COPY_IN_RECENT);
    });
  }

  for (const [name, settings] of [
    ["an erase that takes longer than the limit", { eraseDelay: 5500 }],
    ["an erase that starts just before the limit", { draftDelay: 4000, eraseDelay: 2000 }]
  ] as const) {
    test(`${name} is waited for and reported as done`, { timeout: 90_000 }, async () => {
      const { left, found } = await leaveAndRestart(settings);
      assert.deepEqual(left.outcome, { ok: true });
      assert.ok(Number(left.ms) >= 5400, `Leave took ${left.ms} ms`);
      assert.equal(left.notices?.some(notice => notice.includes(STAYED)), false, JSON.stringify(left.notices));
      assert.deepEqual(found, DRAFT_ONLY);
    });
  }

  test("a draft stored after the limit erases nothing", { timeout: 90_000 }, async () => {
    const { left, found } = await leaveAndRestart({ draftDelay: 7000, waitMs: 3500 });
    assert.deepEqual(left.outcome, { ok: false, reason: "shared-copy-erase-failed" });
    assert.deepEqual(found, DRAFT_AND_COPY);
  });

  test("the shared copy stays when the state file does not take the tab's departure", { timeout: 90_000 }, async () => {
    const { left, found } = await leaveAndRestart({ stateRefused: true });
    assert.deepEqual(left.outcome, { ok: false, reason: "shared-copy-erase-failed" });
    assert.ok(left.notices?.some(notice => notice.includes(STAYED)), JSON.stringify(left.notices));
    assert.deepEqual({ ...found, ...STILL_SHARED }, found);
  });

  test("a join that fails while the state file refuses writes leaves nothing on the device", { timeout: 90_000 }, async () => {
    const { left, found } = await leaveAndRestart({ stateRefused: true }, "join");
    assert.equal(left.joined?.ok, false);
    assert.deepEqual({ ...found, ...NOTHING_KEPT }, found);
    assert.equal(found.joinedCopy, undefined);
  });

  test("a failed join after a departure that was not stored removes only the script it tried to join", { timeout: 90_000 }, async () => {
    const { left, found } = await leaveAndRestart({ stateRefused: true, thenJoin: true });
    assert.deepEqual(left.outcome, { ok: false, reason: "shared-copy-erase-failed" });
    assert.equal(left.joined?.ok, false);
    assert.deepEqual({ ...found, ...STILL_SHARED }, found);
    assert.equal(found.joinedCopy, undefined);
  });

  test("the shared copy stays when another script replaced the one that was left during the write", { timeout: 90_000 }, async () => {
    const { left, found } = await leaveAndRestart({ replace: true });
    assert.deepEqual(left.outcome, { ok: false, reason: "shared-copy-erase-failed" });
    assert.deepEqual({ ...found, copy: COPY, listed: true }, found);
  });

  test("a drive that never answers does not hang Leave and keeps the shared copy", { timeout: 90_000 }, async () => {
    const { left, found } = await leaveAndRestart({ hang: true });
    assert.deepEqual(left.outcome, { ok: false, reason: "shared-copy-erase-failed" });
    assert.ok(Number(left.ms) >= 4500 && Number(left.ms) < 15_000, `Leave took ${left.ms} ms`);
    assert.deepEqual({ ...found, copy: COPY, listed: true }, found);
  });
});
