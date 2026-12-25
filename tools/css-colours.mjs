import { appCss, cssInputs } from "./css-inputs.mjs";

export const repoUrl = new URL("../", import.meta.url);

export function readBuiltCss({ inputs = cssInputs, read } = {}) {
  return { paths: [...inputs], css: appCss(inputs, read) };
}

function delimiter(text, start, stops) {
  let quote = "", depth = 0;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") { i++; continue; }
    if (quote) { if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) throw new Error("Unclosed CSS comment");
      i = end + 1;
      continue;
    }
    if (!depth && stops.includes(ch)) return i;
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
  }
  return text.length;
}

export function cssRules(css) {
  const rules = [];
  function block(start, context) {
    let at = start;
    while (at < css.length) {
      const end = delimiter(css, at, "{};");
      const head = css.slice(at, end).trim();
      if (css[end] === "}") return end + 1;
      if (css[end] === ";") { at = end + 1; continue; }
      if (end === css.length) {
        if (head) throw new Error("Unparsed CSS: " + head);
        return end;
      }
      if (head.startsWith("@")) {
        at = block(end + 1, [...context, head]);
        continue;
      }
      const declarations = [];
      at = end + 1;
      while (at < css.length) {
        const stop = delimiter(css, at, ";}");
        const declaration = css.slice(at, stop).trim();
        if (declaration) {
          const colon = delimiter(declaration, 0, ":");
          if (colon === declaration.length) throw new Error("Invalid declaration: " + declaration);
          declarations.push({ property: declaration.slice(0, colon).trim(), value: declaration.slice(colon + 1).trim() });
        }
        at = stop + 1;
        if (css[stop] === "}") break;
        if (stop === css.length) throw new Error("Unclosed CSS rule: " + head);
      }
      rules.push({ selector: head, context, declarations });
    }
    return at;
  }
  block(0, []);
  return rules;
}

export function colourLiterals(value) {
  return [...value.matchAll(/#[\da-f]{3,8}\b|\b(?:rgba?|hsla?)\([^)]*\)/gi)].map((m) => m[0]);
}
