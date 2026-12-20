export const PHONE_EDGE = 761;

export function topLevelRules(css) {
  const rules = [];
  let depth = 0, start = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end === -1) throw new Error("the CSS has a comment that never ends");
      i = end + 1;
    } else if (c === '"' || c === "'") {
      for (i++; i < css.length && css[i] !== c; i++) if (css[i] === "\\") i++;
      if (i >= css.length) throw new Error("the CSS has a string that never ends");
    } else if (c === "{") depth++;
    else if (c === "}" && --depth < 0) throw new Error("the CSS closes a block it never opened");
    else if (depth === 0 && (c === "}" || c === ";")) { rules.push(css.slice(start, i + 1)); start = i + 1; }
  }
  if (depth) throw new Error("the CSS has a block that never ends");
  if (start < css.length) rules.push(css.slice(start));
  return rules;
}

export function desktopWidthQuery(rule) {
  const query = /^@media([^{]*)\{/.exec(rule.replace(/\/\*[\s\S]*?\*\//g, "").trim())?.[1];
  if (!query) return null;
  const edges = [...query.matchAll(/\((min|max)-width:\s*([\d.]+)px\)/g)].map(([, side, px]) => Number(px) + (side === "max" ? 1 : 0));
  return edges.some((px) => px > PHONE_EDGE) ? query.trim().replace(/\s+/g, " ") : null;
}

// why: when a width query flips, Chromium restyles every element the query's whole sheet can match, so one sheet for
// the app restyled every beat at each desktop breakpoint; the order, and so the cascade, is the source's
export function cssSheets(css) {
  const sheets = [];
  let last;
  for (const rule of topLevelRules(css)) {
    const query = rule.trim() ? desktopWidthQuery(rule) : last;
    if (!sheets.length || query !== last) sheets.push("");
    sheets[sheets.length - 1] += rule;
    last = query;
  }
  return sheets;
}
