import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import type { NativeGalleryAction } from "../../../../src/adapters/collab/native/gallery-commands.ts";
import { galleryComponentId, nativeGalleryInventory, ownedGalleryFields } from "../../../../src/adapters/collab/native/gallery-ownership.ts";
import { removeNativeRows } from "../../../../src/adapters/collab/native/structure-commands.ts";
import { attachToGallery } from "../../../../src/application/commands/clipboard.ts";
import { projectSharedGalleryFields } from "../../../../src/core/collab/projection/fields.ts";
import {
  addGalleryFile, addGalleryPicture, addGalleryVideo, annotateGallerySlot, isOtherFileLink, moveGallerySlot,
  removeGalleryLink, removeGallerySlot, replaceGalleryPicture, rowSlots, setVideoThumbnail, videoLinkKey
} from "../../../../src/core/document/gallery.ts";
import { open, visibleSnapshot, seed } from "./gallery-harness.ts";

type Copy = ReturnType<typeof open>;
type View = ReturnType<Copy["view"]>;
const image = (n: number) => ({ sha256: n.toString(16).padStart(64, "0"), width: 1, height: 1, mime: "image/png" });
const picture = (n: number) => ({ imageRef: image(n) });
const link = (n: number) => ({ href: "https://example.test/" + n });
const video = (n: number) => ({ ...link(n), poster: true });
const actions = ["add", "video", "batch", "file", "replace", "replace", "thumbnail", "annotate", "clear", "remove",
  "unlink", "move", "location", "join", "split", "undo", "redo", "beat-remove", "deliver", "packet", "sync"] as const;

function randomSource(start: number) {
  let state = start;
  function random(n: number) {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  }
  function shuffle<T>(input: Iterable<T>) {
    const entries = [...input];
    for (let i = entries.length - 1; i > 0; i--) {
      const j = random(i + 1);
      [entries[i], entries[j]] = [entries[j] as T, entries[i] as T];
    }
    return entries;
  }
  return { random, shuffle };
}

function fields(view: View) {
  return projectSharedGalleryFields({ imageRef: null }, view.tiles.map(tile => structuredClone({ ...tile.item })));
}

function standalone(view: View, action: NativeGalleryAction, at: number, li: number, to: number) {
  const row = fields(view), tile = view.tiles[at]?.item;
  switch (action.kind) {
    case "add": for (const p of action.pictures) addGalleryPicture(row, p.ref, p.name); break;
    case "video": if (addGalleryVideo(row, action.link, action.thumbnail) < 0) return; break;
    case "file": if (addGalleryFile(row, action.link) < 0) return; break;
    case "batch": return { row, report: attachToGallery(row, action.attachments) };
    case "replace": if (!replaceGalleryPicture(row, at, action.ref, action.name)) return; break;
    case "thumbnail": {
      const poster = tile?.links?.find(l => l.poster);
      if (!poster || !setVideoThumbnail(row, videoLinkKey(poster), action.ref)) return;
      break;
    }
    case "clear":
    case "annotate": {
      const original = tile?.annotation?.imageRef ?? tile?.imageRef;
      if (!annotateGallerySlot(row, at, action.kind === "annotate" ? action.flat : null, original,
        action.kind === "annotate" ? action.marks : [])) return;
      break;
    }
    case "move": {
      const cover = view.tiles[0]?.item;
      if (!moveGallerySlot(row, at, to)) return;
      // why: #2184 drops a links-only cover when moved off the head. The shared command must not delete those links.
      if ((!at || !to) && !cover?.imageRef && !cover?.links?.some(l => l.poster) &&
          cover?.links?.some(l => !isOtherFileLink(l))) return "loose";
      break;
    }
    case "remove": if (!removeGallerySlot(row, at)) return; break;
    case "unlink": {
      const item = tile?.links?.[li];
      if (!item || !removeGalleryLink(row, at, videoLinkKey(item))) return;
      break;
    }
    case "location": {
      const item = rowSlots(row)[at]?.links[li];
      if (!item || item.href) return;
      item.location = action.location;
      break;
    }
  }
  return { row };
}

