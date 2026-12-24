import test from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { startLocalMerge } from "../../../src/features/merge/local-merge.ts";
import type { MergeReviewPorts } from "../../../src/features/merge/ports.ts";
import type { Home } from "../../../src/application/location/document-location.ts";
import type { ValidatedDocument } from "../../../src/core/document/validated.ts";
import { projectArchive } from "../../../src/core/document/archive.ts";
import type { DocumentScene } from "../../../src/core/document/scenes.ts";
import { jsonCopy, migratedThenSet } from "../../core/migrate-ports.ts";
import { textMergeContext } from "../../../src/core/merge/text-field.ts";
import type { MergeDecoder, TagSide } from "../../../src/core/merge/text-field.ts";
import { fakeDecoder } from "../../core/merge/fakes.ts";
import type { Run } from "../../../src/core/text/runs.ts";
import { mergeStates } from "../../../src/core/merge-states.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fakeCapabilities, fakeNotices } from "../fakes.ts";
import { wordsLeftNotice } from "../../../src/application/editing/open-boxes.ts";
import { STATE_FIELDS } from "../../../src/core/document/fields.ts";
import { newBrollShot } from "../../../src/core/document/broll.ts";
import { newRegistryTag } from "../../../src/core/production/tags.ts";
import { canonicalSourceJson } from "../../../src/core/document/load-ids.ts";

const win = jsdomWindow() as unknown as Window & typeof globalThis;
const realm = globalThis as unknown as Record<string, unknown>;
realm.window = win;
realm.document = win.document;

const DOC_ID = "d" + "1".repeat(32);

interface Row { id: string; audioText: string; visualText: string; status: string; imageRef?: unknown; paragraphStart?: true; lengthSeconds?: number }
interface Doc { schema: number; title: string; docId: string; rows: Row[]; archivedBeats?: unknown[]; sections?: DocumentScene[]; productionTags: unknown[]; people: unknown[]; brollShots: unknown[]; comments: unknown[]; targetSeconds?: number }

function row(id: string, audioText: string, extra: Partial<Row> = {}): Row {
  return { id, audioText, visualText: "", status: "todo", ...extra };
}

function validated(raw: Doc): Doc & ValidatedDocument {
  return jsonCopy(migratedThenSet(raw));
}

function doc(rows: Row[], docId = DOC_ID): Doc & ValidatedDocument {
  return validated({ schema: 2, title: "T", docId, rows, productionTags: [], people: [], brollShots: [], comments: [] });
}

function copy<T>(v: T): T {
  return jsonCopy(v);
}

const decode = (html: string): Run[] => (html ? [{ text: html, marks: {} }] : []);

function page(): void {
  win.document.body.innerHTML =
    '<div id="file-conflict-modal"><button id="file-conflict-merge" hidden></button></div>' +
    '<div id="merge-review-modal" hidden><p id="merge-review-detail"></p><div id="merge-review-list"></div>' +
    '<button id="merge-review-confirm"></button></div>';
}

const el = (id: string) => win.document.getElementById(id) as HTMLElement;

interface Setup {
  mine: Doc & ValidatedDocument;
  parsed: () => ReturnType<MergeReviewPorts["files"]["parse"]>;
  mergeBase?: (Doc & ValidatedDocument) | null;
  fileHome?: Home | null;
  decode?: MergeDecoder;
  read?: MergeReviewPorts["files"]["read"];
  writeOpenBoxes?: MergeReviewPorts["writeOpenBoxes"];
}

function setup(opts: Setup) {
  page();
  const calls = {
    parsed: [] as { file: unknown; opts: unknown }[],
    contexts: [] as { base: unknown; mine: unknown; theirs: unknown }[],
    amended: [] as { record: Home; fields: unknown }[],
    migrated: [] as unknown[],
    migratedTo: [] as unknown[],
    applied: [] as { disk: unknown; work: unknown; apply: unknown }[],
    pictures: [] as string[],
    plain: [] as unknown[],
    closed: 0,
    read: [] as unknown[]
  };
  const notices = fakeNotices();
  const ports: MergeReviewPorts = {
    capability: fakeCapabilities(),
    entryCapability: fakeCapabilities(),
    notices: notices.notices,
    document: { current: () => opts.mine },
    writeOpenBoxes: () => opts.writeOpenBoxes?.() ?? true,
    openBoxNames: () => ["the length of beat 1"],
    session: { mergeBase: () => (opts.mergeBase === undefined ? null : opts.mergeBase) },
    place: { fileHome: () => (opts.fileHome === undefined ? null : opts.fileHome) },
    homes: { amendHome: (record, fields) => { calls.amended.push({ record, fields }); return record; } },
    conflicts: { close: () => { calls.closed++; } },
    pictures: {
      imgHtml: (ref, cls) => {
        calls.pictures.push(ref.sha256);
        return '<img class="' + String(cls) + '" data-blob="' + ref.sha256 + '">';
      }
    },
    text: { htmlToPlainText: (html) => { calls.plain.push(html); return String(html ?? ""); } },
    entry: {
      cell: () => [],
      migrate: (raw) => {
        const out = validated(raw as Doc);
        calls.migrated.push(raw);
        calls.migratedTo.push(out);
        return out;
      }
    },
    files: {
      parse: (file, o) => { calls.parsed.push({ file, opts: o }); return opts.parsed(); },
      read: (handle) => { calls.read.push(handle); return opts.read ? opts.read(handle) : Promise.reject(new Error("no file")); }
    },
    recovery: {
      applyStashedWork: (disk, work, apply) => {
        calls.applied.push({ disk, work, apply });
        return { state: disk, report: null, snapshot: null };
      }
    },
    textMergeContext: (base, m, t) => {
      calls.contexts.push({ base, mine: m, theirs: t });
      return textMergeContext(opts.decode ?? decode, base as TagSide | null, m as TagSide, t as TagSide);
    },
    merge: { preview: (input) => realMerge(validatedOrNull(input.base), validated(input.mine as Doc), validated(input.theirs as Doc), opts.decode ?? decode) }
  };
  return { ports, calls, notices };
}

function validatedOrNull(raw: unknown): ValidatedDocument | null {
  return raw ? validated(raw as Doc) : null;
}

function realMerge(base: ValidatedDocument | null, mine: ValidatedDocument, theirs: ValidatedDocument, using: MergeDecoder = decode) {
  const migration = fakeMigration();
  return mergeStates(base, mine, theirs, { migrate: migration.ports, ids: migration.ids, decode: using,
    clock: { nowIso: () => "2030-01-01T00:00:00.000Z" }, editor: () => "Bob" });
}

function file(name = "disk.splitpage", lastModified = 1234): { name: string; lastModified: number } {
  return { name, lastModified };
}

function heads(): string[] {
  return Array.from(win.document.querySelectorAll("#merge-review-list .merge-group-head"), (h) => (h.firstChild as Text).textContent ?? "");
}

test("merging a file writes the open boxes first, and words that cannot be written stop it", async () => {
  const base = doc([row("a", "Text")]);
  const mine = copy(base), theirs = doc([row("a", "Text on disk")]);
  let answer = false;
  const { ports, calls, notices } = setup({ mine, mergeBase: base, parsed: () => Promise.resolve({ state: copy(theirs) }),
    writeOpenBoxes: () => {
      if (answer) mine.title = "Typed in a box";
      return answer;
    } });
  const merge = startLocalMerge(ports);
  try {
    await merge.offer(file(), { kind: "file", diskBase: base } as Home);
    await merge.open();
    assert.equal(el("merge-review-modal").hidden, true);
    assert.equal(notices.shown.at(-1)?.message, wordsLeftNotice(["the length of beat 1"]));
    answer = true;
    await merge.open();
    assert.equal(el("merge-review-modal").hidden, false);
    assert.ok(heads().includes("Title"), "the review shows the words");
    answer = false;
    merge.confirm();
    assert.deepEqual([calls.applied.length, calls.closed, calls.amended.length], [0, 0, 0]);
    assert.equal(el("file-conflict-modal").hidden, false, "the choice is still offered");
    answer = true;
    await merge.open();
    merge.confirm();
    assert.equal((calls.applied[0]?.work as { mine: Doc }).mine.title, "Typed in a box");
  } finally {
    merge.dispose();
  }
});

for (const field of ["paragraphStart", "lengthSeconds"] as const) {
  for (const audioText of ["Text", ""]) {
    for (const editedSide of ["mine", "theirs"] as const) {
      test(`merge review keeps ${editedSide}'s ${field}-only edited ${audioText ? "text" : "blank"} beat against deletion`, async () => {
        const base = doc([row("a", audioText)]);
        const changed = doc([row("a", audioText, field === "paragraphStart" ? { paragraphStart: true } : { lengthSeconds: 12 })]);
        const deleted = doc([]);
        const mine = editedSide === "mine" ? changed : deleted, theirs = editedSide === "mine" ? deleted : changed;
        const { ports } = setup({ mine, mergeBase: base, parsed: () => Promise.resolve({ state: copy(theirs) }) });
        const merge = startLocalMerge(ports);
        try {
          await merge.offer(file(), { kind: "file", diskBase: base } as Home);
          merge.open();
          assert.deepEqual(heads(), ["Beat A.1"]);
          const entries = Array.from(win.document.querySelectorAll(".merge-entry"));
          assert.deepEqual(entries.map((e) => e.querySelector(".merge-entry-head")?.firstChild?.textContent),
            ["Audio", field === "paragraphStart" ? "Paragraph" : "Beat length"]);
          for (const entry of entries) {
            assert.equal(entry.getAttribute("data-outcome"), editedSide);
            assert.equal(entry.querySelector(".merge-entry-outcome")?.textContent,
              editedSide === "mine" ? "Your version is kept" : "The file's version is taken");
          }
          const kept = field === "paragraphStart" ? "Starts a paragraph" : "0:12";
          assert.deepEqual(Array.from(entries[1]?.querySelectorAll(".merge-side-body") ?? [], (s) => s.textContent),
            editedSide === "mine" ? [kept, "(empty)"] : ["(empty)", kept]);
          assert.match(el("merge-review-detail").textContent ?? "", /^2 fields differ/);
          assert.match(el("merge-review-list").textContent ?? "", editedSide === "mine" ? /your version stays/ : /it comes back/);
          const migration = fakeMigration();
          const merged = mergeStates(base, mine, theirs, { migrate: migration.ports, ids: migration.ids, decode,
            clock: { nowIso: () => "2030-01-01T00:00:00.000Z" }, editor: () => "Bob" });
          assert.deepEqual(merged.merged.rows, migrateRows(copy(changed), migration.ports).rows);
        } finally {
          merge.dispose();
        }
      });
    }
  }
}

