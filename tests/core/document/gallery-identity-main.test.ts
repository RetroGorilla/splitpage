import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GALLERY_IDENTITY_CASES, galleryIdentityCase, galleryIdentityHash } from "./gallery-identity-cases.ts";

// why: the hashes are main's own outputs for these cases, taken before videos were named by their links
const fixture = JSON.parse(readFileSync(new URL("./gallery-identity-main.json", import.meta.url), "utf8")) as { main: string; hashes: string[] };

test("galleries where no two items share a picture or a video load, reopen and merge exactly as on main", () => {
  assert.equal(fixture.hashes.length, GALLERY_IDENTITY_CASES);
  const kinds = { load: 0, merge: 0, newFirstVideo: 0 };
  for (let seed = 1; seed <= GALLERY_IDENTITY_CASES; seed++) {
    const { kind, output, newFirstVideo } = galleryIdentityCase(seed);
    kinds[kind]++;
    // why: main made one tile of two copies' different first items when one was a video; they are two items now
    if (newFirstVideo) { kinds.newFirstVideo++; continue; }
    assert.equal(galleryIdentityHash(output), fixture.hashes[seed - 1], "seed " + seed + " (" + kind + ") differs from main " + fixture.main);
  }
  assert.ok(kinds.load >= 1500 && kinds.merge >= 1500, JSON.stringify(kinds));
  assert.ok(kinds.newFirstVideo <= 10, JSON.stringify(kinds));
});
