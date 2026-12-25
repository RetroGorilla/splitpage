import { existsSync } from "node:fs";
import { registerHooks } from "node:module";

const REPO = new URL("../", import.meta.url).href;
const JSDOM = new URL(import.meta.url).searchParams.get("jsdom");
const FORMATS = { ts: "module-typescript", mjs: "module" };
const RELATIVE_FILE = /^\.\.?\/[^?#%\\]+\.(ts|mjs)$/;
const present = new Map();

function isPresent(url) {
  let found = present.get(url);
  if (found === undefined) present.set(url, found = existsSync(new URL(url)));
  return found;
}

function resolve(specifier, context, nextResolve) {
  if (specifier === "jsdom" && JSDOM) return { url: JSDOM, format: "commonjs", shortCircuit: true };
  const extension = context.conditions.includes("import") && RELATIVE_FILE.exec(specifier)?.[1];
  if (extension && context.parentURL?.startsWith(REPO) && !context.parentURL.includes("/node_modules/")) {
    const url = new URL(specifier, context.parentURL).href;
    if (isPresent(url)) return { url, format: FORMATS[extension], shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

registerHooks({ resolve });
