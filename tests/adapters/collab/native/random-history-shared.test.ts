import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { openFormat4Relay } from "../../../../src/adapters/collab/format4/relay.ts";
import type { HistoryWorkerReply, HistoryWorkerRequest } from "../../../../src/adapters/collab/native/history-worker-entry.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { sharedHistoryHttp } from "../../../../src/adapters/collab/native/version-http.ts";
import { sharedPictureHttp } from "../../../../src/adapters/collab/native/picture-http.ts";
import { deepDiff, edit, EDIT_KINDS, plain, random, SCRIPT_ROWS } from "../../../../tools/random-history/ops.ts";
import type { Ctx } from "../../../../tools/random-history/ops.ts";
import { cells } from "./helpers.ts";
import { BODY_PORTS } from "./record-harness.ts";
import { RelayBridge, RelaySignals } from "./relay-harness.ts";
import { ORIGIN, serverHarness } from "./server-harness.ts";

after(() => { dom.window.close(); });

const FROM = Number(process.env.RH_FROM ?? 1), COUNT = Number(process.env.RH_COUNT ?? 10);
const BATCH = Number(process.env.RH_BATCH ?? 20);
const OUT = process.env.RH_OUT;
const SHRINK = process.env.RH_SHRINK === "1";
const ONLY = process.env.RH_STEPS?.split(",").map(Number);
const TRACE = process.env.RH_TRACE === "1";
const WAIT = Number(process.env.RH_WAIT ?? 15_000);

const messages: HistoryWorkerReply[] = [];
Reflect.set(globalThis, "postMessage", (reply: HistoryWorkerReply) => { messages.push(reply); });
await import("../../../../src/adapters/collab/native/history-worker-entry.ts");
const worker = Reflect.get(globalThis, "onmessage") as (event: { data: HistoryWorkerRequest }) => void;
Reflect.deleteProperty(globalThis, "postMessage");

function askWorker(data: HistoryWorkerRequest): HistoryWorkerReply {
  Reflect.set(globalThis, "postMessage", (reply: HistoryWorkerReply) => { messages.push(reply); });
  try { worker({ data }); } finally { Reflect.deleteProperty(globalThis, "postMessage"); }
  const reply = messages.pop();
  assert.ok(reply, "history worker did not answer");
  return reply;
}

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z7cAAAAASUVORK5CYII=", "base64");
const pictureBytes = (digit: number) => new Uint8Array(Buffer.concat([PNG, Buffer.from([digit])]));
const pictureRecord = (digit: number) => ({ sha256: createHash("sha256").update(pictureBytes(digit)).digest("hex"), width: 1, height: 1, mime: "image/png" as const });

interface Step { readonly kind: string; readonly actor: number; readonly seed: number }

const SPECIAL = [
  "sync", "sync", "sync", "name", "look", "restore", "restore", "restore", "race", "whileTyping", "offline", "online", "online",
  "upload", "restart", "rejoin"
];

function plan(seed: number): { writers: number; steps: Step[] } {
  const rand = random(seed);
  const writers = 2 + Math.floor(rand() * 2);
  const length = 20 + Math.floor(rand() * 41);
  const steps: Step[] = [];
  for (let i = 0; i < length; i++) {
    const special = rand() < 0.3;
    const list: readonly string[] = special ? SPECIAL : EDIT_KINDS;
    steps.push({ kind: list[Math.floor(rand() * list.length)] as string, actor: Math.floor(rand() * writers), seed: Math.floor(rand() * 2 ** 31) });
  }
  return { writers, steps };
}

class Fault extends Error {
  readonly check: string;
  constructor(check: string, detail: string) { super(detail); this.check = check; }
}

interface Writer {
  readonly name: string;
  relay: ReturnType<typeof openFormat4Relay>;
  readonly bridge: RelayBridge;
  offline: boolean;
  synced: number;
  restored: number;
  clashes: unknown[];
  readonly offlineTyped: string[];
  problems: string[];
}

type View = { document: any; outline: unknown; pictures: string[]; alternatives: unknown };

function view(writer: Writer): View {
  const session = writer.relay.session();
  return structuredClone({
    document: session.document(), outline: session.historyOutline(),
    pictures: session.pictureReferences().required.sort(), alternatives: session.shotAlternatives() ?? []
  }) as View;
}

