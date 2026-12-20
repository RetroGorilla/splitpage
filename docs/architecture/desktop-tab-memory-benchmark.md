# Desktop tab memory and suspension benchmark

Run this from the harness checkout in PowerShell with Node 24.22.1. The
comparison uses one Electron binary from that checkout and a separate,
disposable profile and fixture set for every build and round.

```powershell
npm ci
npm --prefix desktop ci
npm --prefix desktop run fetch-electron
node build.mjs --test
node tools/build-preload.mjs
node tools/test-perf-desktop-tabs.mjs
node tools/test-perf-desktop-restore.mjs
```

## Baseline

Use production source at `38d595bf2bc04c5eec441583909c7d90b3204df4`.
If the harness checkout has later production changes, prepare a detached worktree
at that commit and point `--build` at its `desktop` directory. Run the setup
commands above in that worktree to build the page and preload.

```powershell
$lock = 'D:/vibecoding/Splitpage/tools/with-lock.ps1'
& $lock -Lock smoke,perf -Owner tabs-baseline -WaitMinutes 5 -Command '
  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  node tools/perf-desktop-tabs.mjs --build baseline=desktop --rounds 1 --raw D:/vibecoding/Splitpage/scratch/idle-38d59/tabs-baseline.json
'
```

For a short wiring and safety run, add
`--tabs 3 --beats 10 --settle-ms 1000 --idle-ms 1000 --park-ms 1000 --budget-minutes 3`.

## Candidate comparison

Prepare clean checkouts of the baseline, the loaded-memory implementation and
the suspension implementation applied on top of that same loaded-memory
implementation. The paths below are example checkout locations. Run
`npm ci`, `npm --prefix desktop ci`, `node build.mjs --test` and
`node tools/build-preload.mjs` from each checkout. Use the same Node version
for all three.

```powershell
& $lock -Lock smoke,perf -Owner tabs-comparison -WaitMinutes 5 -Command '
  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  node tools/perf-desktop-tabs.mjs --build baseline=D:/vibecoding/Splitpage/scratch/tabs-base/desktop --build loaded=D:/vibecoding/Splitpage/scratch/tabs-loaded/desktop --build combined=D:/vibecoding/Splitpage/scratch/tabs-combined/desktop --suspends combined --rounds 3 --budget-minutes 24 --raw D:/vibecoding/Splitpage/scratch/idle-38d59/tabs-comparison.json
'
```

If only a standalone suspension build is available, check it out at
`D:/vibecoding/Splitpage/scratch/tabs-suspended`. Assuming it branches from
the same baseline, run the two-build comparison below.

```powershell
git worktree add --detach D:/vibecoding/Splitpage/scratch/tabs-base 38d595bf2bc04c5eec441583909c7d90b3204df4
git worktree add --detach D:/vibecoding/Splitpage/scratch/tabs-suspended a9c27b2551ec0b74e2a54efaa19bee54cdf2ef27
foreach ($name in 'tabs-base', 'tabs-suspended') {
  Push-Location "D:/vibecoding/Splitpage/scratch/$name"
  try {
    npm ci
    if ($LASTEXITCODE) { throw 'Root npm ci failed' }
    npm --prefix desktop ci
    if ($LASTEXITCODE) { throw 'Desktop npm ci failed' }
    node build.mjs --test
    if ($LASTEXITCODE) { throw 'Test bundle build failed' }
    node tools/build-preload.mjs
    if ($LASTEXITCODE) { throw 'Preload build failed' }
  } finally {
    Pop-Location
  }
}
```

```powershell
& $lock -Lock smoke,perf -Owner tabs-suspension -WaitMinutes 5 -Command '
  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  node tools/perf-desktop-tabs.mjs --build baseline=D:/vibecoding/Splitpage/scratch/tabs-base/desktop --build suspended=D:/vibecoding/Splitpage/scratch/tabs-suspended/desktop --suspends suspended --rounds 3 --budget-minutes 18 --raw D:/vibecoding/Splitpage/scratch/idle-38d59/tabs-suspension.json
'
```

