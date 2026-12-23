import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addGalleryFile, addGalleryPicture, addGalleryVideo, annotateGallerySlot, foldGallerySlots, galleryItemKey, moveGallerySlot, removeGalleryLink,
  removeGallerySlot, replaceGalleryPicture, rowSlots, setRowSlots, setVideoThumbnail, videoLinkKey
} from "../../../src/core/document/gallery.ts";
import type { GalleryRow, Slot, VideoLink } from "../../../src/core/document/gallery.ts";
import { mergeRows } from "../../../src/core/merge/rows.ts";
import type { MergeConflict, MergeRow } from "../../../src/core/merge/rows.ts";
import { textMergeContext } from "../../../src/core/merge/text-field.ts";
import { EDITOR, fakeDecoder, fixedClock } from "./fakes.ts";

type Row = MergeRow & GalleryRow;

const pic = (n: number) => ({ sha256: n.toString(16).padStart(64, "0"), width: 640, height: 360, mime: "image/png" });
const url = (name: string): VideoLink => ({ href: "https://example.test/" + name });
const video = (name: string): VideoLink => ({ ...url(name), poster: true });
const PEN = { kind: "pen", color: "#e5383b", width: 0.01, points: [0, 0, 1, 1] };
const PEN2 = { ...PEN, color: "#3a86ff" };
const [A, B, C, D, E] = [pic(1), pic(2), pic(3), pic(4), pic(5)];

function copy<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }

function gallery(...slots: Partial<Slot>[]): Row {
  const row: Row = { id: "r1", status: "todo", visualText: "", audioText: "", imageRef: null };
  setRowSlots(row, slots.map(slot => ({ ref: null, links: [], name: "", ...slot })));
  return row;
}

function edited(base: Row, edit: (row: Row) => unknown): Row {
  const row = copy(base);
  assert.notEqual(edit(row), false);
  return row;
}

function addLink(row: Row, at: number, link: VideoLink): void {
  setRowSlots(row, rowSlots(row).map((slot, i) => i === at ? { ...slot, links: [...slot.links, link] } : slot));
}

function rename(row: Row, at: number, name: string): void {
  setRowSlots(row, rowSlots(row).map((slot, i) => i === at ? { ...slot, name } : slot));
}

function merge(base: Row | null, mine: Row, theirs: Row): { row: Row; conflicts: MergeConflict[] } {
  const before = JSON.stringify([base, mine, theirs]);
  const side = (row: Row | null) => row && { rows: [row] };
  const conflicts: MergeConflict[] = [];
  const rows = mergeRows(side(base), { rows: [mine] }, { rows: [theirs] }, {
    text: textMergeContext(fakeDecoder([]).decode, side(base), { rows: [mine] }, { rows: [theirs] }), conflicts,
    stats: { rowsFromThem: 0, rowsFromMe: 0, rowsAddedByMe: 0, rowsAddedByThem: 0 }, clock: fixedClock, editor: () => EDITOR
  });
  assert.equal(JSON.stringify([base, mine, theirs]), before, "the copies are not changed");
  return { row: rows[0] as Row, conflicts };
}

const shown = (row: Row) => rowSlots(row).map(slot => [slot.ref?.sha256 ?? null, slot.links.map(link => videoLinkKey(link) + (link.poster ? "*" : ""))]);
const item = (ref: { sha256: string } | null, ...links: VideoLink[]) => [ref?.sha256 ?? null, links.map(link => videoLinkKey(link) + (link.poster ? "*" : ""))];

function bothWays(base: Row | null, left: Row, right: Row, check: (result: ReturnType<typeof merge>, mine: Row) => void): void {
  check(merge(base, left, right), left);
  check(merge(base, right, left), right);
}

const STRIP = () => gallery({ ref: A, name: "a.png" }, { ref: B, links: [video("take")] }, { ref: C, name: "c.png" });
const toCover = (at: number) => (row: Row) => moveGallerySlot(row, at, 0);

test("a link added to a video stays with it when the other copy makes that video the cover", () => {
  bothWays(STRIP(), edited(STRIP(), toCover(1)), edited(STRIP(), row => addLink(row, 1, url("more"))), ({ row, conflicts }) => {
    assert.deepEqual(shown(row), [item(B, video("take"), url("more")), item(A), item(C)]);
    assert.deepEqual(conflicts, []);
  });
});