function history(number: number, stats: { steps: number; checked: number; syncs: number; loose: number; retained: number; owners: number }) {
  const { random, shuffle } = randomSource(number);
  const initial = seed({ ...picture(1), imageLinks: [video(1), link(7)] }, { ...picture(2), imageLinks: [video(1)] },
    { imageLinks: [link(8), { name: "notes.pdf", size: 21 }] }, picture(3), { ...picture(4), moreImages: [picture(5)] },
    { imageLinks: [video(2)] }, {}, {});
  const a = open(initial, number % 2 ? 35 : 1295), b = open(initial, number % 2 ? 1295 : 35);
  const packets: Uint8Array[] = [];
  function edit(copy: Copy, beat: string, key: object, action: NativeGalleryAction) {
    const touched = new Set<string>();
    function collect(events: unknown[]) {
      for (const event of events) if (event instanceof Y.YMapEvent) {
        for (const name of event.keysChanged) if (typeof name === "string" && name.startsWith("g:")) {
          touched.add(galleryComponentId(name, event.target.get(name)));
        }
      }
    }
    const { beats } = copy.script.roots;
    beats.observeDeep(collect);
    try {
      const result = copy.edit(key, action);
      if (result.kind === "written") {
        const items = nativeGalleryInventory(copy.script);
        for (const id of touched) {
          assert.equal(items.get(id)?.owner, beat, action.kind + " owner of " + id);
          stats.owners++;
        }
      }
      return result;
    } finally { beats.unobserveDeep(collect); }
  }
  for (const copy of [a, b]) copy.script.doc.on("update", (packet, origin) => {
    if (origin !== "remote") packets.push(packet);
  });
  function deliver(from: Copy, to: Copy) {
    Y.applyUpdate(to.script.doc, Y.encodeStateAsUpdate(from.script.doc), "remote");
  }
  function sync() {
    const copies = random(2) ? [b, a] as const : [a, b] as const;
    deliver(copies[0], copies[1]);
    deliver(copies[1], copies[0]);
    const expected = visibleSnapshot(a.script);
    assert.deepEqual(visibleSnapshot(b.script), expected);
    for (const { script } of copies) {
      const doc = new Y.Doc(), beats = doc.getMap<Y.Map<unknown>>("beats");
      try {
        for (const [id, record] of shuffle(script.roots.beats)) beats.set(id, new Y.Map(shuffle(record)));
        assert.deepEqual(visibleSnapshot({ ...script, roots: { ...script.roots, beats } }), expected);
      } finally { doc.destroy(); }
    }
    stats.syncs++;
  }
  let step = -1;
  try {
    if (number >= 932001 && number % 10 === 3) {
      for (const copy of [a, b]) {
        assert.equal(edit(copy, "H", copy.view("H").append, { kind: "video", link: video(1), thumbnail: image(1) }).kind, "written");
      }
      const first = a.view("H").tiles[0];
      assert.ok(first);
      assert.equal(edit(a, "H", first.target, { kind: "replace", ref: image(2), name: "" }).kind, "written");
      sync();
      const extra = a.view("H").tiles.find(t => !t.item.links?.some(l => l.poster));
      assert.ok(extra);
      assert.equal(edit(a, "H", extra.target, { kind: "replace", ref: image(3), name: "extra" }).kind, "written");
      sync();
    }
    if ((number - 917001) % 3 === 0) {
      a.join();
      assert.equal(removeNativeRows(b.script, ["A"]).kind, "written");
      deliver(a, b);
      const bare = b.view("B").tiles.find(tile => tile.item.links?.some(l => l.poster));
      assert.ok(bare);
      assert.equal(edit(b, "B", bare.target, { kind: "thumbnail", ref: image(6) }).kind, "written");
      assert.equal(a.undo.undo().kind, "written");
      sync();
    }
    for (step = 0; step < 176; step++) {
      const side = random(2), c = side ? b : a, peer = side ? a : b;
      const rows = c.script.reader.rows();
      if (!rows.length) break;
      const index = random(rows.length), row = rows[index];
      assert.ok(row);
      const view = c.view(row.id);
      assert.equal(view.diagnostic, undefined);
      const at = random(view.tiles.length || 1), tile = view.tiles[at], n = 1 + random(9), kind = actions[random(actions.length)];
      const li = tile?.links.length ? random(tile.links.length) : 0, to = view.tiles.length ? random(view.tiles.length) : 0;
      const path = "/peer/" + side + "/" + step;
      let action: NativeGalleryAction | undefined;
      switch (kind) {
        case "add": action = { kind, pictures: [{ ref: image(n), name: "é🙂 " + n }] }; break;
        case "video": action = { kind, link: video(1 + random(3)), thumbnail: random(2) ? image(n) : null }; break;
        case "file": action = { kind, link: { name: "notes" + random(3) + ".pdf", size: 21,
          location: { kind: "path", path: path + ".pdf" } } }; break;
        case "batch": action = { kind, attachments: [
          { kind: "videoFile", name: "clip" + random(3) + ".mov", size: 44, path: path + ".mov", poster: image(n), duration: 2 + step },
          { kind: "image", ref: image(1 + random(9)), name: "batch" }, { kind: "video", href: link(1 + random(3)).href },
          { kind: "file", name: "notes" + random(3) + ".pdf", size: 21, path: path + ".pdf" }
        ] }; break;
        case "replace": action = { kind, ref: image(n), name: "replace" }; break;
        case "thumbnail": action = { kind, ref: image(n) }; break;
        case "annotate": action = { kind, flat: image(20 + n),
          marks: [{ kind: "text", color: "#111111", size: 0.1, x: 0.2, y: 0.3, text: "é🙂" }] }; break;
        case "clear": case "remove": case "unlink": action = { kind }; break;
        case "move": if (tile) action = { kind, to: view.tiles[to]?.target ?? {} }; break;
        case "location": action = { kind, location: { kind: "path", path: "/moved/" + step + ".pdf" } }; break;
        case "join": {
          const upper = rows[index - 1]?.members.at(-1);
          if (upper) c.join(row.id, upper);
          break;
        }
        case "split": {
          const joined = rows.flatMap(r => r.members.slice(1));
          if (joined.length) c.split(joined[random(joined.length)]);
          break;
        }
        case "beat-remove":
          if (rows.length > 3) {
            c.undo.stopCapturing();
            removeNativeRows(c.script, [row.id]);
            c.undo.stopCapturing();
          }
          break;
        case "undo": case "redo": c.undo[kind](); break;
        case "deliver": deliver(c, peer); break;
        case "packet": {
          const packet = packets.length && packets[random(packets.length)];
          if (packet) Y.applyUpdate(peer.script.doc, packet, "remote");
          break;
        }
        case "sync": sync(); break;
      }
      stats.steps++;
      if (!action || row.members.length !== 1) continue;
      const key = ["add", "video", "file", "batch"].includes(action.kind) ? view.append :
        action.kind === "unlink" || action.kind === "location" ? tile?.links[li] : tile?.target;
      if (!key) continue;
      const expected = standalone(view, action, at, li, to);
      const result = edit(c, row.id, key, action);
      if (expected === "loose") {
        stats.loose++;
        assert.equal(result.kind, "refused");
      } else if (expected) {
        assert.notEqual(result.kind, "refused", action.kind);
        assert.deepEqual(fields(c.view(row.id)), expected.row, action.kind + " row mismatch");
        assert.deepEqual(result.report, expected.report);
        stats.checked++;
      }
    }
    sync();
    const rows = a.script.reader.rows().filter(row => row.members.length === 1);
    const row = rows.find(r => a.items(r.id).some(item => item.imageRef));
    if (!row) return;
    const view = a.view(row.id), at = view.tiles.findIndex(t => t.item.imageRef);
    const tile = view.tiles[at];
    assert.ok(tile);
    const records = new Set(ownedGalleryFields(a.script, row.id).records.values());
    const other = rows.find(r => {
      const record = a.script.roots.beats.get(r.id);
      return r !== row && record && !records.has(record);
    });
    if (!other) return;
    const addition = { kind: "add", pictures: [{ ref: image(100), name: "peer" }] } as const;
    assert.equal(edit(b, other.id, b.view(other.id).append, addition).kind, "written");
    deliver(b, a);
    assert.deepEqual(fields(a.view(row.id)), fields(view));
    const action = { kind: "replace", ref: image(101), name: "retained" } as const;
    const expected = standalone(view, action, at, 0, 0);
    assert.ok(expected && expected !== "loose");
    assert.equal(edit(a, row.id, tile.target, action).kind, "written");
    assert.deepEqual(fields(a.view(row.id)), expected.row);
    stats.retained++;
    sync();
  } catch (error) {
    throw new Error("Gallery seed " + number + ", step " + step, { cause: error });
  } finally { a.close(); b.close(); initial.doc.destroy(); }
}

test("accepted gallery actions agree through deliveries and Undo", { timeout: 3600000 }, t => {
  const stats = { steps: 0, checked: 0, syncs: 0, loose: 0, retained: 0, owners: 0 };
  const count = Number(process.env.GALLERY_HISTORIES ?? 0);
  const seeds = process.env.GALLERY_SEEDS?.split(",").map(Number) ?? (count ? Array.from({ length: count }, (_, i) => 917001 + i) :
    [917213, 917339, 917392, 917498, 918102, 918306, 918922, 921023, 921686, 932083, 933163, 933473, 933673, 933963, 934633]);
  const failures: unknown[] = [];
  for (const number of seeds) {
    try { history(number, stats); }
    catch (error) {
      t.diagnostic(String(error) + " " + String((error as Error).cause).split("\n")[0]);
      failures.push(error);
    }
  }
  t.diagnostic(JSON.stringify({ histories: seeds.length, ...stats }));
  if (failures.length) throw new AggregateError(failures, "Gallery histories failed");
});
