import { test } from "node:test";
import assert from "node:assert/strict";
import { toHtml } from "../../../src/core/text/html.ts";
import { T } from "../text/cells.ts";
import { CONTRACT_HTML } from "./decoder-contract.ts";

const TAGGED = [T("mug", { tag: "t:prop:Mug" }), T(" out")];

test("the contract's tagged cell is the one toHtml writes", () => {
  assert.equal(toHtml(TAGGED), CONTRACT_HTML.tag);
});