The default parking interval is 45 seconds. Builds marked by `--suspends`
receive `SPLITPAGE_TEST_TAB_SUSPEND_MS` with a default of 30 seconds.
Use `--suspend-ms 120000 --park-ms 135000` for the production idle delay
on the standalone suspension build. Keep the same parking interval for all
builds in a batch. The loaded interval must end before the first editor
freezes. Increase `--suspend-ms` and `--park-ms` together if needed.
Split rounds into separate lock acquisitions if needed to
keep each batch under the budget. The harness prints each completed or
partial sample and writes the attempted run to `--raw` on completion or
failure. Build metadata includes the checkout revision and built HTML hash.

## Reading the results

- `restored` measures one loaded editor after a five-tab restore. `loaded`
  measures the same app with all five 300-beat documents loaded. Compare
  baseline and loaded-memory builds at the same editor count. The loaded
  minus restored difference approximates the marginal cost of four loaded
  documents on each build.
- `parked` measures the same workload after inactivity. Compare it to
  `loaded` in the same build and check lifecycle events and editor target
  counts before attributing a difference to suspension. The case where
  Chromium freezes a live page keeps its target and renderer.
  The loaded-only build's parked
  result is a control for delayed memory release.
- `memory.totalMiB` is committed Windows private memory summed over the
  Electron process tree. `memory.rendererMiB` includes the tab strip.
  `loadedEditors` counts CDP document targets, which can differ from the
  number of OS renderer processes. The JSON records both initial and final
  memory.
- `cpu.corePercent` is the delta of Windows cumulative user and kernel CPU
  time divided by wall time. A full logical core is 100%. Divide by the
  recorded logical CPU count for a machine percentage. CPU is unavailable if
  process membership or identity changes across the interval. Short
  intervals are sensitive to a single burst. Editor CDP calls occur outside
  the counter interval.
- `repeatSwitchMs` covers two passes over loaded tabs. `afterParkEdits`
  records activation to a visible editable document and activation to a
  committed text edit. A frozen editor must emit a resume event and keep its
  CDP target. A discarded editor must create a fresh target. The baseline
  records one awake post-park edit.
  Latency includes CDP round trips and the script's readiness polling.

The launch wrapper shows the native window without requesting focus and
enables normal Chromium background throttling. It disables Windows native
occlusion detection for repeatability. The harness checks Electron window
visibility and Chromium document visibility at both ends of every idle
phase. The run represents a shown editor in a development test build and
does not establish compositor visibility under other windows or packaged-app
performance.

The safety sequence checks the active document's title, document ID and
first-beat marker on every switch. It checks ordered tab IDs and source
paths in the shell and on disk after a clean quit. Visiting and parking
leave fixture bytes intact. A real CDP text edit after parking reaches the
intended file and survives relaunch. The harness verifies that relaunch
selects the persisted active tab and reports whether that matched the last
live selection in `quit.keptActive`. A second edit with autosave off
flushes a draft, stays recoverable while inactive, and restores exactly one
dirty tab after an Electron process-tree kill while the saved file stays
byte-identical. Only generated fixtures and profiles are modified.

For existing restore and recovery regression checks, run these groups in
separate bounded lock acquisitions. The smoke groups have their own
per-case timeouts.

```powershell
& $lock -Lock smoke,perf -Owner tabs-restore-smoke -WaitMinutes 5 -Command '
  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  node desktop/test/smoke.mjs --only-target dev --only-group "restore at launch"
'
& $lock -Lock smoke,perf -Owner tabs-recovery-smoke -WaitMinutes 5 -Command '
  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  node desktop/test/smoke.mjs --only-target dev --only-group "a torn-off dirty tab crashes"
'
```

For a standalone suspension build containing the targeted smoke group,
run its own scenario for external file replacement and removal.

```powershell
npm --prefix D:/vibecoding/Splitpage/scratch/tabs-suspended/desktop run fetch-electron
& $lock -Lock smoke,perf -Owner tabs-suspension-smoke -WaitMinutes 5 -Command '
  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  node D:/vibecoding/Splitpage/scratch/tabs-suspended/desktop/test/smoke.mjs --only-target dev --only-group "inactive local tab suspension"
'
```

This workload covers local file tabs with repeated demo beats. It gives no
coverage for shared tabs, media playback, select-and-scroll restoration,
undo history after awakening, file replacement or removal while suspended,
or long-running memory growth.