test("merge review: a beat deleted on one side while the other only renamed a tag in it is shown going, as the merge does", async () => {
  const tagged = (name: string) => '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="' + name + '" contenteditable="false">mug</span>';
  const said = (name: string, rest = "") => ({ html: "Pour the " + tagged(name) + rest,
    cell: [{ text: "Pour the ", marks: {} }, { text: "mug", marks: { tag: "t:prop:" + name } }].concat(rest ? [{ text: rest, marks: {} }] : []) });
  const { decode: tagDecode } = fakeDecoder([[{ text: "Intro", marks: {} }], said("Mug"), said("Cup"), said("Cup", " slowly")]);
  const withTag = (audio: string, name: string) => validated({ schema: 2, title: "T", docId: DOC_ID, rows: [row("r0", "Intro"), row("r1", audio)],
    productionTags: [{ id: "t_m", cat: "prop", name, owner: "", notes: "", status: "needed" }], people: [], brollShots: [], comments: [] });
  const base = withTag(said("Mug").html, "Mug");
  const deleted = copy(base);
  deleted.rows.splice(1, 1);
  for (const [renamed, goes] of [[withTag(said("Cup").html, "Cup"), true], [withTag(said("Cup", " slowly").html, "Cup"), false]] as const) {
    for (const deletedSide of ["mine", "theirs"] as const) {
      const mine = deletedSide === "mine" ? deleted : renamed, theirs = deletedSide === "mine" ? renamed : deleted;
      const { ports } = setup({ mine, decode: tagDecode, parsed: () => Promise.resolve({ state: copy(theirs) }) });
      const merge = startLocalMerge(ports);
      try {
        await merge.offer(file(), { kind: "file", diskBase: base } as Home);
        merge.open();
        const note = win.document.querySelector(".merge-group-note")?.textContent;
        assert.equal(note, deletedSide === "mine"
          ? (goes ? "You deleted this beat — it stays deleted." : "You deleted this beat, but it changed on disk — it comes back.")
          : (goes ? "Deleted in the file on disk — it goes." : "Deleted in the file on disk, but you changed it — your version stays."));
        const migration = fakeMigration();
        const merged = mergeStates(base, mine, theirs, { migrate: migration.ports, ids: migration.ids, decode: tagDecode,
          clock: { nowIso: () => "2030-01-01T00:00:00.000Z" }, editor: () => "Bob" });
        assert.deepEqual(merged.merged.rows.map((r) => r.id), goes ? ["r0"] : ["r0", "r1"]);
      } finally {
        merge.dispose();
      }
    }
  }
});

