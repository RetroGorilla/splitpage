import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMain } from "./main-module.mjs";

export const REPOSITORY = "RetroGorilla/splitpage";
export const UNRELEASED = "Unreleased";
export const NOTES_LIMIT = 125000;

function headingName(line) {
  return line.slice(3).split(/\s+[—–-]\s+/)[0].trim();
}

export function changelogSection(changelog, name) {
  const lines = String(changelog).split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith("## ") && headingName(line) === name);
  if (start < 0) return null;
  const next = lines.findIndex((line, index) => index > start && line.startsWith("## "));
  const body = lines.slice(start + 1, next < 0 ? lines.length : next);
  return { heading: lines[start], text: body.join("\n").trim() };
}

const STARTS_BLOCK = /^(?:[-*+]\s|\d+[.)]\s|#|>|\||<|```|~~~)/;
const FENCE = /^\s*(?:```|~~~)/;

export function unwrap(text) {
  const out = [];
  let fenced = false;
  let joinable = false;
  for (const line of text.split("\n")) {
    if (FENCE.test(line)) fenced = !fenced;
    const trimmed = line.trimStart();
    if (!fenced && joinable && trimmed && !STARTS_BLOCK.test(trimmed) && !FENCE.test(line)) {
      out[out.length - 1] += " " + trimmed;
    } else {
      out.push(line);
    }
    const last = out[out.length - 1];
    joinable = !fenced && last.trim() !== "" && !/^\s*(?:#|\||<|```|~~~)/.test(last) && !/(?: {2}|\\)$/.test(last);
  }
  return out.join("\n");
}

export function isPrerelease(version) {
  return version.includes("-");
}

export function releaseNotes({ changelog, version, sha, repository = REPOSITORY }) {
  const exact = changelogSection(changelog, version);
  const fallback = !exact && isPrerelease(version) ? changelogSection(changelog, UNRELEASED) : null;
  const section = exact ?? fallback;
  if (!section) {
    const wanted = isPrerelease(version) ? `"## ${version} — <date>" or "## ${UNRELEASED}"` : `"## ${version} — <date>"`;
    return { ok: false, problem: `CHANGELOG.md has no section for ${version}: add ${wanted} before tagging v${version}` };
  }
  if (!section.text) {
    return { ok: false, problem: `the CHANGELOG.md section "${section.heading}" used for ${version} is empty: write what changed before tagging v${version}` };
  }
  const notes = [
    unwrap(section.text),
    "",
    "---",
    "",
    `Built from ${repository} at ${sha} by the Release workflow. Full changelog: https://github.com/${repository}/blob/v${version}/CHANGELOG.md`,
    ""
  ].join("\n");
  const size = Buffer.byteLength(notes, "utf8");
  if (size > NOTES_LIMIT) {
    return { ok: false, problem: `the release notes for ${version} from "${section.heading}" are ${size} bytes, over GitHub's ${NOTES_LIMIT}: shorten the section` };
  }
  return { ok: true, notes, heading: section.heading };
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { version: { type: "string" }, sha: { type: "string" }, out: { type: "string" }, changelog: { type: "string" } } });
  const changelogPath = values.changelog ?? join(dirname(fileURLToPath(import.meta.url)), "..", "CHANGELOG.md");
  if (!values.version || !values.sha) {
    console.log("::error::release-notes: --version and --sha are required");
    process.exit(1);
  }
  const result = releaseNotes({ changelog: readFileSync(changelogPath, "utf8"), version: values.version, sha: values.sha });
  if (!result.ok) {
    console.log(`::error::${result.problem}`);
    process.exit(1);
  }
  console.error(`release-notes: ${values.version} takes its notes from "${result.heading}"`);
  if (values.out) {
    mkdirSync(dirname(values.out), { recursive: true });
    writeFileSync(values.out, result.notes);
  } else {
    process.stdout.write(result.notes);
  }
}
