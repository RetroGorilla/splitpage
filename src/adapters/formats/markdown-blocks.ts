const INDENT = /^[ \t]*/;
const INDENT_CODE: Readonly<Record<string, string>> = Object.freeze({ " ": "&#32;", "\t": "&#9;" });

const columns = (indent: string): number => indent.replace(/\t/g, "    ").length;

function blockStart(rest: string, afterBlank: boolean): string {
  if (/^>/.test(rest) || /^[-+](?:[ \t]|$)/.test(rest) || /^-(?:[ \t]*-){2,}[ \t]*$/.test(rest)) return "\\" + rest;
  if (!afterBlank && /^(?:-+|=+)[ \t]*$/.test(rest)) return "\\" + rest;
  if (!afterBlank && /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*(?::?-+:?)?[ \t]*)*$/.test(rest) && /[|:]/.test(rest)) return "\\" + rest;
  if (afterBlank && /^\[[^\]]*\]:/.test(rest)) return "\\" + rest;
  const ordered = /^(\d{1,9})([.)])(?=[ \t]|$)/.exec(rest);
  if (ordered && (afterBlank || ordered[1] === "1" && rest.slice(ordered[0].length).trim())) return ordered[1] + "\\" + rest.slice((ordered[1] as string).length);
  return rest;
}

// why: a viewer would turn a typed line into a list, quote, heading, rule, table or code block and hide its characters.
export function escapeMarkdownBlocks(md: string, firstLineInline: boolean): string {
  const lines = md.split("\n");
  return lines.map((line, at) => {
    if (!at && firstLineInline) return line;
    const indent = (INDENT.exec(line) as RegExpExecArray)[0], rest = line.slice(indent.length);
    if (!rest) return line;
    const afterBlank = !at || !(lines[at - 1] as string).trim();
    if (columns(indent) >= 4) return afterBlank ? INDENT_CODE[indent.charAt(0)] + line.slice(1) : line;
    return indent + blockStart(rest, afterBlank);
  }).join("\n");
}

// why: an edited export is read without a Markdown parser, so the escapes at its line starts are undone by hand.
export function unescapeMarkdownBlocks(cell: string): string {
  return cell.replace(/^([ \t]*)\\(?=[->+=|:]|\[[^\]\\]*\]:)/gm, "$1").replace(/^([ \t]*\d{1,9})\\(?=[.)])/gm, "$1")
    .replace(/^&#32;/gm, " ").replace(/^&#9;/gm, "\t");
}
