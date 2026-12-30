import test from "node:test";
import assert from "node:assert/strict";
import { detectTwoColumnFormat, parseImportRows } from "./import-text.ts";

test("bare CR and mixed line endings preserve TXT beat boundaries", () => {
  assert.deepEqual(parseImportRows("First paragraph.\r\rSecond paragraph.", "paragraph"), [
    { visualText: "", audioText: "First paragraph." }, { visualText: "", audioText: "Second paragraph." }
  ]);
  for (const [mode, text] of [
    ["paragraph", "First\rline\r\n\nSecond"],
    ["line", "First\rSecond\r\nThird\nFourth"],
    ["sentence", "First.\rSecond!\r\nThird?\nFourth."],
    ["twocolumn", "Visual: Park\rAudio: Hello\r\nVisual: Bridge\nAudio: Goodbye"]
  ] as const) {
    assert.deepEqual(parseImportRows(text, mode), parseImportRows(text.replace(/\r\n?/g, "\n"), mode));
  }
});

for (const [mode, text, expected] of [
  ["paragraph", " First\r\nline \n\n Second ", [{ visualText: "", audioText: "First\nline" }, { visualText: "", audioText: "Second" }]],
  ["line", " First\r\n\n Second ", [{ visualText: "", audioText: "First" }, { visualText: "", audioText: "Second" }]],
  ["sentence", "First!\nSecond? Last", [{ visualText: "", audioText: "First!" }, { visualText: "", audioText: "Second?" }, { visualText: "", audioText: "Last" }]],
  ["twocolumn", "Visual: Forest\nAudio: Hello\ncontinued\nVisual: River\nAudio: Goodbye", [{ visualText: "Forest", audioText: "Hello continued" }, { visualText: "River", audioText: "Goodbye" }]],
  ["twocolumn", "Audio\tVisual\nHello\tForest\nGoodbye\tRiver", [{ visualText: "Forest", audioText: "Hello" }, { visualText: "River", audioText: "Goodbye" }]],
  ["twocolumn", "Forest\nHello\nRiver", [{ visualText: "Forest", audioText: "Hello" }, { visualText: "River", audioText: "" }]]
] as const) {
  test("import parser: " + mode + " chunks retain their content and columns", () => {
    assert.deepEqual(parseImportRows(text, mode), expected);
  });
}

test("empty input produces no rows in every mode", () => {
  for (const mode of ["paragraph", "line", "sentence", "twocolumn"]) assert.deepEqual(parseImportRows(" \r\n ", mode), []);
});

test("sentence import keeps decimals, URLs, closing quotes and an unfinished last sentence", () => {
  const lines = ["The price is $3.50 today.", "Visit example.com/a?x=1.", "She said “Go!”", "(Really?!)", "Wait...what", "now"];
  const text = lines.join("\n");
  assert.deepEqual(parseImportRows(text, "sentence")?.map(row => row.audioText), [
    ...lines.slice(0, 4), "Wait...what now"
  ]);
});

test("sentence boundaries never skip text around punctuation", () => {
  const words = ["...", "1.50", "?!", "a.b", "Hello", "“Go!”", "\"Now.\"", "end]", "and", "中文", "🎙️"];
  let seed = 538;
  for (let sample = 0; sample < 100; sample++) {
    const text = Array.from({ length: 20 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return words[seed % words.length];
    }).join(" ");
    assert.equal(parseImportRows(text, "sentence")?.map(row => row.audioText).join(" "), text);
  }
});

test("tab-separated import skips a leading index column and keeps empty visuals", () => {
  const text = "#\tVisual\tAudio\r\n1\tWide shot\tHello there.\r\n2\t\tGoodbye.";
  assert.equal(detectTwoColumnFormat(text), "tab");
  assert.deepEqual(parseImportRows(text, "twocolumn"), [
    { visualText: "Wide shot", audioText: "Hello there." },
    { visualText: "", audioText: "Goodbye." }
  ]);
});

