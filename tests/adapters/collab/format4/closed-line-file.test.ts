import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import "../../../../src/test/_preferences-started.mjs";
import "../../../../src/test/_export-services-started.mjs";
import "../../../../src/test/_project-file-services-started.mjs";
import { documentToFormat4, upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { applyMarkdownProject, buildMarkdownProject, buildSplitpageFile, parseMarkdownProject } from "../../../../src/adapters/formats/project-file.ts";
import { parseSplitpageFile } from "../../../../src/adapters/formats/splitpage-file.ts";
import { exportDocumentOf } from "../../../../src/bootstrap/wiring/export-capture.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { archivedBeats } from "../../../../src/core/document/archive.ts";
import { brollMarkerLines } from "../../../../src/core/production/broll.ts";
import { cells } from "../native/helpers.ts";
import { anchor, open as openNative, seed, written } from "../native/restore-harness.ts";
import { openLive } from "./fixtures.ts";

after(() => { dom.window.close(); });

type Session = ReturnType<typeof openLive> | ReturnType<typeof openNative>;
type Document = ReturnType<Session["document"]>;

const LISTED = { id: "list1", name: "Gulls", origin: "list", status: "shot", notes: "From the list" };
const native = seed({
  rows: [{ id: "A", audioText: "one two", visualText: "" }, { id: "B", audioText: "three", visualText: "" }],
  people: [{ id: "p1", name: "Kim" }, { id: "p2", name: "Sam" }], brollShots: [LISTED]
});
const FORMATS = [
  { name: "Format 4", open: openLive, state: upgradeNativeToFormat4(native) }, { name: "native", open: openNative, state: native }
] as const;
type Format = typeof FORMATS[number];
const CLIENTS = [[2000, 3000], [3000, 2000]] as const;

const visual = (s: Session, beat = "A") => s.readRow(beat)?.visual ?? [];
const words = (s: Session, beat = "A") => visual(s, beat).map(run => run.atom ? "\ufffc" : run.text).join("");
const lineName = (s: Session) => /\ufffc([^\n]*)/.exec(words(s))?.[1]?.trim() ?? "";
const label = (s: Session) => visual(s).flatMap(run => run.atom === "broll" ? [run.id] : [])[0];
const type = (s: Session, text: string, at = 0) => s.commands.typeText(anchor(s, at, at, "A", "visual"), text, {});
const cut = (s: Session, from: number, to: number) => s.commands.deleteText(anchor(s, from, to, "A", "visual"));
// why: deleting the label and the words in one go takes the whole line, the other person's label with it
function leaveOtherLabel(s: Session): void {
  written(cut(s, 0, 1));
  const from = words(s).lastIndexOf("\ufffc") + 1;
  written(cut(s, from, words(s).length));
}
const unlinked = (s: Session) => brollMarkerLines(visual(s)).filter(({ marker }) => !marker.key).length;
const setShot = (s: Session, id: string, fields: Record<string, unknown>) =>
  s.commands.changeRegistry({ kind: "set", collection: "shots", ids: [id], fields });
const listed = (document: Document) => document.brollShots.find(shot => shot.id === LISTED.id);
const labelled = (document: Document) => [...document.rows, ...archivedBeats(document)].flatMap(({ visualText }) =>
  Array.from((visualText ?? "").matchAll(/data-broll-id="([^"]*)"/g), ([, id = ""]) => id));

function details(document: Document, id: string) {
  const shot = document.brollShots.find(entry => entry.id === id);
  return shot && {
    notes: shot.notes,status: shot.status, location: shot.location, reshoot: !!shot.reshoot,
    owner: document.people.find(({ id: person }) => person === shot.owner)?.name, props: (shot.props ?? []).map(prop => prop?.name)
  };
}

const OPENED: Record<string, (document: Document) => Document | Promise<Document>> = {
  ".splitpage": document => migrateRows(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(document)))) as Document,
  Markdown: async document => {
    const project = parseMarkdownProject(buildMarkdownProject(exportDocumentOf(document)));
    assert(project);
    return await applyMarkdownProject(project, { noAsk: true }) as Document;
  },
  "shared again": document => {
    const session = openLive(documentToFormat4(document, cells), 9);
    try { return session.document(); } finally { session.close(); }
  }
};

async function keepsShots(document: Document, unlinkedLines = 0): Promise<void> {
  const known = new Set(document.brollShots.map(shot => shot.id));
  for (const [way, open] of Object.entries(OPENED)) {
    const opened = await open(document), added = opened.brollShots.filter(shot => !known.has(shot.id));
    assert.deepEqual(opened.brollShots.filter(shot => known.has(shot.id)).map(shot => shot.id).sort(), [...known].sort(), way + ": the same shots");
    // why: opening a file gives each line nobody linked a shot of its own, and a new share copies only the listed ones
    assert.equal(added.length, way === "shared again" ? 0 : unlinkedLines, way + ": one more shot for each unlinked line");
    for (const { id, name, notes, origin } of added) {
      assert(!labelled(document).includes(id), way + ": an added shot takes no label the script had");
      assert.deepEqual([!!name, notes, origin], [true, "", "script"], way + ": an added shot comes from its line's words");
    }
    for (const { id } of document.brollShots) assert.deepEqual(details(opened, id), details(document, id), way + ": " + id);
  }
}

