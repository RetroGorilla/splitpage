# Stage 2 stored growth and update admission

> **Historical record (Stage 2, November 2026).** This describes the design while it was being built, and code it names may since have been replaced or deleted. Its rules do not bind new work. For the current design, read [native-adapter-design.md](native-adapter-design.md).

Fresh storage meets the 3x and 2 MiB limits on all three fixtures. Edited storage fails both the 10x and 2 MiB limits on all three: the largest multiple is short at 5,266.13x plain bytes, and the largest state is 9,131,462 bytes. All six remote-admission timing cases have five repetitions. Every Stage 0 local-input result is **not measured**: back-to-back admission of another copy's updates does not measure a local writer typing with a remote edit once per second, and cannot establish the added local-input latency or its p50, p95 or typing long tasks. The whole-application after-load heap limits also cannot be certified by this Node adapter measurement.

Measurements began on 2026-11-13 and continued on 2026-11-14 at the adapter level in Node, with no browser, application wiring, transport or server. The tables remain measurements of the named source snapshot, rather than a remeasurement after the final integration merge. The source commit measured is `d49fd51fbf5d7819143d4e263ecc33e2f8226bd2`; its `src/adapters/collab` tree is `138889c20c2952880862f3e9ab0a1b1bcee81cb7`. The original #1566 runtime was Node v24.22.1 with reported Node architecture `arm64`. Its machine was described as ARM64, but independent host-architecture and emulation details were not retained. This is a different environment from the later [options record](stage-2-growth-admission-options.md), measured on a Windows x64 host with a native x64 Node runtime. Other work was running throughout the original run. These conditions differ from the Stage 0 browser baseline; its numbers are budget references, not a same-machine latency comparison.

## Reproduction and scope

After installing Node 24.22.1 and running `npm ci`, the following command measures the product source at the current checkout's **HEAD**, which it records in the output. Running it on this branch does not remeasure `d49fd51…`:

```sh
node tools/measure-shared-admission.mjs shared-admission-results.json
```

To repeat the experiment against the product snapshot described by the tables, use a separate clean checkout with this PR's commits available, then run:

```sh
git switch --detach d49fd51fbf5d7819143d4e263ecc33e2f8226bd2
git restore --source=74081c5d05bca94ffdf418665f1ac52c3d11ba04 -- tools/measure-shared-admission.mjs tests/collab/measure/run.mjs
npm ci
node tools/measure-shared-admission.mjs shared-admission-snapshot-results.json
```

The historical product commit predates the committed measurement harness, so checking it out alone is insufficient. Restoring only those two harness files supplies the same measurement protocol and the corrected report labels while leaving the historical product source, dependencies and fixtures at that commit. Use Node 24.22.1 and, on this shared computer, check available memory in a separate command before installation or a measurement run and wait for at least 3,000 MiB. A new run produces new timing observations; hardware and competing work prevent a promise of identical wall-clock numbers. Original-round data availability is stated below.

The command internally runs all five rounds and prints Markdown tables. With a JSON filename, it writes completed preparation and rounds incrementally, plus a `.checkpoint.json` sidecar, and resumes that checkpoint on the same command. The checkpoint rejects changed measured source, measurement code, dependencies, fixtures, Node version or CPU architecture. Choose a new JSON filename after changing these inputs. Omitting the filename prints the tables alone. Checkpoints are local run data and are not committed. It refuses uncommitted changes to measured source, dependencies or fixtures. The thin launcher spawns a foreground Node process with `--expose-gc` and waits for it. The implementation and prototypes are in `tests/collab/measure/run.mjs`, beside the collaboration integration tests, where existing rules permit the sync library and raw document construction. The focused adapter test uses the required formatting-monitor factory. CI exposed that every file under `tests/adapters/collab/`, including a manual script, must use that monitor; the manual measurement was moved so instrumentation does not change its adapter timings. No rule or baseline exception is added. That filename is not selected as a test by the normal runner. Focused checks: `node --test tests/adapters/collab/measure/measurement.test.mjs`.

