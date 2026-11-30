import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { Server } from "@hocuspocus/server";
import { openNativeSession } from "../src/adapters/collab/native/session.ts";
import { cells } from "../tests/adapters/collab/native/helpers.ts";
import { structureScript } from "../tests/adapters/collab/native/structure-harness.ts";
import { openTagTypingSamples, PROBE } from "./perf-record.mjs";
import { REPO } from "./source-scan.mjs";

const driver = ".claude/skills/run-splitpage-app/driver.mjs";
const testFile = ".claude/skills/run-splitpage-app/presence.txt";
const at = "2026-11-24T00:00:00.000Z";
const long = process.argv.includes("--perf-long");
const perf = process.argv.includes("--perf");
const typed = "presenceoverarealrelaypresenceoverarealrelay";
const rows = long ? Object.fromEntries(Array.from({ length: 300 }, (_, i) => [
  "r" + (i + 1), "Narration for beat " + (i + 1) + ". Leave enough words for this beat to take its place in the rundown."
])) : { r1: perf ? "First beat" : "<mark>First beat</mark>", r2: "Second beat", ...perf ? {} : { r3: "Third beat" } };
const session = openNativeSession({
  kind: "document",
  document: structureScript(rows, { r1: "First visual", r2: "Second visual" }),
  conversion: { cells, creation: "seed", at, by: "Editor" }
}, { actor: "Editor", sanitize: value => String(value ?? "") });
const seed = Buffer.from(session.encodeState()).toString("base64");
session.close();

const server = new Server({
  address: "127.0.0.1", port: 0, quiet: true, stopOnSignals: false,
  async onAuthenticate({ token }) {
    if (token !== "presence-test") throw new Error("Invalid presence test token");
  }
});
await server.listen();
const relayUrl = `ws://127.0.0.1:${server.address.port}`;
const mover = long ? (await import("../tests/adapters/collab/native/presence-perf-peer.mjs")).openMovingPresencePeer(relayUrl) : undefined;

const setup = [
  "open",
  "wait window.__sharedTest && document.querySelector('#rows .row')",
  "expect !document.querySelector('#shared-pill')",
  "eval window.frame=window.open('/?presence-peer=1','presence-peer','width=640,height=480');!!frame",
  "wait frame.__sharedTest && frame.document.querySelector('#rows .row')",
  "eval localStorage.setItem('splitpage-comment-author','First Editor');window.enter=async(win,deployment)=>{const retained={deployment,script:'presence',relayUrl:" +
    JSON.stringify(relayUrl) +
    ",invitation:{token:'presence-test',state:Uint8Array.from(atob(" + JSON.stringify(seed) + "),ch=>ch.charCodeAt(0))}};" +
    "for(let attempt=0;attempt<100;attempt++){const result=await win.__sharedTest.enterRetained(retained);if(result.ok)return true;if(result.reason!=='opening-pending')throw Error(result.reason);await new Promise(resolve=>setTimeout(resolve,50))}throw Error('opening-pending')};enter(window,'local')",
  "wait document.querySelector('[data-connection]')?.textContent === 'Connected'",
  ...long ? ["eval frame.close();true"] : [
    "eval window.P=frame;localStorage.setItem('splitpage-comment-author','Peer Editor');enter(P,'peer')",
    "wait P.document.querySelector('[data-connection]')?.textContent === 'Connected'"
  ],
  "eval window.Q=(win,id,field)=>win.document.querySelector('#rows .cell-editable[data-id=\"'+id+'\"][data-field=\"'+field+'\"]');true",
];

function benchmark() {
  const keys = [...typed].flatMap(letter => ["press " + letter, "sleep 65"]);
  const label = long ? "shared long moving peer" : "shared";
  const splitTyping = (side, field, name) => [
    `caret #rows .${side}-cell .cell-editable[data-id=r1]`,
    "key End",
    "eval window.__perf.reset()",
    ...keys,
    ...long ? ["sleep 250"] : [`wait Q(P,'r1','${field}').textContent.includes('${typed}')`],
    `eval window.__perf.take('${label} ${name}')`
  ];
  const lines = [
    ...(long ? [
      "expect document.querySelectorAll('#rows .row').length === 300",
      "wait !document.querySelector('[data-here-now]') || [...document.querySelectorAll('.shared-avatars .person-avatar')].some(avatar=>avatar.textContent==='ME')",
      "sleep 1000",
      "eval 'peer caret drawn: '+!!document.querySelector('body > .presence-carets .presence-caret')"
    ] : []),
    "eval " + PROBE.replace(/\n\s*/g, " "),
    ...long ? [] : ["eval Q(P,'r2','visualText').focus();true"],
    ...splitTyping("audio", "audioText", "Split typing"),
    ...long ? [] : splitTyping("visual", "visualText", "Split Visual typing"),
    ...long ? [] : ["key Space", "press prop:", ...openTagTypingSamples("shared Split Visual")],
    "click #btn-write",
    "wait window.__writerFlowTest.on()",
    "eval window.w=document.querySelector('#writer-doc');w.focus();const beat=w.querySelector('.wr-beat[data-id=r2]');getSelection().collapse(beat,beat.childNodes.length);true",
    "eval window.__perf.reset()",
    ...keys,
    ...long ? ["sleep 250"] : ["wait Q(P,'r2','audioText').textContent.includes('" + typed + "')"],
    "eval window.__perf.take('" + label + " Writer typing')",
    "eval document.querySelector('#wr-close').click();true",
    ...long ? [] : ["eval P.__sharedTest.leave().then(result=>result.ok)"],
    "eval __sharedTest.leave().then(result=>result.ok)"
  ];
  return lines;
}

const ignored = join(REPO, "node_modules", ".presence-check");
mkdirSync(ignored, { recursive: true });
const work = mkdtempSync(join(ignored, "run-"));
try {
  const suite = join(work, "presence.txt");
  const checks = long || perf ? benchmark() : [readFileSync(join(REPO, testFile), "utf8")];
  writeFileSync(suite, [...setup, ...checks].join("\n") + "\n");
  const base = Number(process.env.PERF_PORT_BASE ?? "17090");
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [
    driver, "--script", suite, "--port", String(base), "--cdp-port", String(base + 1000), "--shot-dir", process.env.PRESENCE_SHOTS ?? work
  ], { cwd: REPO, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  if (mover) {
    const { moves, movesNearEdits, carets } = mover.counts();
    if (movesNearEdits < 8 || carets < moves / 2) {
      throw new Error(`The long typing run had ${movesNearEdits} peer moves near edits and ${carets} carets, from ${moves} moves.`);
    }
    if (!mover.received(typed)) throw new Error("The moving peer did not receive both typing cases.");
  }
  process.stdout.write(stdout);
  process.stderr.write(stderr);
} catch (error) {
  console.error(error.stdout ?? "", error.stderr ?? "", error.message);
  process.exitCode = 1;
} finally {
  mover?.close();
  await server.destroy();
  rmSync(work, { recursive: true, force: true });
}