function deliver(from: Session, to: Session): void {
  Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc)), "peer");
}

function settle(format: Format, [left, right]: readonly [Session, Session], rightFirst: boolean): Document {
  if (rightFirst) { deliver(right, left); deliver(left, right); } else { deliver(left, right); deliver(right, left); }
  const before = Y.encodeStateVector(left.ydoc), document = left.document();
  assert.deepEqual(right.document(), document, "copies agree");
  const late = format.open(left.encodeState(), 77);
  try {
    assert.deepEqual(late.document(), document, "a later join agrees");
    assert.deepEqual(late.shotAlternatives(), left.shotAlternatives());
  } finally { late.close(); }
  assert.deepEqual(Y.encodeStateVector(left.ydoc), before, "reading writes nothing");
  return document;
}

async function closedByBoth(t: TestContext, run: (pair: readonly [Session, Session], settled: () => Document) => Promise<void>,
  apart?: (pair: readonly [Session, Session]) => void): Promise<void> {
  for (const format of FORMATS) for (const [one, two] of CLIENTS) for (const rightFirst of [false, true]) {
    await t.test(`${format.name}, client ${one} first, ${rightFirst ? "second" : "first"} person's changes first`, async () => {
      const pair = [format.open(format.state, one), format.open(format.state, two)] as const;
      const settled = () => settle(format, pair, rightFirst);
      try {
        written(type(pair[0], "B-roll: pier"));
        settled();
        for (const session of pair) written(session.commands.closeBroll("A"));
        apart?.(pair);
        settled();
        await run(pair, settled);
      } finally { for (const session of pair) session.close(); }
    });
  }
}

test("a line that two people closed keeps its shot in a file after one writes it again", async t => {
  await closedByBoth(t, async (pair, settled) => {
    for (const [index, session] of pair.entries()) {
      const first = label(session);
      leaveOtherLabel(session);
      const id = label(session);
      if (!index) assert(id && id !== first, "the other person's label shows");
      if (!id) return;
      written(setShot(session, id, { notes: "Keep it low", status: "shot", owner: "p1", location: "Dock", reshoot: true }));
      written(session.commands.changeRegistry({ kind: "addProp", id, prop: "Rope" }));
      written(type(session, "harbour", words(session).length));
      const document = settled();
      assert.deepEqual(labelled(document), [id]);
      assert.deepEqual(details(document, id), {
        notes: "Keep it low", status: "shot", location: "Dock", reshoot: true, owner: "Kim", props: ["Rope"]
      });
      assert.deepEqual(document.brollShots.map(shot => shot.id).sort(), [id, LISTED.id].sort());
      assert.deepEqual(listed(document), listed(pair[1].document()));
      await keepsShots(document);
    }
  });
});

test("a line that two people closed keeps its shot in a file after its label is deleted and the beat is archived", async t => {
  await closedByBoth(t, async ([left, right], settled) => {
    const first = label(left);
    assert(first);
    written(setShot(right, first, { notes: "Keep it low" }));
    settled();
    written(cut(left, 0, 1));
    written(type(left, " at dawn", words(left).length));
    settled();
    const id = label(left);
    assert(id && id !== first);
    await keepsShots(settled());
    const beat = { kind: "editor-beat", id: "A", field: "beatArchived" } as const;
    written(right.commands.setField(beat, true));
    const archived = settled();
    assert.deepEqual(labelled(archived), [id]);
    assert.equal(details(archived, id)?.notes, "Keep it low");
    await keepsShots(archived);
    written(left.commands.clearField(beat));
    await keepsShots(settled());
    written(right.commands.undo());
    settled();
  });
});

test("different notes on the two records stay listed as an unmerged edit under the label's id", async t => {
  await closedByBoth(t, async ([left], settled) => {
    const id = label(left);
    assert(id);
    const edits = left.shotAlternatives()?.get(id);
    assert.equal(edits?.length, 1);
    written(cut(left, 0, 1));
    const document = settled(), shown = label(left);
    assert(shown && shown !== id);
    assert.deepEqual([...left.shotAlternatives() ?? []], [[shown, edits]]);
    await keepsShots(document);
  }, ([left, right]) => {
    for (const [session, notes] of [[left, "Low"], [right, "High"]] as const) {
      const id = label(session);
      assert(id);
      written(setShot(session, id, { notes }));
    }
  });
});