The limits are those of [Stage 0 audit 7, section 7](stage-0/7-performance-baseline.md#7-provisional-limits-where-no-standalone-baseline-can-exist): fresh state at most 3x the plain `.splitpage` bytes; edited state at most 10x the plain size at that point and never above 2 MiB; input p50 at most standalone + 3 ms and never above 8 ms; p95 at most 25 ms on short/long and 40 ms on large; no typing task above 50 ms; after-load heap at most standalone + 10 MiB on long and 2x standalone on large. The coordinator's stated numbers agree. The record also specifies the after-edit denominator and the 50 ms task limit.

The short and long inputs are the saved, migrated seed and long demo in `tests/collab/fixtures/projection-reference.json`, selected by their original source names. Their saved bytes are asserted to be 1,734 and 38,432. Large repeats the long demo ten times with exactly the id/reference rewrite in `tools/perf-record.mjs`'s `SCALE.grow`: beats, comments and shots are copied, people and tags are kept once. Its saved size is asserted to be 334,208 bytes. The three inputs have 2/30/300 beats and 1/4/40 comments. No replacement script is generated.

`hydrateSharedDocument` imports the migrated fixture into a real adapter document; `projectSharedDocument` and `enterSharedDocument` then perform shared entry. The core entry function checks the projection shape and returns it; it does not itself create or encode a shared state. Stored bytes below are the real `encodeSharedState` result, with default Yjs garbage collection, deterministic 32-bit client ids and operation ids `m1`, `m2`, and so on. Identifier lengths are therefore fixed by the script, not sampled from app users. The edited plain denominator is the projected document serialized with the file codec's image inlining and indented JSON; the fixtures have no image payloads. No plain-object mutation stands in for a shared command.

Stage 0 defines workload counts, not a replay file, transaction grain or exact scheduling. This tool fixes the schedule: 100 blocks of 100 distinct single-character insertion operations followed by an observed deletion of those 100 characters, its undo and redo (10,000 inserted characters and 10,000 explicit character deletions); 50 split commands with undo, 50 joins with undo, and 100 beat removals with undo (200 structural commands); then 100 bold-range commands with undo. The same schedule runs on all three fixtures. Commands whose inverse is used run through `executeSharedCommand`; reversals use `reverseSharedUndoRecord` and must report effective success. Text operations use that command's real `executeSharedOperations` write path. Text is inserted at the advancing end of the first beat's audio cell. The structural and formatting edits are undone, and corrected text is deleted, before the edited checkpoint. The entire projection is asserted equal to its entry value; the captured checkpoints also passed this comparison independently. The script also probes 100 undo/redo pairs on one typed character, independently of the checkpoint. Every requested family has a merged shared form and is exercised; none is silently substituted or omitted.

Preparation submits each block's 100 distinct insertion operations in one executor call. It does not combine them into one 100-character insertion: that would lose 99 birth records. The tool test pins three operations retaining three birth records and the same projection as three separate transactions; their encoded state is 12 bytes larger because the batched operations retain different Yjs origin links. The complete 10,000-key, one-transaction-per-key variant was not completed: preparation becomes very slow as retained records accumulate in one cell. Thus the edited checkpoint is a stated transaction-grain realization of Stage 0's counts, not a claim that transaction grouping is storage-neutral. The separate admission and typing-only growth probes use individual keystroke transactions.

The corrected-character rate is the correction phase's net encoded growth divided by ten. Typing-only growth is the exact increase from the next 1,000 individual keystrokes at each checkpoint. The undo/redo rate is the exact increase from 100 pairs on one one-character entry after the workload; it is not a universal rate for every command family.

For admission, a separate sender starts from the fresh checkpoint, runs 1,000 real single-character commands and captures each update. The same causal stream is admitted against fresh and edited receivers: this models a peer that has not received the workload. Every checkpoint must gain exactly 1,000 visible characters under the direct control. Each timed receiver starts from its encoded checkpoint. The 500 single-admission samples are sequential: each receiver retains preceding keys, so a fresh row begins at the fresh checkpoint and grows during that window. Each of five rounds measures 500 individual admissions (p50, p95 and maximum), plus synchronous drains of 100 and 1,000 distinct causal updates. No idle delay, browser frame, buffer hold or network is included: queued means an already available list drained in order. Whole-state cloning used to prepare a receiver is outside the timed region. The real per-update trial is inside it. Methods rotate order between rounds. Within-run quantiles use nearest rank. Results are medians of the five per-round statistics with the full min–max spread; no outlier is removed or pooled into another run. The maximum column summarizes per-run maxima, so its range's upper end is the overall observed maximum.

The direct control applies the same updates through the same adapter transaction and live observers to a scratch receiver, bypassing admission. The decode-only prototype retains `decodeUpdate` and the positive struct-length check, then uses that direct path. The one-trial prototype makes one `CollabDocumentState`, copies the checkpoint into it, decodes/checks/applies the entire burst there, destroys it, then applies each update to the live scratch receiver. Each 1,000-update timing asserts its final encoded state against the direct control after stopping the timer. The overhead fractions are paired round estimates: `1 - direct/current` includes trial and validation; `1 - decode/current` more closely isolates trial creation, full-state encode/copy, trial application and destruction. They are differences between controls, not profiler attribution.

Heap sampling is a separate untimed pass for each burst size, so sampling does not inflate the timing tables. Timing and after-load-footprint statistics have five repetitions; heap-only replays run once per case. The retained short/fresh data already has five heap passes from the initial protocol; the table states each count. Peak is the largest `heapUsed` sampled after an admission minus the pre-burst heap after two forced collections; it may miss an intra-admission peak. Retained is the after-burst delta after two collections. External buffers and resident process memory are not included in `heapUsed`. After-load footprint compares the incremental retained size of a cloned plain fixture and an adapter receiver, excluding imported code and fixture data already present in the process. It includes the receiver's normal observers and caches, but no projection, DOM, app owners or in-memory undo stack. A negative small plain delta reflects collection noise, not negative object size; those ratios are unreliable when the plain delta is near zero. It cannot certify Stage 0's whole-application heap limit. After-edit footprint uses the original plain fixture as its control because the workload restores the script content.

## Original-round data availability

The original per-round JSON was not committed and is unavailable from the offline source environment. It is not present in this checkout or its local caches. The sanitized summary JSON (`stage-2-growth-admission-summary.json`, now in git history) preserved the published rounded table values and explicitly set `perRoundObservations` to `null`; it is not original per-round evidence. Individual rounds cannot be recovered from a median and minimum–maximum range. Retaining the original observations remains unresolved until the actual file is supplied. New measurements on another computer would not replace those observations.

The separate options record's per-round JSON (`stage-2-growth-admission-options-results.json`, now in git history) contained its own measurements, not the missing observations behind these tables.

## Results

All timing cases contain five completed repetitions.

| Script / state | Completed timing rounds |
| --- | --- |
| short / fresh | 5 / 5 |
| short / edited | 5 / 5 |
| long / fresh | 5 / 5 |
| long / edited | 5 / 5 |
| large / fresh | 5 / 5 |
| large / edited | 5 / 5 |

Values are medians [min–max] of per-round statistics, not pooled updates.

| Script | Fresh plain bytes | Fresh bytes / plain / cap % | Edited bytes / fresh plain / cap % | Edited plain bytes / edited multiple | Bytes per 1,000 corrected characters | Bytes per 100 undo/redo pairs |
| --- | --- | --- | --- | --- | --- | --- |
| short | 1734 | 4189 / 2.42x / 0.20% | 9131462 / 5266.13x / 435.42% | 1734 / 5266.13x | 725627.8 | 524274 |
| long | 38432 | 73161 / 1.90x / 3.49% | 7894446 / 205.41x / 376.44% | 38432 / 205.41x | 733618.7 | 524374 |
| large | 334208 | 690502 / 2.07x / 32.93% | 8550333 / 25.58x / 407.71% | 334208 / 25.58x | 737353.3 | 524374 |

| Script / state | Bytes added by 1,000 typed characters without deletion |
| --- | --- |
| short / fresh | 324052 |
| short / edited | 324052 |
| long / fresh | 325052 |
| long / edited | 325052 |
| large / fresh | 325052 |
| large / edited | 325052 |

| Script / state | Admission p50 ms | p95 ms | max ms | Direct p50 ms | Decode-only p50 / p95 ms | Trial + validation % / trial estimate % (500 total) |
| --- | --- | --- | --- | --- | --- | --- |
| short / fresh | 3.51 [3.18–4.07] | 14.43 [5.72–19.55] | 30.78 [8.48–37.03] | 0.03 [0.02–0.03] | 0.04 [0.03–0.04] / 0.06 [0.06–0.08] | 99.11 [98.50–99.42] / 98.81 [98.07–99.19] |
| short / edited | 202.67 [193.24–254.00] | 317.41 [214.29–563.55] | 507.09 [249.42–902.76] | 0.02 [0.02–0.03] | 0.02 [0.02–0.04] / 0.04 [0.03–0.06] | 99.98 [99.96–99.98] / 99.97 [99.96–99.98] |
| long / fresh | 3.48 [3.35–3.58] | 5.77 [5.54–5.96] | 9.59 [8.72–12.14] | 0.02 [0.02–0.02] | 0.02 [0.02–0.02] / 0.04 [0.04–0.04] | 99.42 [99.40–99.49] / 99.28 [99.22–99.32] |
| long / edited | 196.35 [186.32–286.38] | 374.57 [206.23–753.50] | 479.29 [268.77–1110.75] | 0.02 [0.02–0.03] | 0.03 [0.02–0.04] / 0.08 [0.04–0.14] | 99.97 [99.97–99.98] / 99.97 [99.94–99.97] |
| large / fresh | 27.50 [23.94–35.66] | 43.49 [29.54–70.77] | 67.78 [43.74–125.77] | 0.02 [0.02–0.03] | 0.03 [0.03–0.04] / 0.06 [0.05–0.07] | 99.90 [99.87–99.92] / 99.87 [99.86–99.90] |
| large / edited | 236.97 [201.84–356.51] | 448.12 [223.56–826.76] | 554.49 [280.56–1386.76] | 0.02 [0.02–0.03] | 0.03 [0.02–0.03] / 0.04 [0.04–0.08] | 99.98 [99.96–99.99] / 99.97 [99.97–99.99] |

Stage 0 local-input results: not measured. Back-to-back remote admissions do not measure local typing or its added latency.

| Script / state | Local-input p50 | Local-input p95 | Typing long tasks |
| --- | --- | --- | --- |
| short / fresh | not measured | not measured | not measured |
| short / edited | not measured | not measured | not measured |
| long / fresh | not measured | not measured | not measured |
| long / edited | not measured | not measured | not measured |
| large / fresh | not measured | not measured | not measured |
| large / edited | not measured | not measured | not measured |

| Script / state / burst | Current ms | Direct ms | Decode-only ms | One trial ms | Current / direct | Peak heap delta MiB | Retained heap delta MiB | Heap passes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| short / fresh / 100 | 172.44 [108.42–215.38] | 4.36 [4.09–4.55] | 5.20 [5.13–13.86] | 7.51 [6.42–9.74] | 40.00 [23.82–52.67]x | 44.93 [44.84–45.43] | 0.16 [0.04–0.21] | 5 |
| short / fresh / 1000 | 9491.26 [5823.66–10494.96] | 32.16 [27.73–36.23] | 42.37 [36.54–63.80] | 95.96 [53.79–108.68] | 290.38 [209.99–326.38]x | 65.77 [65.26–161.01] | 1.11 [1.04–1.13] | 5 |
| short / edited / 100 | 21318.66 [19103.14–29996.84] | 17.74 [15.12–26.26] | 16.95 [14.90–24.06] | 262.20 [236.18–286.08] | 1237.04 [727.37–1519.80]x | 266.05 [266.05–266.05] | 0.12 [0.12–0.12] | 1 |
| short / edited / 1000 | 245457.95 [195951.60–296163.71] | 32.32 [29.50–66.89] | 37.96 [34.31–60.17] | 285.79 [261.18–304.73] | 6236.48 [4427.47–7991.79]x | 265.18 [265.18–265.18] | 29.41 [29.41–29.41] | 1 |
| long / fresh / 100 | 232.14 [225.16–236.23] | 2.53 [2.24–2.67] | 3.58 [3.30–3.69] | 9.92 [9.86–11.49] | 91.63 [85.54–100.72]x | 74.43 [74.43–74.43] | 0.10 [0.10–0.10] | 1 |
| long / fresh / 1000 | 5448.59 [5407.65–5611.96] | 18.68 [16.65–19.76] | 22.62 [22.20–25.14] | 39.84 [39.18–40.35] | 291.63 [280.82–324.75]x | 157.86 [157.86–157.86] | 1.12 [1.12–1.12] | 1 |
| long / edited / 100 | 18700.55 [18121.32–22211.73] | 21.55 [17.31–29.20] | 21.55 [18.18–33.01] | 342.94 [242.31–470.03] | 893.20 [679.83–1048.84]x | 231.86 [231.86–231.86] | 26.49 [26.49–26.49] | 1 |
| long / edited / 1000 | 257416.30 [191295.40–317489.93] | 45.36 [33.34–59.89] | 46.50 [37.93–77.73] | 390.68 [267.36–621.34] | 5736.91 [4298.19–6527.10]x | 232.10 [232.10–232.10] | 1.07 [1.07–1.07] | 1 |
| large / fresh / 100 | 2711.06 [2120.20–4965.40] | 3.80 [3.34–7.24] | 4.49 [3.53–5.77] | 45.41 [38.52–68.38] | 634.41 [428.46–1242.34]x | 162.85 [162.85–162.85] | 0.11 [0.11–0.11] | 1 |
| large / fresh / 1000 | 29268.00 [25909.47–49411.22] | 24.74 [20.21–29.74] | 32.43 [28.42–61.83] | 93.60 [74.49–167.53] | 1282.02 [1118.54–1996.88]x | 343.71 [343.71–343.71] | 1.10 [1.10–1.10] | 1 |
| large / edited / 100 | 34317.17 [20685.57–47899.55] | 17.96 [17.21–29.75] | 20.26 [18.42–26.99] | 287.73 [270.15–343.45] | 1609.85 [970.34–1986.08]x | 249.99 [249.99–249.99] | 0.10 [0.10–0.10] | 1 |
| large / edited / 1000 | 299506.23 [250210.80–322451.16] | 36.01 [33.70–62.49] | 43.38 [39.71–51.61] | 317.68 [291.40–392.71] | 7424.41 [4793.15–9020.50]x | 287.30 [287.30–287.30] | 1.07 [1.07–1.07] | 1 |

| Script / state | Plain retained MiB | Shared retained MiB | Shared minus plain MiB | Shared / plain |
| --- | --- | --- | --- | --- |
| short / fresh | 0.004 [-0.880–0.004] | 0.133 [0.119–0.152] | 0.129 [0.115–1.022] | 30.44 [-0.16–35.76]x |
| short / edited | 0.004 [-0.348–0.004] | 27.301 [27.288–27.328] | 27.300 [27.295–27.676] | 6447.12 [-128.37–6895.59]x |
| long / fresh | 0.042 [-0.097–0.042] | 0.846 [0.826–0.873] | 0.814 [0.795–0.923] | 20.29 [-8.52–20.93]x |
| long / edited | 0.042 [-0.132–0.042] | 25.484 [25.475–25.494] | 25.442 [25.433–25.627] | 610.98 [-192.67–615.03]x |
| large / fresh | 0.347 [0.016–0.347] | 6.886 [6.854–6.931] | 6.564 [6.507–6.883] | 19.98 [19.75–437.68]x |
| large / edited | 0.347 [0.176–0.347] | 31.582 [31.552–31.592] | 31.235 [31.205–31.406] | 91.02 [90.93–179.90]x |

Full lint and type checking, dependency and comment gates, and all four focused tests pass after installing the existing desktop and prototype dependencies. No dependency rule or baseline changed. The full verification command was not run.

## Admission alternatives and safety

On short/edited (5 of 5 timing rounds), the one-trial prototype admits 1,000 updates in 285.79 [261.18–304.73] ms, versus 245457.95 [195951.60–296163.71] ms for current admission. Decode-only p50 is 0.02 [0.02–0.04] ms. These are measured costs, not validated replacement policies. A one-update batch still copies the whole document: the burst prototype amortizes that copy only when multiple updates are already queued.

The direct path is a cost control, not a proposed admission policy: it removes the explicit decode/struct-length precheck and trial isolation from mutations made before an application error. Decode-only validation avoids the full-document trial but gives up checking integration against the current document before mutation; successful decoding and positive struct lengths do not prove safe integration or a valid application schema. One trial per burst retains all-before-live integration preflight for that fixed list of updates and rejects the whole list if any member fails. It gives up per-update acceptance/refusal and does not implement the live ingress gate's reentrant holds, capacity or callback behavior. Valid-state equivalence and the malformed-batch tool test do not establish safety against arbitrary updates. The owner must choose a policy before any source change.

Decode-only timing does not establish that a complete validator without copying exists. Browser paint, end-to-end typing, real buffer admission/drain, concurrent writers, app undo grouping, server limits, persistence, reconnect, receipts and a 2 MiB input fixture were not run. No standalone performance A/B or full verification suite was run: this change contains only measurement tooling and this record, and the task leaves the full gate to CI.
