import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const desktop = path.join(import.meta.dirname, "..");

const CHILD = `
const Module = require("node:module"), path = require("node:path"), crypto = require("node:crypto");
const fs = require("node:fs"), fsp = require("node:fs/promises");
const [desktop, dir] = process.argv.slice(1);
const load = Module._load, STOP = new Error("main has loaded its file service");
Module._load = function (request, ...rest) {
  if (request === "electron") return {};
  if (request === "./doc-claims.ts") throw STOP;
  return load.call(this, request, ...rest);
};
try { require(path.join(desktop, "main.ts")); } catch (error) { if (error !== STOP) throw error; }
Module._load = load;
const { createDraftStore } = require(path.join(desktop, "drafts.ts"));
const stalled = [];
for (let i = 0; i < 4; i++) crypto.pbkdf2("a", "b", 15e5, 64, "sha512", () => { stalled.push(i); });
createDraftStore({ dir, fs, fsp, path, crypto }).write("1".repeat(32), { title: "Kept" }, "{}", "{}", 1).then((result) => {
  process.stdout.write(JSON.stringify({ ok: result.ok, ended: stalled.length }), () => process.exit(0));
});
`;

test("a crash draft is written while four saves to a stalled drive each hold a file thread", { timeout: 120000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "draft-stalled-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.UV_THREADPOOL_SIZE;
  const { stdout } = await promisify(execFile)(process.execPath, ["-e", CHILD, desktop, dir], { env });
  assert.deepEqual(JSON.parse(stdout), { ok: true, ended: 0 });
});
