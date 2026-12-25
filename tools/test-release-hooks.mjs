import { appJs } from "../build.mjs";
import { HISTORY_TEST_NAMES, helpMarkdown, historyTestNames, hookNames, leakedHooks, timingMarkNames } from "./release-hooks.mjs";

const CONVERTED = Object.freeze([
  "__annotateTest",
  "__appDataTest",
  "__blobsTest",
  "__brollTest",
  "__cacheTest",
  "__commandTest",
  "__desktopTest",
  "__documentGuardTest",
  "__exportTest",
  "__fileMenuTest",
  "__historyTest",
  "__prompterTest",
  "__renderTest",
  "__rundownTest",
  "__saveStatusTest",
  "__sceneSelectTest",
  "__settingsTest",
  "__sharedTest",
  "__splitpageFormats",
  "__targetTest",
  "__undoTest",
  "__updateTest",
  "__videoTest",
  "__writerFlowTest"
]);

const FAKE_DESKTOP = Object.freeze(["_failNextDraftWrites", "_blobFailNext", "0.0.0-test"]);

const HOOK_ONLY = Object.freeze(["idbRecord", "idleFlushes"]);

const SHARED_HOOK_ONLY = Object.freeze([
  "nativePeer",
  "typeReader",
  "undoReader",
  "queuedReaderUpdates",
  "deliverReaderUpdates",
  "The stored state does not hold a well-formed native script",
  "enterFrom"
]);

const SHARED_ENTRY_NOTICES = Object.freeze([
  "draft-not-kept",
  "The shared session did not start",
  "The draft writer did not detach",
  "The Writer could not settle"
]);

const RETIRED_SHARED_HOOK_ONLY = Object.freeze([
  "The peer has left",
  "The peer beat is missing",
  "The peer buffer is unavailable",
  "Your writing was kept in recovery.",
  "This line changed. Try writing again.",
  "ownershipScans",
  "appliedUpdates",
  "The late joiner has not joined",
  "The name is already given to another identity",
  "lateJoiner",
  "joinerType",
  "joinerUndo",
  "recoveryEntries",
  "nameIdentities",
  "nameBeat",
  "refusedUpdate",
  "stopReplay",
  "There is no refused update of that kind",
  "The stored shared state is incomplete",
  "The stored shared state holds no script"
]);

let passed = 0;
const failures = [];

function check(name, ok, detail) {
  if (ok) { passed++; console.log("  ok   " + name); return; }
  failures.push(name + (detail ? " — " + detail : ""));
  console.log("  FAIL " + name + (detail ? " — " + detail : ""));
}

function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

console.log("\nthe Help markdown:\n");

const help = "# Help\n\n## Editing\n\nEdit a script.\n\n## Collaboration\n\nShare a script.\n\n### Invitations\n\nInvite people.\n\n## Exporting\n\nExport a script.\n";
const helpWithoutCollaboration = "# Help\n\n## Editing\n\nEdit a script.\n\n## Exporting\n\nExport a script.\n";
eq("it keeps the entire Help when collaboration is enabled", helpMarkdown(help, true), help);
eq("it removes the Collaboration section and its subsections when disabled", helpMarkdown(help, false), helpWithoutCollaboration);

const helpWithCrlf = "# Help\r\n\r\n## Collaboration\r\n\r\nShare a script.\r\n\r\n## Editing\r\n\r\nEdit a script.\r\n";
eq("it removes the Collaboration section while preserving CRLF", helpMarkdown(helpWithCrlf, false),
  "# Help\r\n\r\n## Editing\r\n\r\nEdit a script.\r\n");

const helpWithoutSection = "# Help\n\n## Editing\n\n### Collaboration\n\n## Collaboration tips\n\nEdit a script.";
eq("it preserves Help with no Collaboration section", helpMarkdown(helpWithoutSection, false), helpWithoutSection);

console.log("\nthe hook scan:\n");

