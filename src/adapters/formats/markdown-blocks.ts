const INDENT = /^[ \t]*/;
const INDENT_CODE: Readonly<Record<string, string>> = Object.freeze({ " ": "&#032;", "\t": "&#009;" });
const UNDERLINE = /^(?:-+|=+)[ \t]*$/, TABLE_DELIMITER = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*(?::?-+:?[ \t]*)?)*$/;

const columns = (indent: string): number => indent.replace(/\t/g, "    ").length;

function blockStart(rest: string, afterBlank: boolean, underBlank: boolean, onward: () => string): string {
  if (/^>/.test(rest) || /^[-+](?:[ \t]|$)/.test(rest) || /^-(?:[ \t]*-){2,}[ \t]*$/.test(rest)) return "\\" + rest;
  if (underBlank && UNDERLINE.test(rest)) return "\\" + rest;
  if (underBlank && TABLE_DELIMITER.test(rest) && /[|:]/.test(rest)) return "\\" + rest;
  // why: a link definition's label may run over several lines, so the lines below belong to the test.
  if (afterBlank && rest.startsWith("[") && /^\[(?:\\.|[^\]\\])*\]:/.test(onward())) return "\\" + rest;
  const ordered = /^(\d{1,9})([.)])(?=[ \t]|$)/.exec(rest);
  if (ordered && (afterBlank || ordered[1] === "1" && rest.slice(ordered[0].length).trim())) return ordered[1] + "\\" + rest.slice((ordered[1] as string).length);
  return rest;
}

// why: a link definition's label cannot cross a blank line, and reading on past it makes a long cell slow.
function paragraphFrom(lines: readonly string[], at: number): string {
  let end = at + 1;
  while (end < lines.length && (lines[end] as string).trim()) end++;
  return lines.slice(at, end).join("\n");
}

// why: a viewer would turn a typed line into a list, quote, heading, rule, table or code block and hide its characters.
export function escapeMarkdownBlocks(md: string, visual: boolean): string {
  const lines = md.split("\n");
  return lines.map((line, at) => {
    if (!at && visual) return line;
    const indent = (INDENT.exec(line) as RegExpExecArray)[0], rest = line.slice(indent.length);
    if (!rest) return line;
    const afterBlank = !at || !(lines[at - 1] as string).trim();
    if (columns(indent) >= 4) return afterBlank ? INDENT_CODE[indent.charAt(0)] + line.slice(1) : line;
    // why: the writer ends a Visual's blank line with "\", so a viewer reads it as text above this line.
    return indent + blockStart(rest, afterBlank, visual || !afterBlank, () => paragraphFrom(lines, at).slice(indent.length));
  }).join("\n");
}

// why: an edited export is read without a Markdown parser, so the writer's escapes are undone by hand.
export function unescapeMarkdownBlocks(cell: string): string {
  // why: the writer escapes backticks only where a cell holds two or more, so a lone one was typed into the file.
  const ticks = (cell.match(/\\\\|\\`/g) || []).filter(found => found === "\\`").length > 1;
  return cell.replace(/^([ \t]*)\\(?=[->+=|:]|\[(?:\\.|[^\]\\])*\]:)/gm, "$1").replace(/^([ \t]*\d{1,9})\\(?=[.)])/gm, "$1")
    .replace(/^&#032;/gm, " ").replace(/^&#009;/gm, "\t")
    // why: a typed "\\" pair is matched whole, so neither half is taken for an escape of what follows.
    .replace(/(\\\\)|\\(?=(`)|&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});|!(?:[*~]|<\/?(?:u|mark)>)*\[)/g,
      (found, pair: string | undefined, tick: string | undefined) => pair ?? (tick && !ticks ? found : ""));
}
