import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { formatNativeText, labelNativeVisual } from "../../../../src/adapters/collab/native/format-commands.ts";
import { moveNativeBlocks } from "../../../../src/adapters/collab/native/move-commands.ts";
import { readNativeOnce } from "../../../../src/adapters/collab/native/reader.ts";
import { changeNativeRegistry } from "../../../../src/adapters/collab/native/registry-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { joinNativeRow, removeNativeRows, splitNativeRow } from "../../../../src/adapters/collab/native/structure-commands.ts";
import { anchorNativeText, typeNativeText } from "../../../../src/adapters/collab/native/text-commands.ts";
import type { NativeTextTarget } from "../../../../src/adapters/collab/native/text-commands.ts";
import { openNativeUndo } from "../../../../src/adapters/collab/native/undo-commands.ts";
import { cellLength, namedTagId } from "../../../../src/core/text/runs.ts";
import { convertedScript, edit, joinedScript } from "./helpers.ts";
import { registryReload, registrySource } from "./registry-harness.ts";

function range(script: NativeScript, target: NativeTextTarget, from: number, to = from) {
  const result = anchorNativeText(script, target, from, to);
  assert.equal(result.kind, "anchored");
  return result.range;
}

type Command = () => { readonly kind: string };
type Action = readonly [NativeScript, Command];

function history(seed: number, copyCount: number, reverse: boolean): void {
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const firstName = ["Kettle", "Tripod", "Slate"][next() % 3] as string;
  const lastName = firstName.toUpperCase();
  const base = convertedScript(registrySource({ rows: [
    { id: "cue", audioText: '<span class="audio-cue">SFX: Wind</span>' },
    { id: "first", audioText: "First beat", visualText: "Rope" },
    { id: "last", audioText: "Last beat", visualText: "Lamp" },
  ] }));
  const left = joinedScript(base, 4), right = joinedScript(base, 9);
  const observer = copyCount === 3 ? joinedScript(base, 12) : left;
  const copies = copyCount === 3 ? [left, right, observer] : [left, right];
  const leftUndo = openNativeUndo(left);
  const rightUndo = openNativeUndo(right);
  const check = (step: string) => copies.map(copy => {
    const before = Y.encodeStateAsUpdate(copy.doc);
    const warm = copy.reader.document();
    const fresh = readNativeOnce(copy.roots, reader => reader.document().productionTags);
    const message = `${step} (copy ${copy.doc.clientID})`;
    assert.deepEqual(warm.productionTags, fresh, message);
    assert.deepEqual(warm.productionTags, registryReload(warm).productionTags, message);
    assert.deepEqual(Y.encodeStateAsUpdate(copy.doc), before, message);
    return warm.productionTags;
  });
  const run = (step: string, ...actions: Action[]) => {
    const updates = actions.map(([actor, command]) => {
      const vector = Y.encodeStateVector(actor.doc);
      leftUndo.stopCapturing();
      rightUndo.stopCapturing();
      assert.equal(command().kind, "written", step);
      check(`${step} after local edit`);
      return Y.encodeStateAsUpdate(actor.doc, vector);
    });
    for (const update of reverse ? updates.reverse() : updates) {
      for (const copy of copies) Y.applyUpdate(copy.doc, update, "peer");
      check(`${step} during delivery`);
    }
    const [first, ...others] = check(`${step} after delivery`);
    for (const other of others) assert.deepEqual(other, first, step);
  };
  const rename = (actor: NativeScript, id: string, name: string) =>
    changeNativeRegistry(actor, { kind: "set", collection: "tags", ids: [id], fields: { name } });
  const create = (actor: NativeScript, name: string) =>
    changeNativeRegistry(actor, { kind: "create", collection: "tags", fields: { cat: "prop", name } });
  const first = { beat: "first", cell: "visual" } as const;
  const last = { beat: "last", cell: "visual" } as const;
  const cue = { beat: "cue", cell: "narration" } as const;
  const spelling = () => left.reader.document().productionTags.find(tag => tag?.name.toLowerCase() === lastName.toLowerCase())?.name;

  try {
    check("initial");
    run("apply a label racing a rename",
      [left, () => rename(left, "t_rope", "Cord")],
      [right, () => labelNativeVisual(right, range(right, first, 0, 4), { cat: "prop", name: "Rope", words: "Rope" })]);
    run("rename race", [left, () => rename(left, "t_lamp", "Lantern")], [right, () => rename(right, "t_lamp", "Light")]);
    run("fold same-name records", [left, () => create(left, "Clamp")], [right, () => create(right, "CLAMP")]);
    const clamp = left.reader.document().productionTags.find(tag => tag?.name.toLowerCase() === "clamp");
    assert.ok(clamp?.id && clamp.sharedFold);
    const clampId = clamp.id;
    run("remove folded tag", [left, () => changeNativeRegistry(left, { kind: "remove", collection: "tags", ids: [clampId] })]);
    run("undo removal", [left, () => leftUndo.undo()]);
    run("redo removal", [left, () => leftUndo.redo()]);
    run("paste two spellings of a label",
      [left, () => edit(left, first, 0, 4, [{ text: "pasted", marks: { tag: namedTagId("prop", firstName) } }])],
      [right, () => edit(right, last, 0, 4, [{ text: "pasted", marks: { tag: namedTagId("prop", lastName) } }])]);
    assert.equal(spelling(), firstName);
    run("format the pasted label", [observer, () => formatNativeText(observer, range(observer, last, 0, 6), { kind: "plain", mark: "b", on: true })]);
    run("move the second spelling before the first",
      [right, () => moveNativeBlocks(right, [{ kind: "beat", id: "last" }], { kind: "beat", id: "first" })]);
    assert.equal(spelling(), lastName);
    run("remove the earliest label occurrence", [right, () => edit(right, last, 0, 6, [])]);
    assert.equal(spelling(), firstName);
    run("undo removal of the earliest occurrence", [right, () => rightUndo.undo()]);
    assert.equal(spelling(), lastName);
    let tail = "";
    run("split a beat", [left, () => {
      const result = splitNativeRow(left, range(left, { beat: "first", cell: "narration" }, 5));
      assert.equal(result.kind, "written");
      tail = result.created;
      return result;
    }]);
    run("join beats", [right, () => joinNativeRow(right, tail, "first", " ")]);
    run("remove a row", [left, () => removeNativeRows(left, ["last"])]);
    for (let index = 0; index < 5; index++) {
      const actor = copies[next() % copies.length] as NativeScript;
      const caret = cellLength(actor.reader.row("cue")?.narration ?? []);
      run("type in the cue", [actor, () => typeNativeText(actor, range(actor, cue, caret), String.fromCharCode(97 + next() % 26), { cue: true })]);
    }
  } finally {
    leftUndo.destroy();
    rightUndo.destroy();
    for (const copy of [...copies, base]) copy.doc.destroy();
  }
}

for (const copyCount of [2, 3]) for (const reverse of [false, true]) {
  test(`generated registry histories with ${copyCount} copies and ${reverse ? "reverse" : "forward"} delivery`, { timeout: 60_000 }, () => {
    for (const seed of [19, 51, 97, 185, 203]) history(seed, copyCount, reverse);
  });
}
