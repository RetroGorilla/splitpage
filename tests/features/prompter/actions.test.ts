import assert from "node:assert/strict";
import { test } from "node:test";
import type { ScreenState } from "../../../src/application/screen.ts";
import { prompterActions } from "../../../src/features/prompter/actions.ts";

function screenWith(writer: boolean): ScreenState {
  return { loading: false, dialog: false, launcher: false, tour: false, newtab: false, prompter: false, writer, shotlist: false };
}

function present(writer: boolean, writerCloses: boolean) {
  const calls: string[] = [];
  let open = writer;
  const [action] = prompterActions(() => ({ openPrompter: () => { calls.push("present"); } }), {
    screen: () => screenWith(open),
    closeWriter: () => { calls.push("close writer"); if (writerCloses) open = false; }
  });
  assert.ok(action);
  return { action, calls };
}

test("Present is offered in the Writer, which it closes first", () => {
  const { action, calls } = present(true, true);
  assert.equal(action.availability?.("button").enabled, true);
  void action.run("button");
  assert.deepEqual(calls, ["close writer", "present"]);
});

test("Present waits when the Writer cannot close yet", () => {
  const { action, calls } = present(true, false);
  void action.run("button");
  assert.deepEqual(calls, ["close writer"]);
});

test("Present outside the Writer leaves it alone", () => {
  const { action, calls } = present(false, true);
  void action.run("button");
  assert.deepEqual(calls, ["present"]);
});
