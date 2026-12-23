import test from "node:test";
import assert from "node:assert/strict";
import { saveFailureReason } from "../../../src/application/save/save-failure.ts";

const remote = (cause: string) => "Error invoking remote method 'splitpage:write-file': " + cause;

test("a desktop write failure is put in plain words for its common causes", () => {
  const cases: [string, string][] = [
    ["Error: EPERM: operation not permitted, rename 'C:\\a.tmp' -> 'C:\\a.md'", "a.md is read-only or in use by another program"],
    ["Error: EBUSY: resource busy or locked, rename 'a' -> 'b'", "a.md is read-only or in use by another program"],
    ["Error: EACCES: permission denied, open 'a'", "Splitpage does not have permission to write a.md"],
    ["Error: ENOENT: no such file or directory, open 'a'", "the folder or drive a.md was in is gone"],
    ["Error: ENOSPC: no space left on device, write", "the disk is full"],
    ["Error: This file is kept by a shared script.", "a shared script keeps this file"],
    ["TypeError: writeFile: unsupported data type", "a.md could not be written"]
  ];
  for (const [cause, plain] of cases) assert.equal(saveFailureReason(remote(cause), "a.md"), plain, cause);
});

test("a failure that did not come from the desktop keeps its own words", () => {
  assert.equal(saveFailureReason("The request is not allowed.", "a.md"), "The request is not allowed.");
});