test("a link deleted in one copy does not come back when the other copy changes the cover", () => {
  const base = gallery({ ref: A }, { ref: B, links: [video("take"), url("gone"), url("kept")] });
  bothWays(base, edited(base, toCover(1)), edited(base, row => removeGalleryLink(row, 1, videoLinkKey(url("gone")))), ({ row, conflicts }) => {
    assert.deepEqual(shown(row), [item(B, video("take"), url("kept")), item(A)]);
    assert.deepEqual(conflicts, []);
  });
});

test("a cover change keeps the other copy's added, removed, renamed, reordered and drawn-on items", () => {
  const cover = edited(STRIP(), toCover(1));
  const edits: Record<string, [(row: Row) => unknown, (row: Row) => void]> = {
    added: [row => addGalleryPicture(row, D, "d.png"), row => assert.deepEqual(shown(row), [item(B, video("take")), item(A), item(C), item(D)])],
    removed: [row => removeGallerySlot(row, 2), row => assert.deepEqual(shown(row), [item(B, video("take")), item(A)])],
    "old cover removed": [row => removeGallerySlot(row, 0), row => assert.deepEqual(shown(row), [item(B, video("take")), item(C)])],
    renamed: [row => { rename(row, 0, "Wide"); }, row => assert.deepEqual(rowSlots(row).map(slot => slot.name), ["", "Wide", "c.png"])],
    reordered: [row => moveGallerySlot(row, 2, 1), row => assert.deepEqual(shown(row)[0], item(B, video("take")))],
    drawn: [row => annotateGallerySlot(row, 0, D, A, [PEN]), row => {
      assert.deepEqual(shown(row), [item(B, video("take")), item(D), item(C)]);
      assert.deepEqual(rowSlots(row)[1]?.annotation, { imageRef: A, marks: [PEN] });
      assert.equal(rowSlots(row)[1]?.name, "a.png");
    }],
    file: [row => addGalleryFile(row, { name: "notes.pdf", size: 4 }), row => {
      assert.deepEqual(rowSlots(row).flatMap(slot => slot.links).filter(link => link.name === "notes.pdf").length, 1);
    }]
  };
  for (const [name, [edit, check]] of Object.entries(edits)) {
    bothWays(STRIP(), cover, edited(STRIP(), edit), ({ row, conflicts }) => {
      check(row);
      assert.deepEqual(conflicts, [], name);
    });
  }
});

test("a drawing in one copy and a new link on the same picture in the other are one item", () => {
  const drawn = edited(STRIP(), row => annotateGallerySlot(row, 2, D, C, [PEN]));
  bothWays(STRIP(), drawn, edited(STRIP(), row => { addLink(row, 2, url("source")); moveGallerySlot(row, 2, 0); }), ({ row, conflicts }) => {
    assert.deepEqual(shown(row), [item(D, url("source")), item(A), item(B, video("take"))]);
    assert.deepEqual(rowSlots(row)[0]?.annotation?.marks, [PEN]);
    assert.deepEqual(conflicts, []);
  });
});

const NAME_CHANGES = [["renamed", "old.png", "New name"], ["added", "", "New name"], ["removed", "old.png", ""]] as const;

for (const [change, before, after] of NAME_CHANGES) for (const at of [0, 1, 2]) {
  test("a name " + change + " in only one copy wins on picture " + (at + 1), () => {
    const base = gallery({ ref: A }, { ref: B, links: [video("take")] }, { ref: C });
    rename(base, at, before);
    const named = edited(base, row => rename(row, at, after));
    const elsewhere = edited(base, row => { row.status = "ready"; });
    const added = edited(base, row => addGalleryPicture(row, D, "d.png"));
    const names = (row: Row) => rowSlots(row).map(slot => slot.name);
    const expected = ["", "", ""].map((_, i) => i === at ? after : "");
    for (const other of [base, elsewhere]) bothWays(base, named, other, ({ row, conflicts }) => {
      assert.deepEqual(names(row), expected);
      assert.deepEqual(conflicts, []);
    });
    bothWays(base, named, added, ({ row, conflicts }) => {
      assert.deepEqual(names(row), [...expected, "d.png"]);
      assert.deepEqual(conflicts, []);
    });
  });

  test("a name " + change + " on picture " + (at + 1) + " keeps the beat the other copy deleted", () => {
    const base = gallery({ ref: A }, { ref: B, links: [video("take")] }, { ref: C });
    rename(base, at, before);
    const named = edited(base, row => rename(row, at, after));
    for (const [mine, theirs] of [[[named], []], [[], [named]]] as [Row[], Row[]][]) {
      const kept = mergeRows({ rows: [base] }, { rows: mine }, { rows: theirs }, {
        text: textMergeContext(fakeDecoder([]).decode, { rows: [base] }, { rows: mine }, { rows: theirs }), conflicts: [],
        stats: { rowsFromThem: 0, rowsFromMe: 0, rowsAddedByMe: 0, rowsAddedByThem: 0 }, clock: fixedClock, editor: () => EDITOR
      });
      assert.deepEqual(kept.map(row => rowSlots(row as Row)[at]?.name), [after]);
    }
  });
}

