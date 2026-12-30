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
const { openWorkspace, workspaceScopePort } = await import("../bootstrap/wiring/ports/workspace.ts");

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

test("Print on the B-roll sheet prints the shots its search and beat filter show, and says what is left out", async t => {
  loadTestDocument(migrateRows({
    schema: 5, title: "Harbor",
    rows: [{ id: "r1", audioText: "One", visualText: '<span class="broll-key" data-broll-id="b1" contenteditable="false">B-roll:</span> City' },
      { id: "r2", audioText: "Two", visualText: "" }],
    brollShots: [{ id: "b1", name: "City", origin: "script", status: "unshot" },
      shot("b2", "Gulls", "Beach", []), shot("b3", "Boats", "Pier", [])]
  }));
  const pages = [];
  t.mock.method(printDialog, "reserve", () => ({ ended: new Promise(() => {}), close() {},
    print: async html => { pages.push(html); return { opened: true, unavailablePictures: 0 }; } }));
  const printed = async print => {
    const before = pages.length;
    await print();
    await delay(20);
    assert.equal(pages.length, before + 1);
    const list = new DOMParser().parseFromString(pages[before], "text/html").querySelector(".shot-list");
    return {
      lines: Array.from(list.querySelectorAll("h1 ~ p"), p => p.textContent.split(" · ").filter(part => !/\d{4}/.test(part)).join(" · ")),
      shots: Array.from(list.querySelectorAll(".shot-table tbody tr:not(.list-group) strong"), name => name.textContent).sort()
    };
  };
  const sheetPrint = () => {
    Array.from(document.querySelectorAll("#workspace .sheet-bar button")).find(b => b.textContent === "Print").click();
  };
  const search = async words => {
    const box = document.querySelector("#workspace .sheet-search input");
    box.value = words;
    box.dispatchEvent(new window.Event("input", { bubbles: true }));
    await delay(20);
  };
  const all = { lines: ["0 of 3 filmed · by beat"], shots: ["A.1.1 City", "Boats", "Gulls"] };

  openWorkspace("production", "broll");
  await delay(20);
  t.after(async () => { await search(""); table.close(); });
  assert.deepEqual(await printed(sheetPrint), all);

  await search("gull");
  assert.deepEqual(await printed(sheetPrint),
    { lines: ["0 of 1 filmed · by beat", "Only 1 of 3 shots: search “gull”"], shots: ["Gulls"] });
  assert.deepEqual(await printed(() => localFileMenuControls().runExport("export-broll-pdf")), all);

  await search("zzz");
  assert.deepEqual(await printed(sheetPrint),
    { lines: ["0 of 0 filmed · by beat", "Only 0 of 3 shots: search “zzz”", "No shots match this search."], shots: [] });

  await search("i");
  assert.deepEqual(await printed(sheetPrint), { lines: ["0 of 2 filmed · by beat", "Only 2 of 3 shots: search “i”"], shots: ["A.1.1 City", "Boats"] });

  await search("");
  assert.equal(workspaceScopePort.selectBeat("r1"), true);
  await delay(20);
  assert.deepEqual(await printed(sheetPrint), { lines: ["0 of 1 filmed · by beat", "Only 1 of 3 shots: Beat A.1"], shots: ["A.1.1 City"] });
  assert.equal(workspaceScopePort.selectBeat("r2"), true);
  await delay(20);
  assert.deepEqual(await printed(sheetPrint),
    { lines: ["0 of 0 filmed · by beat", "Only 0 of 3 shots: Beat A.2", "No shots needed for Beat A.2."], shots: [] });
});
