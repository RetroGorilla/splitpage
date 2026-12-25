import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const REPO = new URL("../", import.meta.url).href;
const JSDOM = new URL(import.meta.url).searchParams.get("jsdom");
const { version: INSTALLED } = JSON.parse(readFileSync(new URL("node_modules/jsdom/package.json", REPO), "utf8"));
if (!JSDOM || !new URL(JSDOM).pathname.split("/").pop().startsWith(`jsdom-${INSTALLED}-`) || !existsSync(new URL(JSDOM))) {
  throw new Error(`test-loader: ${JSDOM ?? "no jsdom bundle"} is not a bundle of the installed jsdom ${INSTALLED}; start the tests with tools/run-tests.mjs, which builds it`);
}
const FORMATS = { ts: "module-typescript", mjs: "module" };
const RELATIVE_FILE = /^\.\.?\/[^?#%\\]+\.(ts|mjs)$/;
const present = new Map();

function isPresent(url) {
  let found = present.get(url);
  if (found === undefined) present.set(url, found = existsSync(new URL(url)));
  return found;
}

function resolve(specifier, context, nextResolve) {
  if (specifier === "jsdom") return { url: JSDOM, format: "commonjs", shortCircuit: true };
  const extension = context.conditions.includes("import") && RELATIVE_FILE.exec(specifier)?.[1];
  if (extension && context.parentURL?.startsWith(REPO) && !context.parentURL.includes("/node_modules/")) {
    const url = new URL(specifier, context.parentURL).href;
    if (isPresent(url)) return { url, format: FORMATS[extension], shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

registerHooks({ resolve });