test("two different names for one picture keep one and put the other on the existing card", () => {
  for (const at of [0, 2]) {
    bothWays(STRIP(), edited(STRIP(), row => { rename(row, at, "Left"); }), edited(STRIP(), row => { rename(row, at, "Right"); }), ({ row, conflicts }, mine) => {
      const ref = at ? C : A, name = rowSlots(mine)[at]?.name;
      assert.deepEqual(conflicts, [{ rowId: "r1", field: "imageRef", mine: ref, theirs: ref, name }]);
      assert.deepEqual([rowSlots(row)[at]?.name, name].sort(), ["Left", "Right"]);
    });
  }
  const moved = edited(STRIP(), row => { rename(row, 2, "Left"); moveGallerySlot(row, 2, 0); });
  bothWays(STRIP(), moved, edited(STRIP(), row => { rename(row, 2, "Right"); }), ({ conflicts }) => assert.equal(conflicts.length, 1));
});

test("two copies that choose different covers keep every item, and mine is on the card", () => {
  const left = edited(STRIP(), toCover(1)), right = edited(STRIP(), toCover(2));
  bothWays(STRIP(), left, right, ({ row, conflicts }, mine) => {
    assert.deepEqual(rowSlots(row)[0]?.ref, (mine === left ? right : left).imageRef);
    assert.deepEqual(shown(row).sort(), [item(A), item(B, video("take")), item(C)].sort());
    assert.deepEqual(conflicts.map(one => one.mine), [mine.imageRef]);
  });
});

test("two replacements for the cover keep the losing picture's name and drawing in the gallery", () => {
  const base = gallery({ ref: A, name: "a.png", links: [url("source")] });
  const left = edited(base, row => replaceGalleryPicture(row, 0, B, "b.png") && annotateGallerySlot(row, 0, D, B, [PEN]));
  bothWays(base, left, edited(base, row => replaceGalleryPicture(row, 0, C, "c.png")), ({ row, conflicts }, mine) => {
    assert.deepEqual(rowSlots(row).map(slot => slot.name).sort(), ["b.png", "c.png"]);
    assert.deepEqual(rowSlots(row).find(slot => slot.name === "b.png")?.annotation?.marks, [PEN]);
    assert.deepEqual(rowSlots(row)[0]?.links, [url("source")]);
    assert.deepEqual(conflicts.map(one => one.mine), [mine.imageRef]);
  });
});

test("a cover removed in one copy and edited in the other stays", () => {
  const removed = edited(STRIP(), row => removeGallerySlot(row, 0));
  const edits: ((row: Row) => unknown)[] = [
    row => { rename(row, 0, "Wide"); }, row => { addLink(row, 0, url("more")); },
    row => annotateGallerySlot(row, 0, D, A, [PEN]), row => replaceGalleryPicture(row, 0, D, "d.png")
  ];
  for (const edit of edits) {
    const kept = edited(STRIP(), edit), cover = rowSlots(kept)[0];
    bothWays(STRIP(), removed, kept, ({ row }) => {
      assert.deepEqual(rowSlots(row).find(slot => slot.ref?.sha256 === cover?.ref?.sha256), cover);
      assert.equal(rowSlots(row).length, 3);
    });
  }
  const only = gallery({ ref: A, name: "a.png" });
  const { row, conflicts } = merge(only, gallery(), edited(only, one => { rename(one, 0, "Wide"); }));
  assert.equal(row.imageName, "Wide");
  assert.deepEqual(conflicts, [{ rowId: "r1", field: "imageRef", mine: null, theirs: A }]);
  bothWays(STRIP(), removed, copy(STRIP()), result => assert.deepEqual(shown(result.row), shown(removed)));
});

