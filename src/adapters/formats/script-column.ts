type ColumnCells = (column: number) => readonly string[];
type Alias = (cell: string, index: number) => boolean;

const SPOKEN = /^(?:dialog(?:ue)?|narration|vo|voiceover|script)s?$/;
// why: a dash or "N/A" fills a cell without putting anything in it.
const NOTHING = /^(?:[\p{Pd}\u2212]+|n\/a|none)?$/iu;

function textIn(cells: readonly string[]): number {
  return cells.reduce((total, cell) => {
    const text = cell.replace(/<br\s*\/?>/gi, " ").trim();
    return NOTHING.test(text) ? total : total + text.length;
  }, 0);
}

function scriptColumn(header: readonly string[], label: "visual" | "audio", alias: Alias): number {
  const exact = header.findIndex(cell => cell.trim().toLowerCase() === label);
  return exact === -1 ? header.findIndex(alias) : exact;
}

// why: brackets may name another language, as in "Narration (French)", so their words must name speech too.
function namesSpokenWords(cell: string): boolean {
  const parts = cell.toLowerCase().replace(/\./g, "").replace(/voice[\s-]+over/g, "voiceover").split(/[/&+()]/)
    .map(part => part.trim().replace(/[\s:*]+$/, "")).filter(Boolean);
  return parts.length > 0 && parts.every(part => SPOKEN.test(part));
}

export function visualColumn(header: readonly string[], alias: Alias, cells: ColumnCells): number {
  const named = scriptColumn(header, "visual", alias);
  if (!/^visual\s*:?$/i.test(header[named]?.trim() ?? "") || textIn(cells(named))) return named;
  const filled = header.findIndex((cell, i) => /^(?:video|picture)s?\s*:?$/i.test(cell.trim()) && textIn(cells(i)));
  return filled === -1 ? named : filled;
}

export function audioColumn(header: readonly string[], alias: Alias, cells: ColumnCells): number {
  const named = scriptColumn(header, "audio", alias);
  if (!/^audio\s*:?$/i.test(header[named]?.trim() ?? "")) return named;
  // why: a web address is not speech; a visual column keeps counting one, since it may be all the column holds.
  const speech = (column: number) => textIn(cells(column).map(cell => cell.replace(/https?:\/\/[^\s<]+/gi, "")));
  const audio = speech(named);
  // why: beside spoken words, "Audio" holds shorter music and effects notes; a stray cell is shorter still.
  const spoken = header.findIndex((cell, i) => namesSpokenWords(cell) && speech(i) > audio);
  if (spoken !== -1) return spoken;
  return audio || !cells(named).length ? named : header.findIndex(alias);
}
