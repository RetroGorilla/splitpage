import "../../src/test/_dom.mjs";
import { ownership as portOwnership } from "../../src/bootstrap/wiring/ports/saving.ts";
import { pictures as portPictures } from "../../src/bootstrap/wiring/ports/pictures.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { blobImgHtml, has, setBackend } from "../../src/adapters/storage/02c-blobs.ts";

import { captureOperation, stillOwns } from "../../src/bootstrap/wiring/transition-owners.ts";
import { image } from "../../src/test/golden-helpers.mjs";

function recordingBackend(puts: string[]) {
  return {
    name: "recorder",
    persistent: true,
    get: () => Promise.resolve(null),
    put: (sha: string) => {
      puts.push(sha);
      return Promise.resolve();
    },
    missing: (shas: string[]) => Promise.resolve(shas.slice())
  };
}

test("operation ownership is the transition bridge's capture and stillOwns", () => {
  const ownership = portOwnership;
  assert.equal(ownership.capture, captureOperation);
  assert.equal(ownership.stillOwns, stillOwns);
});

test("the picture store interns, reads, renders and persists through the blob store", async () => {
  const pictures = portPictures;
  const pic = image("png", 23, 17);
  const puts: string[] = [];
  setBackend(recordingBackend(puts));
  try {
    assert.equal(has(pic.sha256), false);
    const ref = pictures.intern(pic.bytes as Uint8Array);
    assert.deepEqual(ref, pic.record);
    assert.deepEqual(pictures.recordFor(pic.sha256), pic.record);
    assert.deepEqual(pictures.bytesFor(pic.sha256), pic.bytes);
    assert.match(pictures.dataUrlFor(pic.sha256) ?? "", /^data:image\/png;base64,/);
    assert.equal(pictures.imgHtml(pic.record, "thumb"), blobImgHtml(pic.record, "thumb"));
    assert.deepEqual(await pictures.ensureBytes([pic.sha256]), []);
    assert.equal(pictures.isDurable(pic.sha256), false);
    assert.deepEqual(await pictures.persist([pic.sha256]), []);
    assert.deepEqual(puts, [pic.sha256]);
    assert.equal(pictures.isDurable(pic.sha256), true);
    assert.deepEqual(pictures.internDataUrl(pic.dataUrl), pic.record);
  } finally {
    setBackend(null);
  }
});
