import test from "node:test";
import assert from "node:assert/strict";
import { open, cellOf, type, field, tag, records, caretAt, key, wrapTags, appendStored, typeAt, mainWrapAt, approvedPlain, cp } from "./_tag-wraps.mjs";

const { setCellSelection } = await import("../features/common/cell-selection.ts");

const productionTags = await import("../features/tags/production-tags.ts");

const CATEGORIES = ["Lu", "Ll", "Lt", "Lm", "Lo", "Mn", "Mc", "Me", "Nd", "Nl", "No", "Pc", "Pd", "Ps", "Pe", "Pi", "Pf", "Po",
  "Sm", "Sc", "Sk", "So", "Zs", "Zl", "Zp", "Cc", "Cf", "Co", "Cn"];

const EMOJI_SEQUENCES = [[0x203C, 0xFE0F], [0x1F44D, 0x1F3FD], [0x2764, 0xFE0F], [0x1F468, 0x200D, 0x1F469, 0x200D, 0x1F467],
  [0x31, 0xFE0F, 0x20E3], [0x1F1E8, 0x1F1E6], [0x1F3F4, 0xE0067, 0xE0062, 0xE0073, 0xE0063, 0xE0074, 0xE007F], [0x2639, 0xFE0E]]
  .map((points) => cp(...points));

function categorySamples() {
  let seed = 1919;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n); };
  const samples = [];
  for (const gc of CATEGORIES) {
    const re = new RegExp("^[" + String.raw`\p{gc=` + gc + "}]$", "u"), found = [];
    for (let point = 0; point <= 0x1FFFF; point++) {
      if (point >= 0xD800 && point <= 0xDFFF) continue;
      if (re.test(cp(point))) found.push(cp(point));
    }
    samples.push([gc, found[0]], [gc, found[random(found.length)]]);
  }
  return samples.concat(EMOJI_SEQUENCES.map((sequence) => ["emoji", sequence]));
}

const lastPlainText = (el) => {
  const node = el.lastChild;
  return node && node.nodeType === 3 ? node.data.split(cp(0x200B)).join("") : "";
};

function typeAtStart(el, text) {
  let at = 0;
  const { id, field } = el.dataset;
  for (const ch of text) {
    el = cellOf(id, field);
    el.focus();
    const node = el.firstChild && el.firstChild.nodeType === 3 ? el.firstChild : el.insertBefore(document.createTextNode(""), el.firstChild);
    node.insertData(at, ch);
    at += ch.length;
    caretAt(node, at);
    el.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }));
  }
}

for (const [label, prefix, typed, expected] of [["double exclamation emoji", cp(0x203C, 0xFE0F), "|rain|", [["sound", "rain"]]],
  ["thumbs up with a skin tone", cp(0x1F44D, 0x1F3FD), "^Rita^", [["cast", "Rita"]]], ["keycap one", cp(0x31, 0xFE0F, 0x20E3), "|rain|", [["sound", "rain"]]],
  ["e with a combining accent", "e" + cp(0x301), "|rain|", []], ["a lone combining accent", cp(0x301), "|rain|", [["sound", "rain"]]]]) {
  test(`typing ${typed} straight after ${label} reads the base character, as main does for emoji`, async () => {
    await open([{ id: "r1", visualText: prefix, audioText: "" }]);
    const el = cellOf("r1", "visualText");
    typeAt(el, "after", typed);
    assert.deepEqual(wrapTags(el), expected);
  });
}

test("a character of every Unicode category, or an emoji sequence, beside a | or ^ wrap tags as main does, except where the approved rule decides", async () => {
  const cases = [];
  for (const [gc, sample] of categorySamples()) {
    for (const wrap of ["|rain|", "^Rita^"]) {
      for (const prefix of [sample, "x " + sample, "a" + sample]) cases.push({ gc, sample, wrap, prefix });
      cases.push({ gc, sample, wrap, suffix: sample });
    }
  }
  const ROWS = 40;
  const asHtml = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const storedText = (html) => {
    const holder = document.createElement("div");
    holder.innerHTML = html;
    return holder.textContent;
  };
  let approved = 0, tagged = 0, notKept = 0;
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i], rowId = "r" + (i % ROWS);
    if (i % ROWS === 0) await open(Array.from({ length: ROWS }, (_, n) => ({ id: "r" + n, visualText: "", audioText: "" })));
    appendStored(asHtml(c.prefix ?? c.suffix), rowId);
    if (storedText(field(rowId, "visualText")) !== (c.prefix ?? c.suffix)) { notKept++; continue; }
    let expected = [];
    if (c.prefix !== undefined) {
      typeAt(cellOf(rowId, "visualText"), "after", c.wrap.slice(0, -1));
      const segment = lastPlainText(cellOf(rowId, "visualText")) + c.wrap.slice(-1);
      const main = mainWrapAt(segment);
      typeAt(cellOf(rowId, "visualText"), "after", c.wrap.slice(-1));
      if (main && approvedPlain(segment, main, "")) approved++;
      else if (main) expected = [[main.cat, main.name]];
    } else {
      typeAtStart(cellOf(rowId, "visualText"), c.wrap);
      expected = [[c.wrap === "|rain|" ? "sound" : "cast", c.wrap.slice(1, -1)]];
    }
    tagged += expected.length;
    const label = c.gc + " " + [...c.sample].map((ch) => "U+" + ch.codePointAt(0).toString(16).toUpperCase()).join(" ");
    assert.deepEqual(wrapTags(cellOf(rowId, "visualText")), expected, label + " " + (c.prefix !== undefined ? "before " : "after ") + c.wrap);
  }
  assert.ok(tagged > 300 && approved > 40 && notKept < cases.length / 10,
    tagged + " tags, " + approved + " approved differences, " + notKept + " samples a document does not keep");
});