test("a links-only cover turned into a video takes the other copy's file move, links and deletions", () => {
  const take = (path: string): VideoLink => ({ name: "take.mp4", size: 3, location: { kind: "path", path } });
  const base = gallery({ links: [take("C:\\old\\take.mp4"), url("kept")] });
  const promoted = edited(base, row => {
    addGalleryVideo(row, take("C:\\old\\take.mp4"), D);
    addGalleryPicture(row, E, "other.png");
  });
  const edits: [(row: Row) => unknown, (links: VideoLink[]) => void][] = [
    [row => { row.imageLinks = [{ name: "take.mp4", size: 3, location: { kind: "bundled", name: "take.mp4" } }, url("kept")]; },
      links => assert.deepEqual(links.find(link => link.name)?.location, { kind: "bundled", name: "take.mp4" })],
    [row => { addLink(row, 0, url("second")); }, links => assert.ok(links.some(link => link.href === url("second").href))],
    [row => removeGalleryLink(row, 0, videoLinkKey(url("kept"))), links => assert.ok(!links.some(link => link.href))]
  ];
  for (const [edit, check] of edits) {
    bothWays(base, promoted, edited(base, edit), ({ row, conflicts }) => {
      const [cover, other] = rowSlots(row);
      assert.deepEqual([cover?.ref, other?.ref, other?.links], [D, E, []]);
      assert.ok(cover?.links.find(link => link.name)?.poster);
      check(cover?.links ?? []);
      assert.deepEqual(conflicts, []);
    });
  }
});

test("a links-only cover filled with a picture keeps its link edits when a new video reuses one of its links", () => {
  const base = gallery({ links: [url("shared"), url("kept")] }, { ref: B });
  const filled = edited(base, row => {
    addGalleryPicture(row, A, "Former cover");
    addGalleryVideo(row, url("shared"), D);
    return moveGallerySlot(row, 2, 0);
  });
  bothWays(base, filled, edited(base, row => { addLink(row, 0, url("added")); }), ({ row }) => {
    assert.deepEqual(shown(row), [item(D, video("shared")), item(A, url("shared"), url("kept"), url("added")), item(B)]);
  });
  bothWays(base, filled, edited(base, row => removeGalleryLink(row, 0, videoLinkKey(url("shared")))), ({ row }) => {
    assert.deepEqual(shown(row), [item(D, video("shared")), item(A, url("kept")), item(B)]);
  });
});

test("links added to an empty beat join the cover the other copy added", () => {
  bothWays(gallery(), gallery({ links: [url("source")] }), gallery({ ref: A, name: "a.png" }, { ref: B }), ({ row }) => {
    assert.deepEqual(shown(row), [item(A, url("source")), item(B)]);
  });
});

test("a file as the cover stays beside a picture the other copy adds, and stays deleted when only one copy had it", () => {
  const file = { name: "notes.pdf", size: 4 }, other = { name: "budget.xlsx", size: 9 };
  const base = gallery({ links: [file] });
  bothWays(base, edited(base, row => addGalleryPicture(row, A, "a.png")), edited(base, row => addGalleryFile(row, other)), ({ row }) => {
    assert.deepEqual([row.imageRef, row.imageLinks], [A, [file, other]]);
  });
  bothWays(base, edited(base, row => addGalleryPicture(row, A, "a.png")), edited(base, row => removeGalleryLink(row, 0, videoLinkKey(file))), ({ row }) => {
    assert.deepEqual([row.imageRef, row.imageLinks], [A, undefined]);
  });
});

test("one image as a picture and as two videos' thumbnail stays three items, each with its own edits", () => {
  const base = gallery({ ref: A, name: "still.png" }, { ref: A, links: [video("t10")] }, { ref: A, links: [video("t20")] });
  bothWays(base, edited(base, toCover(2)), edited(base, row => { addLink(row, 1, url("first")); rename(row, 0, "Still"); }), ({ row, conflicts }) => {
    assert.deepEqual(shown(row), [item(A, video("t20")), item(A), item(A, video("t10"), url("first"))]);
    assert.equal(rowSlots(row)[1]?.name, "Still");
    assert.deepEqual(conflicts, []);
  });
});

test("an older gallery with one picture twice merges without losing either copy's edit", () => {
  const base: Row = { ...gallery({ ref: A, links: [video("take")] }), moreImages: [{ imageRef: B, links: [video("take")] }, { imageRef: C }, { imageRef: C }] };
  const left = copy(base), right = copy(base);
  (left.moreImages as { links?: VideoLink[] }[])[0]?.links?.push(url("left"));
  (right.moreImages as { name?: string }[])[2] = { ...(right.moreImages as object[])[2], name: "Right" };
  bothWays(base, left, right, ({ row }) => {
    assert.ok(rowSlots(row).some(slot => slot.links.some(link => link.href === url("left").href)));
    assert.ok(rowSlots(row).some(slot => slot.name === "Right"));
    assert.deepEqual([...new Set(rowSlots(row).map(slot => slot.ref?.sha256))].sort(), [A, B, C].map(ref => ref.sha256));
  });
});