const cellText = (document: any): string =>
  [...document.rows, ...(document.archivedBeats ?? [])].map((row: any) => plain(row.audioText) + " " + plain(row.visualText)).join(" ");
const allText = (value: unknown): string => JSON.stringify(value);

async function play(t: TestContext, kit: ReturnType<typeof serverHarness>, server: { run: ReturnType<ReturnType<typeof serverHarness>["launch"]>; port: number },
  seed: number, keep: ReadonlySet<number> | null, log: string[]): Promise<void> {
  const { writers: count, steps } = plan(seed);
  const source = migrateRows({ schema: 5, title: "Random", docId: "d" + seed.toString(16).padStart(32, "0"), rows: structuredClone(SCRIPT_ROWS), sections: [{ id: "H0", name: "Opening", firstSceneId: "A" }] });
  const state = documentToFormat4(source, cells);
  const { scriptId, owner } = await server.run.createScriptWithCredentials(randomUUID(), state);
  assert.ok(owner);
  const token = owner.token;
  const http = sharedHistoryHttp(`http://127.0.0.1:${server.port}`, scriptId, token);
  const pictures = sharedPictureHttp(`http://127.0.0.1:${server.port}`, scriptId, token);
  const signal = t.signal;
  const ctx: Ctx = { next: 0, typed: [] };
  const writers: Writer[] = [];
  const options = (name: string) => ({ actor: name, sanitize: BODY_PORTS.sanitize, noticeJournal: true as const });
  const uploaded = new Set<number>(), wanted = new Set<number>();
  const gallery = (digit: number) => { wanted.add(digit); return pictureRecord(digit); };
  const names = new Map<number, string>(), cuts = new Map<number, { document: unknown; bytes: string }>(), seen = new Set<number>(), protectedCuts = new Set<number>();

  function attach(name: string, bridge: RelayBridge, url: string): Writer {
    const session = openFormat4LiveSession({ kind: "stored-script", state }, options(name));
    session.ydoc.clientID = 2000 + writers.length * 13;
    const writer = { name, bridge, offline: false, synced: 0, restored: 0, clashes: [] as unknown[], offlineTyped: [] as string[], problems: [] as string[] } as Writer;
    bridge.configure = link => { if (writer.offline) queueMicrotask(() => link.cut()); };
    writer.relay = openFormat4Relay(session, {
      url, name: scriptId, token, sessionOptions: options(name),
      onEvent(event) {
        if (event.kind === "synced") {
          writer.clashes.push(...writer.relay.session().offlineNotice("returning"));
          writer.relay.releaseOfflineGate();
          writer.synced++;
        }
        if (event.kind === "restored") writer.restored++;
        if (event.kind === "session-replaced" || event.kind === "session-reopen-failed" || event.kind === "authentication-failed" || event.kind === "merge-too-large") {
          writer.problems.push(event.kind);
        }
      }
    });
    return writer;
  }

  const relaySignals = new RelaySignals(signal);
  async function join(name: string) {
    const bridge = new RelayBridge(`ws://127.0.0.1:${server.port}`, relaySignals, ORIGIN);
    const url = await bridge.listen();
    writers.push(attach(name, bridge, url));
  }

  async function wait(check: () => boolean | Promise<boolean>, what: () => string): Promise<void> {
    const deadline = Date.now() + WAIT;
    let pause = 2;
    while (!await check()) {
      if (Date.now() > deadline) throw new Fault("1-timeout", "timed out: " + what());
      await delay(pause, undefined, { signal });
      pause = Math.min(pause * 2, 40);
    }
  }

  const online = () => writers.filter(writer => !writer.offline);

  async function latestCut() {
    const listed = await http.list(signal);
    return listed.cuts as unknown as { sequence: number; createdAt: number; name: string | null; beforeRestore?: { targetSequence: number } }[];
  }

  async function marker(sequence: number): Promise<Uint8Array> {
    return new Uint8Array(await http.read(sequence, signal) as Uint8Array);
  }

  async function preview(sequence: number): Promise<any> {
    const writer = online()[0] as Writer;
    const reply = askWorker({ kind: "snapshot", marker: await marker(sequence), base: await writer.relay.readHistoryBase(signal) });
    if (reply.kind !== "opened") throw new Fault("5-open", `version ${sequence} does not open: ${reply.kind}`);
    return structuredClone(reply.projection.state);
  }

  async function sync(): Promise<void> {
    const group = online();
    let latest = 0;
    await wait(async () => {
      for (const writer of group) {
        if (writer.problems.length) throw new Fault("1-event", `${writer.name}: ${writer.problems.join(",")}`);
        const status = writer.relay.status();
        if (!status.connected || !status.firstSyncDone) return false;
      }
      const first = Y.snapshot((group[0] as Writer).relay.session().ydoc);
      if (group.some(writer => !Y.equalSnapshots(first, Y.snapshot(writer.relay.session().ydoc)))) return false;
      const list = await latestCut();
      if (!list[0]) return false;
      latest = list[0].sequence;
      return Y.equalSnapshots(Y.decodeSnapshotV2(await marker(latest)), first);
    }, () => "writers and relay did not agree; states equal=" + group.map(writer => Y.equalSnapshots(Y.snapshot((group[0] as Writer).relay.session().ydoc), Y.snapshot(writer.relay.session().ydoc))).join() +
      " status=" + group.map(writer => JSON.stringify(writer.relay.status())).join());
    const reference = view(group[0] as Writer);
    for (const writer of group.slice(1)) {
      const diff = deepDiff(reference, view(writer));
      if (diff.length) throw new Fault("1-diverge", `${(group[0] as Writer).name} and ${writer.name} differ: ${diff.join("; ")}`);
    }
    await checkList(latest, reference);
  }

  async function checkList(latest: number, reference: View): Promise<void> {
    const list = await latestCut();
    const sequences = list.map(cut => cut.sequence);
    if (new Set(sequences).size !== sequences.length) throw new Fault("5-double", "a sequence appears twice: " + sequences.join());
    if (sequences.some((sequence, i) => i > 0 && sequence >= (sequences[i - 1] as number))) throw new Fault("5-order", "list is out of order: " + sequences.join());
    for (const sequence of seen) if (!sequences.includes(sequence)) throw new Fault("5-lost", `version ${sequence} left the list`);
    for (const sequence of sequences) seen.add(sequence);
    for (const [sequence, name] of names) {
      if (list.find(cut => cut.sequence === sequence)?.name !== name) throw new Fault("5-name", `version ${sequence} lost the name ${name}`);
    }
    for (const sequence of protectedCuts) {
      if (!list.find(cut => cut.sequence === sequence)?.beforeRestore) throw new Fault("5-marker", `version ${sequence} lost its Before restore mark`);
    }
    for (const cut of list) if (cut.beforeRestore) protectedCuts.add(cut.sequence);
    if (!cuts.has(latest)) {
      const shown = await preview(latest);
      const diff = deepDiff(shown, reference.document);
      if (diff.length) throw new Fault("2-preview", `version ${latest} shows something else than the script: ${diff.join("; ")}`);
      cuts.set(latest, { document: shown, bytes: Buffer.from(await marker(latest)).toString("base64") });
    }
    const previous = cuts.get(sequences[sequences.indexOf(latest) + 1] ?? -1);
    if (previous && previous.bytes === cuts.get(latest)?.bytes) throw new Fault("5-double", `version ${latest} repeats the one before it`);
  }

  async function cutView(sequence: number): Promise<any> {
    const known = cuts.get(sequence);
    if (known) return known.document;
    const shown = await preview(sequence);
    cuts.set(sequence, { document: shown, bytes: Buffer.from(await marker(sequence)).toString("base64") });
    return shown;
  }

  async function prepare(writer: Writer, sequence: number) {
    const bytes = await marker(sequence);
    const base = await writer.relay.readHistoryBase(signal);
    try { return prepareNativeHistoryRestore(base, bytes); }
    catch (error) { throw new Fault("1-throw", `prepare restore of version ${sequence} threw: ${(error as Error).stack}`); }
  }

  async function post(writer: Writer, sequence: number, proposal: Awaited<ReturnType<typeof prepare>>): Promise<string> {
    const outcome = await http.restore(sequence, proposal, writer.name, signal);
    if (typeof outcome !== "string" || outcome === "unknown" || outcome === "too-large") throw new Fault("1-restore", `restore of ${sequence} answered ${JSON.stringify(outcome)}`);
    return outcome;
  }

  async function quietRestore(writer: Writer, rand: () => number): Promise<string> {
    await sync();
    const list = await latestCut();
    const target = (list[Math.floor(rand() * list.length)] as { sequence: number }).sequence;
    const expected = await cutView(target);
    const before = view(writer);
    const restoredBefore = online().map(peer => peer.restored);
    const outcome = await post(writer, target, await prepare(writer, target));
    if (outcome === "stale") throw new Fault("1-stale", `restore of ${target} was stale with nobody typing`);
    if (outcome === "restored") await wait(() => online().every((peer, i) => peer.restored > (restoredBefore[i] as number)), () => "no restored event: " + online().map(peer => peer.restored).join());
    await sync();
    const after = view(writer);
    const diff = deepDiff(expected, after.document);
    if (diff.length) throw new Fault("2-restore", `after ${outcome} of version ${target}: ${diff.join("; ")}`);
    if (outcome === "restored") {
      const now = await latestCut();
      const mark = now.filter(cut => cut.beforeRestore && cut.beforeRestore.targetSequence === target).sort((a, b) => b.sequence - a.sequence)[0];
      if (!mark) throw new Fault("3-before", `no Before restore mark after restoring ${target}`);
      const kept = deepDiff(before.document, await preview(mark.sequence));
      if (kept.length) throw new Fault("3-before", `the Before restore copy ${mark.sequence} differs from the script before: ${kept.join("; ")}`);
      for (const peer of online()) {
        const commands = peer.relay.session().commands;
        if (commands.undo().kind === "written") throw new Fault("6-undo-survived", `${peer.name} could still Undo after a restore`);
        if (commands.redo().kind === "written") throw new Fault("6-undo-survived", `${peer.name} could still Redo after a restore`);
      }
      await probe(writer, after);
    }
    return `${outcome} ${target}`;
  }

  async function probe(writer: Writer, restored: View): Promise<void> {
    const row = restored.document.rows[0];
    if (!row) return;
    const session = writer.relay.session();
    const range = session.commands.anchorText({ beat: row.id, cell: "narration" }, 0, 0);
    if (range.kind !== "anchored") return;
    const letter = String.fromCharCode(0x3400 + ctx.next++);
    session.endTypingGroup();
    const typed = session.commands.typeText(range.range, letter, {});
    if (typed.kind !== "written") throw new Fault("6-type", `typing after a restore answered ${JSON.stringify(typed)}`);
    if (!cellText(session.document()).includes(letter)) throw new Fault("6-type", "typed letter does not show after a restore");
    if (session.commands.undo().kind !== "written") throw new Fault("6-undo", "Undo after a restore did nothing");
    const undone = deepDiff(restored.document.rows.map((r: any) => [plain(r.audioText), plain(r.visualText)]), session.document().rows.map((r: any) => [plain(r.audioText), plain(r.visualText)]));
    if (undone.length) throw new Fault("6-undo", "Undo after a restore left: " + undone.join("; "));
    if (session.commands.redo().kind !== "written" || !cellText(session.document()).includes(letter)) throw new Fault("6-redo", "Redo after a restore did not bring the letter back");
    if (session.commands.undo().kind !== "written") throw new Fault("6-undo", "second Undo after a restore did nothing");
    await sync();
  }

  async function findInCuts(letter: string): Promise<number | null> {
    for (const cut of await latestCut()) if (allText(await cutView(cut.sequence)).includes(letter)) return cut.sequence;
    return null;
  }

  async function goOnline(writer: Writer): Promise<void> {
    const session = writer.relay.session();
    const held = view(writer);
    const mine = writer.offlineTyped.filter(letter => cellText(held.document).includes(letter));
    writer.clashes = [];
    writer.offline = false;
    const synced = writer.synced;
    writer.relay.reconnectWithToken(token);
    await wait(() => writer.synced > synced, () => writer.name + " never synced again");
    await sync();
    assert.equal(writer.relay.session(), session);
    const live = view(writer);
    for (const letter of mine) {
      if (cellText(live.document).includes(letter)) continue;
      if (allText(writer.clashes).includes(letter)) continue;
      const cut = await findInCuts(letter);
      throw new Fault("3-offline-silent", `${writer.name} typed ${letter} offline; it is not in the script and no offline notice names it (version with it: ${cut ?? "none"}; restores seen: ${writer.restored}; clashes: ${writer.clashes.length})`);
    }
    for (const letter of writer.offlineTyped) {
      if (cellText(held.document).includes(letter) || !allText(held.document).includes(letter)) continue;
      if (allText(live.document).includes(letter) || allText(writer.clashes).includes(letter)) continue;
      log.push(`note: offline words outside a beat cell gone, no notice: ${letter} was at ${where(held.document, letter)}; in a version: ${await findInCuts(letter)}`);
    }
    writer.offlineTyped.length = 0;
  }

  function where(value: unknown, letter: string, path = "$"): string {
    if (typeof value === "string") return value.includes(letter) ? path + "=" + value.slice(0, 60) : "";
    if (!value || typeof value !== "object") return "";
    for (const [key, child] of Object.entries(value)) {
      const found = where(child, letter, path + "." + key);
      if (found) return found;
    }
    return "";
  }

  try {
    for (let i = 0; i < count; i++) await join(["Ann", "Ben", "Cam"][i] as string);
    await wait(() => writers.every(writer => writer.relay.status().firstSyncDone), () => "first sync");
    edit((writers[0] as Writer).relay.session(), "typeVisual", random(seed), ctx);
    await sync();
    for (let index = 0; index < steps.length; index++) {
      if (keep && !keep.has(index)) continue;
      const step = steps[index] as Step;
      const rand = random(step.seed);
      const writer = writers[step.actor % writers.length] as Writer;
      const peer = writers[(step.actor + 1) % writers.length] as Writer;
      let done: string | null = null;
      if (TRACE) process.stderr.write(`[${seed}] > ${index} ${step.kind} ${writer.name}\n`);
      try {
        if (step.kind === "sync") { await sync(); done = "sync"; }
        else if (step.kind === "offline") {
          if (!writer.offline && online().length > 1) {
            writer.offline = true;
            writer.offlineTyped.length = 0;
            for (const link of writer.bridge.links) if (!link.closed) link.cut();
            await wait(() => !writer.relay.status().connected, () => writer.name + " stayed connected");
            done = "offline";
          }
        } else if (step.kind === "online") {
          if (writer.offline) { await goOnline(writer); done = "online"; }
        } else if (step.kind === "restart") {
          try { await server.run.stop(rand() < 0.5 ? "clean" : "kill"); }
          catch { log.push("note: the relay did not stop in 5 s; killed: " + server.run.errors().slice(0, 400)); await server.run.stop("kill"); }
          server.run = kit.launch({ SPLITPAGE_PORT: String(server.port) });
          await server.run.port();
          for (const each of online()) each.relay.reconnectWithToken(token);
          done = "restart";
        } else if (step.kind === "name") {
          if (!writer.offline) {
            await sync();
            const list = await latestCut();
            const target = (list[Math.floor(rand() * list.length)] as { sequence: number }).sequence;
            const name = "Version " + index;
            await http.name(target, name, signal);
            names.set(target, name);
            done = `name ${target}`;
            await sync();
          }
        } else if (step.kind === "look") {
          if (!writer.offline) {
            await sync();
            const list = await latestCut();
            const target = (list[Math.floor(rand() * list.length)] as { sequence: number }).sequence;
            const before = view(writer);
            const stored = Y.snapshot(writer.relay.session().ydoc);
            const shown = await preview(target);
            const known = cuts.get(target);
            if (known) {
              const diff = deepDiff(known.document, shown);
              if (diff.length) throw new Fault("5-changed", `version ${target} shows something else than it did: ${diff.join("; ")}`);
            }
            if (!Y.equalSnapshots(stored, Y.snapshot(writer.relay.session().ydoc)) || deepDiff(before, view(writer)).length) {
              throw new Fault("4-look", `looking at version ${target} changed the script`);
            }
            done = `look ${target}`;
          }
        } else if (step.kind === "restore") {
          if (!writer.offline) done = await quietRestore(writer, rand);
        } else if (step.kind === "race") {
          if (!writer.offline && !peer.offline) {
            await sync();
            const list = await latestCut();
            const first = (list[Math.floor(rand() * list.length)] as { sequence: number }).sequence;
            const second = (list[Math.floor(rand() * list.length)] as { sequence: number }).sequence;
            const [a, b] = [await prepare(writer, first), await prepare(peer, second)];
            const expected = [await cutView(first), await cutView(second)];
            const before = view(writer);
            const outcomes = await Promise.all([post(writer, first, a), post(peer, second, b)]);
            await sync();
            const after = view(writer);
            const landed = [0, 1].filter(i => outcomes[i] === "restored");
            if (landed.length > 1) throw new Fault("1-race", `both restores landed: ${outcomes.join()}`);
            if (landed.length) {
              const diff = deepDiff(expected[landed[0] as number], after.document);
              if (diff.length) throw new Fault("2-race", `after the race (${outcomes.join()}) ${first}/${second}: ${diff.join("; ")}`);
            } else if (deepDiff(before.document, after.document).length) {
              throw new Fault("2-race", `neither restore landed (${outcomes.join()}) but the script changed`);
            }
            done = `race ${first} ${second} ${outcomes.join()}`;
          }
        } else if (step.kind === "whileTyping") {
          if (!writer.offline && !peer.offline) {
            await sync();
            const list = await latestCut();
            const target = (list[Math.floor(rand() * list.length)] as { sequence: number }).sequence;
            const proposal = await prepare(writer, target);
            const session = peer.relay.session();
            const row = session.document().rows[Math.floor(rand() * session.document().rows.length)];
            let letter = "";
            const type = () => {
              if (!row) return;
              const range = session.commands.anchorText({ beat: row.id, cell: "narration" }, 0, 0);
              if (range.kind !== "anchored") return;
              letter = String.fromCharCode(0x4e00 + ctx.next++);
              if (session.commands.typeText(range.range, letter, {}).kind !== "written") letter = "";
            };
            const wait0 = Math.floor(rand() * 3);
            if (wait0 === 0) type();
            const posting = post(writer, target, proposal);
            if (wait0 === 1) type();
            if (wait0 === 2) { await delay(Math.floor(rand() * 15)); type(); }
            const outcome = await posting;
            await sync();
            if (letter && !cellText(view(writer).document).includes(letter)) {
              const kept = (await cutView(target)).rows.some((each: any) => each.id === row?.id);
              if (await findInCuts(letter) === null) throw new Fault(kept ? "3-typing-lost-kept-beat" : "3-typing-lost", `${peer.name} typed ${letter} during a restore (${outcome}); it is in neither the script nor any version`);
              const told = peer.clashes.length;
              log.push(`note: letter typed during restore is only in history (outcome ${outcome}, delay kind ${wait0}, notices ${told})`);
            }
            done = `whileTyping ${target} ${outcome} ${wait0}`;
          }
        } else if (step.kind === "upload") {
          const pending = [...wanted].filter(digit => !uploaded.has(digit));
          const digit = pending[Math.floor(rand() * pending.length)];
          if (digit !== undefined) {
            const result = await pictures.upload(pictureRecord(digit).sha256, pictureBytes(digit), "image/png", signal);
            if (result !== "stored") throw new Fault("2-picture", `upload of picture ${digit} answered ${result}`);
            uploaded.add(digit);
            done = `upload ${digit}`;
          }
        } else if (step.kind === "rejoin") {
          if (!writer.offline) {
            await sync();
            writer.relay.close();
            const i = writers.indexOf(writer);
            const fresh = openFormat4LiveSession({ kind: "state", state: await writer.relay.readHistoryBase(signal) }, options(writer.name));
            const stored = fresh.encodeState();
            fresh.close();
            await writer.bridge.close();
            writers.splice(i, 1);
            const bridge = new RelayBridge(`ws://127.0.0.1:${server.port}`, relaySignals, ORIGIN);
            const next = attachFrom(stored, writer.name, bridge, await bridge.listen(), i);
            writers.splice(i, 0, next);
            await sync();
            done = "rejoin";
          }
        } else {
          const session = writer.relay.session();
          const before = ctx.typed.length;
          if (rand() < 0.4) session.endTypingGroup();
          done = edit(session, step.kind, rand, ctx, gallery);
          if (writer.offline) writer.offlineTyped.push(...ctx.typed.slice(before));
          if (done) await delay(0);
        }
      } catch (error) {
        if (error instanceof Fault) throw new Fault(error.check, `step ${index} (${writer.name} ${step.kind}): ${error.message}`);
        throw new Fault("1-throw", `step ${index} (${writer.name} ${step.kind}): ${(error as Error).stack}`);
      }
      if (done) log.push(`${index} ${writer.name}${writer.offline ? "(offline)" : ""}: ${done}`);
      if (TRACE) process.stderr.write(`[${seed}] ${index} ${step.kind} ${done} ${Date.now()}\n`);
    }
    for (const writer of writers) if (writer.offline) await goOnline(writer);
    await sync();
    for (const cut of await latestCut()) {
      const known = cuts.get(cut.sequence);
      const shown = await preview(cut.sequence);
      if (known && deepDiff(known.document, shown).length) throw new Fault("5-changed", `version ${cut.sequence} changed: ${deepDiff(known.document, shown).join("; ")}`);
    }
    for (const digit of uploaded) {
      const reply = await server.run.owner(`scripts/${scriptId}/pictures/${pictureRecord(digit).sha256}`, {}, token);
      if (reply.status !== 200) throw new Fault("2-picture", `uploaded picture ${digit} now answers ${reply.status}`);
      await reply.arrayBuffer();
    }
  } finally {
    for (const writer of writers) {
      try { writer.relay.close(); } catch { /* why: cleanup after a fault */ }
      await writer.bridge.close();
    }
  }

  function attachFrom(stored: Uint8Array, name: string, bridge: RelayBridge, url: string, slot: number): Writer {
    const session = openFormat4LiveSession({ kind: "stored-script", state: stored }, options(name));
    session.ydoc.clientID = 3000 + slot * 13 + ctx.next;
    const writer = { name, bridge, offline: false, synced: 0, restored: 0, clashes: [] as unknown[], offlineTyped: [] as string[], problems: [] as string[] } as Writer;
    bridge.configure = link => { if (writer.offline) queueMicrotask(() => link.cut()); };
    writer.relay = openFormat4Relay(session, {
      url, name: scriptId, token, sessionOptions: options(name),
      onEvent(event) {
        if (event.kind === "synced") {
          writer.clashes.push(...writer.relay.session().offlineNotice("returning"));
          writer.relay.releaseOfflineGate();
          writer.synced++;
        }
        if (event.kind === "restored") writer.restored++;
        if (event.kind === "session-replaced" || event.kind === "session-reopen-failed" || event.kind === "authentication-failed" || event.kind === "merge-too-large") {
          writer.problems.push(event.kind);
        }
      }
    });
    return writer;
  }
}

