import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { captureNotices, openEditor, settle, splitCell } from "./_solo-format4.mjs";
import { select } from "./_shared-writer.mjs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const A = "https://example.com/tides", B = "https://example.com/boats";
const link = (text, href = A) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
const copied = (text, href = A) => `<a href="${href}">${text}</a>`;
const items = (...texts) => texts.map(text => `<li>${text}</li>`).join("");
const FILM = "https://example.com/Alien_(film)";
const TWO = items(copied("Tides"), copied("Boats", B));
const TITLES = [`1. ${link("Tides")}`, `2. ${link("Boats", B)}`];
const page = index => `https://example.com/p${index}`;
const TWELVE = Array.from({ length: 12 }, (_, index) => index + 1);

const kept = {
  "numbered with a full stop": [`1. ${A}\n2. ${B}`, `<ol>${TWO}</ol>`, TITLES],
  "numbered with a bracket": [`1) ${A}\n2) ${B}`, `<ol>${TWO}</ol>`, TITLES],
  "numbered in the plain text and bulleted on the page": [`1. ${A}\n2. ${B}`, `<ul>${TWO}</ul>`, [`• ${link("Tides")}`, `• ${link("Boats", B)}`]],
  "bulleted": [`- ${A}\n- ${B}`, `<ul>${TWO}</ul>`, [`• ${link("Tides")}`, `• ${link("Boats", B)}`]],
  "with numbers of several digits": [TWELVE.map(index => `${index}. ${page(index)}`).join("\n"),
    `<ol>${items(...TWELVE.map(index => copied("Page", page(index))))}</ol>`, TWELVE.map(index => `${index}. ${link("Page", page(index))}`)],
  "that starts at a number of three digits": [`118. ${A}\n119. ${B}`, `<ol start="118">${TWO}</ol>`, [`118. ${link("Tides")}`, `119. ${link("Boats", B)}`]],
  "whose titles start with a number": [`1. ${A}\n2. ${B}`, `<ol>${items(copied("3 ways to sail"), copied("2. Boats", B))}</ol>`,
    [`1. ${link("3 ways to sail")}`, link("2. Boats", B)]],
  "where only some lines are links": [`1. ${A}\n2. Buy rope\n3. ${B}`, `<ol>${items(copied("Tides"), "Buy <b>rope</b>", copied("Boats", B))}</ol>`,
    [`1. ${link("Tides")}`, "2. Buy <strong>rope</strong>", `3. ${link("Boats", B)}`]],
  "with words around the links": [`1. Read ${A} now\n2. ${B} first`, `<ol>${items(`Read ${copied("the tides")} now`, `${copied("Boats", B)} first`)}</ol>`,
    [`1. Read ${link("the tides")} now`, `2. ${link("Boats", B)} first`]],
  "with a number after a link": [`1. Wait ${A} 5 times\n2. ${B}`, `<ol>${items(`Wait ${copied("Tides")} 5 times`, copied("Boats", B))}</ol>`,
    [`1. Wait ${link("Tides")} 5 times`, `2. ${link("Boats", B)}`]],
  "with a number after a title and its address": [`1. Tides <${A}> 5 times\n2. ${B}`, `<ol>${items(`${copied("Tides")} 5 times`, copied("Boats", B))}</ol>`,
    [`1. ${link("Tides")} 5 times`, `2. ${link("Boats", B)}`]],
  "with the same link twice": [`1. ${A}\n2. ${A}`, `<ol>${items(copied("Tides"), copied("Tide tables"))}</ol>`, [`1. ${link("Tides")}`, `2. ${link("Tide tables")}`]],
  "with titles and addresses": [`1. [Tides](${A})\n2. Boats (${B})`, `<ol>${TWO}</ol>`, TITLES],
  "with addresses in brackets that end in a bracket": [`1. Alien (${FILM})\n2. Boats (${B})`, `<ol>${items(copied("Alien", FILM), copied("Boats", B))}</ol>`,
    [`1. ${link("Alien", FILM)}`, TITLES[1]]],
  "with letters": [`a. ${A}\nb. ${B}`, `<ol type="a">${TWO}</ol>`, [`a. ${link("Tides")}`, `b. ${link("Boats", B)}`]],
  "with Roman numerals": [`i. ${A}\nii. ${B}`, `<ol type="i">${TWO}</ol>`, [`i. ${link("Tides")}`, `ii. ${link("Boats", B)}`]],
  "with a number set on an item": [`1. ${A}\n7. ${B}`, `<ol><li>${copied("Tides")}</li><li value="7">${copied("Boats", B)}</li></ol>`, [`1. ${link("Tides")}`, `7. ${link("Boats", B)}`]],
  "with a list inside it": [`1. ${A}\n   1. ${B}\n2. ${A}`, `<ol><li>${copied("Tides")}<ol>${items(copied("Boats", B))}</ol></li><li>${copied("Tide tables")}</li></ol>`,
    [`1. ${link("Tides")}`, `1. ${link("Boats", B)}`, `2. ${link("Tide tables")}`]],
  "with an outline number inside it": [`1. ${A}\n1.1. ${B}`, `<ol><li>${copied("Tides")}<ol>${items(copied("Boats", B))}</ol></li></ol>`, [`1. ${link("Tides")}`, `1. ${link("Boats", B)}`]],
  "that passes 1000": [`999. ${A}\n1000. ${B}`, `<ol start="999">${TWO}</ol>`, [`999. ${link("Tides")}`, `1000. ${link("Boats", B)}`]],
  "that Markdown numbers 1. throughout": [`# Plan\n\n1. [Tides](${A})\n1. [Boats](${B})\n\nDo **not** go`, `<h1>Plan</h1><ol>${TWO}</ol><p>Do <strong>not</strong> go</p>`,
    ["Plan", ...TITLES, "Do <strong>not</strong> go"]],
  "of one link whose address the plain text gives after itself": [`- ${A} <${A}>`, `<ul>${items(copied("Tides"))}</ul>`, [`• ${link("Tides")}`], ["Split"]],
  "of one address that is its own title and follows itself": [`- ${A} (${A})`, `<ul>${items(copied(A))}</ul>`, [`• ${link(A)}`], ["Split"]],
  "with letters from its middle": ["B. Jones sits\nC. Brown leaves", `<ol>${items(`${copied("Jones")} sits`, "Brown leaves")}</ol>`, [`1. ${link("Jones")} sits`, "2. Brown leaves"]],
  "with an initial, whose address the plain text lacks,": ["J. Smith enters\nHe sits", `<ol>${items(`${copied("Smith")} enters`, "He sits")}</ol>`, [`1. ${link("Smith")} enters`, "2. He sits"]],
  "with an initial, whose address follows a word without a space,": [`a${A}\nA. INT. HOUSE`, `<ol>${items(`a ${copied(A)}`, "INT. HOUSE")}</ol>`, [`1. a ${link(A)}`, "2. INT. HOUSE"]],
  "with scene numbers, whose address the plain text lacks,": ["12. INT. HOUSE\n13. EXT. ROAD", `<ul>${items(copied("INT. HOUSE"), "EXT. ROAD")}</ul>`, [`• ${link("INT. HOUSE")}`, "• EXT. ROAD"]],
  "with a repeated address beside a link whose address the plain text lacks": [`- ${A}\n- ${A}\n- Boats`, `<ul>${items(copied("Tides"), copied("Boats", B))}</ul>`, [`• ${link("Tides")}`, `• ${link("Boats", B)}`], ["Split"]],
  "with one partly bold link":[`- ${A}\n- Go`, `<ul>${items(copied("Tide <b>tables</b>"), "Go")}</ul>`, [`• ${link("Tide <strong>tables</strong>")}`, "• Go"]]
};