test("without a shared earlier copy both galleries stay whole", () => {
  bothWays(null, STRIP(), gallery({ ref: D, name: "d.png" }, { ref: B, links: [video("take"), url("more")] }), ({ row, conflicts }, mine) => {
    assert.deepEqual(new Set(rowSlots(row).map(slot => slot.ref?.sha256)), new Set([A, B, C, D].map(ref => ref.sha256)));
    assert.deepEqual(rowSlots(row).find(slot => slot.ref?.sha256 === B.sha256)?.links, [video("take"), url("more")]);
    assert.deepEqual(conflicts.map(one => one.mine), [mine.imageRef]);
  });
});

function seeded(seed: number): (below: number) => number {
  let state = (seed * 2654435761) >>> 0 || 1;
  return below => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state >>> 8) / 16777216 * below);
  };
}

function slotKey(slot: Slot): string { return galleryItemKey({ imageRef: slot.ref, links: slot.links }); }

interface Facts { pictures: Set<string>; links: Set<string>; names: Set<string>; marks: Set<string> }

function factsOf(row: Row | null, conflicts: readonly MergeConflict[] = []): Facts {
  const slots = row ? rowSlots(row) : [];
  const facts: Facts = {
    pictures: new Set(slots.flatMap(slot => slot.ref ? [slot.ref.sha256] : [])),
    links: new Set(slots.flatMap(slot => slot.links.map(videoLinkKey))),
    names: new Set(slots.flatMap(slot => slot.name ? [slot.name] : [])),
    marks: new Set(slots.flatMap(slot => slot.annotation ? [JSON.stringify(slot.annotation)] : []))
  };
  for (const conflict of conflicts) {
    const ref = conflict.mine as { sha256: string } | null;
    if (conflict.name !== undefined) facts.names.add(conflict.name);
    else if (ref) facts.pictures.add(ref.sha256);
  }
  return facts;
}

function randomEdit(pick: (below: number) => number, row: Row, tag: string): void {
  const count = rowSlots(row).length, at = pick(Math.max(1, count)), slot = rowSlots(row)[at];
  switch (pick(12)) {
    case 0: addGalleryPicture(row, pic(100 + pick(8)), "picture " + tag); break;
    case 1: addGalleryVideo(row, url("video " + pick(6)), pick(2) ? pic(200 + pick(4)) : null); break;
    case 2: addGalleryFile(row, { name: "file " + pick(4) + ".pdf", size: 1 }); break;
    case 3: case 4: if (slot) addLink(row, at, url("link " + tag)); else setRowSlots(row, [{ ref: null, links: [url("link " + tag)], name: "" }]); break;
    case 5: if (slot?.links.length) removeGalleryLink(row, at, videoLinkKey(slot.links[pick(slot.links.length)])); break;
    case 6: removeGallerySlot(row, at); break;
    case 7: case 8: moveGallerySlot(row, at, 0); break;
    case 9: if (slot?.ref) rename(row, at, "name " + tag); break;
    case 10: if (slot?.ref) annotateGallerySlot(row, at, pic(1000 + pick(100000)), slot.annotation?.imageRef ?? slot.ref, [pick(2) ? PEN : PEN2]); break;
    case 11:
      if (slot?.ref) replaceGalleryPicture(row, at, pic(300 + pick(50)), "replacement " + tag);
      else if (slot?.links[0]) setVideoThumbnail(row, videoLinkKey(slot.links[0]), pic(400 + pick(50)));
  }
}

