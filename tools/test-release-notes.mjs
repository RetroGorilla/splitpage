import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { NOTES_LIMIT, changelogSection, releaseNotes, unwrap } from "./release-notes.mjs";

let passed = 0;
const failures = [];

function eq(name, actual, expected) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { passed++; console.log("  ok   " + name); return; }
  const detail = `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
  failures.push(`${name} — ${detail}`);
  console.log(`  FAIL ${name} — ${detail}`);
}

const DASH = "—";
const SHA = "c".repeat(40);
const CHANGELOG = [
  "# Changelog",
  "",
  "Intro text.",
  "",
  "## Unreleased",
  "",
  "### Added",
  "- Next thing.",
  "",
  `## 0.5.10 ${DASH} 2026-12-05`,
  "",
  "### Fixed",
  "- Ten.",
  "",
  `## 0.5.1 ${DASH} 2026-11-27`,
  "",
  "Summary of 0.5.1.",
  "",
  "### Added",
  "- One.",
  "",
  "### Changed",
  "- Two.",
  "  continued line.",
  "",
  "### Fixed",
  "- Three.",
  "",
  `## 0.5.0-beta.1 ${DASH} 2026-11-20`,
  "",
  "- Beta.",
  "",
  `## 0.5.0 ${DASH} 2026-11-27`,
  "",
  "- Zero.",
  "",
  `## 0.4.0 ${DASH} 2026-11-01`,
  "",
  "",
  `## 0.3.0 ${DASH} 2026-10-01`,
  "",
  "- Oldest.",
  ""
].join("\n");

const text = (changelog, name) => changelogSection(changelog, name)?.text ?? null;

console.log("\nsections:\n");

eq("a version's section runs from its heading to the next ## heading, subsections included", text(CHANGELOG, "0.5.1"), "Summary of 0.5.1.\n\n### Added\n- One.\n\n### Changed\n- Two.\n  continued line.\n\n### Fixed\n- Three.");
eq("the heading is the one with the long dash and date", changelogSection(CHANGELOG, "0.5.1").heading, `## 0.5.1 ${DASH} 2026-11-27`);
eq("the first section in the file", text(CHANGELOG, "Unreleased"), "### Added\n- Next thing.");
eq("the last section in the file runs to the end", text(CHANGELOG, "0.3.0"), "- Oldest.");
eq("0.5.1 does not match 0.5.10", text(CHANGELOG, "0.5.10"), "### Fixed\n- Ten.");
eq("0.5.10 does not match 0.5.1", text(CHANGELOG, "0.5.1").includes("Ten"), false);
eq("0.5.0 does not match 0.5.0-beta.1", text(CHANGELOG, "0.5.0"), "- Zero.");
eq("0.5.0-beta.1 has its own section", text(CHANGELOG, "0.5.0-beta.1"), "- Beta.");
eq("0.5 matches no section", changelogSection(CHANGELOG, "0.5"), null);
eq("a missing version has no section", changelogSection(CHANGELOG, "9.9.9"), null);
eq("an empty section is found and empty", text(CHANGELOG, "0.4.0"), "");
eq("an en dash or a hyphen between version and date also ends the name", [text("## 1.0.0 – 2026-01-01\n- en\n", "1.0.0"), text("## 1.0.0 - 2026-01-01\n- hy\n", "1.0.0")], ["- en", "- hy"]);
eq("a ### heading naming the version is not a section", changelogSection("### 1.0.0\n- no\n", "1.0.0"), null);

const crlf = CHANGELOG.replace(/\n/g, "\r\n");
eq("CRLF line endings give the same section, with LF endings", text(crlf, "0.5.1"), text(CHANGELOG, "0.5.1"));
eq("CRLF: the last section", text(crlf, "0.3.0"), "- Oldest.");
eq("CRLF: an empty section", text(crlf, "0.4.0"), "");

console.log("\nwrapped lines:\n");

