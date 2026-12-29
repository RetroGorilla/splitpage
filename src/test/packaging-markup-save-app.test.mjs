import assert from "node:assert/strict";
import { after } from "node:test";
import { bootApp, closeApp, until } from "./_app-boot.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { fakeImageDecoder } from "./_fake-image.mjs";
import { holdSaveToNewFile, SAVES } from "./_save-lands.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { showFlowStep } from "../bootstrap/wiring/flow.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { pictures } from "../bootstrap/wiring/ports/pictures.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);
URL.createObjectURL ??= () => "";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const find = (selector) => document.querySelector(selector);

for (const [kind, what] of SAVES) testOnBothEditors("Done keeps the thumbnail note when " + what + " lands while the markup window is open", async (t) => {
  const said = [];
  t.mock.method(notices, "show", (message) => { said.push(message); });
  t.mock.method(URL, "createObjectURL", () => "blob:test/cover");
  fakeImageDecoder(t);
  const imageRef = pictures.internDataUrl(PNG);
  openSoloDocument(migrateRows({ title: "Markup", rows: [{ id: "r1", audioText: "One" }],
    packaging: { thumbnails: [{ id: "th1", imageRef, name: "Wide", note: "", layers: [] }] } }));
  pictures.internDataUrl(PNG);
  const land = await holdSaveToNewFile(t, kind);
  showFlowStep("packaging");
  t.after(() => showFlowStep("split"));
  await until(() => find("#workspace .pk-tile [data-act=markup]"), "Packaging is drawn");
  find("#workspace .pk-tile [data-act=markup]").click();
  const image = find(".pk-markup .annotate-img");
  await until(() => image.getAttribute("src"), "the picture is shown; told: " + said.join(" | "));
  Object.defineProperties(image, { naturalWidth: { configurable: true, value: 100 }, naturalHeight: { configurable: true, value: 100 } });
  image.dispatchEvent(new window.Event("load"));
  const note = find(".pk-markup textarea");
  note.value = "Bigger title";
  note.dispatchEvent(new window.Event("input", { bubbles: true }));
  await land();
  find(".pk-markup [data-aact=done]").click();
  assert.equal(currentDocument().packaging.thumbnails[0].note, "Bigger title", "told: " + said.join(" | "));
  assert.equal(find(".pk-markup").hidden, true);
});
