const LITERAL = ["a", "b", "é", "1", " ", " ", "*", "**", "_", "~", "~~", "[", "]", "](", "(", ")", "((", "))", "\\", "\\*", "\\\\", "#", ">", "<", "<u>", "</s>",
  "<sup>1</sup>", "&", "&amp;", "!", "`", "|", "[x](https://e.x/)", "*(beat)*"];

const HREFS = ["https://e.x/", "https://e.x/a_(b)?q=1&r=2", "https://e.x/a\\_b\\]", "https://e.x/p&amp;q", "mailto:a@e.x", "https://e.x/a*b~c"];

export function seeded(seed) {
  let s = seed >>> 0;
  const next = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const pick = (xs) => xs[Math.floor(next() * xs.length)];
  const html = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/\n/g, "<br>");
  const word = (max) => Array.from({ length: 1 + Math.floor(next() * max) }, () => pick(LITERAL)).join("");
  const lines = (max) => {
    let out = word(max);
    if (next() < 0.3) out += "\n" + word(max);
    return out;
  };
  const span = (inner) => {
    const k = next();
    const body = "x" + inner + "x";
    if (k < 0.2) return "<strong>" + body + "</strong>";
    if (k < 0.4) return "<em>" + body + "</em>";
    if (k < 0.5) return "<s>" + body + "</s>";
    if (k < 0.6) return "<u>" + body + "</u>";
    if (k < 0.7) return "<mark>" + body + "</mark>";
    if (k < 0.85) return '<a href="' + html(pick(HREFS)) + '">' + body + (next() < 0.4 ? "\\" : "") + "</a>";
    return "[draft](<strong>" + body + "</strong>)";
  };
  const direction = () => {
    const k = next();
    if (k < 0.1) return '<span class="stage-dir">(' + html(word(4)) + ")</span>";
    let inner = k < 0.3 ? Array.from({ length: 45 }, () => "long ").join("") + html(lines(6)) : html(lines(6));
    if (k > 0.8) inner = "a " + span(html(word(4))) + " b";
    return '<span class="stage-dir">d' + inner + "d</span>";
  };
  const cell = (directions) => {
    const parts = Array.from({ length: 1 + Math.floor(next() * 4) }, () => {
      const k = next();
      if (directions && k < 0.25) return direction();
      if (k < 0.6) return span(html(word(5)));
      return html(lines(5));
    });
    return "q" + parts.join(next() < 0.3 ? "<br>" : " ") + "q";
  };
  return { cell, next };
}

const CUE_LINES = [
  '<span class="stage-dir">SFX: tap</span> Hello audience.',
  '<span class="audio-cue">SFX: boom</span>',
  '<span class="stage-dir">music:</span> low',
  '<span class="audio-cue">Music: *theme* [x]</span>',
  'SFX<span class="stage-dir">: x</span> y'
];

function withCueLine(audio, i) {
  const line = CUE_LINES[Math.floor(i / 5) % CUE_LINES.length];
  if (i % 10 === 0) return line + "<br>" + audio;
  return i % 10 === 5 ? audio + "<br>" + line : audio;
}

export function seededStackedRows(seed, count) {
  const g = seeded(seed);
  return Array.from({ length: count }, (_, i) => ({
    id: "r" + i,
    visualText: g.next() < 0.2 ? "" : g.cell(false).replace(/<br>/g, " "),
    audioText: withCueLine(g.cell(true), i),
    status: "todo"
  }));
}