eq("a wrapped paragraph becomes one line", unwrap("This release adds\nrelay accounts and\nsharing."), "This release adds relay accounts and sharing.");
eq("a list item's indented continuation joins the item", unwrap("- Rename an item\n  in Production.\n- Next item."), "- Rename an item in Production.\n- Next item.");
eq("a nested list item stays its own line", unwrap("- Outer item\n  wraps here:\n  - Inner item\n    wraps too.\n  - Second inner."), "- Outer item wraps here:\n  - Inner item wraps too.\n  - Second inner.");
eq("blank lines and headings stay", unwrap("Intro\nline.\n\n### Added\n- One."), "Intro line.\n\n### Added\n- One.");
eq("other list markers start their own line", unwrap("Text\n* star\n+ plus\n1. one\n2) two"), "Text\n* star\n+ plus\n1. one\n2) two");
eq("table rows, block quotes and HTML stay as written", unwrap("| a | b |\n| - | - |\n| 1 | 2 |\n> quote\n> more\n<details>\ntext"), "| a | b |\n| - | - |\n| 1 | 2 |\n> quote\n> more\n<details>\ntext");
eq("a fenced code block stays as written", unwrap("Run:\n```\nnode a\nnode b\n```\nafter\nthat."), "Run:\n```\nnode a\nnode b\n```\nafter that.");
eq("a hard line break stays", unwrap("one  \ntwo\\\nthree"), "one  \ntwo\\\nthree");
eq("every word is kept", unwrap(text(CHANGELOG, "0.5.1")).split(/\s+/), text(CHANGELOG, "0.5.1").split(/\s+/));

console.log("\nnotes:\n");

{
  const result = releaseNotes({ changelog: CHANGELOG, version: "0.5.1", sha: SHA });
  eq("a release with a section passes", result.ok, true);
  eq("the notes are the section with its wrapped lines joined, a rule, the build line and the changelog link at the tag", result.notes, [
    "Summary of 0.5.1.\n\n### Added\n- One.\n\n### Changed\n- Two. continued line.\n\n### Fixed\n- Three.",
    "",
    "---",
    "",
    `Built from RetroGorilla/splitpage at ${SHA} by the Release workflow. Full changelog: https://github.com/RetroGorilla/splitpage/blob/v0.5.1/CHANGELOG.md`,
    ""
  ].join("\n"));
}

{
  const result = releaseNotes({ changelog: CHANGELOG, version: "9.9.9", sha: SHA });
  eq("a stable version with no section fails", result.ok, false);
  eq("and says which heading is missing", result.problem, `CHANGELOG.md has no section for 9.9.9: add "## 9.9.9 ${DASH} <date>" before tagging v9.9.9`);
  eq("a stable version never falls back to Unreleased", releaseNotes({ changelog: CHANGELOG, version: "0.6.0", sha: SHA }).ok, false);
}

{
  const result = releaseNotes({ changelog: CHANGELOG, version: "0.4.0", sha: SHA });
  eq("an empty section fails", result.ok, false);
  eq("and names the section", result.problem, `the CHANGELOG.md section "## 0.4.0 ${DASH} 2026-11-01" used for 0.4.0 is empty: write what changed before tagging v0.4.0`);
}

console.log("\npre-releases:\n");

{
  const exact = releaseNotes({ changelog: CHANGELOG, version: "0.5.0-beta.1", sha: SHA });
  eq("a pre-release with its own section uses it", [exact.ok, exact.heading, exact.notes.startsWith("- Beta.\n")], [true, `## 0.5.0-beta.1 ${DASH} 2026-11-20`, true]);
  const unreleased = releaseNotes({ changelog: CHANGELOG, version: "0.6.0-beta.1", sha: SHA });
  eq("a pre-release without its own section uses Unreleased", [unreleased.ok, unreleased.heading, unreleased.notes.startsWith("### Added\n- Next thing.\n")], [true, "## Unreleased", true]);
  eq("its changelog link still points at its own tag", unreleased.notes.includes("/blob/v0.6.0-beta.1/CHANGELOG.md"), true);
  const emptyUnreleased = releaseNotes({ changelog: "## Unreleased\n\n## 0.5.0 — 2026-11-27\n- Zero.\n", version: "0.6.0-beta.1", sha: SHA });
  eq("an empty Unreleased fails the pre-release", [emptyUnreleased.ok, emptyUnreleased.problem], [false, "the CHANGELOG.md section \"## Unreleased\" used for 0.6.0-beta.1 is empty: write what changed before tagging v0.6.0-beta.1"]);
  const none = releaseNotes({ changelog: "## 0.5.0 — 2026-11-27\n- Zero.\n", version: "0.6.0-beta.1", sha: SHA });
  eq("no own section and no Unreleased fails, naming both", none.problem, `CHANGELOG.md has no section for 0.6.0-beta.1: add "## 0.6.0-beta.1 ${DASH} <date>" or "## Unreleased" before tagging v0.6.0-beta.1`);
  const emptyOwn = releaseNotes({ changelog: `## Unreleased\n- Next.\n\n## 0.6.0-beta.1 ${DASH} 2026-12-01\n\n`, version: "0.6.0-beta.1", sha: SHA });
  eq("an empty own section fails rather than falling back", emptyOwn.ok, false);
}