const lost = {
  "a second address that differs only in capitals": [`${A}?id=AbC (${A}?id=abc)`, `<p>${copied("Tides", `${A}?id=AbC`)}</p>`, [`${link(`${A}?id=AbC`, `${A}?id=AbC`)} (${link(`${A}?id=abc`, `${A}?id=abc`)})`]],
  "a second path that differs only in capitals": [`${A} <https://example.com/Tides>`, `<p>${copied("Tides")}</p>`, [`${link(A)} &lt;${link("https://example.com/Tides", "https://example.com/Tides")}&gt;`], ["Split"]],
  "a repeated address with one link":[`${A}\n${A}`, `<p>${copied("Tides")}</p>`, [link(A), link(A)]],
  "a repeated address with one partly bold link": [`${A}\n${A}`, `<p>${copied("Tide <b>tables</b>")}</p>`, [link(A), link(A)]],
  "a repeated address that is its own title": [`${A}\n${A}\nGo`, `<p>${copied(A)}</p><p><b>Go</b></p>`, [link(A), link(A), "Go"]],
  "a third copy of an address with two links": [`${A}\n${A}\n${A}`, `<p>${copied("Tides")}</p><p>${copied("Tide tables")}</p>`, [link(A), link(A), link(A)]],
  "the address of a link on a space": [`Read ${A}`, `<p>Read ${copied(" ")}</p>`, [`Read ${link(A)}`]],
  "the address of a link on an invisible sign": [`Read ${A}`, `<p>Read ${copied("\u200b")}</p>`, [`Read ${link(A)}`]],
  "a word beside an address that ends in a bracket": [`Not ${FILM}`, copied("Alien", FILM), [`Not ${link(FILM, FILM)}`]],
  "a numbered script line": [`5. ${A}`, `<p>${copied("Tides")}</p>`, [`5. ${link(A)}`]],
  "a numbered script line above a list": [`5. ${A}\n1. ${B}`, `<p>${copied("Tides")}</p><ol>${items(copied("Boats", B))}</ol>`, [`5. ${link(A)}`, `1. ${link(B, B)}`]],
  "a numbered script line with words": [`5. Open on ${A}`, `<p><b>Open</b> on ${copied("Tides")}</p>`, [`5. Open on ${link(A)}`]],
  "a word in a numbered list": [`1. Not ${A}\n2. ${B}`, `<ol>${TWO}</ol>`, [`1. Not ${link(A)}`, `2. ${link(B, B)}`]],
  "the address of a link with no words in a numbered list": [`1. ${A} ${A}`, `<ol>${items(`${copied("")} ${copied("Tides")}`)}</ol>`, [`1. ${link(A)} ${link(A)}`]],
  "scene numbers in front of a bulleted list": [`12. ${A}\n13. ${B}`, `<ul>${TWO}</ul>`, [`12. ${link(A)}`, `13. ${link(B, B)}`]],
  "an initial in front of a link": [`J. ${A}\nHe sits`, `<ol>${items(copied("Smith"), "He sits")}</ol>`, [`J. ${link(A)}`, "He sits"]],
  "a script number above a list with the same link": [`5. ${A}\nmiddle\n${A}`, `<p>${copied("Sea")}</p><p>middle</p><ul>${items(copied("Tides"))}</ul>`, [`5. ${link(A)}`, "middle", link(A)]],
  "a repeated address below a numbered list": [`1. ${A}\n2. ${B}\n${A}`, `<ol>${TWO}</ol>`, [`1. ${link(A)}`, `2. ${link(B, B)}`, link(A)]],
  "a number in front of a title and its address": [`5. Tides ${A}\nHe sits`, `<ul>${items(copied("Tides"), "He sits")}</ul>`, [`5. Tides ${link(A)}`, "He sits"]],
  "outline scene numbers in front of a numbered list": [`12.1. ${A}\n12.2. ${B}`, `<ol>${TWO}</ol>`, [`12.1. ${link(A)}`, `12.2. ${link(B, B)}`]],
  "outline scene numbers in front of a bulleted list": [`12.1. ${A}\n12.2. ${B}`, `<ul>${TWO}</ul>`, [`12.1. ${link(A)}`, `12.2. ${link(B, B)}`]],
  "the initial A in front of a numbered list": [`A. ${A}\nHe sits`, `<ol>${items(copied("Smith"), "He sits")}</ol>`, [`A. ${link(A)}`, "He sits"]],
  "the initial A in front of a bulleted list": [`A. ${A}\nHe sits`, `<ul>${items(copied("Smith"), "He sits")}</ul>`, [`A. ${link(A)}`, "He sits"]],
  "the initial I in front of a bulleted list": [`I. ${A}\nHe sits`, `<ul>${items(copied("Smith"), "He sits")}</ul>`, [`I. ${link(A)}`, "He sits"]],
  "a number on the first bullet alone": [`1. ${A}\nHe sits`, `<ul>${items(copied("Tides"), "He sits")}</ul>`, [`1. ${link(A)}`, "He sits"]],
  "a number on the second bullet alone": [`Go\n2. ${A}`, `<ul>${items("Go", copied("Tides"))}</ul>`, ["Go", `2. ${link(A)}`]],
  "a number on a bullet with no link": [`1. ${A}\n5. He sits`, `<ul>${items(copied("Tides"), "He sits")}</ul>`, [`1. ${link(A)}`, "5. He sits"]],
  "the address of a blank link below a numbered list": [`1. ${A}\n2. ${B}\n${A}`, `<ol>${TWO}</ol><p>${copied(" ")}</p>`, [`1. ${link(A)}`, `2. ${link(B, B)}`, link(A)]],
  "an address that is the title of another link": [`1. ${A}\n2. ${B}`, `<ol>${items(copied(A, "https://example.com/other"), copied("Boats", B))}</ol>`, [`1. ${link(A)}`, `2. ${link(B, B)}`]],
  "a number on a line without a link": [`1. Tides ${A}\n5. He sits`, `<ul>${items(copied("Tides"), "He sits")}</ul>`, [`1. Tides ${link(A)}`, "5. He sits"]],
  "a number that also starts its link's title": [`1. ${A}\n5. ${B}`, `<ol>${items(copied("Tides"), copied("5 boats to see", B))}</ol>`, [`1. ${link(A)}`, `5. ${link(B, B)}`]],
  "an initial that also starts its link's title": [`1. ${A}\nA. ${B}`, `<ol>${items(copied("Tides"), copied("A plan", B))}</ol>`, [`1. ${link(A)}`, `A. ${link(B, B)}`]],
  "a number on a bullet whose title starts with it": [`5. ${A}\nHe sits`, `<ul>${items(copied("5 boats to see"), "He sits")}</ul>`, [`5. ${link(A)}`, "He sits"], ["Write"]],
  "a number 1. on the second line alone": [`Go\n1. ${A}`, `<ol>${items("Go", copied("Tides"))}</ol>`, ["Go", `1. ${link(A)}`]],
  "a number 1. on every line but the first": [`Intro\n1. ${A}\n1. ${B}`, `<ol>${items("Intro", copied("Tides"), copied("Boats", B))}</ol>`, ["Intro", `1. ${link(A)}`, `1. ${link(B, B)}`]],
  "a number 1. on the second of two lines with the same link": [`${A}\n1. ${A}`, `<ol>${items(copied("Tides"), copied("Tide tables"))}</ol>`, [link(A), `1. ${link(A)}`]],
  "a number above a list that starts with the same link": [`1. ${A}\n${A}\n2. Go`, `<p>${copied("Tides")}</p><ol>${items(copied("Tides"), "Go")}</ol>`, [`1. ${link(A)}`, link(A), "2. Go"]],
  "a number behind a bullet": [`- 5. ${A}`, `<ul>${items(copied("Tides"))}</ul>`, [`- 5. ${link(A)}`]]
};

