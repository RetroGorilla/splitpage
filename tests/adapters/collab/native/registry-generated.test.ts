import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { cellLength, namedTagId } from "../../../../src/core/text/runs.ts";
import { openLive } from "../format4/fixtures.ts";
import { sharedState } from "./helpers.ts";
import { registryReload, registrySource } from "./registry-harness.ts";
import { anchor } from "./restore-harness.ts";

type Copy = ReturnType<typeof openLive>;
type Command = () => { readonly kind: string };
type Action = readonly [Copy, Command];

function history(seed: number, copyCount: number, reverse: boolean): void {
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const firstName = ["Kettle", "Tripod", "Slate"][next() % 3] as string;
  const lastName = firstName.toUpperCase();
  const base = sharedState(registrySource({ rows: [
    { id: "cue", audioText: '<span class="audio-cue">SFX: Wind</span>' },
    { id: "first", audioText: "First beat", visualText: "Rope" },
    { id: "last", audioText: "Last beat", visualText: "Lamp" },
  ] }));
  const left = openLive(base, 4), right = openLive(base, 9);
  const observer = copyCount === 3 ? openLive(base, 12) : left;
  const copies = copyCount === 3 ? [left, right, observer] : [left, right];
  const check = (step: string) => copies.map(copy => {
    const before = copy.encodeState();
    const warm = copy.document(), reopened = openLive(before, 99), fresh = reopened.document().productionTags;
    reopened.close();
    const message = `${step} (copy ${copy.ydoc.clientID})`;
    assert.deepEqual(warm.productionTags, fresh, message);
    assert.deepEqual(warm.productionTags, registryReload(warm).productionTags, message);
    assert.deepEqual(copy.encodeState(), before, message);
    return warm.productionTags;
  });
  const run = (step: string, ...actions: Action[]) => {
    const updates = actions.map(([actor, command]) => {
      const vector = Y.encodeStateVector(actor.ydoc);
      left.stopCapturing();
      right.stopCapturing();
      assert.equal(command().kind, "written", step);
      check(`${step} after local edit`);
      return Y.encodeStateAsUpdate(actor.ydoc, vector);
    });
    for (const update of reverse ? updates.reverse() : updates) {
      for (const copy of copies) Y.applyUpdate(copy.ydoc, update, "peer");
      check(`${step} during delivery`);
    }
    const [first, ...others] = check(`${step} after delivery`);
    for (const other of others) assert.deepEqual(other, first, step);
  };
  const rename = (actor: Copy, id: string, name: string) =>
    actor.commands.changeRegistry({ kind: "set", collection: "tags", ids: [id], fields: { name } });
  const create = (actor: Copy, name: string) =>
    actor.commands.changeRegistry({ kind: "create", collection: "tags", fields: { cat: "prop", name } });
  const spelling = () => left.document().productionTags.find(tag => tag?.name.toLowerCase() === lastName.toLowerCase())?.name;

  try {
    check("initial");
    run("apply a label racing a rename",
      [left, () => rename(left, "t_rope", "Cord")],
      [right, () => right.commands.labelVisual(anchor(right, 0, 4, "first", "visual"), { cat: "prop", name: "Rope", words: "Rope" })]);
    run("rename race", [left, () => rename(left, "t_lamp", "Lantern")], [right, () => rename(right, "t_lamp", "Light")]);
    run("fold same-name records", [left, () => create(left, "Clamp")], [right, () => create(right, "CLAMP")]);
    const clamp = left.document().productionTags.find(tag => tag?.name.toLowerCase() === "clamp");
    assert.ok(clamp?.id && clamp.sharedFold);
    const clampId = clamp.id;
    run("remove folded tag", [left, () => left.commands.changeRegistry({ kind: "remove", collection: "tags", ids: [clampId] })]);
    run("undo removal", [left, () => left.commands.undo()]);
    run("redo removal", [left, () => left.commands.redo()]);
    run("paste two spellings of a label",
      [left, () => left.commands.replaceText(anchor(left, 0, 4, "first", "visual"), [{ text: "pasted", marks: { tag: namedTagId("prop", firstName) } }])],
      [right, () => right.commands.replaceText(anchor(right, 0, 4, "last", "visual"), [{ text: "pasted", marks: { tag: namedTagId("prop", lastName) } }])]);
    assert.equal(spelling(), firstName);
    run("format the pasted label", [observer, () => observer.commands.formatText(anchor(observer, 0, 6, "last", "visual"), { kind: "plain", mark: "b", on: true })]);
    run("move the second spelling before the first",
      [right, () => right.commands.moveBlocks([{ kind: "beat", id: "last" }], { kind: "beat", id: "first" })]);
    assert.equal(spelling(), lastName);
    run("remove the earliest label occurrence", [right, () => right.commands.deleteText(anchor(right, 0, 6, "last", "visual"))]);
    assert.equal(spelling(), firstName);
    run("undo removal of the earliest occurrence", [right, () => right.commands.undo()]);
    assert.equal(spelling(), lastName);
    let tail = "";
    run("split a beat", [left, () => {
      const result = left.commands.splitRow(anchor(left, 5, 5, "first"));
      assert.equal(result.kind, "written");
      tail = result.created;
      return result;
    }]);
    run("join beats", [right, () => right.commands.joinRow(tail, "first", " ")]);
    run("remove a row", [left, () => left.commands.removeRows(["last"])]);
    for (let index = 0; index < 5; index++) {
      const actor = copies[next() % copies.length] as Copy;
      const caret = cellLength(actor.readRow("cue")?.narration ?? []);
      run("type in the cue", [actor, () => actor.commands.typeText(anchor(actor, caret, caret, "cue"), String.fromCharCode(97 + next() % 26), { cue: true })]);
    }
  } finally {
    for (const copy of copies) copy.close();
  }
}

for (const copyCount of [2, 3]) for (const reverse of [false, true]) {
  test(`generated registry histories with ${copyCount} copies and ${reverse ? "reverse" : "forward"} delivery`, { timeout: 60_000 }, () => {
    for (const seed of [19, 51, 97, 185, 203]) history(seed, copyCount, reverse);
  });
}