console.log("\nsize:\n");

{
  const footer = releaseNotes({ changelog: "## 1.0.0\n- x\n", version: "1.0.0", sha: SHA }).notes.length - "- x".length;
  const fits = "a".repeat(NOTES_LIMIT - footer);
  eq("notes of exactly the limit pass", releaseNotes({ changelog: `## 1.0.0\n${fits}\n`, version: "1.0.0", sha: SHA }).ok, true);
  const over = releaseNotes({ changelog: `## 1.0.0\n${fits}a\n`, version: "1.0.0", sha: SHA });
  eq("one byte over fails", [over.ok, over.problem], [false, `the release notes for 1.0.0 from "## 1.0.0" are ${NOTES_LIMIT + 1} bytes, over GitHub's ${NOTES_LIMIT}: shorten the section`]);
  const wide = "é".repeat(Math.ceil((NOTES_LIMIT - footer + 1) / 2));
  eq("the limit counts UTF-8 bytes, not characters", releaseNotes({ changelog: `## 1.0.0\n${wide}\n`, version: "1.0.0", sha: SHA }).ok, false);
}

console.log("\ncommand line:\n");

{
  const dir = mkdtempSync(join(tmpdir(), "release-notes-"));
  try {
    const changelog = join(dir, "CHANGELOG.md");
    writeFileSync(changelog, CHANGELOG.replace(/\n/g, "\r\n"));
    const out = join(dir, "out", "notes.md");
    const run = (args) => spawnSync(process.execPath, [fileURLToPath(new URL("./release-notes.mjs", import.meta.url)),"--changelog", changelog, ...args], { encoding: "utf8", timeout: 30000 });
    const ok = run(["--version", "0.5.1", "--sha", SHA, "--out", out]);
    eq("a release with a section exits 0", ok.status, 0);
    eq("and writes the notes file", readFileSync(out, "utf8"), releaseNotes({ changelog: CHANGELOG, version: "0.5.1", sha: SHA }).notes);
    const missing = run(["--version", "9.9.9", "--sha", SHA, "--out", join(dir, "missing.md")]);
    eq("a missing section exits 1", missing.status, 1);
    eq("with an error annotation", missing.stdout.trim(), `::error::CHANGELOG.md has no section for 9.9.9: add "## 9.9.9 ${DASH} <date>" before tagging v9.9.9`);
    eq("without --sha it exits 1", run(["--version", "0.5.1"]).status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log("\nrelease workflow:\n");

{
  const workflow = parse(readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8"));
  const build = workflow.jobs.build;
  const draft = workflow.jobs.draft;
  const notesStep = build.steps.find((step) => step.run && step.run.includes("tools/release-notes.mjs"));
  const versionIndex = build.steps.findIndex((step) => step.id === "version");
  const installIndex = build.steps.findIndex((step) => step.run === "npm ci");
  const draftStep = draft.steps.find((step) => step.run && step.run.includes("gh release create"));
  eq("the build job writes the notes for a tag", notesStep?.if, "github.ref_type == 'tag'");
  eq("before anything is installed or built", build.steps.indexOf(notesStep) > versionIndex && build.steps.indexOf(notesStep) < installIndex, true);
  const importsOf = (file) => [...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(/^import\b[^;]*?from "([^"]+)";\r?$/gm)].map((m) => m[1]);
  const local = importsOf("./release-notes.mjs").filter((name) => name.startsWith("./"));
  const packages = [...importsOf("./release-notes.mjs"), ...local.flatMap(importsOf)].filter((name) => !name.startsWith("node:") && !name.startsWith("./"));
  eq("the import scan reads the script's imports", importsOf("./release-notes.mjs").includes("node:fs") && local.includes("./main-module.mjs"), true);
  eq("so the script and the tools it imports need only Node built-ins", packages, []);
  eq("the build job keeps the workflow's read-only token", build.permissions, undefined);
  eq("the draft job checks nothing out", draft.steps.some((step) => String(step.uses ?? "").startsWith("actions/checkout@")), false);
  eq("the draft passes the notes as a file", /--notes-file notes\/notes\.md\b/.test(draftStep.run), true);
  eq("and never as --notes text", /--notes\s/.test(draftStep.run), false);
  eq("every action is pinned to a full commit sha", Object.values(workflow.jobs).flatMap((job) => job.steps).filter((step) => step.uses).every((step) => /@[0-9a-f]{40}$/.test(step.uses)), true);
}

console.log(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length) {
  for (const f of failures) console.log("  " + f);
  process.exit(1);
}
