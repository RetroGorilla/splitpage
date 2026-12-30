type ColumnCells = (column: number) => readonly string[];
type Alias = (cell: string, index: number) => boolean;

const SPOKEN = /^(?:dialog(?:ue)?|narration|vo|voiceover|script)s?$/;
// why: a dash or "N/A" fills a cell without putting anything in it.
const NOTHING = /^(?:[\p{Pd}\u2212]+|n\/a|none)?$/iu;

const plain = (cell: string): string => cell.replace(/<br\s*\/?>/gi, " ").trim();

function textIn(cells: readonly string[]): number {
  return cells.reduce((total, cell) => {
    const text = plain(cell);
    return NOTHING.test(text) ? total : total + text.length;
  }, 0);
}

// why: a reimport works these out from the script again, so leaving them out of Splitpage's own table loses nothing.
const OWN_DERIVED = /^(?:beat|start|read|b-?roll)$/i;
const NUMBERING = /^(?:#|no\.?|number|index|beat|scene|shot|row)$/i;
const ROW_NUMBER = /^(?:[A-Z]+\.)?\d{1,4}[a-z]?\.?$/i;

export function leftOutColumns(header: readonly string[], used: (column: number) => boolean, cells: ColumnCells, own: boolean): string[] {
  return header.flatMap((cell, column) => {
    const name = plain(cell).replace(/\s+/g, " ").replace(/\s*:$/, "");
    if (!name || used(column) || own && OWN_DERIVED.test(name)) return [];
    const unset = own && /^status$/i.test(name) ? "To do" : "";
    const filled = cells(column).map(plain).filter(text => !NOTHING.test(text) && text !== unset);
    return !filled.length || NUMBERING.test(name) && filled.every(text => ROW_NUMBER.test(text)) ? [] : [name];
  });
}

const ASIDE = /^(?:#|no\.?|number|time|status|notes?|comments?)$/i;
const COUNT = /^~?\d[\d.,\s]*(?:words?)?$/i;

// why: "Words" may hold a word count, and any other column may hold the narration, so both keep the old reading
export function pictureAndWords(header: readonly string[], cells: ColumnCells, rows: readonly (readonly unknown[])[]): readonly [number, number] | null {
  const width = rows.reduce((most, row) => Math.max(most, row.length), 0);
  const names = Array.from({ length: width }, (_, column) => plain(header[column] ?? ""));
  const picture = names.findIndex(name => /^pictures?$/i.test(name)), words = names.findIndex(name => /^words$/i.test(name));
  if (picture === -1 || words === -1 || cells(words).every(cell => NOTHING.test(plain(cell)) || COUNT.test(plain(cell)))) return null;
  const complete = names.every((name, column) => column === picture || column === words || ASIDE.test(name) ||
    !name && cells(column).every(cell => !plain(cell)));
  return complete ? [picture, words] : null;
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

// why: a web address is not speech; a visual column keeps counting one, since it may be all the column holds.
function speechIn(cells: ColumnCells, column: number): number {
  return textIn(cells(column).map(cell => cell.replace(/https?:\/\/[^\s<]+/gi, "")));
}

// why: a loose match such as "Voice actor" gives way only to more text, so a stray spoken cell cannot replace it.
export function spokenColumn(header: readonly string[], taken: number, visual: number, cells: ColumnCells): number {
  if (taken === -1 || namesSpokenWords(header[taken] ?? "")) return taken;
  if (header.some(cell => /^audio\s*:?$/i.test(cell.trim()))) return taken;
  const loose = speechIn(cells, taken);
  const spoken = header.findIndex((cell, i) => i !== visual && namesSpokenWords(cell) && speechIn(cells, i) > loose);
  return spoken === -1 ? taken : spoken;
}

export function audioColumn(header: readonly string[], alias: Alias, cells: ColumnCells): number {
  const named = scriptColumn(header, "audio", alias);
  if (!/^audio\s*:?$/i.test(header[named]?.trim() ?? "")) return named;
  const speech = (column: number) => speechIn(cells, column);
  const audio = speech(named);
  // why: beside spoken words, "Audio" holds shorter music and effects notes; a stray cell is shorter still.
  const spoken = header.findIndex((cell, i) => namesSpokenWords(cell) && speech(i) > audio);
  if (spoken !== -1) return spoken;
  return audio || !cells(named).length ? named : header.findIndex(alias);
}