test("Visual and Audio take precedence over earlier table aliases", () => {
  for (const headings of [["Scene", "Script", "Audio", "Visual"], ["Shot", "VO", " Audio ", "VISUAL"]]) {
    const content = ["1", "draft", "Welcome", "Wide"];
    for (const text of [
      headings.join("\t") + "\n" + content.join("\t"),
      "| " + headings.join(" | ") + " |\n| -- | -- | -- | -- |\n| " + content.join(" | ") + " |"
    ]) {
      assert.deepEqual(parseImportRows(text, "twocolumn")?.map(row => [row.visualText, row.audioText]), [["Wide", "Welcome"]]);
    }
  }
});

test("tab-separated import ignores trailing notes and keeps empty audio", () => {
  const text = "Visual\tAudio\tNotes\nWide shot\tHello there.\tReview\nClose-up\t\tMaybe";
  assert.equal(detectTwoColumnFormat(text), "tab");
  assert.deepEqual(parseImportRows(text, "twocolumn"), [
    { visualText: "Wide shot", audioText: "Hello there." },
    { visualText: "Close-up", audioText: "" }
  ]);
});

for (const text of [
  "Visual\tAudio\nWide shot\tHello\tthere.",
  "#\tVisual\tAudio\r\n1\tWide shot\tHello\tthere.",
  "Visual\tAudio\t \nWide shot\tHello\tthere."
]) {
  test("tab-separated import keeps tabs in narration when Audio is the last named column: " + text.split(/\r?\n/)[0], () => {
    assert.deepEqual(parseImportRows(text, "twocolumn"), [{ visualText: "Wide shot", audioText: "Hello there." }]);
  });
}

test("headerless tab-separated text keeps extra tabs in the second column as spaces", () => {
  const text = "Wide shot\tHello there.\t  More\nClose-up\t\tGoodbye.";
  assert.deepEqual(parseImportRows(text, "twocolumn"), [
    { visualText: "Wide shot", audioText: "Hello there.   More" },
    { visualText: "Close-up", audioText: "Goodbye." }
  ]);
});

test("tab-separated import keeps the inferred Visual column after a lone Audio header", () => {
  const text = "Audio\t \nHello\tWide shot";
  assert.deepEqual(parseImportRows(text, "twocolumn"), [{ visualText: "Wide shot", audioText: "Hello" }]);
});

test("tab-separated import keeps tabs in Visual when Visual is the last named column", () => {
  const text = "Audio\tVisual\nHello\tWide\tshot.";
  assert.deepEqual(parseImportRows(text, "twocolumn"), [{ visualText: "Wide shot.", audioText: "Hello" }]);
});

const labeled = (...lines: string[]) => {
  assert.equal(detectTwoColumnFormat(lines.join("\n")), "labels");
  return parseImportRows(lines.join("\n"), "twocolumn")?.map(row => [row.visualText, row.audioText]);
};

test("labels that put every AUDIO before its VISUAL pair the words with the picture under them", () => {
  assert.deepEqual(labeled("AUDIO: Welcome back.", "And hello.", "VISUAL: Host at the desk", "", "AUDIO: This is the lens.", "VISUAL: Close up", "of the lens"), [
    ["Host at the desk", "Welcome back. And hello."], ["Close up of the lens", "This is the lens."]
  ]);
});

test("one audio line before VISUAL and AUDIO pairs stays a beat of its own", () => {
  assert.deepEqual(labeled("NARRATION: Cold open.", "VISUAL: Host", "AUDIO: Welcome.", "VISUAL: Lens", "AUDIO: The lens."), [
    ["", "Cold open."], ["Host", "Welcome."], ["Lens", "The lens."]
  ]);
  assert.deepEqual(labeled("NARRATION: Cold open.", "VISUAL: Host"), [["", "Cold open."], ["Host", ""]]);
  assert.deepEqual(labeled("VISUAL: Host", "AUDIO: Welcome.", "AUDIO: Again.", "VISUAL: Lens"), [["Host", "Welcome. Again."], ["Lens", ""]]);
});

