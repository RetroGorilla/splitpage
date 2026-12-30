import assert from "node:assert/strict";
import * as Y from "yjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { tagStack } from "../../../../src/core/text/runs.ts";
import { readHistoryCut } from "../../../../src/adapters/collab/native/history-reader.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import type { NativeSessionOptions } from "../../../../src/adapters/collab/native/editing-session.ts";
import type { NativeTextTarget } from "../../../../src/adapters/collab/native/text-commands.ts";
import { sharedState } from "./helpers.ts";
import { need } from "./notice-histories.ts";
import type { NoticeFixtureStoredReading, NoticeHistoryCommand } from "./notice-histories.ts";

type NoticeTestSession = ReturnType<typeof openNativeSession>;

export function noticeSeed(stored: NoticeFixtureStoredReading): Uint8Array {
  const rows: { id: string; audioText: string; visualText: string; status?: string }[] = [];
  const sections: { id: string; name: string; firstSceneId: string }[] = [];
  const above: { id: string; name: string }[] = [];
  for (const key of stored.order) {
    const { head, units } = need(stored.segments[key], key);
    let words: string[] = [];
    for (const unit of [...head ? [head] : [], ...units]) {
      if (typeof unit === "string") { words.push(unit); continue; }
      words = [];
      const own = words;
      if (unit.kind === "h") {
        const section = { id: unit.id, get name() { return own.join(""); } };
        above.push(section);
        continue;
      }
      const status = stored.beats[unit.id]?.status;
      rows.push({ id: unit.id, get audioText() { return own.join(""); }, visualText: stored.visuals[unit.id] ?? "", ...status ? { status } : {} });
      for (const section of above.splice(0)) sections.push({ ...section, get name() { return section.name; }, firstSceneId: unit.id });
    }
  }
  return sharedState(migrateRows(JSON.parse(JSON.stringify({
    schema: 2, title: "", docId: "d" + "0".repeat(32), rev: 0, rows, sections, comments: [], people: [], productionTags: [], brollShots: []
  }))));
}

export function noticeCopy(state: Uint8Array, client: number, journal?: NativeSessionOptions["noticeJournal"]): NoticeTestSession {
  const copy = openNativeSession({ kind: "state", state }, { actor: "writer", sanitize: html => String(html),
    ...(journal === undefined ? {} : { noticeJournal: journal }) });
  copy.ydoc.clientID = client;
  return copy;
}

export function noticeDeliver(sender: NoticeTestSession, receiver: NoticeTestSession): void {
  const client = receiver.ydoc.clientID;
  Y.applyUpdate(receiver.ydoc, Y.encodeStateAsUpdate(sender.ydoc, Y.encodeStateVector(receiver.ydoc)), "peer");
  // why: Yjs draws a random id for a copy that writes while it receives, and ids decide which concurrent edit wins
  receiver.ydoc.clientID = client;
}

export function noticeRange(copy: NoticeTestSession, beat: string, cell: NativeTextTarget["cell"], from: number, to = from) {
  const anchored = copy.commands.anchorText({ beat, cell }, from, to);
  assert.equal(anchored.kind, "anchored", JSON.stringify({ beat, cell, from, to, anchored }));
  return anchored.range;
}

function readCopy<T>(copy: NoticeTestSession, fn: Parameters<typeof readHistoryCut<T>>[1]): T {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, copy.encodeState());
    return readHistoryCut(doc, fn);
  } finally { doc.destroy(); }
}