for (const mode of ["legacy", "native", "shared"]) for (const place of mode === "legacy" ? ["Split"] : ["Split", "Write"]) {
  for (const [group, cases] of Object.entries({ kept, lost })) for (const [name, [plain, html, expected, places = [place]]] of Object.entries(cases)) {
    if (!places.includes(place)) continue;
    test(`${mode} ${place}: ${group === "kept" ? `a list of links ${name} keeps its titles` : `${name} that only the plain text holds is kept`}`, async t => {
      captureNotices(t);
      await openEditor(t, mode, { schema: 5, title: "Paste", rows: [
        { id: "r1", audioText: "", visualText: "" }, { id: "r2", audioText: "Next", visualText: "", paragraphStart: true }
      ] });
      let target;
      if (place === "Write") {
        writerControls().openWriter();
        t.after(() => writerControls().closeWriter());
        await settle();
        select({ kind: "beat", rowId: "r1", offset: 0 });
        target = document.getElementById("writer-doc");
      } else {
        target = splitCell("r1");
        target.focus();
        setCellSelection(target, 0, 0);
      }
      const store = new Map([["text/plain", plain], ["text/html", html]]);
      const event = new window.Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: {
        files: [], items: [], types: [...store.keys()], getData: key => store.get(key) ?? "", setData() {}
      } });
      target.dispatchEvent(event);
      await settle();
      const lines = currentDocument().rows.slice(0, -1).flatMap(row => row.audioText.replace(/^<br>/, "").split("<br>"));
      assert.deepEqual(lines, expected);
      if (mode === "shared") assert.deepEqual(window.__sharedTest.read().peer, window.__sharedTest.read().app);
    });
  }
}