test("a cold open before blocks that start with VISUAL stays a beat of its own when the last picture has no words", () => {
  assert.deepEqual(labeled("NARRATION: Cold open.", "", "VISUAL: Host", "at the desk", "AUDIO: Welcome.", "", "VISUAL: End card"), [
    ["", "Cold open."], ["Host at the desk", "Welcome."], ["End card", ""]
  ]);
  assert.deepEqual(labeled("NARRATION: Cold open.", "VISUAL: Host", "AUDIO: Welcome.", "", "VISUAL: Lens", "AUDIO: The lens.", "", "VISUAL: End card"), [
    ["", "Cold open."], ["Host", "Welcome."], ["Lens", "The lens."], ["End card", ""]
  ]);
  const audioFirst = [["Host", "Welcome."], ["Lens", "The lens."]];
  assert.deepEqual(labeled("AUDIO: Welcome.", "VISUAL: Host", "AUDIO: The lens.", "VISUAL: Lens"), audioFirst, "no blank lines");
  assert.deepEqual(labeled("AUDIO: Welcome.", "", "VISUAL: Host", "", "AUDIO: The lens.", "", "VISUAL: Lens"), audioFirst, "a blank line between all of them");
});

const pasted = (text: string) => {
  assert.equal(detectTwoColumnFormat(text), "tab");
  return parseImportRows(text, "twocolumn")?.map(row => [row.visualText, row.audioText]);
};

test("a spreadsheet cell with line breaks stays one cell, its doubled quotes single again", () => {
  assert.deepEqual(pasted('Audio\tVisual\r\n"Line one\nline two\n\nShe said ""hi"""\tShelf\r\nLast.\t"Wide\nClose"\r\n'), [
    ["Shelf", 'Line one\nline two\n\nShe said "hi"'],
    ["Wide\nClose", "Last."]
  ]);
  assert.deepEqual(pasted('Shelf\t"""Hi""\nthere"'), [["Shelf", '"Hi"\nthere']]);
});

test("a short Markdown table does not hide the prose that follows it", () => {
  const text = "| Visual | Audio |\n| --- | --- |\n| Wide | Hello |\nOne\nTwo\nThree\nFour\nFive";
  assert.equal(detectTwoColumnFormat(text), null);
});

test("dialogue quotes on a complete spreadsheet row cannot bring Notes into Audio", () => {
  assert.deepEqual(pasted('Visual\tAudio\tNotes\nWide\t"Hello there\tfix tone"'), [["Wide", '"Hello there']]);
  assert.deepEqual(pasted('Visual\tAudio\tNotes\tStatus\nWide\t"Hello\tfix tone"'), [["Wide", '"Hello']]);
  assert.deepEqual(pasted('Visual\tAudio\tNotes\nWide\t"Hello\tprivate1\nMid\tstill talking\nClose\tBye."\tprivate2'),
    [["Wide", '"Hello'], ["Mid", "still talking"], ["Close", 'Bye."']]);
  assert.deepEqual(pasted('Visual\tAudio\tNotes\nWide\t"Hello\tsay ""softly""\nClose\tBye."\tprivate2'),
    [["Wide", '"Hello'], ["Close", 'Bye."']]);
  assert.deepEqual(pasted('Visual\tAudio\tNotes\nWide\t"Hello\tsay ""softly""\nClose\tBye."'),
    [["Wide", '"Hello'], ["Close", 'Bye."']]);
  assert.deepEqual(pasted('Notes\tVisual\tAudio\tStatus\nn1\tWide\t"Hello\nprivate\tClose\tBye."\tdone'),
    [["Wide", '"Hello'], ["Close", 'Bye."']]);
  assert.deepEqual(pasted('Visual\tNotes\tAudio\tStatus\nWide\tn1\t"Hello\nClose\tprivate\tBye."\tdone'),
    [["Wide", '"Hello'], ["Close", 'Bye."']]);
});

