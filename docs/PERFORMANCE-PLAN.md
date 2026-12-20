# Splitpage performance plan

Work started from main at `46da415e`. Start with beat insertion. Keep the current file format, editing semantics, keyboard behavior, accessibility, recovery and collaboration contracts throughout. Each change must be independently reversible. Stop an experiment if its benefit disappears in the complete app.

## Progress

The combined local build `bd7aceb6b` includes phases 0 through 4, phase 5 tests and phase 6 research. It keeps the original undo behavior and full rendering. See the [five-pair comparison](architecture/performance-record.md#beat-numbering-and-section-totals-2026-12-19) and the [integrated timeline check](architecture/split-rendering-research.md#integrated-timeline-check).

The verification fixes passed all 1,121 files on `0db843852`. The combined local build `9b364ef27` includes those fixes, the incremental timeline and the top-bar height change. See the [combined benchmark](architecture/performance-record.md#timeline-and-top-bar-together). Full verification passed all 1,122 files on `561b7adda`. Seventeen of 18 focused browser suites passed together, including 67, 78, 104 and 601. Suite 288 then passed 128 of 128 checks separately with the chosen solo rule. Undo and Redo preserve the last edit?s author and time in the editor and saved file.

## What we know

One headless Edge 159 run on Windows with Node 24.22.1 and a Ryzen 9 9950X3D measured the following median times from key-down to the next frame. The first two fixtures are the seed and long demo. The third repeats the long demo ten times. Each insertion case has about five samples and bulk undo has one per run.

| Operation | Seed | 30 beats | 300 beats |
| --- | ---: | ---: | ---: |
| Typing | 2.3 ms | 2.8 ms | 6.4 ms |
| Insert near the top | 17.4 ms | 33.8 ms | 188 ms |
| Undo deleting all beats | 18.1 ms | 55.8 ms | 402.4 ms |

In a separate instrumented session, five insertions replaced 1,500 gutters. An alternating trial intercepted replacements after construction and updated numbers and labels in place. Median latency fell from 243 to 162 ms across ten insertions per variant. Compare within that session only. Every insertion still produced a long task. The trial did not cover general edits.

Hidden controls accounted for 26,100 of 36,364 elements under the editor. Omitting them in a diagnostic build reduced collected JavaScript heap from about 28 to 25 MiB. Timing results varied. Total process memory, real desktop startup and the benefit of virtualization remain unmeasured. The undo microbenchmark came from a different branch and needs repeating on main.

## 0. Establish the baseline and regression tests

Start each PR from current main. Check the [roadmap](ROADMAP.md) and open issues for overlapping work. Use Node 24.22.1 and `npm ci` in a clean checkout. Read the [handoff](HANDOFF.md), [invariants](architecture/invariants.md), [testing guide](architecture/testing.md) and [performance record](architecture/performance-record.md). Keep baseline instrumentation in tests or the benchmark harness. Ship no diagnostic overrides.

1. Pin behavior with tests before optimizing it. Extend the existing render counters to distinguish gutter construction, replacement and label updates. Count mounted controls, timeline rebuilds and duration calculations. Verify DOM identity, selection and the resulting document alongside those counts. Keep wall-clock thresholds out of product tests.
2. Measure the seed, long demo and 300-beat fixture. Use the mixed 300-beat case with named scenes, folded groups, mixed durations and media. The existing large fixture has zero scene headers. Insert near the start, middle and end, then undo and redo. Include sustained typing, scrolling, opening, bulk undo and switching Split and Writer. Use fixed inputs and verify final content and selection before accepting timings.
3. Compare committed revisions with `node tools/perf-ab.mjs <base> <head> --only short,long --rounds 5`. Add shared and shared-long when input or presence is affected, and images for media changes. Use `node tools/perf-ab.mjs <base> <head> --only large,mixed --rounds 5 --raw <folder>` for 300-beat comparisons. The wrapper alternates which build goes first. Choose a fresh folder for each experiment. Run one browser at a time.
4. Record commits, OS, browser, fonts, viewport, machine load, sample counts, median, p95, long tasks, element count and collected JS heap. Keep raw runs. Measure total desktop process memory separately. Repeat a base against itself to estimate noise. For sparse events report individual observations and collect more before interpreting tails.

**Proposed decision rule.** Require all correctness checks to pass. For a speed claim, aim for at least 15% lower median in the primary workload, outside baseline noise and better in at least four of five pairs. For a memory claim, demonstrate lower process memory under the same workload. Investigate any repeatable regression in typing, navigation, undo, first interaction or memory. If inconclusive, extend to nine pairs or defer. A sub-50 ms median for insertion on this machine at 300 beats is a stretch goal across stages, not a release promise.

## 1. Keep existing gutters when only numbering changes

Work in `src/features/rows/render.ts`. In the row patch planner, distinguish numbering changes from status, permissions, metadata, action and structural changes before creating replacement HTML. Commit only changed text and accessible labels. Keep the stored row signature current. Use the existing full patch whenever equivalence is uncertain.

- Test insert, delete, split, join, move, archive, restore and undo across headings. Include active menus, keyboard focus, armed delete, read-only mode and a simultaneous status change. Compare labels, numbering, action targets and start times to a fresh render.
- Run browser suites 67, 288, 388 and 1194 plus relevant structural and focus suites. Require zero replacement gutters for surviving rows whose only change is numbering. New rows still get full controls. Reprofile layout and focus after the change.

## 2. Reduce repeated timeline and timing work

Profile again after stage 1. Time spent reading track width can include layout caused by earlier writes. Trace style, layout and script separately before changing the rundown.

- First collect section-total elements in one pass and reuse per-row durations within the same refresh. Keep duplicate displays correct. Test zero lengths, explicit durations, words-per-minute changes, hidden and archived rows, section boundaries and undo. Require one duration calculation per relevant row in that pass and one lookup pass for all sections.
- In a separate PR only if still costly, batch geometry reads before writes and preserve unchanged rundown nodes. Retain full rebuilds for shape changes. Compare block order, dimensions, totals, playhead, focus and click targets against a fresh render. Run suites 100–110 and 1327, including phone layout, resize, drag and lens behavior. Reject stale or one-frame-late geometry.

## 3. Mount hidden controls on demand

**Measured on 2026-12-19.** The controls branch at `c003a1b64` builds menu items, link inputs and formatting buttons on demand. Measurements against `3a26c1afd` preceded the final test and import changes. The 300-beat probe counted 34,804 editor elements before and 10,204 after. After visiting every row twice the changed build held 10,255 elements. Renderer memory fell from 368 to 353 MB after load and 664 to 639 MB after visiting every row. First-use medians differed by at most 0.5 ms.

All nine large-fixture pairs improved bulk delete (median down 15.1%) and undo (down 27.9%). Export immediately after that sequence slowed from 24.3 to 31.1 ms in all nine pairs. An isolated post-collection comparison measured 27.1 versus 27.3 ms. Garbage collection is a possible contributor. Keep the original result as a regression to investigate. Shared typing was not benchmarked.

The controls suite passed 34 checks and the presence suite passed 135. Of 88 browser suites, 19 showed failures also seen on the base. After the final caret test change, suite 67 still fails the two baseline production-index counts. The full verification run was not green. Remount and offline journal tests passed on focused reruns. CI weights remain incomplete. A merge preview against `0dc18e750` was conflict-free. No combined build has been certified.

### Implementation and acceptance checks

Start with row menus in one PR. Follow with link popovers and then formatting toolbars separately. Audit selectors, CSS, keyboard entry, pointer handling and focus restoration in `features/rows` and `features/common`. Preserve existing ownership and event delegation. Mount before the first interaction that needs a control. Keep it alive through selection changes, composition and focus transfers. Remove it when dismissed or its owner disappears.

- Test first click, keyboard-only access, Escape, tab order, touch, screen-reader names and relationships, link editing, formatting a selection, IME, RTL, read-only mode, switching rows and deleting an open control's row. Check Split, Writer, comments and shared editing. Include suites 67, 324, 360 and 1194 where applicable.
- Count nodes after load and after visiting every row twice. Require bounded inactive controls, no retained detached trees or duplicate listeners and no repeatable first-open delay. Aim to halve editor elements after all three changes. Check total renderer memory separately before claiming RAM savings. Keep only changes with demonstrated benefit.

## 4. Defer inactive desktop files

**Measured on 2026-12-19.** The separate desktop branch at `59ed402f1` defers eligible inactive file tabs. On a Windows test build, all 60 isolated launches exited cleanly. Each row below summarizes five pairs with previously used profiles. Memory is private memory summed over the process tree. Startup ends at an editable page in a hidden window. First-switch times are medians over visits to previously unopened tabs.

| Restored session | At rest, MiB | After visiting every tab, MiB | Startup, ms | First switch, ms |
| --- | ---: | ---: | ---: | ---: |
| 5 tabs, 30 beats each | 811 to 415 | 802 to 808 | 727 to 612 | 5 to 308 |
| 10 tabs, 30 beats each | 1,364 to 409 | 1,327 to 1,255 | 802 to 626 | 4 to 301 |
| 5 tabs, 300 beats each | 1,203 to 496 | 1,200 to 1,201 | 1,167 to 1,006 | 8 to 656 |

Memory at rest fell in every pair. The benefit largely disappears after visiting all tabs. Returning to a loaded tab took 2 to 3 ms. Assess the first-switch delay on slower hardware before release. A file removed before its tab opens has no in-memory copy. Opening it shows the existing failure message and a blank tab. Closing it unopened has no prompt. Duplicate document IDs are detected on first use. Drafts, shared sessions and uncertain cases still load eagerly.

All 47 desktop test files passed. The initial smoke run passed 1,164 of 1,165 checks. After updating the affected test to activate the tab, that group passed 24 of 24. A complete rerun and packaged-app check remain outstanding. The existing CI test-weight threshold also fails (115 of 1,114 files unweighted versus 114 of 1,113 on the base). Regenerate only from a complete CI run.

### Implementation and rollback criteria

This track can start after stage 0 independently. First measure one, five and ten restored local files using isolated profiles and copies of fixtures. Record time to first editable active tab, first switch, total process-tree private memory at rest and after visiting every tab. Capture cold and warm starts separately. Do not sum shared working sets as private memory.

If the cost scales materially, separate tab registration from view creation in `desktop/session-restore.ts` and `desktop/main.ts`. Let main retain tab IDs, path claims, ordering and window ownership. Restore the active tab, recovery drafts, pending payloads, shared sessions and uncertain cases eagerly. Defer only verified clean inactive local files. Materialize once on activation or a command requiring the editor. Handle missing or externally changed files using the existing open policy. Never overwrite a file or discard a draft during restore.

Exercise duplicate opens, rapid activation, moving or closing unopened tabs, a second restart without activation, crash recovery, quit, missing files and multi-window restore. Run desktop session-restore, tab-registry and drafts tests, `npm run test:desktop` and the Electron smoke. Verify the same restored tabs and file contents. Reject savings that make first activation unacceptably slow. Roll back by restoring eager creation without changing persisted session data.

## 5. Keep the standalone undo fallback

**Decision on 2026-12-19.** Close this optimization without changing production code. The default solo editor already used Format 4 on the original baseline. It owns its undo history. The whole-document diff runs on the legacy path, including when Format 4 is disabled or opening it fails.

Three alternating profiled Edge runs per mode and size, with 168 keys each, measured no time in the legacy diff during default typing. At 300 beats, default median key-to-frame latency ranged from 4.9 to 5.1 ms. The legacy path took 5.0 to 5.7 ms, including 0.318 to 0.326 ms per key in the diff. These are typing measurements. Undo keypress latency is a separate metric.

The differential tests in `659d418db` also demonstrate that an unreported write can be missed by a narrow diff. Keep the full fallback and reopen this work only if the affected workload changes. If typing becomes a priority, profile Format 4 first.

### Conditions for reopening

The [INV-06 exception](architecture/invariants.md#inv-06--no-document-wide-work-per-keystroke) deliberately retains a full diff. Reproduce its cost on current main first. Proceed only if real typing or sustained editing profiles justify changing it. Leave shared undo and the document format alone.

1. Add a test-only differential harness using the existing full diff as the reference. Compare recorded steps, base state, grouped history, selections and every undo/redo result after deterministic and randomized sequences. Include save boundaries, redo invalidation, composition, paste, formatting, tags, comments, pictures, split/join and document switches.
2. In a separate PR restrict the fast path to proven single-cell edits with complete change information since the undo base. Fall back before recording if any change is missing, coalesced ambiguously, structural or affects other fields. Never infer completeness from the most recent event alone.
3. Require zero differential mismatches, unchanged save and export fixtures and no new per-character retained state. Run undo, session, command and booted-app tests, editing and export suites, frozen-cache and document-guard runs and the typing comparison. Update the invariant ledger only when evidence supports the new behavior.

## 6. Defer offscreen rendering

**Decision.** The [containment experiment](architecture/split-rendering-research.md) broke accessibility, numbering, Find and dragging. Keep it confined to research tools. Reconsider only if profiling after timeline work warrants another experiment.

Rebaseline after the earlier work. Profile 300 and 1,000 beats with mixed-height media. If remaining delays come from non-rendering work, stop here. Otherwise prototype browser rendering containment first in a disposable build. Compare it with a windowed Split view only if needed. Keep Writer and document storage unchanged.

Require stable scroll position, correct variable heights, drag and drop, caret and IME continuity, cross-boundary selection, select-all, clipboard, native browser find, app search, accessibility navigation, remote carets, comments, printing and complete exports. Test navigation into previously unseen rows. A missing offscreen match or truncated selection blocks rollout. Keep the full renderer available during evaluation. Drop the prototype if parity or substantial benefit cannot be demonstrated.

## Merge and rollback

Use the [change table](architecture/testing.md#what-to-run-for-which-change) for each PR. Run focused tests, typecheck, dependency and comment checks, lint and the code map as applicable. Build with `node build.mjs --test` before browser suites. Run affected suites with `node tools/run-suites.mjs <out-dir> '<filename-regex>'`. Include real two-client presence checks for shared surfaces. Run the full browser regression and desktop smoke before milestone release.

Attach before/after measurements, correctness evidence, limitations and rollback instructions to each PR. Wait for the latest revision's CI gate. Never weaken a test or grow a baseline to land a change. Keep changes independent of new persistent data so a regression can be reverted one PR at a time, newest dependent change first. Stop immediately on lost content, wrong undo, broken focus, incorrect recovery or peer disagreement. Preserve the reproducer, revert the offending change and add a regression test before retrying.
