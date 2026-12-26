# Local verification

Every check is a script first; CI calls the same scripts. `npm run verify`
runs the fast gates in the order CI does.

| Command | What it runs |
| --- | --- |
| `npm run lint` | eslint over every source tree, `.ts` included; any warning fails |
| `npm run lint:changed` | The same rules over the scripts that differ from `origin/main`, for use while you work; lints everything when the lint, package or type configuration changed. A type changed in one file can break a rule in a file you did not touch, which only the full lint in CI reports |
| `npm run typecheck` | `tsc` rules for each `tsconfig.*.json`; fails on a `.ts` file no config covers, and on a cast to the validated document brand ([below](#the-validated-document-brand)). On a workstation it checks only files that changed, or that import something that changed, since they last passed in any checkout; `-- --fresh` checks everything, as CI and `npm run verify` do. Use it after editing something inside `node_modules` by hand, or adding a git-ignored `.d.ts` beside a script: neither is noticed |
| `npm run check:deps` | Layer, platform and cycle rules ([dependencies.md](dependencies.md)) |
| `npm run check:comments` | The no-comment gate ([dependencies.md](dependencies.md#comment-gate)) |
| `npm run check:size` | Files over 800 lines and functions over 300 may only shrink ([dependencies.md](dependencies.md#size-gate)) |
| `node build.mjs` | Builds the release `index.html` and stamps `sw.js`; fails if the bundle exposes a test hook not listed in `tools/release-hooks.mjs` |
| `node build.mjs --test` | The test build: the same, but keeps the `window.__*Test` hooks, `window.__splitpageFormats` and the fake desktop backend behind `__desktopTest` (registered through `exposeTestHook` in `src/features/common/test-hooks.ts`, which the release build compiles away). The browser suites, the desktop smoke, performance tools and CI's browser jobs use it; `sw.js` is stamped the same either way |
| `npm test` | Unit tests: `src/test/`, TypeScript tests beside source, `tests/`; includes the printed-PDF fixture check, which requires an installed browser |
| `npm run test:desktop` | `desktop/*.test.mjs` and `desktop/test/*.test.mjs` |
| `npm run test:tools` | `tools/test-*.mjs` (server, updater, suite runner, gates, discovery, CI change classes, each tool's entry check) |
| `npm run test:all` | All three sets |
| `npm run verify` | lint, typecheck, check:deps, check:comments, check:size, check:mutants, app and preload builds, the `sw.js` stamp (`git diff --exit-code -- sw.js` after the build, as CI does), `check-preload`, test:all |
| `npm run gates` | typecheck, lint:changed, check:deps, check:comments, check:size, check:mutants and the feature map side by side, as many as free memory allows. Prints one line for a gate that passes and the whole output of one that fails |

The full browser regression and the desktop smoke run by hand at milestone
and release gates, after `node build.mjs --test`: `node tools/run-suites.mjs <out-dir> [regex]` on
Linux/macOS, `run-tests.ps1` on Windows, `node desktop/test/smoke.mjs` for
Electron. How to drive the browser suites is in
[the run-splitpage-app skill](../../.claude/skills/run-splitpage-app/SKILL.md).

The local relay browser suites also use the test build. Run
`node --test .claude/skills/run-splitpage-app/relay-invitation.mjs` for invitation handling
and `node tools/run-presence-browser.mjs` for two-client presence.

## Bootstrap load-only coverage

`tests/bootstrap/configuration-spies.test.ts` checks the spy list and its positive canary. `module-load.test.ts` imports the declared targets one at a time in fresh processes and reports the result by area; it retains one queue with at most eight child processes.

Each feature or responsibility owns a JSON manifest under `tests/bootstrap/load-order/`. `loadOnly` names its modules and `expectedLoads` pins their count. When code moves, update that area's manifest, not the common test files. Every declared target must exist, and duplicate targets fail.

`load-order-areas.json` registers the areas once. Deleting or renaming a whole manifest fails. A genuinely new area is registered there; moves within an existing area do not edit it. The manifest tests exercise missing files, deleted or renamed manifests, duplicates and a removed target.

Run the three suites with `node --test tests/bootstrap/configuration-spies.test.ts tests/bootstrap/load-manifests.test.ts tests/bootstrap/module-load.test.ts`. `test:all` discovers them normally. Keep the existing probe and its side-effect, callback and owner-state assertions; moving coverage into a manifest is not permission to drop it.

## What to run for which change

The printed-PDF check is documented in
[print-layout.md](print-layout.md#fixtures-and-validation). The discovered
`tests/adapters/formats/printed-layout.test.mjs` runs all 18 fixtures, seven
rule groups per fixture and eleven fail-first/restoration probes (271 checks).
It runs automatically in the existing Linux `tests` matrix job and locally
through `npm test`, `test:all` and `verify`; a focused run is
`npm test -- --only tests/adapters/formats/printed-layout.test.mjs`.
Both it and `tests/adapters/formats/scene-printed-layout.test.mjs` fail at
startup if the system reports less than 2048 MiB of free RAM. Across three
isolated Windows Edge runs per file, the largest sampled working set summed
across Node and all browser descendants was 1355 MiB for the fixture check
and 1096 MiB for the scene check. A focused rerun through the repository
test runner peaked at 1523 MiB. The floor leaves 525 MiB above that peak
for run-to-run variation. The tests require an installed browser from
`SPLITPAGE_CHROME`, Windows Edge, the existing runner cache or PATH. Local
test runtime was 9.2 seconds plus startup. Successful runs delete their TEMP
directory. Failures preserve PDFs, screenshots, page records and `summary.txt`
in a unique `splitpage-print-layout-*` TEMP directory. The standalone
inspector still accepts `<out> --lists --probes` after fixture generation.

In CI, each Tests shard whose selection includes printed PDF tests installs Playwright's pinned Chromium and passes it as
`SPLITPAGE_CHROME`. Without that step, on 1 November 2026, GitHub's runners
fell through to PATH's browser and failed with `e: missing glyph on page 1`.
Whether the browser or its system libraries caused that wasn't established.

While a pull request is being written, run the focused checks for what it
touches. CI classifies paths with `tools/ci-changes.mjs` first: Markdown prose
skips the code jobs, except `docs/help.md`, which feeds the app build. A prose-only
PR still runs `changes` and `gate`. No label is needed for that path. For code
changes CI runs lint, types, the
dependency and comment gates, the build and the required root test matrix.
App-affecting changes also run the smoke, CSP and persistence browser suites.
The PR, push to `main` and nightly root matrices cover every discovered root test.
`--only` selects files for local feedback.

App-affecting changes also require the dev desktop smoke. Test-only changes
outside desktop do not build the app or run the browser suite job; desktop test changes
still run the smoke. On a push to `main`, the root matrix can reuse a passed run
of the exact tree from the pull request that introduced the pushed merge commit.
The authoritative suite lists and conditions live in
`.github/workflows/ci.yml`; the browser jobs cover core/CSP plus save, typing,
undo, export and Writer flows, not the full nightly suite set.

The shard allocator sorts discovered files by the measured milliseconds in
`tools/test-weights.json`, heaviest first, and puts each on the currently
lightest shard. Ties use file path and shard number. Missing files use a one
second estimate; stale table entries are ignored. A shard runs the files of every
`node --test` group in one pool, three at a time on CI's four cores, so the
estimate for them is the larger of the longest file and a third of their total.
A file listed in `POOL_PLACES` in `tools/run-tests.mjs` counts in that total as
that many of the three: `module-load.test.ts` runs four child processes at once
and counts as 1.4 places. With the shared compile cache, its shard's pool took
5.8 to 7.8 seconds longer than a third of the summed pool file times. Divide
three times that excess by the file's duration and add one to get 1.33 to 1.36
places across three samples. Exclude sequential scripts from both times.
The first printed PDF test on each shard adds 11 seconds for Chromium setup.
Desktop and tool scripts run after the pool, one at a time, and count in full.
An unsharded run keeps one `node --test` run per group.

No shard can finish before its longest file. Split a file that takes over about
a minute on CI by moving whole tests into sibling files, with the shared setup
in a `_`-prefixed module beside them, as the
`open-boxes-*app.test.mjs` files share `_open-boxes.mjs`.
`--only src/test/open-boxes` selects all of them.

To refresh weights, run CI on a GitHub-hosted runner with all shards enabled,
then run `gh run view <run-id> --log | node tools/update-test-weights.mjs > test-weights.new.json`
in a shell with UTF-8 output. Replace `tools/test-weights.json` with the new
file after the command succeeds. The reporter records each Node test file's elapsed
time and the runner records each script's elapsed time. The generator refuses
an incomplete run, averages repeated samples, and discards stale entries.
Review the generated table and benchmark the resulting shard balance before
committing it; timings vary with runner load.

The weights average three runs with the compile cache and shorter app tests,
[51866401958](https://github.com/RetroGorilla/splitpage/actions/runs/51866401958),
[51868401749, attempt 1](https://github.com/RetroGorilla/splitpage/actions/runs/51868401749/attempts/1)
and [51868417377](https://github.com/RetroGorilla/splitpage/actions/runs/51868417377).

| Change | Run while working |
| --- | --- |
| A pure rule in one feature or core policy | Its unit tests (`npm test -- --only <folder>`), `npm run typecheck`, `npm run lint`, `npm run check:deps`, `npm run check:comments`, `npm run check:size` |
| A feature's controller, view or bindings | The feature's tests, and the browser suites for its real input, focus and selection |
| The in-app guide (`docs/help.md`) | Build with `node build.mjs --test`, inspect the rendered guide and contents links, then run `14-help.txt` and `273-help-actions-every-surface.txt` |
| A public application contract (session, commands, actions, ports) | Its contract tests and the tests of every caller |
| Saving, recovery, permissions or session transitions | The race tests, and the persistence and permission suites for that path (for example `28-autosave.txt`, `19-save-conflict.txt`) |
| Serialization, merge, undo or text operations | The fixtures and contract tests (`formats`, `merge-states`, `draft-edit` and their kin), and the editing and export suite families |
| A script-cell command (`cell-text.ts`, `split-join.ts`, `clipboard.ts`), or the code that runs them (the cell-editing owner `src/application/editing/cell-editing.ts`, `splitRowFieldCore`, the flow writer, `pasteIntoCell`, `copyFromCell`) | The command's application test (`tests/application/`, every command test through `runConfined`; the owner's is `tests/application/editing/cell-editing.test.ts`) and its booted-app test (`src/test/cell-text-app`, `split-join-app`, `cut-paste-app`, `text-editing-app`), then the text-command suite set of [milestone-3.md](https://github.com/RetroGorilla/splitpage/blob/d84f28bd/docs/architecture/milestone-3.md#the-text-command-suite-set), run plain and with `SPLITPAGE_FREEZE_CACHES=1`. A change to 12a's grouping also runs `src/test/undo.test.mjs`. Add 186 when the change reaches picture-or-video paste or its dirty marking. Those four booted-app tests switch Format 4 off, so they cover the old engine only ([session.md, What runs today](session.md#what-runs-today)). For the native editor, add the `src/test/solo-format4-*` and `src/test/shared-native-*` tests that cover the same gesture |
| The rich-text sanitiser (`src/adapters/richtext/sanitize.ts`) | `tests/adapters/richtext/*.test.ts`, then browser suites 01, 69, 77, 80, 81, 86, 92, 155 and both 280 suites (the set #413 ran) |
| A cache or a caller of one (`contentMemo`, the production readers, `cellOf`, 07's index) | Its unit tests, `production-frozen.test.mjs`, and the suites that read through it with `SPLITPAGE_FREEZE_CACHES=1` set ([Frozen caches](#frozen-caches)) |
| Bootstrap, tooling, bundling or distribution | `node build.mjs`, `npm run test:tools`, `tests/bootstrap/`, the broader integration suites, and the package or platform checks the change reaches (`node tools/package.mjs`, `desktop/verify-dist.mjs`) |
| Closing a milestone, cutting a release | The recorded full gates of plan section 4: every suite through `run-tests.ps1` on Windows, and through `tools/run-suites.mjs` on Linux for the 4.0 release, the Electron smoke, the Windows x64 packaged check, and the native ARM64 packaged check for the 4.0 release; `summary.txt` and the logs attached to the closing pull request |

CI does the full run on every pull request, so push once the focused checks
pass. `npm run verify` runs CI's fast gate locally, apart from the browser
suites. It is optional and its tests take about 10 minutes. CI's pull request
checks run on Linux: a change to `desktop/`, file paths, or PowerShell or
process handling needs its tests run on Windows before pushing. A change to
Markdown prose alone needs neither. The `verify` script's `sw.js`
check compares the stamped file with the one git has, so an edit to `sw.js`
you have not staged or committed fails it; `git add sw.js` settles that.

Some tests run only on a Windows machine, and no CI job runs them; elsewhere
they are skipped without failing:

- `desktop/test/voice-grace.test.mjs`, and the Windows part of
  `desktop/test/voice-composition.test.mjs`
- the flush-failure tests in
  `tests/adapters/collab/native/desktop-local-store-faults.test.ts`
- the Windows part of `tools/test-powershell-harness.mjs`
- the comparison with PowerShell's own tokenizer in
  `tools/test-comment-gate.mjs`

`nightly-windows.yml` runs the desktop smoke only, so a change these cover is
checked only when someone runs them on Windows.

After AQ-23 PR 5 the release allowlist (`tools/release-hooks.mjs`) is empty: no
`window.__*Test` hook ships in a release build. Every suite that drives a hook,
the render and blob suites included, requires the test build; the converted
names are pinned in `tools/test-release-hooks.mjs`. `__blobsTest` is built by
`blobsTestControls` in the adapter and exposed by `src/bootstrap/wiring/blobs.ts`.

AQ-46 also removes history fault injection and controls from the release
bundle. `src/bootstrap/wiring/history.ts` selects the test factories behind
the folded build flag. The application owner receives an instrumentation
factory; it never reads the flag. Storage defaults to no-op write observers
and no instrumentation. The test implementations live in
`src/adapters/storage/history-backend-testing.ts`, `history-fault-queue.ts`,
`history-inspection-testing.ts` and `history-owner-testing.ts`.
Source tests that exercise faults explicitly inject these factories, including
the shared memory backend and the fake desktop backend.

`tools/release-hooks.mjs` rejects all 27 distinctive history control names and
fault strings in release builds and packaging. `tools/test-release-hooks.mjs`
checks that none appear in release JavaScript and all appear in test JavaScript.
Shared names such as `read`, `idle`, `backendName`, `rawIndex`, `pending`, `seed`,
`migrate` and `importBundle` also name real product operations; their remaining
occurrences do not denote a test-control object. The default-owner test covers
the absence of that object and capture/copy/export without instrumentation.

`node tools/perf-record.mjs [report.md]` builds the test variant with `node build.mjs --test` and drives it in headless
Chromium and records typing, new-scene, bulk delete/undo and export timings on
the seed and the long demo, with the machine, browser and font it ran under.
It also times an image-heavy case (ten fresh 1 MiB pictures in comment bodies:
open, load from IndexedDB, and a local conflict merge of two sides that each add ten);
`--only short,long,images` picks fixtures, and `PERF_PORT_BASE` moves its two
ports. The 300-beat fixtures `large` and `mixed` run only when named; what they
cover is in [performance-record.md](performance-record.md#comparing-two-commits).
`tools/test-perf-mixed.mjs` plays the `mixed` steps on the booted app without a browser. `--built` skips the build and requires an existing test build; `perf-ab`
uses it after building each side (or the plain build on older commits without
`--test`). The tool measures the build of the repo it lives in, so a run on an
older commit copies the recorder and its helpers into a checkout of it and builds
there; builds predating the `--test` flag use the plain build, as reported by the tool. [performance-record.md](performance-record.md) is the 4.0 starting
point; compare a later run only under the same conditions.

The long fixture ends with three redraw scenes, timed the way typing is (start of
the input to the frame after it) with one click per sample and 500 ms between
samples: `long stamp a scene` (cycles the status of scenes 3 to 8 twice, which
stamps each row), `long hide shot scenes` (toggles Hide filmed beats eight times)
and `long display preference` (switches the clock between 24 and 12 hours eight
times, from the open Settings dialog). Their budget is the new-scene limit of
65 ms. They run after the export timing, so the older cases are unchanged.

Every `run-tests.ps1` run ends by writing `digest.txt` beside the suite logs
and printing its path as the last line. Read the digest before any log: it has
the overall result, then for each failing suite the failing checks with 5 lines
of context and the exception text, the retries, and the de-duplicated warnings.
A suite that ran 0 checks counts as a failure. A section is cut at about 60
lines with a pointer to the full log, so a green run is a few lines and a red
run stays small. The logic is `tools/failure-digest.mjs`, tested by
`tools/test-failure-digest.mjs`.

## Frozen caches

A cache owns what it stores and hands the same value to every caller. A
caller that needs to change it copies it first. Return types are `readonly`
all the way down (`Frozen<T>` in `src/core/document/freeze.ts`), so a write
from TypeScript is a type error. The freeze flag locks the cached values at
runtime (milestone 3, decisions D2 and D3).

- **The switch.** `src/bootstrap/cache-freeze.ts` reads the page's query once,
  when the bundle starts: `freeze-caches=1`, and nothing else, makes
  `cacheSeal` core's `deepLock`; otherwise it is `noFreeze`, which hands the
  value back untouched, so a build without the flag behaves and saves exactly
  as before. It works in any build, like `?teleprompter=1`.
- **Why `deepLock` and not `Object.freeze`.** The bundle starts with a
  `"use strict"` directive, so writes into frozen objects throw in the app
  just as they do in source-module tests. Sloppy callers, including browser
  harness evaluations, can still silently lose assignments, deletions and
  array length writes with plain `Object.freeze`. `deepLock` hands out a
  frozen copy of the value behind a `Proxy` whose `set`, `deleteProperty`,
  `defineProperty` (unless the definition changes nothing) and
  `setPrototypeOf` traps throw a `TypeError` in any mode. Nested objects and
  arrays are locked the same way. Each value is locked once and the lock is
  kept in a `WeakMap`, so every read gives the same object, a shared part
  stays shared, `Array.isArray`, `JSON.stringify`, spreading and `slice` work
  as on the value, and `Object.isFrozen` is true. It locks a copy, so the
  objects the value was built from stay writable: 07's entries point at a
  locked copy of the shared tag category, and `TAG_CATEGORIES` itself is never
  frozen. Only arrays and plain objects are locked; anything else (a `Date`, a
  `Map`) is handed out as it is. A lock is a snapshot: it is made when the
  cache stores the value, and a later change to the original does not show
  through it. A locked value is a `Proxy`, so `structuredClone` and
  `postMessage` refuse it with a `DataCloneError`; a caller that needs to clone
  one copies it first (`JSON.parse(JSON.stringify(value))`, `slice`). Core and
  adapter unit tests run as strict modules, so they use the plainer
  `deepFreeze`.
- **The runs.** `SPLITPAGE_FREEZE_CACHES=1` makes `run-tests.ps1`,
  `driver.mjs` and `tools/run-suites.mjs` add the flag to every
  page a suite opens with `open` or `goto`, and set
  `window.__splitpageFreezeRun` on every page the driver's browser loads. In
  that mode the driver ends every suite that asserted anything with one more
  check: no uncaught page exception was a write into a locked value
  (`Cannot assign to read only property`, `Cannot delete property`,
  `Cannot define property`, `object is not extensible` and their kin). The
  run-splitpage-app skill shows the commands. A milestone gate runs the full
  regression with and without it (D4).
- **What it costs.** Locking copies each value once, when the cache stores it;
  without the flag nothing runs. `node tools/perf-record.mjs` run back to back
  with `SPLITPAGE_FREEZE_CACHES=1` and without it, on the 32-thread Windows
  workstation (2026-10-07, #385): typing p50/p95 4.3/10.1 ms locked against
  4.3/15 ms plain on the seed, 6.1/13.3 against 5.8/14.1 on the long demo,
  no long tasks in either. The freeze run stays usable for every suite.
- **The caches.** Each one seals a value once, when it stores it:
  - `contentMemo` (`memo.ts`) takes the seal as its second argument, so every
    memo does: the production readers (`readers.ts`: `tagsInField`,
    `cueNamesInField`, `brollInField`, `brollPropsInField`, `wordCount`) and
    the rundown's beat snippet (`05f-rundown.js`);
  - the rich-text adapter's cell reader (`decode.ts`,
    `createCellReader(decode, seal)`), which is `cellOf`; `CellReader` returns
    `Frozen<Run[]>`, and a run's comment ids are `readonly string[]`;
  - 07's production index: `currentProductionIndex()` and the entries
    `productionEntries()` presents. The array `productionEntries()` returns is
    the caller's own copy; its entries are shared.
- **Only the owner replaces the index; nothing writes into one handed out.**
  `refreshedProductionIndex` (core) returns the index it was given when
  nothing it reads changed, a new index with a new row signature after a
  prose edit, or `null` when the index must be derived again. A heal builds a
  new index and new entries with the minted ids, equal to a fresh derivation
  of the healed document: a name the registry refuses stays in
  `unregistered`, after the names the heal took in, and the next heal counts
  nothing and keeps the index (#377).
- **The writers freezing met**, each fixed rather than excepted (none is left
  as an exception):
  1. A heal wrote the minted ids into the entries it had already handed out.
     Now an entry handed out before a heal keeps the id it was handed out
     with, and the next `productionEntries()` has the new ids. No caller
     holds entries across a heal: the idle refresh heals, then draws from a
     fresh read. Pinned on purpose by `production-index.test.mjs` (the first
     test) and the #326 tests in `production-shims.test.mjs`, which flipped in
     the same pull request.
  2. A heal reassigned the cached index's `unregistered` and `tagSig`.
  3. A heal wrote the minted ids into the cached core entries.
  4. `productionIndexFresh` wrote the new HTML and tags into the cached row
     signature on every prose edit; it is now `refreshedProductionIndex`.

  `src/test/production-frozen.test.mjs` runs 07 with the flag set: every
  cache's value is frozen all the way down and a write into it throws a
  `TypeError`, from strict code and from sloppy code (functions compiled
  with `node:vm`); prose edits, a heal and 80 seeded heal-edit-heal rounds
  (`_heal-rounds.mjs`, shared with the plain #326 test) throw nothing, and
  both views equal a fresh derivation. Against the base's 07 with only the
  seal added, the prose edit and the heals throw. The core and adapter tests
  build their readers with `deepFreeze`, and each cache's own test writes
  into its value and expects a `TypeError`. `tests/core/document/freeze.test.ts`
  shows every kind of write into a `deepLock`ed value throwing. In the browser,
  `380-frozen-caches.txt` checks that the page's query carries the flag
  exactly when the driver says it is a freeze run, that the cell reader, two
  readers and the index are frozen exactly then, and that the bundle's own
  sloppy code (`window.__cacheTest.writes()`) gets a `TypeError` from an
  assignment, a `delete`, a `length` write and a `defineProperty` into a
  cached value exactly then.
- **Merge inputs.** `src/test/merge-inputs.test.mjs` deep-freezes `base`,
  `mine` and `theirs` with the same `deepFreeze`, runs every merge golden case
  and a seeded corpus of 1,400 cases through `mergeStates`, and requires no
  throw and no object in `merged` that an input can reach (#303).
- **What the freeze run does not catch.**
  - A write inside a `try` that swallows the `TypeError`, or into a promise
    whose rejection the app handles: the driver sees only uncaught
    exceptions. The unit tests above cover the index and the readers
    directly.
  - A write into a value no cache handed out: the document, a copy a
    caller made. Freezing guards only what the caches listed above store.
  - A write into an object that is not an array or a plain object.
  - Pages that run without the flag, so nothing is locked on them: a `goto`
    or `open` to an absolute `http(s)://` URL, which the driver leaves as
    written; windows and tabs the app opens itself (the teleprompter pop-out,
    a new browser tab); a page reached by the app's or a suite's own
    navigation that drops the query (`53-service-worker.txt` reloads the bare
    page with `location.replace` before it checks the service worker's
    write-back, because the worker caches no page that has a query, so the
    rest of 53 runs unlocked).
  - A suite that asserts nothing: the driver leaves the extra check out, so
    it still reports `0/0` with the "proved nothing" warning and fails, as in
    a plain run.

## Document guard

The running document session is the document's only holder (legacy reduction
L3d PR 3). It is a `DocumentSession` on the old engine and a session over the
Yjs document on the native editor
([session.md, What runs today](session.md#what-runs-today)). The session bridge hands
it out through `currentDocument()` and `liveDocumentPort`; the old `S` handle
on it is deleted (L3j). On the old engine, a write into the document must be a
session command (`runDocumentEdit`, `stampDocument`, an undo replay), so that
undo, dirty, drafts, saves and displays see it. On the native editor, a write
goes to the Yjs document through the native commands, and undo is that
document's own; the session refuses most commands and every replay. On either
engine, a write through a read (`currentDocument().comments.push(...)`) needs
the guard.

- **The switch.** The document guard (`src/application/identity/document-guard.ts`,
  with the query read by `src/adapters/page/document-guard-query.ts`) reads the page's query once,
  when the bundle starts: `document-guard=1`, and nothing else, makes
  `currentDocument()` and `liveDocumentPort.current()` hand out a read-only
  view of the session's document; otherwise they hand out the document itself
  and nothing else runs.
- **The view.** A `Proxy` whose `set`, `deleteProperty`, `defineProperty`,
  `setPrototypeOf` and `preventExtensions` traps throw a
  `DocumentWriteError` (a `TypeError`) in any mode, after writing it to the
  console. Reads give views of nested objects and arrays. Views are cached
  one per raw object in a `WeakMap`, so the same object always gives the same
  view and identity comparisons among views behave as among raw objects. A
  view is a `Proxy`, so `structuredClone` and `postMessage` refuse it.
- **A frozen document.** The native editor's document is frozen all the way
  down. A `Proxy` must hand out a frozen property's real value, so only the
  top object is a view there, and the freeze refuses a write below it: an
  assignment throws a plain `TypeError` that the driver's check does not see,
  and `Reflect.set` returns `false`.
- **No view reaches the session.** The bridge unwraps what it is handed
  (a replacement through `liveDocumentPort`, a disk, recovery, merged or
  reloaded document, a merge base) and, after each command, stamp, replay or
  noted edit, replaces any view left in the document with its raw object.
  On the old engine, commands change the session's own object, and
  `heldDocument()` gives that raw document, for undo, the records reconciler's
  identity check, the startup identity check, the merge port and the suites'
  fixture hook. On the native editor `heldDocument()` throws. In a solo script
  the last three get a copy instead, so a write to it changes nothing.
  `src/test/document-guard.test.mjs` covers the switch, the view, every kind
  of write and the unwrapping.
- **The runs.** `SPLITPAGE_DOCUMENT_GUARD=1` makes `run-tests.ps1`,
  `driver.mjs` and `tools/run-suites.mjs` add the flag to every
  page a suite opens with `open` or `goto`, and set
  `window.__splitpageGuardRun` on every page. In that mode the driver ends
  every suite that asserted anything with one more check: no console line
  names a `DocumentWriteError`, whether the app caught it or not.
  `381-document-guard.txt` checks, in either mode, that the flag reaches the
  page exactly in a guard run; that on the old engine writes through the view
  are refused exactly then; and that on the native editor they are refused in
  a guard run. The full browser run must pass with the guard on; it can run
  together with `SPLITPAGE_FREEZE_CACHES=1`.
- **What it does not cover.** A write through `heldDocument()`, which hands
  out the raw document for the session's own ports; the suites' `__splitpageFormats.state()` hook, which
  hands scripts the raw document so they can seed fixtures; pages opened
  without the flag, as for frozen caches.
- **Identity.** A raw document and its view are different objects. On the
  old engine, code that compares a document handed in by the session with the
  live one must compare it with `heldDocument()` (B-roll and tag records,
  `derivedRecordsPlan`).

## Golden fixtures

Characterisation tests named `src/test/<name>-golden.test.mjs` compare
today's behaviour with JSON fixtures committed under
`src/test/fixtures/golden/`. A test never writes its fixture: a mismatch is a
behaviour change to explain, not a file to refresh. When a change is meant to
alter pinned behaviour, regenerate on purpose and review the fixture diff in
the pull request:

```
node src/test/golden-helpers.mjs --update richtext
node src/test/golden-helpers.mjs --update richtext,migrate
node src/test/golden-helpers.mjs --update all
```

The command runs the named golden tests with `GOLDEN_UPDATE` set to those
names, and a golden test writes its fixture only when that variable names it
(or `all`). `tools/run-tests.mjs`, and with it `npm test` and
`npm run verify`, exits 2 while `GOLDEN_UPDATE` is set at all, so a variable
left in a shell cannot rewrite every fixture and pass; the helper starts
`node --test` itself and is not affected.

Goldens are regenerated in a commit of their own that changes nothing else,
in the pull request that means to change the behaviour. A pull request that
only moves code keeps every golden passing unchanged.

Fixtures are compared as JSON text, so key order counts. Values that differ
from run to run are masked in one of two ways.

- `richtext` and `migrate` (`createIdMasker`) do not fix the clock or the
  random source. An id minted by `makeId` appears as
  `{minted:<prefix>:<n>}`, numbered per prefix by first appearance (a reused
  id keeps its number), and a random docId as `{minted:docId}`. Only a value
  in the exact minting format is masked: the prefix, at most seven random
  base-36 digits, and an eight-digit base-36 time stamp that falls within the
  run. A separate test in each file collects every id the outputs add (those
  the input did not carry, as written or as `safeId` cleans them), requires
  each to have that format and to be masked, and requires every masked value
  to be one of them.
- `merge` and `production` (`maskTokens`) run with the clock fixed at
  `FIXED_ISO` and `Math.random` seeded, and replace tokens that are new in the
  output (conflict-card ids, minted b-roll shot ids, a minted docId) with
  `<label-n>`, numbered by where each first appears in the serialised output.
  The format check is loose: `^c[0-9a-z]+$`, `^bs[0-9a-z]+$` (production
  first finds shot ids with `bs[0-9a-z]{6,}`) and `^d[0-9a-f]{32}$`, with no
  upper length and no time stamp. Because the numbering
  follows position in the output rather than the order of minting, which id
  was minted first is not observable.

| Golden | Pins |
| --- | --- |
| `richtext` | `sanitizeHtml`, `fromHtml` and its media, `toHtml(fromHtml(x))`, `htmlToMarkdown`, `storedHtmlFromDom` and video-card HTML over a corpus; asserts INV-10 and that `toHtml` output is already in stored form |
| `migrate` | `migrateRows`/`migrateDocument` JSON, the registry's records, the shas queued for persistence (through `setBackend`), idempotence and docIds, including a file saved before the tag registry; the file runs in its own process, so the registry starts empty |
| `normalisers` | One table per normaliser that moves to core (`normalisers-<table>.json`), every case at a limit, one past it and one short of it: people names, the `migrateRows` field limits, `plainText`'s control characters, `plainName`, `safeId`, `safeHref`, `safeImageSrc`, the image size attributes, `DIRECTION_MAX` and `importDirections`, `normalizePersonColors`, `withPageHead`, beat and target lengths, gallery limits and b-roll props. Long repetitive strings are stored as runs, long lists and maps as a count with their first and last entries |
| `merge` | `mergeStates` over 66 cases, one fixture each (`merge-<case>.json`), each storing its three inputs and the result: every `STATE_FIELDS` key changed by each side, rows, text and conflict cards, comments, tags, b-roll, people, colours, gallery, docIds. Built inputs must match the stored ones as exact text. Also every branch of the list mergers (`merge-list-mergers`), a field with no strategy throwing, and ids that are `Object.prototype` names (`merge-prototype-ids-*`: merged like any other id since #278). The clock is fixed at `FIXED_ISO` and `Math.random` is seeded; conflict-card ids are masked after their shape is checked |
| `production` | `productionEntries` and `brollEntries` reads, the records plan (`derivedRecordsPlan`, with `healTagRegistry` as its tag half) and cue retitling, over the long demo (as shipped, registry emptied, shots dropped) and crafted documents; reads are asserted not to change the document. Also the tag and b-roll limits and status cycles (`production-limits`) and the Gear panel's quick add (`production-gear-quick-add`) |
| `exports` | The bytes of the project and text writers over five documents (`exports-<name>.json`, M5): the `.splitpage` file, the Markdown project, the standalone HTML's state data, title and description, the Markdown export, its three-beat preview and table form, the images it writes and the export facts, each as a digest, with the clock fixed and the date format pinned to UTC |
| `undo` | Which `STATE_FIELDS` keys an edit records as an undo entry (`undo-state-fields`), so a list derived from field policies must equal `NO_UNDO_KEYS` in `src/core/document/fields.ts` |

A fixture's name starts with its golden (`merge-…`, `production-…`,
`normalisers-…`), and `--update merge` rewrites only those. The merge,
production and normalisers updates write only fixtures whose text changed; a
fixture left without a case fails the fixture-set test, so remove it by hand.

`sha256-utf8.test.mjs` has no fixture: `node:crypto` is its oracle for
`sha256Hex`, lone surrogates and megabyte strings included. Since 2.1a the
function is core's (`src/core/document/ids.ts`), which always encodes UTF-8 by
hand into a `Uint8Array` because `TextEncoder` is a platform global core may
not use; the test checks the encoder's bytes against `TextEncoder`'s, the hash
with `TextEncoder` present and removed.

## Test discovery

Before removing a test, check [the tests that caught a real mistake](good-tests.md).

`tools/run-tests.mjs` finds tests by path, prints every file it found, runs
them, and prints how many ran in each group.

| Group | Files | Runner | Must be non-empty |
| --- | --- | --- | --- |
| `frontend` | `src/test/*.test.mjs` | `node --test` | always |
| `source` | `*.test.{ts,mts,cts,js,mjs,cjs}` under `src/`, outside `src/test/` | `node --test` | once a migrated area (below) holds TypeScript source and its `tests/` folder has no test |
| `tests` | `tests/**/*.test.*` | `node --test` | once `tests/` holds TypeScript |
| `desktop` | `desktop/test/*.test.mjs` | `node --test-timeout=60000 <file>`, one at a time | always |
| `tools` | `tools/test-*.mjs` | `node <file>`, one at a time | always |

Each `node --test` run gives its test processes one empty
`NODE_COMPILE_CACHE` folder, so a module that one test file loaded is not
stripped of types and compiled again for the next. The folder is removed at the
end of the run; nothing is kept between runs.

A file named like a test that no group runs (`src/test/x.test.ts`,
`server/x.test.mjs`) fails the run, as does a file two groups claim.

Every migrated area that holds TypeScript source (declaration files aside)
needs at least one test, beside its source (anywhere inside the area) or in
its `tests/` folder; a unit run names each area that has none and fails. A
test in one area's folder does not cover another.

| Area | Its `tests/` folder |
| --- | --- |
| each `src/core/<folder>` | `tests/core/<folder>` |
| files directly in `src/core` | directly in `tests/core`, or directly in `src/core` |
| `src/application` | `tests/application` |
| `src/adapters` | `tests/adapters` |
| each `src/features/<folder>` | `tests/features/<folder>` |
| files directly in `src/features` | directly in `tests/features`, or directly in `src/features` |
| `src/bootstrap` | `tests/bootstrap` |

`node tools/run-tests.mjs --list [unit|desktop|tools|all]` prints discovery
without running anything.

`--only <path-or-substring>` narrows a run to the discovered files whose path
contains it (several after one `--only`, or repeated; `\` and `/` alike; one
that matches nothing is an error): `npm test -- --only
src/test/formats`, `npm run test:all -- --only tools/test-comment-gate`.
Discovery and its orphan, overlap and empty-group checks still run over
everything, the selected files are listed, and the run says it is not the
full gate. A filter that matches nothing exits 2. It is for local feedback
only. The pull request, push to `main` and nightly root matrices cover the full set.

`--shard <index/total>` balances files using the recorded timing weights
described above. PR CI uses `--shard 1/23` through `23/23` and the nightly run
`1/10` through `10/10`, and each covers every discovered root test. Full discovery, area coverage,
orphan, overlap, required-group and golden-update guards still run in each
shard. A group can have no files assigned to one shard, but a shard with no
assigned files at all fails. Invalid shard coordinates and combining `--shard`
with `--only` are errors. `--list --shard 1/10` lists the first shard without
executing it. A shard's success covers only its printed share; all shards must
pass. Local `npm run verify` remains an unsharded full run.

`tools/test-run-tests.mjs` links the repository's `node_modules` into a
temporary repository to type-check it. On Windows the link is a directory
junction, which needs neither administrator rights nor Developer Mode. If the
link still cannot be made on a Windows workstation, the typecheck cases print
`SKIP` with the reason and the summary counts them as skipped, not passed.
Anywhere else, and on Windows when `CI` is set, a link that cannot be made
fails the run.

A tool runs its command only when it is the script Node was started with,
which `isMain` in `tools/main-module.mjs` decides by comparing the real paths
of both, so a checkout reached through a junction or symlink still runs the
gates instead of exiting 0 having done nothing. `update.mjs` makes the same
comparison itself, because it ships in the release zip without `tools/`.
`tools/test-main-module.mjs` starts every tool and the updater through such a
link, with the same skip rule.

## Running mutants in parallel

[review.md](review.md) asks for mutation testing on new core policy: plant
deliberate bugs ("mutants") in a scratch copy and check that the tests fail.
`tools/mutants.mjs` does the copying, the editing and the test runs, several
mutants at a time.

```
npm run mutants -- tools/mutants-example.json
npm run mutants -- my-mutants.json --concurrency 2 --timeout 120
```

The file is a JSON array of mutants, or an object with a `mutants` array and a
shared `tests` list. Each mutant has:

| Field | Meaning |
| --- | --- |
| `label` | A short unique name, shown in the table |
| `file` | The file to change, relative to the repository root |
| `find` | The exact text to replace; it must occur once in the file |
| `replace` | The text to put there; it must differ from `find` |
| `tests` | Optional. Paths or substrings that pick the unit tests to run, as for `--only` in `tools/run-tests.mjs`. Falls back to the file's shared `tests`, then to every unit test |

For each mutant the script copies the repository's files (the ones git lists,
tracked or not ignored, so no `.git` and no nested `node_modules`) into its own
temporary folder, links the root `node_modules` rather than copying it, applies
the one edit there, and runs the chosen unit test files with `node:test`'s
`run()` in a child process, which records every passed and failed test as it
arrives. The child gives each file its own `run()`, at least two files at a
time, so a file that hangs cannot hold back the results of the others. The
test file list is written to a JSON file next to each copy and the child reads
it from there, because the list can be too long for a Windows command line.
Each filter in `tests` must match at least one discovered unit test file;
one that matches none stops the run with exit code 2 before anything runs.
Your working tree is never touched.

Every mutant gets one verdict:

| Verdict | When |
| --- | --- |
| **caught** | An assertion failed in the body of a named test in a chosen file. This still holds when the run times out later |
| **survived** | Every chosen test ran and passed, and at least one ran |
| **inconclusive** | Anything else that is not a pass: the run passed the timeout before any assertion failed, a test file failed outside its tests (a syntax or load error, or `process.exit`), a hook (`before`, `after`, `beforeEach`, `afterEach`) failed, a test failed with an error that is not an assertion, a test in a file that was not chosen failed, a test timed out, or no chosen test ran |
| **error** | The mutant could not be applied (missing or ambiguous `find`, a `file` outside the repository or under `node_modules`) or the test process could not be started; this makes the exit code 2 |

An assertion is an error whose own `code` is `ERR_ASSERTION`, which is what
every `node:assert` failure carries. Nothing else counts: not an error merely
named `AssertionError`, and not an error whose `cause` is an assertion, since
the code that wrapped it decided to throw something else. A plain `Error` given
`code: "ERR_ASSERTION"` does count, so test helpers should fail through
`node:assert` rather than set that code by hand.

Tests marked `skip` or `todo` count for nothing: they are not among "every
chosen test" above, a skipped body never runs, and a failing `todo` test does
not fail a normal run, so its assertion is not evidence either. A file of only
skipped tests therefore leaves the mutant inconclusive.

A timed-out mutant's whole process tree is killed, and so is every running
mutant's (with the scratch copies removed) when you stop the run with Ctrl+C.

First the script runs the unmutated copy and stops with exit code 2, listing
the failing tests, unless every chosen test passes. Its scope is every test
file the mutants name, or every unit test when any mutant has no filter.
`--no-baseline` skips that run.

| Flag | Default |
| --- | --- |
| `--concurrency N` | CPU count minus one |
| `--timeout SECONDS` | 300 per mutant |
| `--baseline-timeout SECONDS` | The `--timeout` value |
| `--shard K/N` | Every mutant; with it, only every Nth mutant of the combined list, starting with the Kth |
| `--fail-on-survivor` | Survivors and inconclusive mutants exit 0; with it, either makes the exit code 1 |
| `--keep` | Delete the scratch copies when done; this keeps them for inspection |

Several files can be given at once. Their mutants are run as one list, each
label prefixed with its file's name, with one baseline run for the list (or
the shard).

The output is a table of label, result and duration, then the line to paste
into the review record, for example `Mutants caught: 4/6 (1 inconclusive)`.
An inconclusive mutant is not evidence either way: make a test assert the
behaviour, or record why it cannot. Each survivor needs
either a new test or a recorded reason it was accepted. A change that cannot
alter behavior (an *equivalent* mutant) is a valid reason, such as removing a
check that a later allowlist makes redundant.

### Collaboration mutants in CI

No job runs the other mutant files: `tools/mutants/*.json`,
`tools/paragraph-mutants.json`, `tools/mutants-example.json` and
`tests/features/find/shared-refusal-mutants.json`. `npm run check:mutants` only
checks that their find strings still apply, so a mutant there can start to
survive unnoticed until someone runs `npm run mutants -- <file>`.

Every `tests/collab/*-mutants.json` file runs
nightly in `nightly.yml`, not in pull request CI. "Collaboration mutants
baseline (fast set)" runs one baseline for the whole set, and "Collaboration
mutants (fast set)" runs six shards in parallel.

```
node tools/mutants.mjs tests/collab/*-mutants.json --baseline-only --baseline-timeout 1500
node tools/mutants.mjs tests/collab/*-mutants.json --shard K/6 --concurrency 4 --no-baseline --fail-on-survivor
```

A survivor, an inconclusive mutant or a mutant that cannot be applied fails its
shard, and a failed or cancelled baseline fails its job even if every shard
passes. Nothing waits on these jobs: `mutants-fast-report` runs when either
fails and opens an issue titled "Nightly collaboration mutants failed", or
comments on the open one, with a link to the run, so a survivor is reported the
next morning. The baseline
covers every test file the whole set names, or every unit test if an entry has
no filter; its log lists failing tests. Its job has a 30-minute limit and a
1,500 s baseline budget: the first whole-set baseline, on 2026-11-15, took
708.1 s for 202 test files, and the per-shard baselines before it varied
fourfold between runners. The shards run with `--no-baseline` and retain their
30-minute limit; in that first run they took 9.9 to 18 minutes. The shard count had already risen from four to six this week,
but on 2026-11-15 the repeated baselines still took 167.7 to 674.5 s per shard
on GitHub's runners, covering 106 to 125 files, while the mutants themselves
took about 19 minutes for 183. Three shards across two pull requests reached
the limit one to twelve mutants short. Running the baseline once removes that
repeated work from each shard's time limit.

`tools/test-ci-shards.mjs` expands the nightly file arguments in bash and checks that each collaboration manifest is included exactly once.

A failing nightly mutants run shows as a failed scheduled run of `nightly.yml`
in the repository's Actions tab, and GitHub notifies the account that last
changed the workflow's schedule, as its notification settings say. `mutants-fast-report`
also opens an issue titled "Nightly collaboration mutants failed", or
comments on the open one, with a link to the run. No pull request is blocked.

The nightly mutant jobs run every night and on demand, whatever the change, so
no pull request waits on them. A test helper outside `tests/collab/` that a
named test imports is run by the unit test shards, and the next nightly run
runs the mutants against it.

When you add a mutants file under `tests/collab/`, the nightly run picks it up
by name. A survivor needs a test, or the entry is removed with the reason it
cannot be caught (unreachable or equivalent), recorded in the pull request.

## TypeScript

Node runs `.ts` files directly by stripping types; it does not read
`tsconfig.json` and does not type-check. `npm run typecheck` is the type gate.

| Config | Covers | Environment |
| --- | --- | --- |
| `tsconfig.core.json` | `src/core`, `src/application` | ES2023 only: no DOM, no Node |
| `tsconfig.web.json` | `src/adapters`, `src/features`, `src/bootstrap` | ES2023 and DOM |
| `tsconfig.test.json` | `src/**/*.test.ts`, `tests/` | ES2023, DOM and Node |

All three extend `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`,
`exactOptionalPropertyTypes`, `forceConsistentCasingInFileNames`,
`erasableSyntaxOnly`, `verbatimModuleSyntax`, NodeNext modules and no emit.
Import with the `.ts` extension and `import type` for types; path aliases are
not used because Node would not resolve them.

`types/json.d.ts`, in all three configs, makes `JSON.parse` return `unknown`
instead of `any`, so a parsed value is checked or asserted before it reaches a
typed parameter.

### The validated document brand

`ValidatedDocument` (`src/core/document/validated.ts`) is the document shape
plus a type-only brand keyed by an unexported `unique symbol`. Only
`src/core/migrate.ts` produces it: `migrateRows` and `migrateDocument`, and
through them `mergeStates`. `mergeStates`, `mergeStateFields`,
`syncCommentAnchors`, `deriveProductionIndex`, `planRegistryHealing`,
`planQuickAdd` and `brollEntries` take only that type. The
brand changes no bytes; `checkJs` is off, so it constrains `.ts` callers only.
`planBrollAnchorsInState` and `planBrollRecordsInState`, the unguarded body of
`planBrollRecords`, take the rows and shots alone, for callers such as
`nativeShotLinePlan` that plan on shared rows, not on a migrated document.

A type carries the brand when the brand's property or its `unique symbol` key
is reachable from it, directly or through an alias, a union, an intersection,
an array, a property, a type argument, a constraint, a return type or an index
signature. A top-level `never` counts too, because `never` is assignable to
every type; a `never` nested inside another type does not, so the rule checks
where a nested `never` comes out instead. The typecheck refuses, in every
`.ts` file but `migrate.ts`:
- a type assertion to such a type, and an assertion to a library container
  of `never` (`never[]`, `Promise<never>`, `Set<never>`), unless the value,
  with `null` and `undefined` removed, is something that already has the
  target type, or the value is itself `never` (`fail() as T`). Removing only
  `null` adds no brand the value did not have: `(ports as FindPorts)` over
  `FindPorts | null` passes, the same narrowing the `!` operator does, which
  eslint forbids. A value that is only `null`, `undefined` or `void` has
  nothing left once those are removed, so it is refused; that closes
  laundering through a nullable target, as in `((raw as null) as
  ValidatedDocument | null) as ValidatedDocument` or `(raw as null) as never
  as ValidatedDocument`. `(shape as DocumentShape | null) as
  ValidatedDocument` is refused too. A value whose type includes `void`
  anywhere (`ValidatedDocument | void`, `void & {}`) is refused, here and as
  the parameter of a branded type predicate, because a `() => void` callback
  may return anything, so removing `void` is not removing an empty value;
- a property or element access whose declared type is `never` on a value that
  is not `never` (`({ v: raw } as { v: never }).v`, `([raw] as [never])[0]`),
  and a call through a signature written inside a cast that returns `never`
  (`(f as () => never)()`). `fail()` and `assertNever(x)` pass;
- a type predicate to such a type, unless it only strips `null` and
  `undefined` from a parameter that already carries the brand
  (`(d): d is ValidatedDocument => d !== null` over `ValidatedDocument | null`
  passes; over `ValidatedDocument | DocumentShape` or `ValidatedDocument |
  string` it is refused);
- a call to a function declared outside the default library whose
  instantiated return type or predicate carries the brand when its declared
  one does not, and no argument or receiver supplies it: a generic helper
  that would launder a cast. `jsonCopy(doc)` passes, and library calls and
  every `new` are not checked, so empty containers (`new Map<string,
  ValidatedDocument>()`), `new Promise<ValidatedDocument>(…)` and a generic
  `new Store<ValidatedDocument>()` pass;
- a function signature with no body that returns such a type;
- a variable or class property of such a type that is ambient (`declare` or a
  declaration file) or definitely assigned (`!:`). This is a decision: a
  field that holds a document is typed `ValidatedDocument | null`, or is set
  in the constructor, not declared `doc!: ValidatedDocument`;
- an interface or type member of such a type in an ambient context, such as
  `declare global { interface JSON { … } }`. Ordinary port interfaces pass.
  Every `.ts` file here is a module, so an interface outside `declare global`
  is local and cannot augment a global.

The rule is `tools/brand-casts.mjs`, tested by `tools/test-brand-casts.mjs`.
It sits in the typecheck, not in eslint or the dependency gate, because only
the type checker sees through aliases and indirect forms. Two eslint rules
back it on `.ts` files: `@typescript-eslint/no-unnecessary-type-parameters`
refuses a helper such as `launder<T>(v: unknown): T` where it is written, and
`@typescript-eslint/method-signature-style: property` makes interface members
function properties, so they are checked contravariantly and an
implementation cannot narrow a parameter to the brand. `types/*.d.ts` is
exempt from the second, since `JSON.parse` there must merge with the
library's method.

What the rule does not refuse, each shown as a known gap in
`tools/test-brand-casts.mjs`:
- a generic class whose member casts to its own type parameter, since `new`
  is not checked: `new Box<ValidatedDocument>().value`, a subclass
  (`class DocBox extends Base<ValidatedDocument> {}`, then `new
  DocBox(raw).v`), or a contextually typed `const g: G<ValidatedDocument> =
  new G(raw)`;
- a `never` that comes out somewhere the rule does not look, such as a
  computed element key or a signature declared in a type alias and cast to;
- a `never` taken out by destructuring: `const { v } = { v: raw } as { v:
  never }`, then `use(v)`, type-checks and is not refused, because the rule
  checks property and element accesses and not binding patterns. Found in
  milestone 3 by a one-off check against the rule; it is not yet a fixture in
  `tools/test-brand-casts.mjs`;
- a laundering call given any branded argument or receiver, which exempts it
  (`pick<ValidatedDocument>(doc, raw)`);
- a class method override that narrows its parameter to the brand
  (`override take(d: ValidatedDocument)`), called through the base type:
  method parameters stay bivariant in classes.

A value typed `any` is assignable to the brand without any cast, and `any`
still reaches authored code: `Object.create(null)`, `Reflect.get` on an
untyped receiver, `Array.isArray` narrowing an `unknown`, and any call into
legacy `.js`, whose functions are untyped because `checkJs` is off.
`@typescript-eslint/no-explicit-any` and the `JSON.parse` declaration close
the explicit sources only. eslint runs the type-aware
`@typescript-eslint/no-unsafe-argument` and `no-unsafe-return` on `.ts`
files, so an `any` passed to a guarded function or returned as one is
refused. An `any` assigned to a variable annotated with the brand still
passes: `no-unsafe-assignment` would refuse 31 existing assignments, mostly
`Object.create(null)` maps, and is not on.
`tools/test-validated-document.mjs` compiles a call to each guarded function
with an object literal, a `JSON.parse` result and one asserted to the
unbranded shape, under each of the three tsconfigs, and expects a type error
for each.

Tests get a branded document from `migrateRows` with fake ports.
`migratedThenSet` in `tests/core/migrate-ports.ts` migrates a copy of a fixture
and then sets the fixture's own fields back, the way the app edits a live
document, so a test of an unregistered tag or a malformed registry keeps its
input.

eslint applies `typescript-eslint`'s strict rules to `.ts` files and
refuses inline `eslint-disable` directives in the migrated folders and
`tests/`.

TypeScript is pinned at 6.0.3, not 7. TypeScript 7's npm package exposes its
compiler API only under `typescript/unstable/*`, which `tools/source-scan.mjs`,
`tools/dep-report.mjs` and `tools/typecheck.mjs` call, and typescript-eslint
8.71 supports TypeScript below 6.1. Move to 7 when both have changed.

Supported Node versions are 22 (from 22.22.2), 24 (from 24.15.0) and 26 and later, per
`package.json`'s `engines`; `.nvmrc` pins Node 24.22.1, the one used locally and in CI.
Run `nvm use` before `npm run verify`: on Node 22.22.0, `TextDecoder("latin1")`
decodes bytes `0x85`, `0x93` and `0x94` as C1 control characters instead of
`…`, `“` and `”`, so the former generator cases in `list-pdfs.test.mjs` and `pdf-script.test.mjs` failed there
and passed on 22.22.2 and later and on Node 24. AQ-44 removed those old-generator
cases after Adam approved their disposition on 2026-10-31; the runtime
requirement remains. `tools/run-tests.mjs` prints a warning,
and still runs, when `process.version` differs from `.nvmrc` but is inside `engines`.
Outside `engines` it lists the tests but refuses to run them, exiting 2 with the
range and the pinned version, so an unsupported runtime is not reported as failing
tests. The Linux cloud containers ship Node 22.22.0, which is outside the range:
there, install the pinned Node first (for example the
`node-v24.22.1-linux-x64.tar.xz` build from nodejs.org, put on `PATH`).

Browser suites on Linux: `driver.mjs` starts Chromium with a mouse's hover and
pointer settings off Windows (headless Chromium there otherwise reports
`hover: none`, which keeps the rundown lens from opening in suite 102), and
sends the touch-emulation call only to start or undo a `mobile` viewport.
Suite 38 sets a Windows user agent because the "Want its own window" pitch it
measures is shown to Windows browsers only.

## CI

`.github/workflows/ci.yml` runs on every pull request to `main` and every push
to `main` or a `hotfix/` branch. Its jobs call the scripts above and nothing else.

| Job | Runs |
| --- | --- |
| `changes` | `tools/ci-changes.mjs`: does the diff touch anything but prose? On a push to `main`, `tools/ci-tested-tree.mjs`: did another run already pass this exact tree? ([ci.md](ci.md)) |
| `checks` | For non-prose changes requiring a fresh run, verify the desktop scripts, then run a fresh type check in parallel with the dependency, comment, size and mutant checks. |
| `lint` | Whenever `checks` runs, a separate runner checks the whole tree with two ESLint workers and zero warnings allowed. |
| `browser-suites` | For app-affecting changes requiring a fresh run: build, check the `sw.js` stamp, run browser suites 01 and 52, then 21 suites covering save, typing, undo, export, writer position and typing work on four lanes (the list and the reason for each are in [ci.md](ci.md)), and upload the built app |
| `tests` | Twenty-three root shards, `--shard 1/23` through `23/23`, on code-changing PRs and hotfix pushes. Every push to `main` runs them unless the merged PR already passed them on the exact pushed tree. |
| `gate` | Checks expected job results and each required matrix leg before uploading the passed-tree marker. See [CI configuration](ci.md#githubworkflowsciyml). |
| `desktop-smoke` | Electron dev-target smoke on `ubuntu-24.04` under Xvfb, on pull requests and pushes to `main` when `tools/ci-changes.mjs` reports `desktop=true`; four shards, `smoke.mjs --shard 1/4` through `4/4`, in parallel with the other jobs. Check groups are split by the seconds `GROUP_SECONDS` in `smoke.mjs` records, not by their order; each run prints a `TIME -` line per group to refresh them from |

The persistence suite costs little: on its first hosted run (PR #270,
`ubuntu-latest`, 30 September 2026) `265-browser-drafts.txt` passed 80 of 80
checks in 8.0 s, from the runner's start line to its `ALL PASS`; the step
running `01-core.txt` and `52-csp.txt` on two lanes took 7 s.

CI runs on GitHub's runners (repository variable `CI_RUNNER` is
`ubuntu-24.04`; the repository went public on 1 November 2026). The
repository has no self-hosted runners. A rerun keeps the workflow files of its
original commit, so a workflow fix reaches an open pull request only after a
new push, such as merging the base into it.

`gate` is the one check that decides a merge. `main` has no branch protection,
so GitHub does not enforce it: whoever merges checks that it is green. A
prose-only pull request completes it without waiting on the others. Prose
means Markdown other than `docs/help.md` (the build renders it into the app),
`.claude/handoff/`, `CODEOWNERS` and `LICENSE`. The issue templates' YAML is
not prose: the comment gate reads it, so a change to it runs the checks.
`tools/test-ci-changes.mjs` fails if any file the comment gate reads would be
classed as prose.

`.github/workflows/nightly-windows.yml` runs the dev-target desktop smoke on
`windows-latest` once a day and on demand, so the Windows-only groups (the OS
key store, relay and sharing groups) run between releases. A failed run opens
or comments on the issue "Nightly Windows desktop smoke failed".

`.github/workflows/release.yml` builds the
Windows installers from a tag. [ci.md](ci.md) explains the settings in the workflow files that the files themselves cannot.

The completed architecture run used the milestone and release gates in plan
section 4. For current release checks, use [RELEASING.md](../RELEASING.md)
and the owner's release decision. The
repository is public, so never register a self-hosted runner on it
([ci.md](ci.md)).