test("merge review: a deleted beat whose other copy renamed a tag beside another change is shown coming back, as the merge does", { timeout: 10000 }, async () => {
  const tagged = (name: string) => ({ html: "Pour the " + '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="' + name + '" contenteditable="false">mug</span>',
    cell: [{ text: "Pour the ", marks: {} }, { text: "mug", marks: { tag: "t:prop:" + name } }] });
  const { decode: tagDecode } = fakeDecoder([[{ text: "Intro", marks: {} }], tagged("Mug"), tagged("Cup")]);
  const second = { imageRef: { sha256: "b".repeat(64), width: 10, height: 10, mime: "image/png" }, name: "second.png" };
  const withTag = (name: string) => validated({ schema: 2, title: "T", docId: DOC_ID,
    rows: [row("r0", "Intro"), { ...row("r1", tagged(name).html), moreImages: [second] } as Row],
    sections: [{ id: "s1", name: "Opening", firstSceneId: "r0" }],
    productionTags: [{ id: "t_m", cat: "prop", name, owner: "", notes: "", status: "needed" }], people: [], brollShots: [], comments: [] });
  const base = withTag("Mug");
  const deleted = copy(base);
  deleted.rows.splice(1, 1);
  const edits: Record<string, (d: Doc & ValidatedDocument) => void> = {
    "a second picture's file name": (d) => { d.rows[1] = { ...d.rows[1], moreImages: [{ ...second, name: "kitchen.png" }] } as (typeof d.rows)[number]; },
    "a beat note": (d) => { d.comments.push({ id: "n1", rowId: "r1", field: "visualImage", anchorId: null, quotedText: "", body: "Reshoot this",
      author: "Sam", resolved: false, assignee: "", kind: "anchor", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", replies: [] }); },
    "a scene starting at the beat": (d) => { d.sections = [...(d.sections ?? []), { id: "s2", name: "Kitchen", firstSceneId: "r1" }]; },
    "a beat field the merge has never heard of": (d) => { (d.rows[1] as Row & { fieldFromALaterVersion?: string }).fieldFromALaterVersion = "kept"; }
  };
  for (const [what, edit] of Object.entries(edits)) {
    const renamed = withTag("Cup");
    edit(renamed);
    for (const deletedSide of ["mine", "theirs"] as const) {
      const mine = deletedSide === "mine" ? deleted : renamed, theirs = deletedSide === "mine" ? renamed : deleted;
      const { ports } = setup({ mine, decode: tagDecode, parsed: () => Promise.resolve({ state: copy(theirs) }) });
      const merge = startLocalMerge(ports);
      try {
        await merge.offer(file(), { kind: "file", diskBase: base } as Home);
        merge.open();
        assert.equal(win.document.querySelector(".merge-group-note")?.textContent, deletedSide === "mine"
          ? "You deleted this beat, but it changed on disk — it comes back."
          : "Deleted in the file on disk, but you changed it — your version stays.", what + ", deleted in " + deletedSide);
        const migration = fakeMigration();
        const merged = mergeStates(base, mine, theirs, { migrate: migration.ports, ids: migration.ids, decode: tagDecode,
          clock: { nowIso: () => "2030-01-01T00:00:00.000Z" }, editor: () => "Bob" });
        assert.deepEqual(merged.merged.rows.map((r) => r.id), ["r0", "r1"], what + ", deleted in " + deletedSide);
      } finally {
        merge.dispose();
      }
    }
  }
});

test("merge review lists a beat length, a comment and a target length the merge brings in", async () => {
  const note = { id: "c1", rowId: "a", field: "audioText", body: "Re-record this", resolved: false, kind: "anchor", author: "Sam",
    assignee: "", anchorId: null, quotedText: "", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", replies: [] };
  const base = doc([row("a", "Hello", { lengthSeconds: 30 })]);
  const with_ = (over: Partial<Doc>) => validated({ ...copy(base), ...over } as Doc);
  const cases = [
    { theirs: with_({ rows: [row("a", "Hello", { lengthSeconds: 45 })] }), group: "Beat A.1", label: "Beat length", outcome: "theirs", mine: "0:30", disk: "0:45" },
    { theirs: with_({ rows: [row("a", "Hello")] }), group: "Beat A.1", label: "Beat length", outcome: "theirs", mine: "0:30", disk: "(empty)" },
    { theirs: with_({ comments: [note] }), group: "Comments", label: "Comment: Sam", outcome: "theirs", mine: "(empty)", disk: "Re-record this" },
    { theirs: with_({ comments: [{ ...note, resolved: true, replies: [{ id: "r1", author: "Bo", body: "Done", createdAt: "2026-01-02T00:00:00.000Z" }] }] }),
      mine: "(empty)", group: "Comments", label: "Comment: Sam", outcome: "theirs", disk: "Re-record this · Resolved · Done" },
    { theirs: with_({ targetSeconds: 120 }), group: "Target length", label: "Target length", outcome: "theirs", mine: "(empty)", disk: "2:00" }
  ];
  for (const c of cases) {
    const mine = copy(base);
    const { ports } = setup({ mine, parsed: () => Promise.resolve({ state: copy(c.theirs) }) });
    const merge = startLocalMerge(ports);
    try {
      await merge.offer(file(), { kind: "file", diskBase: base } as Home);
      merge.open();
      assert.match(el("merge-review-detail").textContent ?? "", /^One field differs/, c.label);
      assert.deepEqual(heads(), [c.group]);
      const entry = win.document.querySelector(".merge-entry") as HTMLElement;
      assert.equal((entry.querySelector(".merge-entry-head")?.firstChild as Text).textContent, c.label);
      assert.equal(entry.getAttribute("data-outcome"), c.outcome);
      const sides = Array.from(entry.querySelectorAll(".merge-side-body"), (s) => s.textContent);
      assert.deepEqual(sides, [c.mine, c.disk], c.label);
      const migration = fakeMigration();
      const merged = mergeStates(base, mine, c.theirs, { migrate: migration.ports, ids: migration.ids, decode,
        clock: { nowIso: () => "2030-01-01T00:00:00.000Z" }, editor: () => "Bob" }).merged as unknown as Doc;
      const shown = (d: Doc) => [d.rows[0]?.lengthSeconds, d.targetSeconds,
        (d.comments as { id: string; body: string; resolved: boolean; replies: unknown[] }[]).map((k) => [k.id, k.body, k.resolved, k.replies])];
      assert.deepEqual(shown(merged), shown(c.theirs), "the merge takes what the review says: " + c.label);
    } finally {
      merge.dispose();
    }
  }
});

test("merge review shows a folded beat coming back, as the merge does", { timeout: 10000 }, async () => {
  const tagged = (name: string) => ({
    html: '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="' + name + '" contenteditable="false">mug</span>',
    cell: [{ text: "mug", marks: { tag: "t:prop:" + name } }]
  });
  const { decode: tagDecode } = fakeDecoder([[{ text: "Intro", marks: {} }], tagged("Mug"), tagged("Cup")]);
  const mug = { id: "t_m", cat: "prop", name: "Mug", owner: "", notes: "", status: "needed" };
  const cup = { ...mug, id: "t_c", name: "Cup" };
  const base = validated({ schema: 2, title: "T", docId: DOC_ID, rows: [row("r0", "Intro"), row("r1", tagged("Mug").html)],
    productionTags: [mug, cup], people: [], brollShots: [], comments: [] });
  const deleted = copy(base);
  deleted.rows.splice(1, 1);
  const folded = copy(base);
  const foldedBeat = folded.rows[1];
  assert.ok(foldedBeat);
  foldedBeat.audioText = tagged("Cup").html;
  folded.productionTags.splice(0, 1);
  for (const [mine, theirs, expected] of [[deleted, folded, "You deleted this beat, but it changed on disk — it comes back."],
    [folded, deleted, "Deleted in the file on disk, but you changed it — your version stays."]] as const) {
    const { ports } = setup({ mine, decode: tagDecode, parsed: () => Promise.resolve({ state: copy(theirs) }) });
    const merge = startLocalMerge(ports);
    try {
      await merge.offer(file(), { kind: "file", diskBase: base } as Home);
      merge.open();
      assert.equal(win.document.querySelector(".merge-group-note")?.textContent, expected);
      const migration = fakeMigration();
      const merged = mergeStates(base, mine, theirs, { migrate: migration.ports, ids: migration.ids, decode: tagDecode,
        clock: { nowIso: () => "2030-01-01T00:00:00.000Z" }, editor: () => "Bob" });
      assert.deepEqual(merged.merged.rows.map((r) => r.id), ["r0", "r1"]);
    } finally {
      merge.dispose();
    }
  }
});

test("merge review gives every text and media entry the whole beat's retained or deleted fate", async () => {
  const imageRef = { sha256: "a".repeat(64), width: 10, height: 10, mime: "image/png" };
  const withMedia = { ...row("a", "Audio", { visualText: "Visual", imageRef }),
    moreImages: [{ imageRef, name: "Extra" }], imageLinks: [{ href: "https://example.com/video", name: "Clip" }] };
  const base = doc([withMedia]);
  for (const retained of [false, true]) {
    const changed = copy(base);
    if (retained) Object.assign(changed.rows[0] as object, { paragraphStart: true });
    for (const presentSide of ["mine", "theirs"] as const) {
      const mine = presentSide === "mine" ? changed : doc([]), theirs = presentSide === "mine" ? doc([]) : changed;
      const { ports } = setup({ mine, parsed: () => Promise.resolve({ state: copy(theirs) }) });
      const merge = startLocalMerge(ports);
      try {
        await merge.offer(file(), { kind: "file", diskBase: base } as Home);
        merge.open();
        const outcomes = Array.from(win.document.querySelectorAll(".merge-entry"), entry => entry.getAttribute("data-outcome"));
        const expected = retained ? presentSide : presentSide === "mine" ? "theirs" : "mine";
        assert.deepEqual(outcomes, Array(retained ? 6 : 5).fill(expected));
      } finally {
        merge.dispose();
      }
    }
  }
});

test("merge review (#1252): a video only in another folder shows both folders and says which one is kept", async () => {
  const at = (location: unknown) => {
    const withLink = { ...row("a", "A"), imageLinks: [{ name: "take.mp4", size: 3, poster: true, location }] };
    return doc([withLink]);
  };
  const path = (p: string) => ({ kind: "path", path: p });
  const cases = [
    { base: path("C:\\Old\\take.mp4"), mine: path("C:\\Old\\take.mp4"), theirs: path("D:\\New\\take.mp4"), outcome: "theirs",
      text: "Same video in a different folder — the file's location is kept", sides: ["take.mp4 (C:\\Old)", "take.mp4 (D:\\New)"] },
    { base: path("C:\\Old\\take.mp4"), mine: path("D:\\New\\take.mp4"), theirs: path("C:\\Old\\take.mp4"), outcome: "mine",
      text: "Same video in a different folder — your location is kept", sides: ["take.mp4 (D:\\New)", "take.mp4 (C:\\Old)"] },
    { base: path("C:\\Old\\take.mp4"), mine: { kind: "bundled", name: "take.mp4" }, theirs: path("D:\\New\\take.mp4"), outcome: "mine",
      text: "Same video in a different folder — the copy beside the script is kept", sides: ["take.mp4 (beside the script)", "take.mp4 (D:\\New)"] }
  ];
  for (const c of cases) {
    const base = at(c.base);
    const { ports } = setup({ mine: at(c.mine), parsed: () => Promise.resolve({ state: copy(at(c.theirs)) }) });
    const merge = startLocalMerge(ports);
    try {
      await merge.offer(file(), { kind: "file", diskBase: base } as Home);
      merge.open();
      const entries = Array.from(win.document.querySelectorAll(".merge-entry"));
      assert.equal(entries.length, 1, c.text);
      assert.equal(entries[0]?.querySelector(".merge-entry-head")?.firstChild?.textContent, "Video links");
      assert.equal(entries[0]?.getAttribute("data-outcome"), c.outcome);
      assert.equal(entries[0]?.querySelector(".merge-entry-outcome")?.textContent, c.text);
      assert.deepEqual(Array.from(entries[0]?.querySelectorAll(".merge-side-body") ?? [], (s) => s.textContent), c.sides);
    } finally {
      merge.dispose();
    }
  }
});

test("merge review numbers a locally inserted beat from its actual scene", async () => {
  const base = doc([row("a", "A"), row("c", "C")]);
  const mine = validated({ ...copy(base), rows: [row("a", "A"), row("b", "Inserted"), row("c", "C")],
    sections: [{ id: "local", name: "Local scene", firstSceneId: "b" }] });
  const { ports, calls } = setup({ mine, mergeBase: base, parsed: () => Promise.resolve({ state: copy(base) }) });
  const merge = startLocalMerge(ports);
  try {
    await merge.offer(file(), null);
    merge.open();
    assert.deepEqual(heads(), ["Beat B.1", "Scenes"]);
    assert.match(el("merge-review-list").textContent ?? "", /Inserted/);
    assert.equal(calls.applied.length, 0);
    assert.deepEqual(mine.rows.map(r => r.id), ["a", "b", "c"]);
  } finally {
    merge.dispose();
  }
});

test("merge review identifies both actual references when only the local header changes membership", async () => {
  const base = doc([row("a", "A"), row("b", "Original")]);
  const mine = validated({ ...copy(base), rows: [row("a", "A"), row("b", "Local words")],
    sections: [{ id: "local", name: "Local scene", firstSceneId: "b" }] });
  const theirs = doc([row("a", "A"), row("b", "Disk words")]);
  const { ports } = setup({ mine, mergeBase: base, parsed: () => Promise.resolve({ state: copy(theirs) }) });
  const merge = startLocalMerge(ports);
  try {
    await merge.offer(file(), null);
    merge.open();
    assert.deepEqual(heads(), ["Beat B.1 (Open here) / A.2 (On disk)", "Scenes"]);
    assert.deepEqual(Array.from(win.document.querySelectorAll(".merge-side-body"), side => side.textContent),
      ["Local words", "Disk words", "Local scene · starts at “Local words”", "(empty)"]);
  } finally {
    merge.dispose();
  }
});

test("merge review numbers a disk-only beat from the complete disk layout", async () => {
  const mine = doc([row("a", "A"), row("c", "C")]);
  const theirs = validated({ ...copy(mine), rows: [row("a", "A"), row("b", "Disk insertion"), row("c", "C")],
    sections: [{ id: "disk", name: "Disk scene", firstSceneId: "b" }] });
  const { ports } = setup({ mine, parsed: () => Promise.resolve({ state: copy(theirs) }) });
  const merge = startLocalMerge(ports);
  try {
    await merge.offer(file(), null);
    merge.open();
    assert.deepEqual(heads(), ["Beat B.1", "Scenes"]);
  } finally {
    merge.dispose();
  }
});

test("merge review keeps side references when a common beat has moved", async () => {
  const base = doc([row("a", "A"), row("b", "B")]);
  const mine = doc([row("b", "Local words"), row("a", "A")]);
  const theirs = doc([row("a", "A"), row("b", "Disk words")]);
  const { ports } = setup({ mine, mergeBase: base, parsed: () => Promise.resolve({ state: copy(theirs) }) });
  const merge = startLocalMerge(ports);
  try {
    await merge.offer(file(), null);
    merge.open();
    assert.deepEqual(heads(), ["Beat A.1 (Open here) / A.2 (On disk)", "Other changes"]);
    assert.deepEqual(realMerge(null, mine, theirs).merged.rows.map((r) => r.id), ["a", "b"], "with no earlier version the file's beat order is taken");
  } finally {
    merge.dispose();
  }
});

test("merge review marks each side by what the merge keeps, not by which side it is", async () => {
  const marks = async (baseText: string, mineText: string, diskText: string) => {
    const base = doc([row("a", baseText)]);
    const { ports } = setup({ mine: doc([row("a", mineText)]), mergeBase: base, parsed: () => Promise.resolve({ state: doc([row("a", diskText)]) }) });
    const merge = startLocalMerge(ports);
    try {
      await merge.offer(file(), { kind: "file", diskBase: base } as Home);
      merge.open();
      const sides = Array.from(win.document.querySelectorAll(".merge-entry .merge-side-body"), (s) =>
        Array.from(s.querySelectorAll("span"), (span) => span.className + ":" + span.textContent));
      return [win.document.querySelector(".merge-entry")?.getAttribute("data-outcome"), ...sides];
    } finally {
      merge.dispose();
    }
  };
  assert.deepEqual(await marks("old", "new", "old"), ["mine", ["diff-add:new"], ["diff-del:old"]]);
  assert.deepEqual(await marks("old", "old", "new"), ["theirs", ["diff-del:old"], ["diff-add:new"]]);
  assert.deepEqual(await marks("old", "mine", "theirs"), ["conflict", ["diff-aside:mine"], ["diff-add:theirs"]]);
});

async function shownEntries(base: Doc & ValidatedDocument, mine: Doc & ValidatedDocument, disk: Doc & ValidatedDocument) {
  const { ports } = setup({ mine, mergeBase: base, parsed: () => Promise.resolve({ state: disk }) });
  const merge = startLocalMerge(ports);
  try {
    await merge.offer(file(), { kind: "file", diskBase: base } as Home);
    merge.open();
    return Array.from(win.document.querySelectorAll(".merge-entry"), (entry) => ({
      note: entry.closest(".merge-group")?.querySelector(".merge-group-note")?.textContent ?? "",
      struck: Array.from(entry.querySelectorAll(".diff-del"), (s) => s.textContent).join(""),
      sides: Array.from(entry.querySelectorAll(".merge-side-body"), (s) => s.textContent)
    }));
  } finally {
    merge.dispose();
  }
}

test("merge review strikes nothing of a beat that the merge keeps in the archive", async () => {
  const base = doc([row("a", "old words"), row("b", "stays")]);
  const archived = () => validated({ ...copy(base), rows: [row("b", "stays")], archivedBeats: [row("a", "old words")] });
  const edited = () => doc([row("a", "old words and new"), row("b", "stays")]);
  for (const [mine, disk] of [[archived(), edited()], [edited(), archived()]] as const) {
    const [entry, ...rest] = await shownEntries(base, mine, disk);
    assert.equal(rest.length, 0);
    assert.equal(entry?.struck, "");
    assert.ok(entry?.sides.includes("old words and new"));
    assert.match(entry?.note ?? "", /Archived — the beat stays in the archive with the merged text\./);
    assert.doesNotMatch(entry?.note ?? "", /it comes back|your version stays/);
  }
});

test("merge review compares only the names of scenes, so a cut-off start text strikes no word", async () => {
  const scene = (name: string) => [{ id: "s1", name, firstSceneId: "a" }] as DocumentScene[];
  const make = (name: string, text: string) => validated({ ...copy(doc([row("a", text)])), sections: scene(name) });
  const start = "one two three four five six seven eight nine";
  const [, entry] = await shownEntries(make("Opening", start), make("Intro", start), make("Opening", "zero " + start));
  assert.deepEqual(entry?.sides, ["Intro · starts at “one two three four five six seven eight…”",
    "Opening · starts at “zero one two three four five six seven…”"]);
  assert.equal(entry?.struck, "Opening");
});

test("merge review: offers a file that parses, lists each side's changes and confirms through the ports", async () => {
  const base = doc([row("r1", "one two"), row("r2", "kept")]);
  const mine = doc([row("r1", "one two"), row("r2", "kept")]);
  const theirs = doc([row("r1", "one three")]);
  const home = { kind: "file", diskBase: copy(base) } as Home;
  const { ports, calls } = setup({ mine, parsed: () => Promise.resolve({ state: copy(theirs) }) });
  const merge = startLocalMerge(ports);
  try {
    await merge.offer(file(), home);
    assert.deepEqual(calls.parsed, [{ file: file(), opts: { noAsk: true } }]);
    assert.equal(el("file-conflict-merge").hidden, false, "the merge is offered");

    merge.open();
    assert.equal(calls.contexts.length, 1);
    assert.deepEqual(calls.contexts[0], { base: base, mine: mine, theirs: theirs }, "the text context is asked for base, mine and theirs");
    assert.deepEqual(heads(), ["Beat A.1", "Beat A.2"]);
    assert.match(el("merge-review-list").innerHTML, /<span class="diff-del">two<\/span>/);
    assert.match(el("merge-review-list").innerHTML, /<span class="diff-add">three<\/span>/);
    assert.match(el("merge-review-list").textContent ?? "", /The file's version is taken/);
    assert.match(el("merge-review-list").textContent ?? "", /Deleted in the file on disk — it goes\./);
    assert.match(el("merge-review-detail").textContent ?? "", /between disk\.splitpage and what you have open\. Nothing is written until you merge\.$/);
    assert.ok(calls.plain.includes("one two") && calls.plain.includes("one three"), "the review reads plain text through the text port");
    assert.equal(el("file-conflict-modal").hidden, true);
    assert.equal(el("merge-review-modal").hidden, false);
    assert.notEqual(win.document.activeElement, el("merge-review-confirm"));

    merge.confirm();
    assert.equal(calls.closed, 1, "the file conflict is closed");
    assert.equal(el("merge-review-modal").hidden, true);
    assert.equal(el("merge-review-list").innerHTML, "");
    assert.deepEqual(calls.amended, [{ record: home, fields: { diskBase: theirs, lastModified: 1234 } }]);
    assert.deepEqual(calls.migrated, [theirs]);
    assert.equal(calls.applied.length, 1);
    const applied = calls.applied[0] as { disk: unknown; work: unknown; apply: Record<string, unknown> };
    assert.equal(applied.disk, calls.migratedTo[0], "the migrated copy of the file is applied");
    assert.deepEqual(applied.work, { base: base, mine: mine });
    assert.deepEqual(applied.apply, {
      newBase: theirs,
      historyFrom: DOC_ID,
      chips: true,
      noAutoSave: true,
      toast: {
        text: "Merged disk.splitpage into what you have open. Nothing has been saved yet — press Save when you have looked it over.",
        tone: "warn",
        sticky: true
      }
    });

    merge.confirm();
    assert.equal(calls.applied.length, 1, "nothing is applied twice");
    assert.equal(el("file-conflict-modal").hidden, true, "with no offer left, cancel does not bring the conflict back");
  } finally {
    merge.dispose();
  }
});

test("merge review: a file that does not parse, a different embedded id or a reset during the probe offers nothing", async () => {
  const mine = doc([row("r1", "one")]);
  const bad = setup({ mine, parsed: () => Promise.resolve({ error: "unreadable" }) });
  const first = startLocalMerge(bad.ports);
  await first.offer(file(), null);
  assert.equal(el("file-conflict-merge").hidden, true);
  first.dispose();

  const other = setup({ mine, parsed: () => Promise.resolve({ state: doc([row("r1", "two")], "d" + "2".repeat(32)), docIdEmbedded: true }) });
  const second = startLocalMerge(other.ports);
  await second.offer(file(), null);
  assert.equal(el("file-conflict-merge").hidden, true);
  second.dispose();

  let release: (v: Awaited<ReturnType<MergeReviewPorts["files"]["parse"]>>) => void = () => {};
  const slow = setup({ mine, parsed: () => new Promise((resolve) => { release = resolve; }) });
  const third = startLocalMerge(slow.ports);
  const probe = third.offer(file(), null);
  third.reset();
  release({ state: doc([row("r1", "two")]) });
  await probe;
  assert.equal(el("file-conflict-merge").hidden, true, "an overtaken probe offers nothing");
  third.open();
  assert.equal(el("merge-review-modal").hidden, true, "nothing to review");
  third.dispose();
});

test("merge review: the session's merge base stands in for the open file only when its id matches", async () => {
  const mine = doc([row("r1", "one two")]);
  const theirs = doc([row("r1", "one three")]);
  const home = { kind: "file" } as Home;
  const matched = setup({ mine, mergeBase: doc([row("r1", "one two")]), fileHome: home, parsed: () => Promise.resolve({ state: copy(theirs) }) });
  const first = startLocalMerge(matched.ports);
  await first.offer(file(), home);
  first.open();
  assert.doesNotMatch(el("merge-review-detail").textContent ?? "", /no earlier version/);
  assert.match(el("merge-review-list").textContent ?? "", /The file's version is taken/);
  first.dispose();

  const elsewhere = setup({ mine, mergeBase: doc([row("r1", "one two")], "d" + "3".repeat(32)), fileHome: home, parsed: () => Promise.resolve({ state: copy(theirs) }) });
  const second = startLocalMerge(elsewhere.ports);
  await second.offer(file(), home);
  second.open();
  assert.match(el("merge-review-detail").textContent ?? "", /there is no earlier version of this file to compare both against/);
  assert.equal(elsewhere.calls.contexts[0]?.base, null);
  second.dispose();
});

test("merge review: stored pictures are drawn through the pictures port", async () => {
  const ref = (ch: string) => ({ sha256: ch.repeat(64), width: 10, height: 10, mime: "image/png" });
  const mine = doc([row("r1", "one", { imageRef: ref("a") })]);
  const theirs = doc([row("r1", "one", { imageRef: ref("b") })]);
  const { ports, calls } = setup({ mine, parsed: () => Promise.resolve({ state: copy(theirs) }) });
  const merge = startLocalMerge(ports);
  try {
    await merge.offer(file(), null);
    merge.open();
    assert.deepEqual(calls.pictures, ["a".repeat(64), "b".repeat(64)]);
    assert.equal(win.document.querySelectorAll("#merge-review-list img.diff-img[data-blob]").length, 2);
    assert.match(el("merge-review-list").textContent ?? "", /Visual image/);
  } finally {
    merge.dispose();
  }
});

test("merge review: cancel brings the conflict back while an offer stands, and dispose drops the offer", async () => {
  const mine = doc([row("r1", "one")]);
  const { ports, calls } = setup({ mine, parsed: () => Promise.resolve({ state: doc([row("r1", "two")]) }) });
  const merge = startLocalMerge(ports);
  await merge.offer(file(), null);
  merge.open();
  merge.cancel();
  assert.equal(el("merge-review-modal").hidden, true);
  assert.equal(el("merge-review-list").innerHTML, "");
  assert.equal(el("file-conflict-modal").hidden, false);

  merge.dispose();
  merge.dispose();
  assert.equal(el("file-conflict-merge").hidden, true);

  const again = setup({ mine, parsed: () => Promise.resolve({ state: doc([row("r1", "two")]) }) });
  const next = startLocalMerge(again.ports);
  next.open();
  next.confirm();
  assert.equal(calls.applied.length + again.calls.applied.length, 0, "a fresh mount has no offer from the last one");
  next.dispose();
});

function entriesOf(group: string): { label: string; outcome: string | null; sides: (string | null)[] }[] {
  const g = Array.from(win.document.querySelectorAll("#merge-review-list .merge-group"))
    .find((el) => (el.querySelector(".merge-group-head")?.firstChild as Text | null)?.textContent === group);
  return Array.from(g?.querySelectorAll(".merge-entry") ?? [], (entry) => ({
    label: (entry.querySelector(".merge-entry-head")?.firstChild as Text).textContent ?? "",
    outcome: entry.getAttribute("data-outcome"),
    sides: Array.from(entry.querySelectorAll(".merge-side-body"), (s) => s.textContent)
  }));
}

async function reviewed(base: Doc & ValidatedDocument, mine: Doc & ValidatedDocument, theirs: Doc & ValidatedDocument) {
  const { ports } = setup({ mine, parsed: () => Promise.resolve({ state: copy(theirs) }) });
  const merge = startLocalMerge(ports);
  try {
    await merge.offer(file(), { kind: "file", diskBase: base } as Home);
    merge.open();
    return { detail: el("merge-review-detail").textContent ?? "", heads: heads(), text: el("merge-review-list").textContent ?? "",
      note: (group: string) => Array.from(win.document.querySelectorAll(".merge-group-head"))
        .find((h) => (h.firstChild as Text).textContent === group)?.querySelector(".merge-group-note")?.textContent ?? null,
      entries: entriesOf };
  } finally {
    merge.dispose();
  }
}

test("merge review lists the reading speed, scenes and paragraph starts the file on disk changed, as the merge applies them", { timeout: 10000 }, async () => {
  const rows = [row("a", "Hello"), row("b", "There"), row("c", "Again")];
  const plain = validated({ schema: 2, title: "T", docId: DOC_ID, rows, productionTags: [], people: [], brollShots: [], comments: [] });
  const kitchen = (firstSceneId: string, name = "Kitchen"): DocumentScene[] => [{ id: "s1", name, firstSceneId }];
  const withScene = validated({ ...copy(plain), sections: kitchen("b") });
  const cases = [
    { what: "reading speed", base: plain, theirs: validated({ ...copy(plain), wordsPerMinute: 190 } as Doc),
      group: "Reading speed", label: "Reading speed", sides: ["150 words a minute", "190 words a minute"] },
    { what: "a scene added", base: plain, theirs: withScene,
      group: "Scenes", label: "Scene: Kitchen", sides: ["(empty)", "Kitchen · starts at “There”"] },
    { what: "a scene renamed", base: withScene, theirs: validated({ ...copy(plain), sections: kitchen("b", "Garden") }),
      group: "Scenes", label: "Scene: Garden", sides: ["Kitchen · starts at “There”", "Garden · starts at “There”"] },
    { what: "a scene removed", base: withScene, theirs: plain,
      group: "Scenes", label: "Scene: Kitchen", sides: ["Kitchen · starts at “There”", "(empty)"] },
    { what: "a scene moved", base: withScene, theirs: validated({ ...copy(plain), sections: kitchen("c") }),
      group: "Scenes", label: "Scene: Kitchen", sides: ["Kitchen · starts at “There”", "Kitchen · starts at “Again”"] },
    { what: "a paragraph start", base: plain,
      theirs: validated({ ...copy(plain), rows: [row("a", "Hello"), row("b", "There", { paragraphStart: true }), row("c", "Again")], paragraphsDecided: true } as Doc),
      group: "Beat A.2", label: "Paragraph", sides: ["Runs on from the beat before", "Starts a paragraph"] }
  ];
  for (const c of cases) {
    const mine = copy(c.base);
    const r = await reviewed(c.base, mine, c.theirs);
    assert.match(r.detail, /^One field differs/, c.what);
    assert.deepEqual(r.heads, [c.group], c.what);
    assert.deepEqual(r.entries(c.group), [{ label: c.label, outcome: "theirs", sides: c.sides }], c.what);
    const merged = realMerge(c.base, mine, c.theirs).merged as unknown as Doc & { wordsPerMinute?: number; paragraphsDecided?: true };
    const shown = (d: Doc & { wordsPerMinute?: number }) => canonicalSourceJson([d.wordsPerMinute ?? 150, d.sections ?? null, d.rows.map((x) => x.paragraphStart ?? null)]);
    assert.equal(shown(merged), shown(c.theirs), "the merge takes what the review says: " + c.what);
  }
});

test("merge review shows the length of a beat that comes back after it was deleted here", { timeout: 10000 }, async () => {
  const base = doc([row("a", "Hello"), row("b", "There", { lengthSeconds: 10 })]);
  const mine = doc([row("a", "Hello")]);
  const theirs = doc([row("a", "Hello"), row("b", "There", { lengthSeconds: 45 })]);
  const r = await reviewed(base, mine, theirs);
  assert.deepEqual(r.heads, ["Beat A.2"]);
  assert.equal(r.note("Beat A.2"), "You deleted this beat, but it changed on disk — it comes back.");
  assert.deepEqual(r.entries("Beat A.2"), [
    { label: "Audio", outcome: "theirs", sides: ["(empty)", "There"] },
    { label: "Beat length", outcome: "theirs", sides: ["(empty)", "0:45"] }
  ]);
  const merged = realMerge(base, mine, theirs).merged;
  assert.equal(merged.rows.find((x) => x.id === "b")?.lengthSeconds, 45);
});

const BOOKKEEPING = new Set(["docId", "rev", "lastEditedBy", "lastEditedAt", "schema"]);

function openDocumentChanged(merged: ValidatedDocument, mine: ValidatedDocument): boolean {
  const strip = (d: ValidatedDocument) => canonicalSourceJson(JSON.parse(JSON.stringify({
    ...Object.fromEntries(Object.entries(d).filter(([key]) => !BOOKKEEPING.has(key))),
    rows: d.rows.map((r) => Object.fromEntries(Object.entries(r).filter(([key]) => key !== "updatedAt" && key !== "updatedBy")))
  }, (_k, v: unknown) => (v === null ? undefined : v))));
  return strip(merged) !== strip(mine);
}

const picture = { sha256: "a".repeat(64), width: 10, height: 10, mime: "image/png" };
const walkNote = { id: "c1", rowId: "a", field: "audioText", body: "Re-record this", resolved: false, kind: "anchor", author: "Sam",
  assignee: "", anchorId: null, quotedText: "", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", replies: [] };
const DOCUMENT_CHANGES: Record<string, (d: Record<string, unknown> & Doc) => void> = {
  title: (d) => { d.title = "Retitled"; },
  titleOrigin: (d) => { d.titleOrigin = "user"; },
  titleVersion: (d) => { d.titleVersion = "v2"; },
  docId: (d) => { d.docId = "d" + "2".repeat(32); },
  rows: (d) => { d.rows.push(row("c", "Added")); },
  archivedBeats: (d) => { d.archivedBeats = [{ ...row("c", "Archived"), archivePosition: { index: 2, previous: "b", next: null } }]; },
  comments: (d) => { d.comments.push(walkNote); },
  people: (d) => { d.people.push({ id: "p1", name: "Sam" }); },
  productionTags: (d) => { d.productionTags.push({ id: "t1", cat: "prop", name: "Mug", owner: "", notes: "", status: "needed" }); },
  brollShots: (d) => { d.brollShots.push(newBrollShot("bs1", { name: "Wide" })); },
  wordsPerMinute: (d) => { d.wordsPerMinute = 190; },
  rev: (d) => { d.rev = 9; },
  lastEditedBy: (d) => { d.lastEditedBy = "Sam"; },
  lastEditedAt: (d) => { d.lastEditedAt = "2029-01-01T00:00:00.000Z"; },
  personColors: (d) => { d.personColors = { Sam: "#80BDFB" }; },
  targetSeconds: (d) => { d.targetSeconds = 120; },
  sections: (d) => { d.sections = [{ id: "s1", name: "Kitchen", firstSceneId: "b" }]; },
  paragraphsDecided: (d) => { d.paragraphsDecided = true; },
  packaging: (d) => { d.packaging = { thumbnails: [{ id: "th1", imageRef: picture, name: "Hero", note: "", layers: {} }], titles: [{ id: "ti1", text: "A title" }], pairs: [] }; },
  schema: (d) => { d.schema = 3; }
};
const BEAT_CHANGES: Record<string, (r: Record<string, unknown>) => void> = {
  visualText: (r) => { r.visualText = "A wide shot"; },
  audioText: (r) => { r.audioText = "There again"; },
  imageRef: (r) => { r.imageRef = picture; },
  imageLinks: (r) => { r.imageLinks = [{ href: "https://example.com/video", name: "Clip" }]; },
  moreImages: (r) => { r.moreImages = [{ imageRef: picture, name: "Extra" }]; },
  status: (r) => { r.status = "shot"; },
  lengthSeconds: (r) => { r.lengthSeconds = 12; },
  paragraphStart: (r) => { r.paragraphStart = true; },
  imageName: (r) => { r.imageName = "kitchen.png"; },
  fieldFromALaterVersion: (r) => { r.fieldFromALaterVersion = "kept"; }
};
const DETAIL_CHANGES: Record<string, (d: Record<string, unknown> & Doc) => void> = {
  "a comment's quoted text": (d) => { Object.assign(d.comments[0] as Record<string, unknown>, { quotedText: "Hello", updatedAt: "2026-02-01T00:00:00.000Z" }); },
  "a reply's author": (d) => { ((d.comments[0] as { replies: Record<string, unknown>[] }).replies[0] as Record<string, unknown>).author = "Cy"; },
  "a tag's category": (d) => { (d.productionTags[0] as Record<string, unknown>).cat = "location"; },
  "a B-roll shot field from a later version": (d) => { (d.brollShots[0] as Record<string, unknown>).fieldFromALaterVersion = "kept"; }
};

test("merge review walks every document field: one change on disk is listed exactly when the merge changes the open script", { timeout: 30000 }, async () => {
  assert.deepEqual(Object.keys(DOCUMENT_CHANGES).sort(), STATE_FIELDS.map((f) => f.key).sort(),
    "every document field has a change here, so a new field is walked too");
  const base = validated({ schema: 2, title: "T", docId: DOC_ID, rows: [row("a", "Hello"), row("b", "There", { imageRef: { ...picture, sha256: "b".repeat(64) } } as Partial<Row>)],
    productionTags: [{ id: "t_cup", cat: "prop", name: "Cup", owner: "", notes: "", status: "needed" }], people: [],
    brollShots: [newBrollShot("bs0", { name: "Close" })],
    comments: [{ ...walkNote, id: "c0", anchorId: "c0", replies: [{ id: "r0", author: "Bo", body: "Done", createdAt: "2026-01-02T00:00:00.000Z" }] }] });
  const changes: [string, (d: Record<string, unknown> & Doc) => void][] = [
    ["nothing (control)", () => {}],
    ["reading speed set to what it was (control)", (d) => { d.wordsPerMinute = 150; }],
    ...Object.entries(DOCUMENT_CHANGES),
    ...Object.entries(BEAT_CHANGES).map(([key, change]): [string, (d: Record<string, unknown> & Doc) => void] =>
      ["beat " + key, (d) => { change(d.rows[1] as unknown as Record<string, unknown>); }]),
    ...Object.entries(DETAIL_CHANGES)
  ];
  const silentWhen = new Set(["nothing (control)", "reading speed set to what it was (control)", ...BOOKKEEPING]);
  const wrong: string[] = [];
  for (const [what, change] of changes) {
    const raw = copy(base) as Record<string, unknown> & Doc;
    change(raw);
    const theirs = validated(raw);
    const mine = copy(base);
    const r = await reviewed(base, mine, theirs);
    const changed = openDocumentChanged(realMerge(base, mine, theirs).merged, mine);
    if (changed === silentWhen.has(what)) wrong.push(what + ": the merge " + (changed ? "changes" : "does not change") + " the open script");
    if (/^Nothing differs/.test(r.detail) === changed) wrong.push(what + ": " + r.detail);
    if (what in DETAIL_CHANGES && r.heads.join("|") !== "Other changes") wrong.push(what + ": shown as " + r.heads.join("|"));
  }
  assert.deepEqual(wrong, []);
});

test("merge review shows a scene renamed on one side and moved on the other as combined, as the merge does", { timeout: 10000 }, async () => {
  const rows = [row("a", "Hello"), row("b", "There"), row("c", "Again")];
  const at = (firstSceneId: string, name: string) => validated({ schema: 2, title: "T", docId: DOC_ID, rows,
    sections: [{ id: "s1", name, firstSceneId }], productionTags: [], people: [], brollShots: [], comments: [] });
  const base = at("b", "Kitchen");
  for (const [mine, theirs] of [[at("b", "Den"), at("c", "Kitchen")], [at("c", "Kitchen"), at("b", "Den")]] as const) {
    const merged = realMerge(base, copy(mine), copy(theirs)).merged as unknown as Doc;
    assert.deepEqual(merged.sections, [{ id: "s1", name: "Den", firstSceneId: "c" }], "the merge takes the new name and the new start");
    const r = await reviewed(base, mine, theirs);
    assert.deepEqual(r.heads, ["Scenes"]);
    const side = (d: Doc) => (d.sections?.[0]?.name === "Den" ? "Den · starts at “There”" : "Kitchen · starts at “Again”");
    assert.deepEqual(r.entries("Scenes"), [{ label: "Scene: Den", outcome: "merged", sides: [side(mine), side(theirs)] }]);
    const outcome = win.document.querySelector(".merge-entry-outcome")?.textContent;
    assert.equal(outcome, "Changed on both sides — both sets of changes are combined: Den · starts at “Again”");
  }
});

test("merge review counts the beat reorder a scene move brings, beside the scene's own row", { timeout: 10000 }, async () => {
  const rows = [row("a", "Hello"), row("b", "There"), row("c", "Again")];
  const at = (firstSceneId: string) => validated({ schema: 2, title: "T", docId: DOC_ID, rows,
    sections: [{ id: "s1", name: "Kitchen", firstSceneId }], productionTags: [], people: [], brollShots: [], comments: [] });
  const base = at("b"), mine = at("a"), theirs = at("c");
  assert.deepEqual(realMerge(base, copy(mine), copy(theirs)).merged.rows.map((x) => x.id), ["b", "a", "c"]);
  const r = await reviewed(base, mine, theirs);
  assert.deepEqual(r.heads, ["Scenes", "Other changes"]);
  assert.equal(r.note("Other changes"), "One more change that this list has no row for — the merge applies it.");
});

test("merge review counts a change it has no row for instead of saying nothing differs", { timeout: 10000 }, async () => {
  const base = doc([row("a", "Hello")]);
  const theirs = validated({ ...copy(base), titleOrigin: "user", personColors: { Sam: "#80BDFB" } } as Doc);
  const r = await reviewed(base, copy(base), theirs);
  assert.match(r.detail, /^2 fields differ/);
  assert.deepEqual(r.heads, ["Other changes"]);
  assert.equal(r.note("Other changes"), "2 more changes that this list has no row for — the merge applies them.");
  const one = await reviewed(base, copy(base), validated({ ...copy(base), titleOrigin: "user" } as Doc));
  assert.match(one.detail, /^One field differs/);
  assert.equal(one.note("Other changes"), "One more change that this list has no row for — the merge applies it.");
});

test("merge review counts a beat moved on disk, which no row shows", { timeout: 10000 }, async () => {
  const base = doc([row("a", "A"), row("b", "B"), row("c", "C")]);
  const theirs = doc([row("a", "A"), row("c", "C"), row("b", "B")]);
  const r = await reviewed(base, copy(base), theirs);
  assert.deepEqual(r.heads, ["Other changes"]);
  assert.deepEqual(realMerge(base, copy(base), theirs).merged.rows.map((x) => x.id), ["a", "c", "b"]);
});
test("merge review counts a change only this side made, with no row, against the file on disk", { timeout: 10000 }, async () => {
  const base = doc([row("a", "Hello")]);
  const mine = validated({ ...copy(base), personColors: { Sam: "#80BDFB" } } as Doc);
  const r = await reviewed(base, mine, copy(base));
  assert.match(r.detail, /^One field differs between disk\.splitpage and what you have open/);
  assert.deepEqual(r.heads, ["Other changes"]);
  assert.equal(r.note("Other changes"), "One more difference that this list has no row for — your version is kept.");
  const both = await reviewed(base, validated({ ...copy(mine), titleOrigin: "user" } as Doc),
    validated({ ...copy(base), paragraphsDecided: true } as Doc));
  assert.match(both.detail, /^3 fields differ/);
  assert.equal(both.note("Other changes"), "One more change that this list has no row for — the merge applies it. " +
    "2 more differences that this list has no row for — your versions are kept.");
});

test("merge review says what the merge does with a tag or comment one side deleted, not that both are kept", { timeout: 10000 }, async () => {
  const tag = { id: "t1", cat: "prop", name: "Mug", owner: "", notes: "", status: "needed" };
  const base = validated({ schema: 2, title: "T", docId: DOC_ID, rows: [row("a", "Hello")], productionTags: [tag], people: [], brollShots: [], comments: [walkNote] });
  const mine = validated({ ...copy(base), comments: [walkNote, { ...walkNote, id: "c2", body: "Mine" }] } as Doc);
  const theirs = validated({ ...copy(base), productionTags: [] } as Doc);
  const merged = realMerge(base, copy(mine), copy(theirs)).merged as unknown as Doc;
  assert.deepEqual(merged.productionTags, [], "the merge drops the tag the file deleted");
  assert.deepEqual((merged.comments as { id: string }[]).map((c) => c.id).sort(), [walkNote.id, "c2"].sort(), "and keeps the comment added here");
  const r = await reviewed(base, mine, theirs);
  const outcomes = Array.from(win.document.querySelectorAll(".merge-entry"), (e) =>
    [(e.querySelector(".merge-entry-head")?.firstChild as Text).textContent, e.getAttribute("data-outcome"), e.querySelector(".merge-entry-outcome")?.textContent]);
  assert.deepEqual(outcomes, [
    ["Breakdown: Prop Mug", "theirs", "The file's version is taken"],
    ["Comment: " + walkNote.author, "mine", "Your version is kept"]
  ]);
  assert.doesNotMatch(r.text, /Both sides are kept/);
});

async function breakdownOutcomes(base: Doc & ValidatedDocument, mine: Doc & ValidatedDocument, theirs: Doc & ValidatedDocument) {
  await reviewed(base, mine, theirs);
  return Array.from(win.document.querySelectorAll(".merge-entry"), (e) =>
    [(e.querySelector(".merge-entry-head")?.firstChild as Text).textContent, e.querySelector(".merge-entry-outcome")?.textContent])
    .filter(([label]) => label?.startsWith("Breakdown"));
}

test("merge review: one tag name added on both sides says the two are combined, as the merge keeps the folded values (#2329)", { timeout: 10000 }, async () => {
  const base = doc([row("a", "Hello")]);
  const added = (id: string, extra: Record<string, unknown>, people: unknown[] = []) => validated({ ...copy(base), people,
    productionTags: [{ id, cat: "prop", name: "Cup", owner: "", notes: "", status: "needed", ...extra }] } as Doc);
  const outcomes = (mine: Doc & ValidatedDocument, theirs: Doc & ValidatedDocument) => breakdownOutcomes(base, mine, theirs);
  const combined = "Changed on both sides — both sets of changes are combined", taken = "The file's version is taken";
  const mine = added("t_mine", { notes: "Mine", owner: "pSam", status: "sourcing" }, [{ id: "pSam", name: "Sam" }]);
  const theirs = added("t_file", { notes: "Theirs", owner: "pAda", status: "have" }, [{ id: "pAda", name: "Ada" }]);
  assert.deepEqual(realMerge(base, copy(mine), copy(theirs)).merged.productionTags, [{
    id: "t_file", cat: "prop", name: "Cup", owner: "pAda", notes: "Theirs", status: "have",
    unmergedEdits: [{ field: "notes", value: "Mine" }, { field: "owner", value: "pSam" }, { field: "status", value: "sourcing" }]
  }]);
  assert.deepEqual(await outcomes(mine, theirs), [["Breakdown: Prop Cup", combined], ["Breakdown: Prop Cup", combined]]);

  const plain = added("t_mine", {});
  assert.deepEqual(realMerge(base, copy(plain), copy(theirs)).merged.productionTags, theirs.productionTags);
  assert.deepEqual(await outcomes(plain, theirs), [["Breakdown: Prop Cup", taken], ["Breakdown: Prop Cup", taken]]);

  const here = added("t_mine", { owner: "pMe" }, [{ id: "pMe", name: "ada" }]);
  assert.deepEqual(realMerge(base, copy(here), copy(theirs)).merged.productionTags, theirs.productionTags, "one person under two ids is no difference");

  const noted = added("t_mine", { owner: "pMe", notes: "Mine" }, [{ id: "pMe", name: "ada" }]);
  assert.deepEqual(await outcomes(noted, theirs), [["Breakdown: Prop Cup", combined], ["Breakdown: Prop Cup", combined]],
    "an owner kept under the merged person's id is not lost");
});

test("merge review: a prop both copies tagged from the toolbar has one id, and keeps my notes, owner and status (#2329)", { timeout: 10000 }, async () => {
  const base = doc([row("a", "Hello")]);
  const tagged = (person: { id: string; name: string }, fields: Record<string, unknown>) => validated({ ...copy(base), people: [person],
    productionTags: [{ ...newRegistryTag([], "prop", "Cup"), owner: person.id, ...fields }] } as Doc);
  const mine = tagged({ id: "pSam", name: "Sam" }, { notes: "Mine", status: "sourcing" });
  const theirs = tagged({ id: "pAda", name: "Ada" }, { notes: "Theirs", status: "have" });
  const id = theirs.productionTags[0]?.id;
  assert.equal(mine.productionTags[0]?.id, id);
  assert.deepEqual(realMerge(base, copy(mine), copy(theirs)).merged.productionTags, [{
    id, cat: "prop", name: "Cup", owner: "pAda", notes: "Theirs", status: "have",
    unmergedEdits: [{ field: "notes", value: "Mine" }, { field: "owner", value: "pSam" }, { field: "status", value: "sourcing" }]
  }]);
  assert.deepEqual(await breakdownOutcomes(base, mine, theirs), [["Breakdown: Prop Cup", "Changed on both sides — both sets of changes are combined"]]);

  const bare = tagged({ id: "pAda", name: "Ada" }, { owner: "" });
  assert.deepEqual(realMerge(base, copy(bare), copy(theirs)).merged.productionTags, theirs.productionTags);
  assert.deepEqual(await breakdownOutcomes(base, bare, theirs), [["Breakdown: Prop Cup", "The file's version is taken"]]);
});

test("merge review: a tag folded into a renamed one is combined only when the merge keeps its values (#2329)", { timeout: 10000 }, async () => {
  const mug = { id: "t_mug", cat: "prop", name: "Mug", owner: "", notes: "", status: "needed" };
  const base = validated({ ...doc([row("a", "Hello")]), productionTags: [mug] } as Doc);
  const withTags = (...tags: Record<string, unknown>[]) => validated({ ...copy(base), productionTags: tags } as Doc);
  const mergedTags = (mine: Doc & ValidatedDocument, theirs: Doc & ValidatedDocument) => realMerge(base, copy(mine), copy(theirs)).merged.productionTags;
  const combined = "Changed on both sides — both sets of changes are combined";
  const renamed = withTags({ ...mug, name: "Cup", notes: "Red one" });
  const added = withTags(mug, { ...mug, id: "t_cup", name: "Cup", notes: "Borrow from Ada", status: "have" });
  const kept = [{ ...mug, name: "Cup", notes: "Red one", status: "have" }];

  assert.deepEqual(mergedTags(added, renamed), kept, "the added tag's notes are gone");
  assert.deepEqual((await breakdownOutcomes(base, added, renamed)).at(-1), ["Breakdown: Prop Cup", "The file's version is taken"]);

  assert.deepEqual(mergedTags(renamed, added), kept, "the added tag's notes are gone");
  assert.deepEqual((await breakdownOutcomes(base, renamed, added)).at(-1), ["Breakdown: Prop Cup", "Your version is kept"]);

  const bare = withTags({ ...mug, name: "Cup", status: "have" });
  const noted = withTags(mug, { ...mug, id: "t_cup", name: "Cup", notes: "Borrow from Ada" });
  assert.deepEqual(mergedTags(noted, bare), [{ ...mug, name: "Cup", notes: "Borrow from Ada", status: "have" }]);
  assert.deepEqual((await breakdownOutcomes(base, noted, bare)).at(-1), ["Breakdown: Prop Cup", combined], "nothing of the added tag is lost");
});

test("merge review reads the file again when it opens, and reviews and records the newer copy", async () => {
  const base = doc([row("r1", "one")]);
  let onDisk = doc([row("r1", "one two")]), stamp = 1234;
  const home = { kind: "file", diskBase: copy(base), handle: { name: "disk.splitpage" } } as unknown as Home;
  const { ports, calls } = setup({ mine: copy(base), parsed: () => Promise.resolve({ state: copy(onDisk) }),
    read: () => Promise.resolve(file("disk.splitpage", stamp) as unknown as Awaited<ReturnType<MergeReviewPorts["files"]["read"]>>) });
  const merge = startLocalMerge(ports);
  try {
    await merge.offer(file(), home);
    await merge.open();
    assert.deepEqual(calls.read, [home.handle]);
    assert.equal(calls.parsed.length, 1, "an unchanged file is not parsed again");
    assert.match(el("merge-review-list").textContent ?? "", /two/);
    merge.cancel();

    onDisk = doc([row("r1", "one three")]);
    stamp = 5678;
    await merge.open();
    assert.equal(calls.parsed.length, 2, "a file changed since the offer is parsed again");
    assert.match(el("merge-review-list").textContent ?? "", /three/);
    assert.doesNotMatch(el("merge-review-list").textContent ?? "", /two/);
    assert.equal(el("merge-review-modal").hidden, false);
    merge.confirm();
    assert.deepEqual(calls.amended, [{ record: home, fields: { diskBase: onDisk, lastModified: 5678 } }]);
  } finally {
    merge.dispose();
  }
});

test("merge review refuses to open when the file changed again into one it cannot merge", async () => {
  const base = doc([row("r1", "one")]);
  let parsed: Awaited<ReturnType<MergeReviewPorts["files"]["parse"]>> = { state: doc([row("r1", "one two")]) };
  let stamp = 1234;
  const home = { kind: "file", diskBase: copy(base), handle: { name: "disk.splitpage" } } as unknown as Home;
  const { ports, calls, notices } = setup({ mine: copy(base), parsed: () => Promise.resolve(parsed),
    read: () => Promise.resolve(file("disk.splitpage", stamp) as unknown as Awaited<ReturnType<MergeReviewPorts["files"]["read"]>>) });
  const merge = startLocalMerge(ports);
  try {
    await merge.offer(file(), home);
    parsed = { error: "unreadable" };
    stamp = 5678;
    await merge.open();
    assert.equal(calls.parsed.length, 2);
    assert.equal(el("merge-review-modal").hidden, true, "no review of the old copy");
    assert.equal(el("file-conflict-merge").hidden, true, "and no merge offered");
    assert.deepEqual(notices.shown.map((n) => [n.message, n.kind]),
      [["disk.splitpage changed on disk again and can no longer be merged into what you have open.", "warn"]]);
    merge.confirm();
    assert.equal(calls.applied.length, 0);
  } finally {
    merge.dispose();
  }
});

test("merge review: a tag's notes edited on both sides are shown combined, since yours is kept as an unmerged edit", async () => {
  const withNotes = (notes: string) => validated({ schema: 2, title: "T", docId: DOC_ID, rows: [row("r1", "one")],
    productionTags: [{ id: "t_" + "a".repeat(8), cat: "prop", name: "Mug", owner: "", notes, status: "needed" }], people: [], brollShots: [], comments: [] });
  const base = withNotes("n");
  const { ports } = setup({ mine: withNotes("mine"), mergeBase: base, parsed: () => Promise.resolve({ state: withNotes("disk") }) });
  const merge = startLocalMerge(ports);
  try {
    await merge.offer(file(), { kind: "file", diskBase: base } as Home);
    await merge.open();
    const entry = Array.from(win.document.querySelectorAll(".merge-entry")).find((e) => /Mug/.test(e.textContent ?? ""));
    assert.ok(entry);
    assert.equal(entry.getAttribute("data-outcome"), "merged");
    assert.equal(entry.querySelector(".merge-entry-outcome")?.textContent, "Changed on both sides — both sets of changes are combined");
  } finally {
    merge.dispose();
  }
});

test("merge review says a scene name both sides changed is kept as a comment, and shows a beat coming back with its new heading", { timeout: 10000 }, async () => {
  const at = (ids: string[], ...sections: DocumentScene[]) => validated({ ...copy(doc(ids.map((id) => row(id, "Words " + id)))), sections });
  const kitchen = (name: string): DocumentScene => ({ id: "s1", name, firstSceneId: "a" });
  const both = await reviewed(at(["a"], kitchen("Kitchen")), at(["a"], kitchen("Garden")), at(["a"], kitchen("Porch")));
  assert.deepEqual(both.entries("Scenes").map((e) => [e.label, e.outcome]), [["Scene: Porch", "conflict"]]);
  assert.match(both.text, /yours is kept as a comment/);

  const base = at(["a", "b"], kitchen("Kitchen")), cut = at(["a"], kitchen("Kitchen"));
  const headed = at(["a", "b"], kitchen("Kitchen"), { id: "s2", name: "Attic", firstSceneId: "b" });
  for (const [mine, theirs, kept] of [[headed, cut, "mine"], [cut, headed, "theirs"]] as const) {
    const merged = realMerge(base, copy(mine), copy(theirs)).merged as unknown as Doc;
    assert.deepEqual(merged.sections?.map((s) => s.name), ["Kitchen", "Attic"]);
    const shown = await reviewed(base, mine, theirs);
    assert.deepEqual(shown.entries("Beat B.1").map((e) => e.outcome), [kept]);
    assert.deepEqual(shown.entries("Scenes").map((e) => e.outcome), [kept]);
  }
});

test("merge review says every beat of a renamed scene the other copy archived follows the archive", { timeout: 10000 }, async () => {
  const at = (name: string, hidden: string[] = []) => {
    const d = { ...copy(doc([row("a", "One"), row("b", "Two"), row("c", "Three")])), sections: [{ id: "s1", name: "Kitchen", firstSceneId: "a" }, { id: "s2", name, firstSceneId: "b" }] };
    projectArchive(d as unknown as Parameters<typeof projectArchive>[0], new Set(hidden));
    return validated(d as Doc);
  };
  const base = at("Attic"), mine = at("Garden"), theirs = at("Attic", ["b", "c"]);
  assert.deepEqual((realMerge(base, copy(mine), copy(theirs)).merged as unknown as Doc).rows.map((r) => r.id), ["a"]);
  const shown = await reviewed(base, mine, theirs);
  assert.deepEqual(["Beat B.1", "Beat B.2"].map((head) => shown.entries(head).map((e) => e.outcome)), [["theirs"], ["theirs"]]);
});

test("merge review names a shot field and a packaging field both sides changed, and says yours is kept as a comment", { timeout: 10000 }, async () => {
  const at = (note: string, title: string, thumb: string, extra: Record<string, unknown> = {}) => validated({ ...copy(doc([row("a", "Hello")])),
    brollShots: [newBrollShot("b1", { name: "City at night", origin: "list", notes: note, ...extra })],
    packaging: { thumbnails: [{ id: "k1", imageRef: picture, name: "Hero", note: thumb, layers: {} }], titles: [{ id: "t1", text: title }], pairs: [] } } as Doc);
  const base = at("Old", "Old title", "Old thumb");
  const both = await reviewed(base, at("Mine", "My title", "My thumb"), at("Theirs", "Their title", "Their thumb"));
  assert.deepEqual(both.heads, ["B-roll", "Packaging titles", "Packaging thumbnails"]);
  assert.match(both.detail, /^3 fields differ/);
  for (const [group, label] of [["B-roll", "B-roll: City at night"], ["Packaging titles", "Title: My title"], ["Packaging thumbnails", "Thumbnail: Hero"]] as const) {
    assert.deepEqual(both.entries(group).map((e) => [e.label, e.outcome]), [[label, "conflict"]]);
  }
  assert.match(both.text, /yours is kept as a comment/);

  const partly = await reviewed(base, at("Mine", "Old title", "Old thumb", { location: "Quay" }), at("Theirs", "Their title", "Old thumb"));
  assert.deepEqual(partly.entries("B-roll").map((e) => e.outcome), ["merged"]);
  assert.match(partly.text, /the file's version goes live where both changed the same thing, with yours kept as a comment/);
  assert.deepEqual(partly.entries("Packaging titles").map((e) => [e.label, e.outcome]), [["Title: Old title", "theirs"]]);
  assert.equal(partly.note("Other changes"), null);
});

test("merge review counts a packaging change no row shows: a new picture, a moved title and a pair", { timeout: 10000 }, async () => {
  const at = (sha: string, titles: string[], pairs: unknown[]) => validated({ ...copy(doc([row("a", "Hello")])),
    packaging: { thumbnails: [{ id: "k1", imageRef: { ...picture, sha256: sha.repeat(64) }, name: "Hero", note: "", layers: {} }],
      titles: titles.map((id) => ({ id, text: "Title " + id })), pairs } } as Doc);
  const base = at("a", ["t1", "t2"], []);
  for (const theirs of [at("b", ["t1", "t2"], []), at("a", ["t2", "t1"], []), at("a", ["t1", "t2"], [{ id: "p1", thumb: "k1", title: "t1" }])]) {
    const r = await reviewed(base, copy(base), theirs);
    assert.deepEqual(r.heads, ["Other changes"]);
    assert.equal(r.note("Other changes"), "One more change that this list has no row for — the merge applies it.");
  }
});

test("a file whose table gained or lost beats is asked about when Merge is chosen, every time, and never by the offer", async () => {
  const base = doc([row("r1", "one")]);
  const own = doc([row("r1", "one")]), table = doc([row("r1", "one"), row("r2", "added outside")]);
  let answer = table;
  const { ports, calls } = setup({ mine: copy(base), parsed: () => Promise.resolve({ state: copy(answer), rowsDiffer: true }) });
  const merge = startLocalMerge(ports);
  const asked = () => calls.parsed.map((p) => !(p.opts as { noAsk: boolean }).noAsk);
  try {
    await merge.offer(file(), { kind: "file", diskBase: base } as Home);
    assert.deepEqual(asked(), [false]);
    await merge.open();
    assert.deepEqual(asked(), [false, true]);
    assert.match(el("merge-review-list").textContent ?? "", /added outside/);
    merge.cancel();
    answer = own;
    await merge.open();
    assert.deepEqual(asked(), [false, true, true]);
    assert.match(el("merge-review-detail").textContent ?? "", /^Nothing differs/);
  } finally {
    merge.dispose();
  }
});

test("closing the file conflict while the beats question is open shows no review", async () => {
  const base = doc([row("r1", "one")]);
  let release: () => void = () => {};
  let held = Promise.resolve();
  const { ports } = setup({ mine: copy(base), parsed: () => held.then(() => ({ state: doc([row("r1", "two")]), rowsDiffer: true as const })) });
  const merge = startLocalMerge(ports);
  try {
    await merge.offer(file(), { kind: "file", diskBase: base } as Home);
    held = new Promise((resolve) => { release = resolve; });
    const opening = merge.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    merge.reset();
    release();
    await opening;
    assert.equal(el("merge-review-modal").hidden, true);
  } finally {
    merge.dispose();
  }
});
