import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  declaredCases,
  firstWriteBeforeAdoption,
  judge,
  rightToday,
  traceFields
} from "./_m4-matrix.mjs";

const HARNESS = new URL("./_m4-matrix.mjs", import.meta.url).href;

const nothing = async () => {};
const failing = async () => { assert.equal(1, 2); };
const throwing = async () => { throw new TypeError("boom"); };

test("judge: a rightToday case that passes passes, and one that fails fails with its own error", async () => {
  assert.equal(await judge("X", "right", nothing), "right");
  await assert.rejects(judge("X", "right", failing), assert.AssertionError);
  await assert.rejects(judge("X", "right", throwing), TypeError);
});

test("judge: a wrongToday case passes only by failing the assertion it names", async () => {
  const named = async () => { assert.equal(1, 2, "the defect shows"); };
  assert.equal(await judge("X9", "wrong", named, /the defect shows/), "wrong");
});

test("judge: an expectation that node's default assertion messages also match is refused before the case runs", async () => {
  for (const expects of [/Expected values to be strictly equal/, /strictly deep-equal/, /falsy value/, /did not match/, /unequal to/, /^Failed$/]) {
    let ran = false;
    await assert.rejects(judge("X9", "wrong", async () => { ran = true; }, expects), /X9 names an expected message that node's default assertion messages also match; use an assert with a label/, String(expects));
    assert.equal(ran, false);
  }
});

test("judge: an expectation with the g or y flag is refused before the case runs", async () => {
  for (const expects of [/the defect shows/g, /the defect shows/y]) {
    let ran = false;
    await assert.rejects(judge("X9", "wrong", async () => { ran = true; }, expects), /X9 names an expected message with the g or y flag/, String(expects));
    assert.equal(ran, false);
  }
});

test("judge: a wrongToday case that fails a different assertion fails, with the assertion it failed on", async () => {
  const setup = async () => { assert.ok(false, "the setup did not happen"); };
  await assert.rejects(judge("X9", "wrong", setup, /the defect shows/), (error) => {
    assert.match(error.message, /X9 is declared wrongToday to fail on \/the defect shows\/ but failed a different assertion: the setup did not happen/);
    assert.ok(error.cause instanceof assert.AssertionError);
    return true;
  });
});

test("judge: a wrongToday case with no named assertion is refused before it runs", async () => {
  let ran = false;
  await assert.rejects(judge("X9", "wrong", async () => { ran = true; }), /X9 is declared wrongToday without the assertion message it expects to fail on/);
  assert.equal(ran, false);
});

test("judge: a wrongToday case that starts passing fails with now right and the id", async () => {
  await assert.rejects(judge("X9", "wrong", nothing, /anything/), /X9 is declared wrongToday and now passes: it is now right/);
});

test("judge: a wrongToday case that dies of anything but an assertion fails", async () => {
  await assert.rejects(judge("X9", "wrong", throwing, /anything/), (error) => {
    assert.match(error.message, /X9 is declared wrongToday but failed with TypeError: boom, not with an assertion/);
    assert.ok(error.cause instanceof TypeError);
    return true;
  });
});

test("judge: a declaration that is neither right nor wrong is refused", async () => {
  await assert.rejects(judge("X9", "maybe", nothing), /neither|not right or wrong/);
});

const fixtureDir = mkdtempSync(join(tmpdir(), "m4-matrix-self-"));
test.after(() => rmSync(fixtureDir, { recursive: true, force: true }));

function runFixture(name, body, env) {
  const file = join(fixtureDir, name + ".test.mjs");
  writeFileSync(file, 'import assert from "node:assert/strict";\nimport { rightToday, wrongToday } from ' + JSON.stringify(HARNESS) + ";\n" + body + "\n");
  const childEnv = Object.assign({}, process.env, env || {});
  delete childEnv.NODE_TEST_CONTEXT;
  if (!env || env.SPLITPAGE_M4_GATE === undefined) delete childEnv.SPLITPAGE_M4_GATE;
  const run = spawnSync(process.execPath, ["--test", file], { encoding: "utf8", env: childEnv });
  return { status: run.status, output: String(run.stdout) + String(run.stderr) };
}

test("the run: a wrongToday case that fails its named assertion and a rightToday case that passes make a green run", () => {
  const r = runFixture("green", 'wrongToday("W1", "broken", async () => { assert.equal(1, 2, "it is broken"); }, /it is broken/);\nrightToday("R1", "fine", async () => { assert.equal(1, 1); });');
  assert.equal(r.status, 0, r.output);
});

test("the run: a wrongToday case that starts passing fails the run", () => {
  const r = runFixture("wrong-passes", 'wrongToday("W2", "fixed by accident", async () => { assert.equal(1, 1); }, /anything/);');
  assert.notEqual(r.status, 0);
  assert.match(r.output, /W2 is declared wrongToday and now passes/);
});

test("the run: a wrongToday case that fails a different assertion fails the run", () => {
  const r = runFixture("wrong-other", 'wrongToday("W5", "setup broke", async () => { assert.ok(false, "the setup did not happen"); }, /it is broken/);');
  assert.notEqual(r.status, 0);
  assert.match(r.output, /W5 is declared wrongToday to fail on .* but failed a different assertion: the setup did not happen/);
});

test("the run: a rightToday case that fails fails the run", () => {
  const r = runFixture("right-fails", 'rightToday("R2", "broke", async () => { assert.equal(1, 2); });');
  assert.notEqual(r.status, 0);
});

test("the run: a wrongToday case that throws a plain error fails the run", () => {
  const r = runFixture("wrong-throws", 'wrongToday("W3", "crashes", async () => { throw new Error("crash"); }, /crash/);');
  assert.notEqual(r.status, 0);
  assert.match(r.output, /not with an assertion/);
});

test("the run: a case that waits on a call nobody releases fails by timeout and names the case", () => {
  const r = runFixture("hangs", 'rightToday("H1", "never released", async () => { await new Promise((resolve) => setTimeout(resolve, 1500)); });', { SPLITPAGE_M4_CASE_TIMEOUT_MS: "300" });
  assert.notEqual(r.status, 0);
  assert.match(r.output, /H1 never released/);
  assert.match(r.output, /timed out after 300ms/);
});

test("the run: at the gate, any wrongToday case fails the run even while it still fails", () => {
  const body = 'wrongToday("W4", "still broken", async () => { assert.equal(1, 2, "it is broken"); }, /it is broken/);';
  assert.equal(runFixture("gate-off", body).status, 0);
  const gated = runFixture("gate-on", body, { SPLITPAGE_M4_GATE: "1" });
  assert.notEqual(gated.status, 0);
  assert.match(gated.output, /W4 is still wrongToday at the gate/);
});

rightToday("SELF1", "declared in the self-test", async () => {});

test("declaredCases lists what this process declared", () => {
  assert.deepEqual(declaredCases().filter((c) => c.id === "SELF1"), [{ id: "SELF1", today: "right", title: "declared in the self-test" }]);
});

test("traceFields records each write with the probe's answer, keeps the field's own accessor, and stops cleanly", () => {
  let held = null;
  let backing = null;
  const owner = {
    dirty: false,
    get state() { return backing; },
    set state(v) { backing = v; }
  };
  const trace = traceFields(owner, ["state", "dirty"], { epoch: () => 3, held: () => held });
  const doc = { title: "A" };
  owner.state = doc;
  owner.dirty = true;
  held = doc;
  owner.dirty = false;
  assert.deepEqual(trace.events, [
    { field: "state", value: "object", epoch: 3, sessionHolds: false },
    { field: "dirty", value: true, epoch: 3, sessionHolds: false },
    { field: "dirty", value: false, epoch: 3, sessionHolds: true }
  ]);
  assert.equal(owner.state, doc);
  assert.equal(owner.dirty, false);
  trace.stop();
  owner.state = null;
  owner.dirty = true;
  assert.equal(backing, null);
  assert.equal(owner.dirty, true);
  assert.equal(trace.events.length, 3);
  assert.equal(Object.getOwnPropertyDescriptor(owner, "state").set !== undefined, true);
});

test("firstWriteBeforeAdoption names the first write made after a document was assigned and before the session held it", () => {
  const ev = (field, value, sessionHolds) => ({ field, value, epoch: 1, sessionHolds });
  assert.equal(firstWriteBeforeAdoption([ev("dirty", true, false), ev("state", "object", false), ev("dirty", false, true)], "state"), null);
  const lagging = ev("baseState", "object", false);
  assert.equal(firstWriteBeforeAdoption([ev("state", "object", false), lagging, ev("dirty", false, true)], "state"), lagging);
  assert.equal(firstWriteBeforeAdoption([ev("state", "object", false), ev("state", null, false), ev("dirty", true, false)], "state"), null);
  assert.equal(firstWriteBeforeAdoption([ev("state", "object", true), ev("baseState", "object", true)], "state"), null);
});