test("seeded galleries: nothing either copy has, and the other did not delete, goes without a conflict", () => {
  const seen = { conflicts: 0, covers: 0, linksOnly: 0, deleted: 0, noBase: 0, placed: 0, gone: 0 };
  for (let seed = 1; seed <= 2500; seed++) {
    const pick = seeded(seed), base = gallery(...(pick(4) ? [] : [{ links: [url("video 1"), url("first")] }]));
    if (!rowSlots(base)[0]?.ref && rowSlots(base).length) seen.linksOnly++;
    for (let i = pick(7); i > 0; i--) randomEdit(pick, base, "base " + i);
    const copies = ["left", "right"].map(side => {
      const row = copy(base);
      for (let i = pick(5); i > 0; i--) randomEdit(pick, row, side + " " + i);
      return row;
    }) as [Row, Row];
    const from = pick(10) ? base : null, root = factsOf(from);
    if (!from) seen.noBase++;
    if (copies.some(row => JSON.stringify(row.imageRef) !== JSON.stringify(base.imageRef))) seen.covers++;
    const results = [merge(from, copies[0], copies[1]), merge(from, copies[1], copies[0])];
    for (const { row, conflicts } of results) {
      if (conflicts.length) seen.conflicts++;
      const kept = factsOf(row, conflicts);
      const drawnOver = new Set(rowSlots(row).flatMap(slot => slot.annotation ? [slot.annotation.imageRef.sha256] : []));
      copies.forEach((side, i) => {
        const has = factsOf(side), other = factsOf(copies[1 - i] as Row);
        for (const kind of ["pictures", "links", "marks", "names"] as const) {
          for (const value of has[kind]) {
            if (root[kind].has(value) && !other[kind].has(value)) { seen.deleted++; continue; }
            assert.ok(kept[kind].has(value) || (kind === "pictures" && drawnOver.has(value)),
              "seed " + seed + " lost " + kind + " " + value + "\n" + JSON.stringify({ from, copies, row, conflicts }, null, 1));
          }
        }
      });
      const slots = rowSlots(row), rootSlots = from ? rowSlots(from) : [];
      copies.forEach((side, i) => {
        const other = factsOf(copies[1 - i] as Row);
        for (const slot of rowSlots(side)) {
          const id = slotKey(slot), shared = id && rowSlots(copies[1 - i] as Row).some(one => slotKey(one) === id);
          const same = shared && slots.find(one => slotKey(one) === id);
          for (const link of same ? slot.links.filter(one => one.href && !root.links.has(videoLinkKey(one))) : []) {
            assert.ok(same && same.links.some(one => one.href === link.href), "seed " + seed + ": " + link.href + " left its item" + JSON.stringify({ from: from && shown(from), copies: copies.map(shown), row: shown(row) }));
            seen.placed++;
          }
        }
        for (const link of root.links) {
          const holders = rowSlots(side).filter(slot => slot.links.some(one => videoLinkKey(one) === link));
          if (other.links.has(link) || !holders.length || !holders.every(slot => rootSlots.some(one => JSON.stringify(one) === JSON.stringify(slot)))) continue;
          assert.ok(!kept.links.has(link), "seed " + seed + ": " + link + " came back" + JSON.stringify({ from: from && shown(from), copies: copies.map(shown), row: shown(row) }));
          seen.gone++;
        }
      });
      assert.deepEqual(foldGallerySlots(slots).map(slot => [slot.ref, slot.name, slot.links]), slots.map(slot => [slot.ref, slot.name, slot.links]),
        "seed " + seed + ": reopening the merged gallery changes nothing");
    }
    const [one, two] = results.map(result => factsOf(result.row, result.conflicts)) as [Facts, Facts];
    for (const kind of ["pictures", "links", "marks", "names"] as const) {
      assert.deepEqual([...one[kind]].sort(), [...two[kind]].sort(), "seed " + seed + ": swapping the copies changes the " + kind + JSON.stringify({ from: from && shown(from), copies: copies.map(shown), results: results.map(result => [shown(result.row), result.conflicts]) }));
    }
    if (from) {
      for (const side of copies) {
        for (const { row, conflicts } of [merge(from, side, copy(from)), merge(from, copy(from), side)]) {
          assert.deepEqual([shown(row).map(slot => [slot[0], [...slot[1] as string[]].sort()]), factsOf(row).names, factsOf(row).marks, conflicts],
            [shown(side).map(slot => [slot[0], [...slot[1] as string[]].sort()]), factsOf(side).names, factsOf(side).marks, []], "seed " + seed + ": one copy's changes are taken as they are");
        }
      }
    }
  }
  for (const [what, count] of Object.entries(seen)) assert.ok(count > 200, what + " covered only " + count + " times");
});

test("a merge of equal or unchanged galleries changes nothing", () => {
  for (const row of [STRIP(), gallery(), gallery({ links: [url("a"), { name: "notes.pdf", size: 1 }] })]) {
    const result = merge(copy(row), copy(row), copy(row));
    assert.deepEqual(result, { row, conflicts: [] });
  }
});