test("a label whose own shot was removed does not take the other person's shot", async t => {
  await closedByBoth(t, async ([left, right], settled) => {
    const id = label(right);
    assert(id);
    leaveOtherLabel(right);
    const hidden = label(right);
    assert(hidden && hidden !== id);
    assert.equal(right.brollClaimState(hidden), "removed");
    written(type(right, "quay", words(right).length));
    const document = settled();
    assert.deepEqual(labelled(document), [hidden]);
    assert.equal(details(document, hidden), undefined);
    for (const [way, open] of Object.entries(OPENED)) {
      const opened = await open(document), shots = opened.brollShots.filter(entry => entry.id !== LISTED.id);
      // why: opening a file gives an unlisted line its own shot, and a new share copies only the listed ones
      const line = way === "shared again" ? [] : [["quay", ""]];
      assert.deepEqual(shots.map(({ name, notes }) => [name, notes]).sort(), [["pier", "B note"], ...line], way);
    }
    assert.deepEqual(left.document(), document);
  }, ([left, right]) => {
    const own = label(left), other = label(right);
    assert(own && other);
    written(left.commands.changeRegistry({ kind: "remove", collection: "shots", ids: [own] }));
    written(setShot(right, other, { notes: "B note" }));
  });
});

function numbers(seedValue: number): (count: number) => number {
  let value = (seedValue + 1) * 2654435761 >>> 0;
  return count => {
    value ^= value << 13; value >>>= 0; value ^= value >>> 17; value ^= value << 5; value >>>= 0;
    return value % count;
  };
}

const shot = (fields: (step: number) => Record<string, unknown>) => (s: Session, step: number) => { const id = label(s); if (id) setShot(s, id, fields(step)); };
const ACTS: readonly ((s: Session, step: number) => void)[] = [
  s => { s.commands.closeBroll("A"); },
  s => { if (s.document().rows.some(row => row.id === "A")) type(s, words(s) ? "x" : "B-roll: quay", words(s).length); },
  (s, step) => {
    const id = label(s), previous = lineName(s);
    if (id && previous) s.commands.changeRegistry({ kind: "renameScriptShot", id, rowId: "A", previous, name: "name" + step });
  },
  shot(step => ({ notes: "note" + step })), shot(step => ({ status: step % 2 ? "shot" : "todo" })),
  shot(step => ({ owner: step % 2 ? "p1" : "p2" })), shot(step => ({ location: "place" + step })),
  (s, step) => { const id = label(s); if (id) s.commands.changeRegistry({ kind: "addProp", id, prop: "prop" + step % 3 }); },
  s => { s.commands.undo(); }, s => { s.commands.undo(); }, s => { s.commands.redo(); },
  s => { if (words(s)) cut(s, 0, words(s).length); },
  s => { const at = words(s).indexOf("\ufffc"); if (at >= 0) cut(s, at, at + 1); },
  s => { s.commands.setField({ kind: "editor-beat", id: "A", field: "beatArchived" }, true); },
  s => { s.commands.clearField({ kind: "editor-beat", id: "A", field: "beatArchived" }); },
  s => { s.commands.removeRows(["A"]); s.commands.undo(); }, s => { s.commands.joinRow("B", "A", " "); }, s => { s.commands.joinRow("A", "B", " "); }
];

for (const format of FORMATS) test(`${format.name}: no shown shot is lost by saving and opening after random edits of a line two people closed`, async () => {
  let checked = 0, second = 0;
  for (let run = 0; run < 120; run++) {
    const next = numbers(run), [one, two] = CLIENTS[run % 2] ?? CLIENTS[0];
    const pair = [format.open(format.state, one), format.open(format.state, two)] as const;
    try {
      written(type(pair[0], "B-roll: pier"));
      settle(format, pair, false);
      for (const session of pair) written(session.commands.closeBroll("A"));
      settle(format, pair, false);
      const first = label(pair[0]);
      for (let step = 0; step < 18; step++) {
        const session = pair[next(2) as 0 | 1];
        ACTS[next(ACTS.length)]?.(session, step);
        if (next(4) && step < 17) continue;
        const document = settle(format, pair, !next(2));
        assert.deepEqual(listed(document), { ...listed(document), notes: LISTED.notes, status: LISTED.status });
        const id = label(pair[0]);
        // why: once Undo takes back the label's own record, the open script shows no details for its line either
        if (!id || !lineName(pair[0]) || !pair[0].brollClaimSource(id)) continue;
        checked++;
        if (id !== first) second++;
        assert(details(document, id), `run ${run}, step ${step}: the line's shot is under its label's id`);
        await keepsShots(document, unlinked(pair[0]));
      }
    } finally { for (const session of pair) session.close(); }
  }
  assert(checked > 100, `lines checked: ${checked}`);
  assert(second > 30, `lines under the second label: ${second}`);
});