test("an empty Dialogue column does not split a quoted cell in two beats", () => {
  assert.deepEqual(pasted('Visual\tAudio\tDialogue\n"A sign reads ""Closed""\nbehind\tthe gate"\nQuay\tGulls'), [
    ['A sign reads "Closed"\nbehind\tthe gate', ""], ["Quay", "Gulls"]
  ]);
});

test("quoted tabs stay in their spreadsheet cell without shifting the next column", () => {
  assert.deepEqual(pasted('Visual\tAudio\tNotes\nWide\t"Hello\nstill\tspeaking"\tprivate'), [["Wide", "Hello\nstill\tspeaking"]]);
  assert.deepEqual(pasted('Visual\tAudio\tNotes\n"Left\tx\nright"\tAudio\tprivate'), [["Left\tx\nright", "Audio"]]);
  assert.deepEqual(pasted('Shelf\t"She said ""hi""\nthen\tleft"\nDoor\tBye'), [["Shelf", 'She said "hi"\nthen\tleft'], ["Door", "Bye"]]);
  assert.deepEqual(pasted('Visual\tAudio\tNotes\nWide\t"Say ""hi""\nthen\tgo"'), [["Wide", 'Say "hi"\nthen\tgo']]);
  assert.deepEqual(pasted('Visual\tAudio\tNotes\nWide\t"Hello\tthere\nstill speaking"\tprivate'), [
    ["Wide", "Hello\tthere\nstill speaking"]
  ]);
  assert.deepEqual(pasted('Visual\tAudio\n"Left\nthen\tright"\t"Yes\tand\nno"'), [
    ["Left\nthen\tright", "Yes\tand\nno"]
  ]);
  assert.deepEqual(pasted('Visual\tAudio\tNotes\nWide\t"Hello\tthere"\tprivate\n"Left\tRight"\t"She said ""yes"""\tprivate'), [
    ["Wide", "Hello\tthere"], ["Left\tRight", 'She said "yes"']
  ]);
  assert.deepEqual(pasted('Visual\tAudio\nWide\t"Hello\tthere"\nClose\t"Goodbye."'), [
    ["Wide", "Hello\tthere"], ["Close", '"Goodbye."']
  ]);
});

test("one spreadsheet column keeps one audio beat per copied cell, including tabs and blank lines inside cells", () => {
  const text = 'Intro\r\n"Line one\nline two\n\nShe said ""hi"""\r\n"A\tB"\r\n"Two\nlines"\r\nLast.';
  assert.equal(detectTwoColumnFormat(text), null);
  assert.deepEqual(parseImportRows(text, "paragraph"), [
    { visualText: "", audioText: "Intro" },
    { visualText: "", audioText: 'Line one\nline two\n\nShe said "hi"' },
    { visualText: "", audioText: "A\tB" },
    { visualText: "", audioText: "Two\nlines" },
    { visualText: "", audioText: "Last." }
  ]);
  assert.deepEqual(parseImportRows('"A\tB"\n"C\tD"', "paragraph"), [
    { visualText: "", audioText: "A\tB" }, { visualText: "", audioText: "C\tD" }
  ]);
  assert.equal(detectTwoColumnFormat('"A\tB"\n"C\tD"'), null);
  assert.deepEqual(parseImportRows('"One\n\nShe said ""hi"""\nLast.', "paragraph")?.map(row => row.audioText), [
    'One\n\nShe said "hi"', "Last."
  ]);
  assert.deepEqual(parseImportRows('"\nA\tB\n"', "paragraph")?.map(row => row.audioText), ["\nA\tB\n"]);
});