eq("names are found once each and sorted", hookNames("window.__bTest=1;a.__aTest;window.__bTest"), ["__aTest", "__bTest"]);
eq("a longer name is not a hook name", hookNames("__historyTester __history"), []);
eq("the formats global is a hook name too", hookNames("window.__splitpageFormats.state();a.__splitpageFormatsX"), ["__splitpageFormats"]);
eq("a hook outside the list is leaked", leakedHooks("window.__newThingTest=1;window.__blobsTest=1"), ["__blobsTest", "__newThingTest"]);
eq("every history fault and distinctive control name is rejected", leakedHooks(HISTORY_TEST_NAMES.join(" ")), [...HISTORY_TEST_NAMES].sort());
eq("a longer word is not a history control", historyTestNames("inspection resetForTester failNextTime"), []);
eq("a timing mark of any seam is leaked", leakedHooks('performance.mark("measure:input-command:start");performance.mark("measure:new-seam:end")'),
  ["measure:input-command:start", "measure:new-seam:end"]);
eq("a timing mark name is found once each", timingMarkNames("measure:render:end measure:render:end measure:"), ["measure:render:end"]);
console.log("\nthe release build (node build.mjs):\n");

const release = appJs(false);
eq("it exposes no hook", hookNames(release), []);
eq("no converted hook name is left in it", CONVERTED.filter((name) => release.includes(name)), []);
check("the build flag is replaced, not left as a name", !release.includes("SPLITPAGE_TEST_HOOKS"), null);
eq("the fake desktop backend and its fault switches are left out", FAKE_DESKTOP.filter((marker) => release.includes(marker)), []);
eq("the render counters and blob store controls are left out", HOOK_ONLY.filter((marker) => release.includes(marker)), []);
eq("history fault queues, controls and inspection code are left out", historyTestNames(release), []);
eq("the shared session hook, its peer and their notices are left out", [...SHARED_HOOK_ONLY, ...RETIRED_SHARED_HOOK_ONLY].filter((marker) => release.includes(marker)), []);
eq("the shared entry and its notices ship with collaboration", SHARED_ENTRY_NOTICES.filter((marker) => !release.includes(marker)), []);
check("no timing mark name of any kind is left in it", !release.includes("measure:"), null);
eq("the shared leak check finds nothing in it", leakedHooks(release), []);

console.log("\nthe test build (node build.mjs --test):\n");

const testBuild = appJs(true);
const retiredRecoveryMarkers = ["shared-recovery-panel", "Nothing in recovery.", "Reply without comment", "recovery-no-session", "removed discarded restore"];
eq("the release and test builds exclude the shared removal panel", retiredRecoveryMarkers.filter((marker) => release.includes(marker) || testBuild.includes(marker)), []);
eq("it exposes every hook, the converted ones included", hookNames(testBuild), [...CONVERTED].sort());
eq("it keeps the fake desktop backend and its fault switches", FAKE_DESKTOP.filter((marker) => !testBuild.includes(marker)), []);
eq("it keeps the render counters and blob store controls", HOOK_ONLY.filter((marker) => !testBuild.includes(marker)), []);
eq("it keeps every history fault and distinctive control name", historyTestNames(testBuild), [...HISTORY_TEST_NAMES].sort());
eq("it keeps the native shared session hook, its peer and their notices", [...SHARED_HOOK_ONLY, ...SHARED_ENTRY_NOTICES].filter((marker) => !testBuild.includes(marker)), []);
eq("it leaves out the legacy fixture and its peer", ["__legacySharedTest", ...RETIRED_SHARED_HOOK_ONLY].filter((marker) => testBuild.includes(marker)), []);

eq("the release build excludes the legacy fixture hook", ["__legacySharedTest"].filter((marker) => release.includes(marker)), []);

console.log(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length) {
  for (const f of failures) console.log("  " + f);
  process.exit(1);
}
