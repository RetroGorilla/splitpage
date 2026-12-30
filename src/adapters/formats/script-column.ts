export function scriptColumn(header: readonly string[], label: "visual" | "audio",
  alias: (cell: string, index: number) => boolean): number {
  const exact = header.findIndex(cell => cell.trim().toLowerCase() === label);
  return exact === -1 ? header.findIndex(alias) : exact;
}

const SPOKEN = /^(?:dialog(?:ue)?|narration|vo|voiceover|script)s?$/;
const ALWAYS_SPOKEN = /^(?:dialog(?:ue)?|narration)s?$/;

function namesSpokenWords(cell: string, leftOfVisual: boolean): boolean {
  const plain = cell.toLowerCase().replace(/\([^()]*\)|\./g, "").replace(/voice[\s-]+over/g, "voiceover");
  // why: left of Visual, "Script" or "VO" may label a row, with a script number or an actor's name.
  const names = leftOfVisual ? ALWAYS_SPOKEN : SPOKEN;
  return plain.split(/[/&+]/).every(part => names.test(part.trim().replace(/[\s:*]+$/, "")));
}

export function audioColumn(header: readonly string[], visual: number,
  alias: (cell: string, index: number) => boolean, eligible: (column: number) => boolean): number {
  const named = scriptColumn(header, "audio", alias);
  if (!/^audio\s*:?$/i.test(header[named]?.trim() ?? "")) return named;
  // why: beside a column named for the spoken words, "Audio" holds the music and effects.
  const spoken = header.findIndex((cell, i) => i !== visual && namesSpokenWords(cell, i < visual) && eligible(i));
  return spoken === -1 ? named : spoken;
}