export function playNoticeCommand(copy: NoticeTestSession, command: NoticeHistoryCommand, ids: Map<string, string>) {
  const commands = copy.commands, key = (id: string) => ids.get(id) ?? id;
  const read = <T>(fn: Parameters<typeof readHistoryCut<T>>[1]) => readCopy(copy, fn);
  const range = (id: string, field: "audio" | "visual" | "name", from: number, to = from) =>
    noticeRange(copy, key(id), field === "audio" ? "narration" : field, from, to);
  const field = (name: string, id: string, value: unknown) =>
    commands.setField({ kind: "beat", id: key(id), field: name }, value);
  switch (command.op) {
    case "type": {
      if (command.field === "name") {
        const name = read(reader => reader.outline().find(entry => entry.kind === "heading" && entry.id === key(command.id)));
        assert.equal(name?.kind, "heading");
        return commands.renameHeading(range(command.id, "name", 0, name.name.length),
          name.name.slice(0, command.at) + command.value + name.name.slice(command.at));
      }
      return commands.replaceText(range(command.id, command.field, command.at), [{ text: command.value, marks: {} }]);
    }
    case "erase": {
      if (command.field === "name") {
        const name = read(reader => reader.outline().find(entry => entry.kind === "heading" && entry.id === key(command.id)));
        assert.equal(name?.kind, "heading");
        return commands.renameHeading(range(command.id, "name", 0, name.name.length), name.name.slice(0, command.from) + name.name.slice(command.to));
      }
      return commands.deleteText(range(command.id, command.field, command.from, command.to));
    }
    case "mark": return commands.formatText(range(command.id, command.field, command.from, command.to), command.key.startsWith("t:")
      ? { kind: "tag", id: "t:prop:" + command.key.slice(2).toLowerCase(), on: true } : { kind: "plain", mark: "b", on: true });
    case "field": return field("status", command.id, command.value === "filmed" ? "shot" : command.value);
    case "detail": return field(command.key, command.id, command.value);
    case "split": {
      const result = commands.splitRow(range(command.id, "audio", command.at));
      if (result.kind === "written") ids.set(command.created, result.created);
      return result;
    }
    case "insert": {
      const scene = read(reader => {
        const order = reader.rankedOrder(), at = order.findIndex(entry => entry.kind === "beat" && entry.id === key(command.before));
        return order.slice(0, at).findLast(entry => entry.kind === "heading")?.id ?? null;
      });
      const result = commands.putBack({
        id: command.created, narration: [{ text: command.value, marks: {} }], visual: [], fields: {},
        placement: { scene, left: null, right: key(command.before), sceneOrder: [command.created, key(command.before)] }
      });
      if (result.kind === "written") ids.set(command.created, result.created);
      return result;
    }
    case "rows": {
      const members = read(reader => command.ids.flatMap(id => reader.row(key(id))?.members ?? [key(id)]));
      return commands.removeRows(members);
    }
    case "scene": {
      const members = read(reader => {
        const outline = reader.outline(), at = outline.findIndex(entry => entry.kind === "heading" && entry.id === key(command.id));
        const end = outline.findIndex((entry, index) => index > at && entry.kind === "heading");
        return outline.slice(at + 1, end === -1 ? undefined : end).flatMap(entry => reader.row(entry.id)?.members ?? []);
      });
      assert.equal(commands.removeHeading(key(command.id)).kind, "written");
      return commands.removeRows(members);
    }
    case "heading": return commands.removeHeading(key(command.id));
    case "create": return commands.createHeading(range(command.above, "audio", 0), command.id, command.value);
    case "join": {
      const into = read(reader => {
        const order = reader.rankedOrder(), at = order.findIndex(entry => entry.kind === "beat" && entry.id === key(command.id));
        return order[at - 1]?.id;
      });
      return commands.joinRow(key(command.id), need(into, "join neighbour"), " ");
    }
    case "move": {
      const drop = read(reader => {
        const order = reader.rankedOrder(), at = order.findIndex(entry => entry.kind === "beat" && entry.id === key(command.after));
        return order[at + 1] ?? null;
      });
      return commands.moveBlocks([{ kind: "beat", id: key(command.id) }], drop);
    }
    case "undo": return commands.undo();
  }
}

function witness(copy: NoticeTestSession) {
  return readCopy(copy, reader => {
    const names = new Map(reader.outline().flatMap(entry => entry.kind === "heading" ? [[entry.id, entry.name] as const] : []));
    return reader.rankedOrder().map(block =>
      block.kind === "beat" ? { id: block.id, kind: block.kind, beat: reader.noticeBeat(block.id) } :
        { id: block.id, kind: block.kind, name: names.get(block.id) });
  });
}

type Reading = ReturnType<typeof witness>;

