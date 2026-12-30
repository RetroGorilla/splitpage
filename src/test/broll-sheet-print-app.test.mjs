import "./_legacy-solo.mjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

await bootApp();
after(closeApp);

const { printDialog } = await import("../bootstrap/wiring/ports/printing.ts");
const { localFileMenuControls } = await import("../bootstrap/wiring/local-files.ts");
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { loadTestDocument } = await import("./_document.mjs");
const { press, table } = await import("./_broll-places.mjs");

const shot = (id, name, location, props) => ({ id, name, location, origin: "list", status: "unshot", props: props.map(prop => ({ name: prop })) });

test("Print on the B-roll sheet keeps the sheet's grouping, and the export menu still prints by beat", async t => {
  loadTestDocument(migrateRows({
    title: "Harbor",
    rows: [{ id: "r1", audioText: "One", visualText: '<span class="broll-key" data-broll-id="b1" contenteditable="false">B-roll:</span> City' }],
    brollShots: [{ id: "b1", name: "City", origin: "script", status: "unshot", location: "Pier" },
      shot("b2", "Gulls", "Beach", ["Kite"]), shot("b3", "Boats", "Pier", ["Rope"])]
  }));
  const pages = [];
  t.mock.method(printDialog, "reserve", () => ({ ended: new Promise(() => {}), close() {},
    print: async html => { pages.push(html); return { opened: true, unavailablePictures: 0 }; } }));
  const printed = async print => {
    const before = pages.length;
    await print();
    await delay(20);
    assert.equal(pages.length, before + 1);
    const page = new DOMParser().parseFromString(pages[before], "text/html");
    return {
      scope: page.querySelector(".shot-list h1 + .print-meta").textContent.split(" · ")[1],
      groups: Array.from(page.querySelectorAll(".shot-table .list-group th"), th => th.firstChild.textContent.trim())
    };
  };
  const sheetPrint = () => {
    const button = Array.from(document.querySelectorAll("#workspace .sheet-bar button")).find(b => b.textContent === "Print");
    button.click();
  };
  const byBeat = { scope: "by beat", groups: ["Beat A.1", "Added here"] };

  await table.open();
  t.after(table.close);
  assert.deepEqual(await printed(sheetPrint), byBeat);
  await press('#workspace .broll-sheet-group[data-group-by="location"]');
  assert.deepEqual(await printed(sheetPrint), { scope: "by location", groups: ["Beach", "Pier", "No location"] });
  await press('#workspace .broll-sheet-group[data-group-by="prop"]');
  assert.deepEqual(await printed(sheetPrint), { scope: "by prop", groups: ["Kite", "Rope", "No prop set"] });

  assert.deepEqual(await printed(() => localFileMenuControls().runExport("export-broll-pdf")), byBeat);

  await press('#workspace .broll-sheet-group[data-group-by="scene"]');
  assert.deepEqual(await printed(sheetPrint), byBeat);
});