for (const html of ["<strong>a </strong>", "<strong>(</strong>", "a<br>"]) {
  test(`typing |rain| straight after ${html} makes a sound tag`, async () => {
    await open([{ id: "r1", visualText: html, audioText: "" }]);
    const el = cellOf("r1", "visualText");
    el.appendChild(document.createTextNode(""));
    type(el, "|rain|");
    assert.deepEqual(records(), [["sound", "rain"]]);
  });
}

for (const [typed, cat, name] of [["{INT|E", "location", "INT|EXT"], ["x^2 and ^Ri", "cast", "Rita"]]) {
  test(`typing ${typed} offers the ${cat} completion ${name}`, async () => {
    await open([{ id: "r1", visualText: "", audioText: "" },
      { id: "r2", visualText: tag("sound", "rain ambience") + tag("location", "INT|EXT") + tag("cast", "Rita"), audioText: "" }]);
    const proto = window.Range.prototype;
    const rects = proto.getClientRects;
    proto.getClientRects = () => [{ right: 0, top: 0 }];
    try {
      type(cellOf("r1", "visualText"), typed);
      const list = productionTags.tagGhost;
      const on = list?.rows[list.hi];
      assert.equal(on?.kind === "item" ? on.item.name : null, name);
      assert.equal(list?.cat, cat);
    } finally { proto.getClientRects = rects; }
  });
}

test("the Tag button's category menu shows each category's wrap, and typing that wrap makes that category", async () => {
  await open([{ id: "r1", visualText: "", audioText: "" }]);
  const el = cellOf("r1", "visualText");
  el.focus();
  setCellSelection(el, 0, 0);
  const wrap = el.closest(".field-wrap");
  wrap.querySelector('[data-cmd="tag"]').click();
  const shown = [...wrap.querySelectorAll(".tag-toolbar-choice")].map((b) => [b.getAttribute("data-tag-cat"), b.querySelector(".tag-cat-wrap").textContent.replace(" ", "")]);
  key(el, "Escape");
  assert.deepEqual(shown.map(([cat]) => cat), ["prop", "location", "cast", "vfx", "sound", "gear"]);
  for (const [cat, pair] of shown) {
    await open([{ id: "r1", visualText: "", audioText: "" }]);
    type(cellOf("r1", "visualText"), pair.charAt(0) + "thing" + pair.charAt(1));
    assert.deepEqual(records(), [[cat, "thing"]], pair);
  }
});

test("each wrap the Tagging reference shows makes the category of its row", async () => {
  const rows = [...document.querySelectorAll("#tagging-help .tagging-help-table tbody tr")];
  assert.equal(rows.length, 6);
  for (const row of rows) {
    const cat = row.querySelector("th .tag-sample").getAttribute("data-tag-cat");
    const wrap = row.querySelector("td:nth-child(2) code").textContent;
    await open([{ id: "r1", visualText: "", audioText: "" }]);
    type(cellOf("r1", "visualText"), wrap.replace("text", "thing"));
    assert.deepEqual(records(), [[cat, "thing"]], wrap);
  }
});

test("^name^ makes the same Cast tag and record as Cast: name and Tab, and as Select and Tag", async () => {
  await open([{ id: "r1", visualText: "", audioText: "" }, { id: "r2", visualText: "", audioText: "" }, { id: "r3", visualText: "Maya", audioText: "" }]);
  type(cellOf("r1", "visualText"), "^Maya^");
  const plain = cellOf("r2", "visualText");
  type(plain, "Cast: Maya");
  assert.equal(key(plain, "Tab").defaultPrevented, true, "Tab completes the Cast: keyword");
  const picked = cellOf("r3", "visualText");
  picked.focus();
  setCellSelection(picked, 0, 4);
  const wrap = picked.closest(".field-wrap");
  wrap.querySelector('[data-cmd="tag"]').click();
  document.querySelector('.tag-field .tag-field-row .tag-sample[data-tag-cat="cast"]').click();
  assert.equal(document.querySelector(".tag-field"), null);
  assert.equal(field("r1", "visualText"), tag("cast", "Maya"));
  assert.equal(field("r2", "visualText"), field("r1", "visualText"));
  assert.equal(field("r3", "visualText"), field("r1", "visualText"));
  assert.deepEqual(records(), [["cast", "Maya"]]);
});