test("paragraph paste preserves dialogue quotes, quotes around prose, mid-paragraph quotes and unbalanced quotes", () => {
  for (const [text, expected] of [
    ['"Hello."\n"Goodbye."', ['"Hello."\n"Goodbye."']],
    ['"I am still speaking\non the next line."', ['"I am still speaking\non the next line."']],
    ['"One paragraph.\n\nStill speaking."', ['"One paragraph.', 'Still speaking."']],
    ['She said "hello" and waved.', ['She said "hello" and waved.']],
    ['"Unclosed\n\nAnother paragraph.', ['"Unclosed', 'Another paragraph.']],
    ['"Hello," she said.\n\n"Goodbye," he said.', ['"Hello," she said.', '"Goodbye," he said.']],
    ['"A single ""quoted"" line."', ['"A single ""quoted"" line."']]
  ] as const) {
    assert.equal(detectTwoColumnFormat(text), null);
    assert.deepEqual(parseImportRows(text, "paragraph")?.map(row => row.audioText), expected);
  }
});

test("a writer's own quote marks in tab-separated text stay, in one cell or over two beats", () => {
  assert.deepEqual(pasted('Visual\tAudio\tNotes\nWide\t"Hello\tprivate1\nClose\tBye."\tprivate2'), [
    ["Wide", '"Hello'], ["Close", 'Bye."']
  ]);
  assert.deepEqual(pasted('Visual\tAudio\nWide\t"Hello\nClose\tBye."'), [
    ["Wide", '"Hello'], ["Close", 'Bye."']
  ]);
  assert.deepEqual(pasted('"Hello," she said\tShelf\n"Goodbye."\tDoor'), [['"Hello," she said', "Shelf"], ['"Goodbye."', "Door"]]);
  assert.deepEqual(pasted('Shelf\t"Hello there.\nDoor\tBye now."'), [["Shelf", '"Hello there.'], ["Door", 'Bye now."']]);
  assert.deepEqual(pasted('"Hello there.\tShelf\n"Bye now."\tDoor'), [['"Hello there.', "Shelf"], ['"Bye now."', "Door"]]);
  assert.deepEqual(pasted('Shelf\t"\nDoor\tBye.'), [["Shelf", '"'], ["Door", "Bye."]]);
});

test("pipes inside a named spreadsheet grid stay with their column", () => {
  assert.deepEqual(pasted("Visual\tAudio\nWide\tOne | two\nClose\tThree | four\nEnd\tFive | six"), [
    ["Wide", "One | two"], ["Close", "Three | four"], ["End", "Five | six"]
  ]);
  assert.deepEqual(pasted("VO\tShot\nOne\tA | B\nTwo\tC | D"), [["A | B", "One"], ["C | D", "Two"]]);
  assert.equal(detectTwoColumnFormat("| Visual |\tAudio |\n| -- |\t-- |\n| Wide |\tOne |"), "table");
  const aligned = "Visual\t| Audio\n---\t| ---\nWide\t| Welcome";
  assert.equal(detectTwoColumnFormat(aligned), "table");
  assert.deepEqual(parseImportRows(aligned, "twocolumn")?.map(row => [row.visualText, row.audioText]), [["Wide", "Welcome"]]);
});

test("detection keeps its label and delimiter thresholds", () => {
  assert.equal(detectTwoColumnFormat("Visual: Forest\nAudio: Hello"), "labels");
  assert.equal(detectTwoColumnFormat("Introduction\nVisual: Forest\nAudio: Hello"), null);
  assert.equal(detectTwoColumnFormat("one | two"), null);
  assert.equal(detectTwoColumnFormat("one | two\nthree | four"), "table");
  assert.equal(detectTwoColumnFormat("one\ttwo\nthree\tfour"), "tab");
});

test("generic two-column pastes skip empty cells even when a notes column is filled", () => {
  const table = "| Visual | Audio | Notes |\n| --- | --- | --- |\n| | | scratch |\n| wide | words | |";
  const tabs = "Visual\tAudio\tNotes\n\t\tscratch\nwide\twords\t";
  for (const text of [table, tabs]) {
    assert.deepEqual(parseImportRows(text, "twocolumn")?.map(row => [row.visualText, row.audioText]), [["wide", "words"]]);
  }
});
