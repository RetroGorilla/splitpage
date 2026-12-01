import { createHash } from "node:crypto";

const CHARS = ["x", "*", "\\", "_", " ", "\n", "(", ")", "#", "·", "1", "`", "!"];
const KINDS = ["replace", "delete", "insert"];

export function oneCharacterEdits(text, seed) {
  const marker = /<!-- CommonMark sha256:[0-9a-f]{64} -->/.exec(text);
  let s = seed >>> 0;
  const next = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const out = [];
  for (let at = 0; at < text.length; at++) {
    const kind = KINDS[Math.floor(next() * KINDS.length)];
    let ch = CHARS[Math.floor(next() * CHARS.length)];
    if (kind === "replace" && ch === text[at]) ch = "x" === text[at] ? "y" : "x";
    if (marker && at >= marker.index && at < marker.index + marker[0].length) continue;
    const edited = kind === "replace" ? text.slice(0, at) + ch + text.slice(at + 1)
      : kind === "delete" ? text.slice(0, at) + text.slice(at + 1)
      : text.slice(0, at) + ch + text.slice(at);
    if (edited.trim() === text.trim()) continue;
    out.push({ at, kind, ch: kind === "delete" ? "" : ch, text: edited });
  }
  return out;
}

export function readingDigest(cells) {
  return createHash("sha256").update(JSON.stringify(cells)).digest("hex").slice(0, 16);
}

export const NEAR_MISS_BASE = "# Pasted\n\n_1 beat · 0:01 running time · 0 of 1 filmed · November 30, 2026_\n\n" +
  "## A · 0:01\n\n### Beat A.1 · 00:00\n\n**To do** · Read 0:01\n\nSay C:\\! and *(beat)*\n\n---\n";

export const NEAR_MISSES = [
  ["### Beat A.1 · 00:00", "### Beat 01 · 00:00"],
  ["### Beat A.1 · 00:00", "### Beat 1 · 00:00"],
  ["### Beat A.1 · 00:00", "### Beat A.2 · 00:00"],
  ["### Beat A.1 · 00:00", "### Beat A.1 · 00:01"],
  ["### Beat A.1 · 00:00", "### Beat A.1 · 0:00"],
  ["### Beat A.1 · 00:00", "### Scene A.1 · 00:00"],
  ["### Beat A.1 · 00:00", "### Scene 1 · 00:00"],
  ["_1 beat · ", "_1 scene · "],
  ["_1 beat · ", "_1 beats · "],
  ["0:01 running time", "est. 0:01 running time"],
  ["0:01 running time", "00:01 running time"],
  ["0 of 1 filmed", "0 of 2 filmed"],
  ["0 of 1 filmed", "2 of 1 filmed"],
  ["0 of 1 filmed", "-1 of 1 filmed"],
  ["0 of 1 filmed", "0.5 of 1 filmed"],
  ["_1 beat · 0:01 running time · 0 of 1 filmed", "_1.5 beats · 0:01 running time · 0 of 1.5 filmed"],
  ["0:01 running time · ", "0:01 running time · Target 0:00 · 0:01 over · "],
  ["0:01 running time · ", "0:01 running time · Target 24:00:01 · 24:00:00 under · "],
  [" · November 30, 2026", ""],
  [" · November 30, 2026", " · "],
  ["0:01 running time · ", "0:01 running time · Target 0:30 · 0:20 under · "],
  ["## A · 0:01\n\n", ""],
  ["## A · 0:01", "## B · 0:01"],
  ["## A · 0:01", "## Scene A · 0:01"],
  ["## A · 0:01", "## A · 01"],
  ["## A · 0:01", "## A · 00:01"],
  ["## A · 0:01", "## A \\x · 0:01"],
  ["## A · 0:01", "## A · 24:00:01"],
  ["# Pasted\n\n", "# Pasted\n\n\n"],
  ["_\n\n## A", "_\n\n\n## A"],
  ["0:01\n\n### Beat", "0:01\n\n\n### Beat"],
  ["_\n\n## A", "_\n## A"],
  ["\n\n_1 beat", "\n\n _1 beat"],
  ["Say C:", "Say  C:"],
  ["(beat)*\n", "(beat)* \n"],
  ["---\n", "---\n\n### Beat A.2 · 00:01\n\nMore\n"]
];

export function nearMissPastes(written) {
  return NEAR_MISSES.map(([from, to]) => written.replace(from, to));
}

export const EDITED_DOCUMENT = {
  schema: 2,
  title: "Edited *export* \\ here",
  targetSeconds: 90,
  rows: [
    { id: "r0", status: "shot", visualText: "Wide on C:\\temp\\ and *stars*",
      audioText: "Say C:\\! and *stars* <strong>bold</strong> " + '<span class="stage-dir">beat</span>' + " then.<br>Second _line_ ~~x~~" },
    { id: "r1", status: "todo", visualText: "",
      audioText: 'Open <a href="https://e.x/a_(b)">the [docs]</a> and 2 * 3 &lt;u&gt; ((typed))' },
    { id: "r2", status: "ready", lengthSeconds: 40, visualText: "B-roll: gulls",
      audioText: "<em>Quiet</em> close \\*a\\* `t` # end" }
  ],
  sections: [{ id: "h1", name: "Cold *open* · [1]", firstSceneId: "r0" }, { id: "h2", name: "Two", firstSceneId: "r2" }]
};