function report(line: Record<string, unknown>) {
  if (OUT) appendFileSync(OUT, JSON.stringify(line) + "\n");
  else console.log(JSON.stringify(line));
}

for (let start = FROM; start < FROM + COUNT; start += BATCH) {
  test(`random shared history, seeds ${start}-${Math.min(start + BATCH, FROM + COUNT) - 1}`, { timeout: 3_600_000 }, async t => {
    const kit = serverHarness(t, 3_600_000);
    const run = kit.launch();
    const server = { run, port: await run.port() };
    for (let seed = start; seed < Math.min(start + BATCH, FROM + COUNT); seed++) {
      const log: string[] = [];
      const began = Date.now();
      try {
        await play(t, kit, server, seed, ONLY ? new Set(ONLY) : null, log);
        report({ seed, ok: true, ms: Date.now() - began, notes: log.filter(line => line.startsWith("note:")), ...(TRACE && { log }) });
      } catch (error) {
        const fault = error as Fault;
        const found = { seed, ok: false, check: fault.check ?? "harness", detail: fault.message.slice(0, 1500), log, relay: server.run.errors().slice(-800) } as Record<string, unknown>;
        const fresh = async () => { try { await server.run.stop("kill"); } catch { /* why: it is already gone */ } server.run = kit.launch(); server.port = await server.run.port(); };
        await fresh();
        if (SHRINK) {
          let keep = plan(seed).steps.map((_, i) => i);
          const failed = Number(/^step (\d+)/.exec(fault.message)?.[1] ?? keep.length - 1);
          keep = keep.slice(0, failed + 1);
          for (let size = 8; size >= 1; size = Math.floor(size / 2)) {
            for (let at = keep.length - size; at >= 0; at -= size) {
              const trial = [...keep.slice(0, at), ...keep.slice(at + size)];
              const trialLog: string[] = [];
              try { await fresh(); await play(t, kit, server, seed, new Set(trial), trialLog); }
              catch (again) {
                if ((again as Fault).check === fault.check) {
                  keep = trial;
                  found.shrunk = { steps: keep.join(), detail: (again as Fault).message.slice(0, 1500), log: trialLog };
                }
              }
              at = Math.min(at, keep.length);
            }
          }
        }
        report(found);
      }
    }
  });
}