export function noticeCommandWitness() {
  const backwards: Reading[] = [];
  return (copy: NoticeTestSession, command: NoticeHistoryCommand, ids: Map<string, string>, play = playNoticeCommand) => {
    const before = witness(copy), outcome = play(copy, command, ids), after = witness(copy);
    const key = (id: string) => ids.get(id) ?? id;
    const at = (reading: Reading, id: string, kind: "beat" | "heading" = "beat") =>
      reading.findIndex(block => block.kind === kind && block.id === key(id));
    const beat = (reading: Reading, id: string) => reading[at(reading, id)]?.beat;
    const name = (reading: Reading, id: string) => reading[at(reading, id, "heading")]?.name;
    const cell = (reading: Reading, id: string, field: "audio" | "visual") =>
      beat(reading, id)?.[field === "audio" ? "narration" : field] ?? [];
    const text = (reading: Reading, id: string, field: "audio" | "visual" | "name") =>
      field === "name" ? name(reading, id) : cell(reading, id, field).map(run => run.text).join("");
    const message = "issued " + command.op + " " + JSON.stringify(command);
    switch (command.op) {
      case "type":
      case "erase": {
        const old = need(text(before, command.id, command.field), "old text");
        const from = command.op === "type" ? command.at : command.from;
        const to = command.op === "type" ? command.at : command.to;
        const insert = command.op === "type" ? command.value : "";
        if (command.field !== "name") assert.ok(beat(after, command.id), message);
        assert.equal(text(after, command.id, command.field), old.slice(0, from) + insert + old.slice(to), message);
        break;
      }
      case "mark": {
        assert.equal(text(after, command.id, command.field), text(before, command.id, command.field), message);
        const tag = "t:prop:" + command.key.slice(2).toLowerCase();
        const shown = cell(after, command.id, command.field).flatMap(run =>
          Array.from({ length: run.text.length }, () => command.key === "b" ? run.marks.b === true : tagStack(run.marks).includes(tag)));
        assert.deepEqual(shown.slice(command.from, command.to), Array.from({ length: command.to - command.from }, () => true), message);
        break;
      }
      case "field":
      case "detail": {
        const field = command.op === "field" ? "status" : command.key;
        const expected = command.op === "field" && command.value === "filmed" ? "shot" : command.value;
        assert.deepEqual(beat(after, command.id)?.fields[field], expected, message);
        break;
      }
      case "split": {
        const old = need(text(before, command.id, "audio"), "parent text");
        assert.equal(text(after, command.id, "audio"), old.slice(0, command.at), message);
        assert.equal(text(after, command.created, "audio"), old.slice(command.at), message);
        assert.equal(at(after, command.created), at(after, command.id) + 1, message);
        break;
      }
      case "insert":
        assert.equal(text(after, command.created, "audio"), command.value, message);
        assert.equal(at(after, command.created) + 1, at(after, command.before), message);
        break;
      case "rows": {
        const selected = new Set(command.ids.map(key));
        for (const block of before) if (block.beat && (selected.has(block.id) || selected.has(block.beat.row))) {
          assert.equal(at(after, block.id), -1, message);
        }
        break;
      }
      case "scene": {
        const start = at(before, command.id, "heading"), end = before.findIndex((block, index) => index > start && block.kind === "heading");
        assert.ok(start >= 0, message);
        assert.equal(at(after, command.id, "heading"), -1, message);
        for (const block of before.slice(start + 1, end === -1 ? undefined : end)) assert.equal(at(after, block.id), -1, message);
        break;
      }
      case "heading":
        assert.ok(at(before, command.id, "heading") >= 0, message);
        assert.equal(at(after, command.id, "heading"), -1, message);
        break;
      case "create":
        assert.equal(name(after, command.id), command.value, message);
        assert.equal(at(after, command.id, "heading") + 1, at(after, command.above), message);
        break;
      case "join": {
        const into = need(before[at(before, command.id) - 1]?.id, "join neighbour");
        assert.equal(at(after, command.id), -1, message);
        assert.equal(text(after, into, "audio"), text(before, into, "audio") + " " + text(before, command.id, "audio"), message);
        break;
      }
      case "move":
        assert.ok(at(after, command.after) >= 0, message);
        assert.equal(at(after, command.id), at(after, command.after) + 1, message);
        break;
      case "undo":
        assert.deepEqual(after, need(backwards.pop(), "preceding edit"), message);
        return outcome;
    }
    if (outcome.kind === "written") backwards.push(before);
    return outcome;
  };
}
