import assert from "node:assert/strict";
import { nativeGalleryEncoder } from "../../../../src/adapters/collab/native/gallery-items.ts";
import { nativeGalleryInventory, ownedGalleryFields } from "../../../../src/adapters/collab/native/gallery-inventory.ts";
import { withNativeGalleryOwnership } from "../../../../src/adapters/collab/native/gallery-ownership.ts";
import { nativeGalleryView } from "../../../../src/adapters/collab/native/gallery-view.ts";
import { openNativeGalleryCommands } from "../../../../src/adapters/collab/native/gallery-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { openNativeUndo } from "../../../../src/adapters/collab/native/undo-commands.ts";
import { convertedScript, joinedScript } from "./helpers.ts";
import { join, structureScript, unjoin } from "./structure-harness.ts";

export function seed(...rows: Record<string, unknown>[]) {
  const ids = rows.map((_, i) => String.fromCharCode(65 + i));
  const script = convertedScript(structureScript(Object.fromEntries(ids.map(id => [id, id]))));
  script.roots.meta.set("format", 2);
  const encode = nativeGalleryEncoder(script.doc);
  for (const [i, id] of ids.entries()) {
    const record = script.roots.beats.get(id);
    assert.ok(record);
    record.delete("gallery");
    for (const [key, value] of encode(rows[i] ?? {})) record.set(key, value);
  }
  return script;
}

export function open(initial: NativeScript, client: number) {
  const script = withNativeGalleryOwnership(joinedScript(initial, client));
  const undo = openNativeUndo(script);
  const gallery = openNativeGalleryCommands(script, undo);
  function view(id: string) {
    const result = gallery.read(id);
    assert.ok(result);
    return result;
  }
  return {
    script, undo, view, edit: gallery.edit,
    items: (id: string) => view(id).tiles.map(tile => tile.item),
    join(lower = "B", upper = "A") { undo.stopCapturing(); join(script, lower, upper); undo.stopCapturing(); },
    split(lower = "B") { undo.stopCapturing(); unjoin(script, lower); undo.stopCapturing(); },
    close() { undo.destroy(); script.doc.destroy(); }
  };
}

export function ownershipSnapshot(script: NativeScript) {
  const items = nativeGalleryInventory(script);
  for (const record of script.roots.beats.values()) {
    for (const [key, value] of record) {
      if (/^g:[pvlf][^:]+$/.test(key)) assert.ok(items.has(key.slice(2)), key);
      if (key.startsWith("g:t:")) assert.ok(items.has((JSON.parse(String(value)) as [string, unknown])[0]), key);
    }
  }
  return visibleSnapshot(script, items);
}

export function visibleSnapshot(script: NativeScript, items = nativeGalleryInventory(script)) {
  const removed = new Set<string>(), destinations = new Set<string>();
  const seen = new Map<string, string>();
  for (const [id, record] of script.roots.beats) {
    for (const [key, value] of record) {
      if (/^g:[pvlf][^:]+$/.test(key)) assert.ok(items.has(key.slice(2)), key);
      if (key.startsWith("g:t:")) {
        const [child] = JSON.parse(String(value)) as [string, unknown];
        // why: Undo can retract a video seed while a peer's thumbnail override waits for Redo
        assert.equal(items.has(child), items.has(key.slice(4)), key);
      }
    }
    if (script.reader.rowMembers(id).length) continue;
    const exits = JSON.parse(String(record.get("g:exit") ?? "[]")) as [string, string | null][];
    for (const [key, owner] of exits) {
      if (owner === null) removed.add(key);
      else if (script.reader.rowMembers(owner).length) destinations.add(key);
    }
  }
  const rows = script.reader.rows().map(({ id }) => {
    const tiles = nativeGalleryView(id, ownedGalleryFields(script, id, items).fields, () => assert.fail("malformed gallery " + id));
    assert.ok(tiles);
    for (const tile of tiles) for (const source of [...tile.pictures, ...tile.links.flat()]) {
      assert.ok(!seen.has(source.id), "duplicate " + source.id);
      seen.set(source.id, id);
    }
    return [id, tiles.map(tile => tile.item)];
  });
  const owners = [...items].map(([id, item]) => {
    if (removed.has(id) || item.record.has("g:d:" + id)) assert.ok(!seen.has(id), id);
    else if (item.owner || destinations.has(id) || [item.birth, item.previous].some(beat => script.reader.rowMembers(beat).length)) {
      assert.ok(item.owner && seen.has(id), "missing " + id);
      assert.equal(seen.get(id), script.reader.rowMembers(item.owner)[0]?.id);
    }
    return [id, item.owner];
  });
  return { rows, owners: owners.sort() };
}
