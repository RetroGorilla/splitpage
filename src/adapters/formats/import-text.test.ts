import test from "node:test";
import assert from "node:assert/strict";
import { detectTwoColumnFormat, parseImportRows } from "./import-text.ts";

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

test("tab-separated import skips a leading index column and keeps empty visuals", () => {
  const text = "#\tVisual\tAudio\r\n1\tWide shot\tHello there.\r\n2\t\tGoodbye.";
  assert.equal(detectTwoColumnFormat(text), "tab");
  assert.deepEqual(parseImportRows(text, "twocolumn"), [
    { visualText: "Wide shot", audioText: "Hello there." },
    { visualText: "", audioText: "Goodbye." }
  ]);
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

test("a writer's own quote marks in tab-separated text stay, in one cell or over two beats", () => {
  assert.deepEqual(pasted('"Hello," she said\tShelf\n"Goodbye."\tDoor'), [['"Hello," she said', "Shelf"], ['"Goodbye."', "Door"]]);
  assert.deepEqual(pasted('Shelf\t"Hello there.\nDoor\tBye now."'), [["Shelf", '"Hello there.'], ["Door", 'Bye now."']]);
  assert.deepEqual(pasted('"Hello there.\tShelf\n"Bye now."\tDoor'), [['"Hello there.', "Shelf"], ['"Bye now."', "Door"]]);
  assert.deepEqual(pasted('Shelf\t"\nDoor\tBye.'), [["Shelf", '"'], ["Door", "Bye."]]);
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
