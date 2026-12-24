# Performance record

## Media-heavy bundle

Install ffmpeg on PATH, then run `node tools/make-media-bundle.mjs <output-folder>` from the repository root.
It fills that folder with a `.splitpage` script and its adjacent files folder. The output folder must not already exist and must be outside the repository.
Add `--small` for a quick sample, or `--photos N`
and `--videos N` to set counts. The default has 30 scenes, 150 beats, 300 pictures and 60 videos.
Open the script in Splitpage desktop with the files folder beside it. Pictures are embedded in the
script; bundled video links resolve through the desktop app. Browser Splitpage displays the gallery
but cannot open local video files from a saved bundle. This fixture is separate from `perf-ab`.

Recorded 2026-09-30 by `node tools/perf-record.mjs`, once. The numbers describe this machine and browser; compare a later run only under the same conditions.

## Conditions (Linux)

- Machine: linux 6.18.44-fc-v50 x64, Intel(R) Xeon(R) Processor @ 2.80GHz x4, 15.7 GB, Node v22.22.2
- Browser: Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0.0.0 Safari/537.36, headless, viewport 1400x900 at 1x
- Script font: `"Atkinson Hyperlegible Next", "Atkinson Hyperlegible", Verdana, sans-serif`; Atkinson Hyperlegible Next is not installed, so a fallback family drew the text
- Fixtures: short is the seed script (2 scenes); long is the long demo (30 scenes)
- Typing: 55 characters, one real key event every 60 ms, into scene 2's audio cell; latency is key-down to the frame after it

## Input latency (Linux, ms)

| Case | Keys | p50 | p95 | Max | Long tasks | Long-task ms |
| --- | --- | --- | --- | --- | --- | --- |
| short typing | 56 | 10.7 | 17.8 | 36.8 | 0 | 0 |
| short new scene | 5 | 44.9 | 58.9 | 58.9 | 0 | 0 |
| short delete every scene | 1 | 21.3 | 21.3 | 21.3 | 0 | 0 |
| short undo the delete | 1 | 34.9 | 34.9 | 34.9 | 0 | 0 |
| long typing | 56 | 14.6 | 30.7 | 47.4 | 0 | 0 |
| long new scene | 5 | 125.1 | 181.5 | 181.5 | 5 | 440 |
| long delete every scene | 1 | 37.8 | 37.8 | 37.8 | 0 | 0 |
| long undo the delete | 1 | 92.2 | 92.2 | 92.2 | 1 | 69 |

## Export (Linux, median of 5 runs, ms)

| Fixture | .splitpage | .md project | Standalone HTML |
| --- | --- | --- | --- |
| short | 0.5 | 1.2 | 0.6 |
| long | 6.1 | 13.3 | 4 |

.docx, PDF, CSV and .xlsx have no page hook to time them by and are not measured.

## After milestone 2 (Windows)

Recorded 2026-10-01 by `node tools/perf-record.mjs`, once, on 4.0-development with milestone 2 merged (`m2/close`, built with `node build.mjs`). It is a different machine from the Linux record above, and there is no baseline on this machine, so the two are not comparable and nothing here says how much milestone 2 changed. The numbers show only what typing, row edits and exports cost on this machine after the milestone: no long task fired in any case. A comparison against the starting point needs a run on the starting commit under these same conditions.

### Conditions

- Machine: win32 10.0.26300 x64, AMD Ryzen 9 9950X3D2 16-Core Processor x32, 30.9 GB, Node v22.23.2; other sessions were running on it
- Browser: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/154.0.0.0 Safari/537.36 Edg/154.0.0.0, headless, viewport 1400x900 at 1x
- Script font: `"Atkinson Hyperlegible Next", "Atkinson Hyperlegible", Verdana, sans-serif`; Atkinson Hyperlegible Next is installed and used
- Fixtures: short is the seed script (2 scenes); long is the long demo (30 scenes)
- Typing: 55 characters, one real key event every 60 ms, into scene 2's audio cell; latency is key-down to the frame after it

### Input latency (ms)

| Case | Keys | p50 | p95 | Max | Long tasks | Long-task ms |
| --- | --- | --- | --- | --- | --- | --- |
| short typing | 56 | 3.6 | 19.3 | 26.2 | 0 | 0 |
| short new scene | 5 | 17.1 | 24.6 | 24.6 | 0 | 0 |
| short delete every scene | 1 | 8.9 | 8.9 | 8.9 | 0 | 0 |
| short undo the delete | 1 | 12.6 | 12.6 | 12.6 | 0 | 0 |
| long typing | 56 | 5.1 | 16.3 | 29.8 | 0 | 0 |
| long new scene | 5 | 35.2 | 42.8 | 42.8 | 0 | 0 |
| long delete every scene | 1 | 13.6 | 13.6 | 13.6 | 0 | 0 |
| long undo the delete | 1 | 31.5 | 31.5 | 31.5 | 0 | 0 |

### Export (median of 5 runs, ms)

| Fixture | .splitpage | .md project | Standalone HTML |
| --- | --- | --- | --- |
| short | 0.4 | 0.7 | 0.3 |
| long | 1.6 | 4.7 | 2.9 |

No long task fired in any case on either fixture.

## Milestone 3 start (Windows)

Recorded 2026-10-03 by `node tools/perf-record.mjs`, once, on 4.0-development at `b1fde0f` (built with `node build.mjs`), as milestone 3's starting point (PR 3.0). It ran on the same machine, browser and font as the milestone 2 record above, with other sessions running on it. Milestone 3 compares its typing case after the typing command (3.12) and its close (3.15) with this run, under these same conditions.

### Conditions

- Machine: win32 10.0.26300 x64, AMD Ryzen 9 9950X3D2 16-Core Processor x32, 30.9 GB, Node v22.23.2; other sessions were running on it
- Browser: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/154.0.0.0 Safari/537.36 Edg/154.0.0.0, headless, viewport 1400x900 at 1x
- Script font: `"Atkinson Hyperlegible Next", "Atkinson Hyperlegible", Verdana, sans-serif`; Atkinson Hyperlegible Next is installed and used
- Fixtures: short is the seed script (2 scenes); long is the long demo (30 scenes)
- Typing: 55 characters, one real key event every 60 ms, into scene 2's audio cell; latency is key-down to the frame after it

### Input latency (ms)

| Case | Keys | p50 | p95 | Max | Long tasks | Long-task ms |
| --- | --- | --- | --- | --- | --- | --- |
| short typing | 56 | 3.9 | 14.5 | 16.9 | 0 | 0 |
| short new scene | 5 | 20.2 | 26.1 | 26.1 | 0 | 0 |
| short delete every scene | 1 | 10.6 | 10.6 | 10.6 | 0 | 0 |
| short undo the delete | 1 | 14.1 | 14.1 | 14.1 | 0 | 0 |
| long typing | 56 | 5.3 | 16.9 | 18 | 0 | 0 |
| long new scene | 5 | 40.7 | 45.3 | 45.3 | 0 | 0 |
| long delete every scene | 1 | 15.7 | 15.7 | 15.7 | 0 | 0 |
| long undo the delete | 1 | 37.7 | 37.7 | 37.7 | 0 | 0 |

### Export (median of 5 runs, ms)

| Fixture | .splitpage | .md project | Standalone HTML |
| --- | --- | --- | --- |
| short | 0.4 | 0.7 | 0.4 |
| long | 1.6 | 4.5 | 2.6 |

No long task fired in any case on either fixture.

Against the milestone 2 record on this machine, the p95 values moved by up to about 5 ms, in both directions (short typing 19.3 then 14.5, long typing 16.3 then 16.9, long new scene 42.8 then 45.3), while typing's p50 moved by under 1 ms (3.6 then 3.9, 5.1 then 5.3). The post-milestone-2 queue changed code between the two runs, but a band like that in both directions is what single runs show here. A later comparison, 3.12's typing case first, should compare p50, or run three times and compare the medians, before calling a p95 difference of that size a change.

## Milestone 3 close (Windows)

Recorded 2026-10-08 by `node tools/perf-record.mjs`, on 4.0-development at `391bda6` (3.14 and #448 merged, built with `node build.mjs`), as milestone 3's close (PR 3.15). It ran on the same machine, browser and font as the two Windows records above. The start record above is one run, and single runs here moved by several milliseconds in both directions, so this comparison is of medians: `b1fde0f` (the plan's last revision, a `git archive` built with `node build.mjs` and run with its own `perf-record.mjs`) and `391bda6` ran alternately, base then head, three times each, and the tables give each case's median of the three. Nothing else of this lane ran during them; other sessions on the machine were not controlled. An earlier set of the same kind, with the head at `c91bc4f` (3.14 alone), is summarised below.

### Conditions

- Machine: win32 10.0.26300 x64, AMD Ryzen 9 9950X3D2 16-Core Processor x32, 30.9 GB, Node v22.23.2
- Browser: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/154.0.0.0 Safari/537.36 Edg/154.0.0.0, headless, viewport 1400x900 at 1x
- Script font: `"Atkinson Hyperlegible Next", "Atkinson Hyperlegible", Verdana, sans-serif`; Atkinson Hyperlegible Next is installed and used
- Fixtures: short is the seed script (2 scenes); long is the long demo (30 scenes)
- Typing: 55 characters, one real key event every 60 ms, into scene 2's audio cell; latency is key-down to the frame after it

### Input latency, median of 3 runs each (ms)

| Case | Keys | p50 `b1fde0f` | p50 `391bda6` | p95 `b1fde0f` | p95 `391bda6` |
| --- | --- | --- | --- | --- | --- |
| short typing | 56 | 4 | 4.6 | 16 | 15.7 |
| short new scene | 5 | 19.1 | 14.7 | 27.5 | 23.4 |
| short delete every scene | 1 | 10.1 | 10.2 | 10.1 | 10.2 |
| short undo the delete | 1 | 15.6 | 12.7 | 15.6 | 12.7 |
| long typing | 56 | 6.7 | 6.1 | 16.1 | 16.9 |
| long new scene | 5 | 37.6 | 36.2 | 42.4 | 41 |
| long delete every scene | 1 | 13.4 | 13.6 | 13.4 | 13.6 |
| long undo the delete | 1 | 47.1 | 39.1 | 47.1 | 39.1 |

The runs behind the typing medians (p50, then p95): short typing `b1fde0f` 4, 4, 4.6 and 16, 15.3, 16.9; `391bda6` 4.8, 4.6, 4.2 and 17.6, 12.5, 15.7. Long typing `b1fde0f` 6.7, 6.9, 5.5 and 18.1, 16.1, 15.7; `391bda6` 4.8, 6.8, 6.1 and 16.1, 16.9, 19.8. No long task fired in any of the 6 runs, in any case. The cases with one key (delete, undo) have p50, p95 and max equal, so each is one sample per run.

### Export, median of 3 runs each (ms, median of 5 within a run)

| Fixture | .splitpage `b1fde0f` | .splitpage `391bda6` | .md project `b1fde0f` | .md project `391bda6` | Standalone HTML `b1fde0f` | Standalone HTML `391bda6` |
| --- | --- | --- | --- | --- | --- | --- |
| short | 0.3 | 0.3 | 0.6 | 0.5 | 0.2 | 0.7 |
| long | 2.2 | 1.5 | 5.2 | 4.4 | 2.5 | 2.3 |

### Reading it

Typing, which 3.12 put through the session, moved by +0.6 ms (short) and -0.6 ms (long) at p50 and by -0.3 and +0.8 ms at p95, inside the spread between runs of one build (short typing p50 alone ran from 4 to 4.6 on the base, and long typing p95 from 15.7 to 18.1). The earlier set with the head at `c91bc4f` read the same way: short typing p50 3.4 then 4.3 ms and p95 15.2 then 15.7, long typing p50 5.9 then 6.1 and p95 15.9 then 15.6. The 3.12 PR measured the same case in its own interleaved comparison and found its p50 medians within 0.3 ms. The cases that are not typing, none of which goes through a command, differ by amounts in both directions that the runs themselves show (long undo the delete on the base ran from 31.3 to 54 ms). The milestone 3 start record above, a single run, reads 3.9 and 14.5 ms for short typing and 5.3 and 16.9 ms for long typing; the medians here sit beside it. Export is a few milliseconds at most in every case, and the one value that rose (short standalone HTML, 0.2 then 0.7 ms) is a sub-millisecond reading that moved from 0.3 to 0.7 within the head's own runs.

Three earlier runs of the head alone, made before these, read higher on two long cases than the interleaved medians (long new scene p50 46.9, 49.9 and 50.3 ms; long undo the delete 39.3, 48 and 48.8 ms), and the cause was not found. That is why this section compares the base and the head run alternately in one sitting, and why a p95, or a case of one key, should be repeated before it is called a change.

## Milestone 4 start: the render and typing base for 4.21 (Windows)

Recorded 2026-10-08 by `node tools/perf-record.mjs`, three runs one after another, on 4.0-development at `1aa1eed` (built with `node build.mjs`; this PR changes no app source), as the base that the atomic render (4.21, #463) compares its typing and render medians with. The tables give each case's median of the three runs. The 4.21 comparison must run base and head alternately in one sitting, as the milestone 3 close did, because single runs here move by several milliseconds in both directions.

### Conditions

- Machine: win32 10.0.26300 x64, AMD Ryzen 9 9950X3D2 16-Core Processor x32, 30.9 GB, Node v22.23.2; other sessions were running on it (processor load 7% just before the first run, 15.6 GB of memory free)
- Browser: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/155.0.0.0 Safari/537.36 Edg/155.0.0.0, headless, viewport 1400x900 at 1x. It is one major version newer than the three Windows records above (154), so a comparison with them is indicative only
- Script font: `"Atkinson Hyperlegible Next", "Atkinson Hyperlegible", Verdana, sans-serif`; Atkinson Hyperlegible Next is installed and used
- Fixtures: short is the seed script (2 scenes); long is the long demo (30 scenes)
- Typing: 55 characters, one real key event every 60 ms, into scene 2's audio cell; latency is key-down to the frame after it
- Render: no case times `render()` alone. The cases that draw the whole script are "new scene" (five Ctrl+Enter presses, each re-rendering) and "undo the delete" (one undo that redraws every scene), so those two are the render medians

### Input latency, median of 3 runs (ms)

| Case | Keys | p50 | p95 |
| --- | --- | --- | --- |
| short typing | 56 | 3.8 | 16.2 |
| short new scene | 5 | 22.4 | 27.3 |
| short delete every scene | 1 | 8.9 | 8.9 |
| short undo the delete | 1 | 11.2 | 11.2 |
| long typing | 56 | 5.3 | 16.9 |
| long new scene | 5 | 32.5 | 35.4 |
| long delete every scene | 1 | 12.7 | 12.7 |
| long undo the delete | 1 | 30.8 | 30.8 |

The runs behind them (p50, then p95): short typing 3.3, 3.8, 3.8 and 16.2, 17, 14.5; long typing 5.1, 5.3, 5.8 and 17, 16.9, 14.6; long new scene 32.7, 31.1, 32.5 and 34.5, 40.6, 35.4; long undo the delete 28.6, 33.3, 30.8; short new scene 22.4, 13.5, 22.7 and 27.3, 24.5, 28. No long task fired in any case, on either fixture, in any of the 3 runs. The cases with one key (delete, undo) have p50, p95 and max equal, so each is one sample per run.

### Export, median of 3 runs each (ms, median of 5 within a run)

| Fixture | .splitpage | .md project | Standalone HTML |
| --- | --- | --- | --- |
| short | 0.3 | 0.5 | 0.6 |
| long | 1.4 | 3.5 | 2.1 |

## Image-heavy load and merge, #320 (Windows)

Recorded 2026-10-08 by `node tools/perf-record.mjs --only images` (PR 4.5), before the blob registry moves (D8). The case opens a document whose ten comments each hold a fresh 1 MiB picture, reads the same pictures back from IndexedDB on a fresh page, and merges two sides that each add ten. The same file ran, unchanged, on builds of `d18adde` (where milestone 2 started) and `c4d5944` (milestone 2's final tree): a `git worktree add --detach` checkout of each, `node_modules` junctioned to the lane's, `node build.mjs`, and `tools/perf-record.mjs` copied in (the tool measures the build of the repo it sits in). One run is three trials, each on ten pictures that no earlier trial used and that were not in the registry when its timer started (the tool checks the second and refuses the run otherwise); the tables give each run's median trial, and the per-trial times are listed under the results.

The runs used the tool as committed at `8ed2dc7` (PR 4.5's second round). They went in two sets, one run at a time on one machine, browser and font setup, in this order: `d18adde`, `c4d5944`, `d18adde`, `c4d5944`, `1aa1eed` (the base of PR 4.5, with no app source changed since), `d18adde`, `c4d5944`, `1aa1eed`. The first set's `c4d5944` merge runs spread by 13.9%, over the 10% line, so the set was rerun once in full (set 2); that set had one disturbed `c4d5944` run of its own, so the headline numbers are the medians over both sets (6 runs of `d18adde` and `c4d5944`, 4 of `1aa1eed`). An earlier set at tool `8f62a25` is superseded: its open file went through the app's migration while it was built, so its pictures were already in the registry when the timer started (it read +33.9% open and +33.7% merge for `c4d5944`). Milestone 4's closing tree (4.22) runs the same command under these conditions.

### Conditions

- Machine: win32 10.0.26300 x64, AMD Ryzen 9 9950X3D2 16-Core Processor x32, 30.9 GB, Node v22.23.2
- Browser: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/155.0.0.0 Safari/537.36 Edg/155.0.0.0, headless, viewport 1400x900 at 1x. The same browser ran every build.
- Script font: `"Atkinson Hyperlegible Next", "Atkinson Hyperlegible", Verdana, sans-serif`; Atkinson Hyperlegible Next is installed and used
- Load at the time: not quiet. Other lanes of this milestone (agents running tests and reviews) shared the PC, 3 to 35 node processes at the start of a run and no other browser. The system CPU read, just before each run, ranged from 1% to 85%; the tool's own reads in the second before and after each run ranged from 4% to 96% and are in the tables below. A game was not running. Free RAM was 11 GB at the start. Runs that overlapped a burst of other work are visible in the trial lists (set 1 run 4's merge, set 1 run 5, set 2 run 2) and are named under Reading it.
- Fixture: the seed script (2 scenes) with ten comments added, each holding one picture. A picture is a valid PNG of exactly 1 MiB (a 1x1 image plus a private chunk of random bytes with correct checksums), so no two share a hash and the browser decodes each
- Open: `openFile` on a .splitpage that is plain JSON (the file is not run through the app's migration when it is built), whose comment bodies hold the pictures as data URLs, until the frame after it. None of the ten is in the registry at the start (checked by hash). The timed work is reading and parsing the 14 MB file, migrating it (each picture decoded, hashed and put in the registry), and the redraw; storing the pictures in IndexedDB is queued by the migration on a timer and is not waited for inside the time
- Load from IndexedDB: `ensureBytes` for the ten pictures of an earlier open, after a reload of the page, so the registry reads them back from the store (`loadBlob`, then `intern`). This is the third hash and copy that the milestone 4 plan names; the tool checks that none of the ten was in memory before the call
- Merge: a hosted pull (`noteRev`, with `fetch` stubbed to answer from memory) of a document that added ten pictures as data URLs, into a document that added ten others, until the frame after it. My side's pictures were already in the registry, as in a live session, so the timed ingestion is theirs, and none of theirs is in the registry at the start (checked by hash); the JSON parse of a server answer is not in the time

### Results, median over all runs (ms; each run is the median of its 3 trials)

| Case | `d18adde` (6 runs) | `c4d5944` (6 runs) | `1aa1eed` (4 runs) |
| --- | --- | --- | --- |
| open, 10 pictures | 284.05 | 382.75 | 384.05 |
| load from IndexedDB, 10 pictures | 104.25 | 108 | 104.65 |
| merge, 10 + 10 pictures | 298.2 | 394.4 | 392.25 |

A median of six is the mean of the middle two runs. Slowdown against `d18adde`:

| Case | `c4d5944` | `1aa1eed` |
| --- | --- | --- |
| open | +34.7% | +35.2% |
| load from IndexedDB | +3.6% | +0.4% |
| merge | +32.3% | +31.5% |

Each set alone, `c4d5944` against `d18adde`: set 1 open +35.7% (284.2 against 385.6), merge +31.1% (299.7 against 392.9); set 2 open +33.7% (280.8 against 375.3), merge +33.4% (296.7 against 395.9).

### Every run and trial (ms)

Busy is the tool's read of the CPU in the second before and the second after the run; system is the instantaneous read just before it. The trial lists are in the order they ran.

Set 1:

| Run | Build | Busy before / after | System | open trials | load trials | merge trials |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `d18adde` | 21% / 11% | 46% | 304.4, 292.1, 288.7 | 104.3, 105.8, 103.8 | 313.3, 299.7, 291.6 |
| 2 | `c4d5944` | 15% / 8% | 7% | 386.4, 378.3, 379.9 | 105.5, 102.6, 102.7 | 390.7, 392.9, 396.3 |
| 3 | `d18adde` | 8% / 4% | 5% | 288.6, 283.9, 283.6 | 103.8, 105.9, 105 | 309, 293.4, 306.9 |
| 4 | `c4d5944` | 7% / 87% | 1% | 398.7, 385.6, 383.8 | 108.5, 109.9, 105 | 389.2, 445.2, 506.7 |
| 5 | `1aa1eed` | 96% / 10% | 85% | 521.6, 510.3, 507 | 122.2, 111.4, 109.1 | 402.7, 415, 398.3 |
| 6 | `d18adde` | 9% / 54% | 15% | 284.2, 275.5, 288.8 | 104, 104.2, 104.4 | 293.6, 293.2, 288.9 |
| 7 | `c4d5944` | 45% / 14% | 79% | 394.2, 385.5, 386.9 | 107.5, 113.7, 103.3 | 390.4, 395, 382.8 |
| 8 | `1aa1eed` | 10% / 18% | 1% | 383.1, 383.8, 379.1 | 104.7, 103.2, 105.2 | 390.1, 388, 390.4 |

Set 2:

| Run | Build | Busy before / after | System | open trials | load trials | merge trials |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `d18adde` | 10% / 10% | 8% | 284.4, 280.8, 279.7 | 102.8, 102.9, 103.6 | 304.2, 310.3, 298.7 |
| 2 | `c4d5944` | 26% / 15% | 7% | 491.8, 499.9, 472.9 | 122.1, 122.6, 121.8 | 531.8, 522.4, 419.5 |
| 3 | `d18adde` | 14% / 4% | 29% | 290.5, 295.8, 292.8 | 105.7, 105.9, 104.2 | 288.7, 286.5, 287.5 |
| 4 | `c4d5944` | 5% / 4% | 1% | 370.4, 363.5, 369.4 | 122.7, 125.7, 108.4 | 411.3, 395.9, 389.5 |
| 5 | `1aa1eed` | 5% / 9% | 1% | 377.3, 367.4, 375 | 104.6, 103.9, 105.1 | 390.9, 389.2, 395.7 |
| 6 | `d18adde` | 4% / 4% | 3% | 280.1, 271.8, 272.8 | 102.4, 103.1, 102.2 | 296.7, 283.7, 298.7 |
| 7 | `c4d5944` | 4% / 16% | 1% | 376.8, 375.3, 367.4 | 102.8, 103.2, 102.8 | 382.9, 387.5, 410.7 |
| 8 | `1aa1eed` | 12% / 8% | 12% | 394.4, 381.8, 385 | 103.5, 104.6, 104.6 | 393.6, 380.9, 394.7 |

### Reading it

This machine was shared with other lanes throughout, and it shows. `d18adde`'s six runs spread by 7% (open 272.8 to 292.8) and 6.5% (merge 287.5 to 306.9), within the 10% line. `c4d5944`'s spread by 32% (open) and 34% (merge), over it, because of two runs that overlapped bursts of other work: set 1 run 4 (87% busy after it; its merge trials 389, 445, 507) and set 2 run 2 (every case 19 to 33% up). The rest of `c4d5944`'s runs sit tight: open 369.4 to 386.9 (4.6%) in five runs, merge 387.5 to 395.9 (2.1%) in four. `1aa1eed`'s set 1 run was taken under 96% busy (open 510) and the other three agree within 2.6% (open) and 3.2% (merge, all four). The spread rule asked for one rerun of the pair, which is set 2; the medians over both sets are used because a second set did not make the disturbance go away, and a median of six does not move for two bad runs.

The two cases that ingest ten new pictures, open and merge, are about a third slower on `c4d5944` than on `d18adde` (about 99 and 96 ms), and `1aa1eed` reads the same. Each set alone gives the same answer (+35.7% and +31.1%, then +33.7% and +33.4%), so the slowdown is far outside the spread. The cost came in between `d18adde` and `c4d5944`, and the commits since have not moved it. The size matches the extra hash of ten 1 MiB pictures that the PR review measured in Node (96 to 100 ms).

The load from IndexedDB was 102 to 106 ms on every `d18adde` run and 102.7 to 108.5 on four of `c4d5944`'s six; the other two (set 2 runs 2 and 4) read 122 ms, and the second of them was taken with the CPU quiet, so the +3.6% of the median over all runs is not explained by load alone. The code is the same on both builds (`loadBlob` calls `intern` on `d18adde` too, so its extra hash and copy is not new), `1aa1eed` reads 104.6, and the four ordinary `c4d5944` runs equal `d18adde`'s, so I read the 122 ms runs as store timing noise, but this data cannot prove it. A trim of the ingestion port leaves the load path as it is. Whether the 10% line named in E14 calls for the trim is for 4.19; both ingesting cases are above it by a factor of three.

## Image-heavy load and merge, #320, on milestone 4's closing tree (Linux)

Recorded 2026-10-14 by `node tools/perf-record.mjs --only images` (PR 4.22), on `511dce0` plus the 4.22 branch (the same app source as `511dce0` except for the L1c fix, which touches no image path). The 4.5 record above was taken on Windows; this rerun is on the Linux container the 4.22 thread runs in, so its absolute numbers are not comparable with those, and the comparison that counts is between the three builds inside this run. A rerun on the Windows machine under 4.5's exact conditions can be added at the gate and would supersede this one.

The tool as committed on 4.0-development was copied into `git worktree` checkouts of `d18adde` (where milestone 2 started) and `c4d5944` (milestone 2's final tree), each built with `node build.mjs`, and the three builds ran in turn, `d18adde`, `c4d5944`, closing tree, three times (nine runs, one at a time). Each run is three trials on pictures no earlier trial used.

### Conditions

- Machine: linux 6.18.44-fc-v114 x64, Intel(R) Xeon(R) Processor @ 2.10GHz x4, 15.7 GB, Node v22.22.2
- Browser: Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0.0.0 Safari/537.36, headless, viewport 1400x900 at 1x. The same browser ran every build
- Load at the time: the tool read 0 to 4% of the CPU busy before and after each run, except the second closing-tree run (37% before) and the second `c4d5944` run (61% after). No other test ran during the nine runs
- Fixture, open, load from IndexedDB and merge: as in the 4.5 record above

### Results, median of three runs (ms; each run is the median of its 3 trials)

| Case | `d18adde` | `c4d5944` | Closing tree |
| --- | --- | --- | --- |
| open, 10 pictures | 626.8 | 741 | 617.8 |
| load from IndexedDB, 10 pictures | 147.2 | 134.5 | 151 |
| merge, 10 + 10 pictures | 792.3 | 899.4 | 757.8 |

Against `d18adde`:

| Case | `c4d5944` | Closing tree |
| --- | --- | --- |
| open | +18.2% | -1.4% |
| load from IndexedDB | -8.6% | +2.6% |
| merge | +13.5% | -4.4% |

### Every run (ms, the three runs of each build in order; each entry is that run's median trial)

| Build | open | load from IndexedDB | merge |
| --- | --- | --- | --- |
| `d18adde` | 618.5, 626.8, 638.5 | 169, 141.2, 147.2 | 866.5, 792.3, 662.3 |
| `c4d5944` | 741, 705.9, 747.7 | 132.6, 134.5, 155.4 | 899.4, 938.6, 831.3 |
| Closing tree | 615.8, 617.8, 651.5 | 140.4, 171, 151 | 820.9, 757.8, 695.6 |

### Reading it

The direction matches the 4.5 record: the two cases that ingest new pictures were slower on `c4d5944` than on `d18adde` (here by 18% and 14%, against 35% and 32% on Windows; a different machine, so the sizes are not comparable). The closing tree is not slower than `d18adde` on either: open -1.4% and merge -4.4%, well inside the 10% line of E14, which is what 4.19's trim of the second hash and copy (`905a5d03`) was for. The load from IndexedDB reads +2.6%, inside the spread of the `d18adde` runs themselves (141 to 169 ms); the plan's note that this path hashes once more than ingestion stands, and 4.19 left it as it was. The spread within a build is large on this machine (the `d18adde` merge runs span 662 to 867 ms), so the figures show "not slower", not a gain.

## TypeScript conversion, e44e1d03 to fd29b083

Recorded 2026-11-02 on the Windows PC by `node tools/perf-ab.mjs e44e1d03 fd29b083 --only short,long --rounds 15`, comparing the start of the conversion of `shared/`, `desktop/` and the remaining app files with the commit that finished it. All three test locks were held, so no suite or verify overlapped it. It was not fully quiet: other agents started reading code during the last rounds, and one short `npm ci` (about 3 s) ran during them. Medians of 15 rounds absorb this; the images fixture was left out because of #1039.

### Input latency, median of 15 rounds (ms)

| Case | Base p50 | Head p50 | Base p95 | Head p95 | Limit |
| --- | --- | --- | --- | --- | --- |
| short typing | 2.7 | 2.8 | 14.3 | 15.4 | 8 |
| long typing | 3.9 | 3.9 | 16.1 | 15.8 | 8 |
| short new scene | 17.1 | 17.3 | 23.5 | 24.4 | 65 |
| long new scene | 28.2 | 27.9 | 31.6 | 31.9 | 65 |
| short undo the delete | 10.7 | 10.7 | 10.7 | 10.7 | 45 |
| long undo the delete | 27.1 | 27.6 | 27.1 | 27.6 | 70 |

The other cases (delete every scene, stamp, hide shot scenes, display preference, the three exports) moved between -5.3% and +2.7% at p50. Limits apply to the p50.

### Desktop startup, 7 interleaved pairs of real launches (ms)

From #1118, on the same PC.

| Comparison | Synchronous entry load | Process to renderer ready |
| --- | --- | --- |
| Whole conversion, e44e1d03 to final | 44.78 to 63.74 | 508.89 to 526.30 |
| `desktop/main` alone | 59.96 to 61.37 | 514.45 to 523.44 |

### Reading it

Input is unchanged within noise, as expected: the renderer bundle's stripped output is the same apart from the documented exceptions. The cost is at desktop launch, about 17 ms or 3%, because Electron strips types as it loads each file.

## Issue batch of 2026-11-06 and 2026-11-07, fdba5e2a to 0c437ce4

Recorded 2026-11-07 on the Windows PC by `node tools/perf-ab.mjs fdba5e2a 0c437ce4 --only short,long --rounds 5`, with smoke.lock held. It covers the typing, editing and undo changes in #1249 (Visual box blocked-save), #1250 and #1267 (video locations and bundled links), #1259 (`@Name` owners, incremental per keystroke), #1277 (file links) and #1281 (Save As history reset and live link amend), plus everything else merged in that range.

### Input latency, median of 5 rounds (ms)

| Case | Base p50 | Head p50 | Base p95 | Head p95 | Limit |
| --- | --- | --- | --- | --- | --- |
| short typing | 2.6 | 2.5 | 16.1 | 14.8 | 8 |
| long typing | 2.6 | 2.7 | 13.3 | 15.3 | 8 |
| short new scene | 21.6 | 18.7 | 27.3 | 26.2 | 65 |
| long new scene | 33.9 | 33.5 | 39.5 | 40.2 | 65 |
| short undo the delete | 13.6 | 12.4 | 13.6 | 12.4 | 45 |
| long undo the delete | 36.6 | 33.1 | 36.6 | 33.1 | 70 |

The other cases (delete every scene, stamp, hide shot scenes, display preference, the three exports) moved between -16% and +22% at p50 on values of 0.6 to 17 ms, inside the spread of each build's own runs. Limits apply to the p50.

### Reading it

No case is slower beyond noise, and every p50 is well inside its limit. Long typing's p95 reads +15%, but the base runs alone span 9.6 to 15.1 ms and the head runs 14.8 to 16.5 ms, so five rounds can't tell that apart from noise; its p50 is unchanged. `@Name`'s per-keystroke work (#1259) doesn't show at p50.

## Batch of 2026-11-07 and 2026-11-08, 0c437ce4 to 76f4cc2c

Recorded 2026-11-08 on the Windows PC by `node tools/perf-ab.mjs 0c437ce4 76f4cc2c --only short,long --rounds 5`, with smoke.lock and perf.lock held by this run. It covers #1291 (a late cut no longer deletes beats in another script), #1292 (the desktop microphone relay), #1294 (export with files, bundled into a zip) and #1295 (changelog and help), plus everything else merged in that range. No case times cut, so #1291's cut path is not measured here, and the export cases are the three existing formats only, not the bundle export.

### Input latency, median of 5 rounds (ms)

| Case | Base p50 | Head p50 | Base p95 | Head p95 | Limit |
| --- | --- | --- | --- | --- | --- |
| short typing | 2.5 | 2.7 | 15.1 | 15.5 | 8 |
| long typing | 2.9 | 3 | 14.8 | 13.9 | 8 |
| short new scene | 19 | 19.5 | 27.7 | 26.6 | 65 |
| long new scene | 32.1 | 32.8 | 34.2 | 36.3 | 65 |
| short undo the delete | 11.7 | 13 | 11.7 | 13 | 45 |
| long undo the delete | 31.1 | 34.4 | 31.1 | 34.4 | 70 |

The other cases (delete every scene, stamp, hide shot scenes, display preference, the three exports) moved between -23.5% and +10.0% at p50 on values of 0.5 to 17.3 ms. Limits apply to the p50.

### Reading it

No case is slower beyond the spread of its own runs, and every p50 is well inside its limit. The two undo cases read about 10% higher at p50 (short +1.3 ms, long +3.3 ms), and short typing's p50 is 0.2 ms higher, but each head value sits inside the range the base runs and the head runs cover together: short undo, base 11.2 to 12.5 and head 11.2 to 16.6; long undo, base 30.7 to 42.4 and head 29.1 to 44.5. Five rounds can't separate that from noise, so the undo medians are a watch item for the next comparison, not a finding. Per the rule above, they are not called a slowdown, and the batch was not rerun. Long new scene's p95 reads +6.1% (34.2 to 36.3), again inside both builds' spreads.

## Batch of 2026-11-08, 76f4cc2c to 377c252f

Recorded 2026-11-08 on the Windows PC by `node tools/perf-ab.mjs 76f4cc2c 377c252f --only short,long --rounds 5`, with smoke.lock and perf.lock held by this run. It covers the typing, editing and undo changes #1303 (open tag highlight), #1308 (keyword tag autocomplete), #1312 (the undo hold bound to the session epoch), #1318 (header name line) and #1322 (Production and Gear grouped by scene), plus everything else merged in that range.

### Input latency, median of 5 rounds (ms)

| Case | Base p50 | Head p50 | Base p95 | Head p95 | Limit |
| --- | --- | --- | --- | --- | --- |
| short typing | 2.5 | 2.6 | 15.3 | 14 | 8 |
| long typing | 2.5 | 2.5 | 14.9 | 14.9 | 8 |
| short new scene | 17.7 | 18.5 | 25.6 | 24.6 | 65 |
| long new scene | 30.2 | 29.1 | 35.2 | 32.5 | 65 |
| short undo the delete | 10.7 | 10.5 | 10.7 | 10.5 | 45 |
| long undo the delete | 33.4 | 30 | 33.4 | 30 | 70 |

The other cases (short and long delete every scene, long stamp a scene, long hide shot scenes, long display preference, and the three exports at both fixtures) moved between -16.4% and +36.4% at p50 on base values of 0.4 to 18.3 ms. The largest rise is short `.md` project export, 1.1 to 1.5 ms (+0.4 ms); the largest fall is long hide shot scenes, 18.3 to 15.3 ms. Limits apply to the p50.

### Reading it

No case is slower beyond the spread of its runs: for every row, the head p50 sits inside the range that the base and head runs cover, and every p50 is well inside its limit. Undo did move, and it moved down: short undo is -1.9% (10.7 to 10.5 ms) and long undo is -10.2% (33.4 to 30 ms). The +10% undo medians flagged as a watch item in the previous batch did not repeat. The long undo base runs include one 69.2 ms outlier, so part of the drop is base noise; the head runs span 28.4 to 32.4 ms, tighter than the base. Five rounds don't separate a real gain from noise, so the honest reading is that undo did not get slower, and the watch item is closed. Typing and new scene stay flat: short typing's p50 is +0.1 ms and short new scene's is +0.8 ms (+4.5%), both inside the base and head runs together.

## Batch of 2026-11-09, 377c252f to 8d607637

Recorded 2026-11-09 on the Windows PC by `node tools/perf-ab.mjs 377c252f 0add8ba2 --only short,long --rounds 5`, with smoke.lock and perf.lock held by this run. Head `0add8ba2` has the same `src/` as `8d607637` (no diff under `src/`); it adds only the recorder change in `tools/perf-record.mjs` and its test. Base 377c252f has the hide-shot control as the File menu item, not the header switch, so the recorder reaches that control by the old route in base. Only the route changed; the measured action is the same toggle in both builds. Limits are the ones the 2026-11-08 batch used. The batch covers the typing, editing and undo changes #1331 (awaiting-tag underline), #1336, #1343 and #1346 (nested tags: model, panels, typing and Edit tag), #1332 and #1347 (By scene rendering), and #1338 and #1345 (header controls), plus everything else merged in that range.

### Input latency, median of 5 rounds (ms)

| Case | Base p50 | Head p50 | Base p95 | Head p95 | Limit |
| --- | --- | --- | --- | --- | --- |
| short typing | 2.9 | 3.1 | 14.1 | 13 | 8 |
| long typing | 2.5 | 3 | 13.4 | 15.5 | 8 |
| short new scene | 22.1 | 23.8 | 40.3 | 34.3 | 65 |
| long new scene | 29.5 | 33.4 | 33 | 38.2 | 65 |
| short undo the delete | 10.6 | 14 | 10.6 | 14 | 45 |
| long undo the delete | 26.5 | 41.4 | 26.5 | 41.4 | 70 |

The undo rows have one key, so p95 equals p50. The other cases (short and long split open tag spaces and name, short and long writer open tag spaces and name, short and long delete every scene, long stamp a scene, long hide shot scenes, long display preference, and the six exports) moved between -44.7% and +55.6% at p50 on base values of 0.5 to 19.9 ms. The largest rise is long export Standalone HTML, 1.8 to 2.8 ms (+55.6%); the largest fall is long writer open tag spaces, 8.5 to 4.7 ms (-44.7%). Limits apply to the p50.

### Reading it

No case is slower than its spread. For every row, the head p50 sits inside the range that the base and head runs cover together, and every head p50 is well inside its limit (the closest is long undo, 41.4 ms against 70). Several cases moved far more than that: short undo +32.1%, long undo +56.2%, long delete every scene +28.7%, long stamp +22.4%, and the long exports +49% to +56%. Their spreads are wide. Long undo runs span 26.2 to 51.2 ms in base and 26.9 to 54 ms in head, and the long export runs overlap. Five rounds on this machine can't separate those moves from noise, so none is called a slowdown. The two undo cases and the long exports are the watch items for the next batch. The open-tag spaces cases doubled their `Range.getClientRects` calls in head (40 to 80 per run). That is a call count, not a latency, and no latency case in that group left its spread.

## Collaboration Stage 2, 0add8ba2 to a6d8b4a0

Recorded 2026-11-13 on the Windows PC by `node tools/perf-ab.mjs 0add8ba2 a6d8b4a0 --only short,long --rounds 5`, with smoke.lock and perf.lock held by this run. Limits are the ones the 2026-11-08 batch used. The range brings in collaboration Stage 2: emitted operation lists in `cell-text.ts`, `flow.ts` and `operations.ts`, the painted read on the typing path in `paint-base.ts`, the save-path checks from #1483, Writer dispatch from #1484, and the buffered-field bindings for cells, scene headings, the rename form and the title, which stay inactive outside a shared session.

### Input latency, median of 5 rounds (ms)

| Case | Base p50 | Head p50 | Base p95 | Head p95 | Limit |
| --- | --- | --- | --- | --- | --- |
| short typing | 3.1 | 3 | 14.3 | 15.7 | 8 |
| long typing | 3.3 | 3.3 | 13.9 | 16.9 | 8 |
| short new scene | 23.3 | 21.4 | 32.4 | 34.2 | 65 |
| long new scene | 33.4 | 34.4 | 35.4 | 37.4 | 65 |
| short undo the delete | 13.3 | 13.3 | 13.3 | 13.3 | 45 |
| long undo the delete | 35.7 | 31.3 | 35.7 | 31.3 | 70 |

The undo rows have one key, so p95 equals p50. The other cases (short and long split open tag spaces and name, short and long writer open tag spaces and name, short and long delete every scene, long stamp a scene, long hide shot scenes, long display preference, and the six exports) moved between -43.4% and +60.5% at p50 on base values of 0.5 to 19 ms. The largest rise is long writer open tag spaces, 4.3 to 6.9 ms (+60.5%); the largest fall is short split open tag name, 5.3 to 3 ms (-43.4%). Limits apply to the p50.

### Reading it

No case is slower than its spread. For every row, the head p50 sits inside the range that the base and head runs cover together, and every head p50 is well inside its limit (the closest is long new scene, 34.4 ms against 65). Typing p50 is flat at both fixtures; long typing p95 rose from 13.9 to 16.9 ms (+21.6%), with base p95 runs of 13 to 17 ms and head runs of 13.6 to 17.4 ms. Long undo, a watch item from the previous batch, fell 12.3% (35.7 to 31.3 ms) and short undo is unchanged. The other moves above 20% are long writer open tag spaces (+60.5%, base runs 3.1 to 9.3 ms, head 5.2 to 9.3 ms), short split open tag spaces (+29.4%, 8.5 to 11 ms) and the short exports, all under 1.5 ms. `Range.getClientRects` calls per run are the same in base and head.

## Collaboration legacy adapter removal (Slice 8), 5fceae0c2 to 0b7102f6a

Recorded 2026-11-22 on Windows with Edge 158 and Node 24.22.1 using exact commit archives, matching installed dependencies, and the head recorder and browser driver. The run followed the `perf-ab.mjs --only short,long --rounds 3` procedure, measuring base then head in each round. Latency is measured from keydown through the task after the next animation frame. The range covers the full legacy shared-adapter removal across stages 1–3 ([#1746](https://github.com/RetroGorilla/splitpage/pull/1746), [#1747](https://github.com/RetroGorilla/splitpage/pull/1747), [#1750](https://github.com/RetroGorilla/splitpage/pull/1750)): 494 tracked deletions (187 `src/`, 303 `tests/`, 4 `tools/`), 1 relocated fixture and 17 additions. Shared-mode cases and the image-heavy fixture were outside this run.

### Input latency, median of 3 rounds (ms)

| Case | Base p50 | Head p50 | Base p95 | Head p95 | Limit (p50) |
| --- | ---: | ---: | ---: | ---: | ---: |
| short typing | 3.0 | 2.8 | 14.6 | 16.1 | 8 |
| long typing | 3.5 | 3.1 | 13.5 | 15.2 | 8 |
| long undo the delete | 29.8 | 33.1 | 29.8 | 33.1 | 70 |
| long hide shot scenes | 14.7 | 16.1 | 23.6 | 22.2 | 65 |

Additional tail observations: long Split open tag name p95 moved from 3.7 to 8.2 ms, and short Writer open tag name p95 moved from 3.9 to 10.5 ms. Long bulk-delete Undo runs spanned 28.6–30.8 ms in base and 31–38 ms in head. No case crossed its p50 budget, zero long tasks fired, and layout read counts were unchanged.

### Reading it

Typing p50 moved slightly down on both fixtures (3.0 to 2.8 ms short; 3.5 to 3.1 ms long) while typing p95 moved up by about 1.5–1.7 ms. Long bulk-delete Undo (29.8 to 33.1 ms, base 28.6–30.8 vs head 31–38 ms), long hide shot scenes (14.7 to 16.1 ms) and the two open-tag-name p95 figures moved up across three rounds without crossing any p50 limit, firing a long task, or changing layout read counts. Three rounds on one workstation do not establish a cause for those shifts; they are recorded as observed rather than attributed or dismissed. Shared-session editing and image-heavy cases were not measured in this run.

## Collaboration Stage 4 and 5, 624bf5a25 to ac0d3bc4b

Recorded 2026-11-25 on Windows with Edge 158 and Node 24.22.1, with smoke.lock and perf.lock held, by two runs:

- Standalone: `node tools/perf-ab.mjs 624bf5a25 ac0d3bc4b --only short,long --rounds 3`. `624bf5a25` is the Stage 4 and 5 plan's baseline; `ac0d3bc4b` is Stage 4 Parts 1 to 14 plus the release-build change of Part 16.
- Shared: `node tools/perf-ab.mjs 1366646e2 ac0d3bc4b --only shared,shared-long --rounds 3`. The shared fixtures run through the two-client presence harness, which needs the Shared pill and presence, so the base is the Part 9 merge `1366646e2`. On `624bf5a25` the harness's connection checks time out.

### Input latency, median of 3 rounds (ms)

| Case | Base p50 | Head p50 | Base p95 | Head p95 | Limit (p50) |
| --- | ---: | ---: | ---: | ---: | ---: |
| short typing | 2.4 | 2.4 | 15.9 | 13.9 | 8 |
| long typing | 2.6 | 2.6 | 14.0 | 15.1 | 8 |
| short new scene | 19.0 | 17.9 | 32.5 | 28.2 | 65 |
| long new scene | 28.0 | 27.6 | 30.7 | 31.2 | 65 |
| short undo the delete | 10.9 | 10.8 | 10.9 | 10.8 | 45 |
| long undo the delete | 27.8 | 26.6 | 27.8 | 26.6 | 70 |
| long hide shot scenes | 13.3 | 13.4 | 16.8 | 17.7 | 65 |
| shared Split typing | 1.6 | 1.7 | 15.2 | 14.7 | — |
| shared Writer typing | 1.8 | 1.7 | 15.6 | 16.2 | — |
| shared long moving peer Split typing | 6.1 | 6.3 | 15.9 | 15.7 | — |
| shared long moving peer Writer typing | 11.3 | 11.3 | 18.9 | 25.5 | — |

The undo rows have one key, so p95 equals p50. The other standalone cases moved between -47.8% and +10% at p50. Every open-tag case fell (for example long split open tag spaces, 6.9 to 3.6 ms), with base runs spread widely (3.4 to 8.2 ms there). The exports stayed between 0.5 and 5.3 ms. The shared rows use the moving-peer fixture's 300 beats for "long".

### Reading it

No standalone case is slower than its spread, and every standalone p50 is well inside its limit. Stage 4 and 5 leave standalone typing flat at 2.4 and 2.6 ms. Shared Split and Writer typing with two editors are flat at 1.6 to 1.8 ms. With 300 beats and a peer moving between beats, Split typing stays at about 6 ms and Writer typing at 11.3 ms p50 in both base and head, so the parts after presence added nothing there. That Writer figure is above the 8 ms standalone typing limit; no shared limit has been set. Its p95 rose from 18.9 to 25.5 ms with one base run at 31.3 ms, so three rounds do not separate a change from noise. Both runs are traceable to the commands above.

## Stage 4 Part 15 (remote carets and selections), 4c402da29 to 452ce26d8 (three rounds under load)

Recorded 2026-11-26 on Windows with Node v24.22.1 by `node tools/perf-ab.mjs 4c402da29 452ce26d8 --only shared,shared-long --rounds 3`. Base `4c402da29` is the Stage 4 Part 16 merge; head `452ce26d8` adds remote carets and selections in Split and Writer. Both sides used the Part 15 harness. Other work ran on the machine without `perf.lock` isolation, and the Part 15 moving-peer fixture sends carets near the edits; base timings here differ from the earlier isolated `ac0d3bc4b` run, which used a different peer setup and moving-peer workload (for example, moving-peer Writer p50 is 24.5 ms here vs 11.3 ms there).

### Input latency, median of 3 rounds (ms)

| Case | Base p50 | Head p50 | Base p95 | Head p95 | Limit (p50) |
| --- | ---: | ---: | ---: | ---: | --- |
| shared Split typing | 1.9 | 2.2 | 15.8 | 15.4 | — |
| shared Writer typing | 2.1 | 2.5 | 14.7 | 16 | — |
| shared long moving peer Split typing | 12 | 12.6 | 21 | 32.7 | open for the owner |
| shared long moving peer Writer typing | 24.5 | 28.6 | 58.1 | 54.2 | open for the owner |

Run medians and tails (base / head, p50 then p95):

- `shared Split typing`: 1.5, 1.9, 2.2 / 15.8, 14.5, 17.9 in base; 2.2, 2.2, 2.6 / 17.1, 15.4, 14.1 in head.
- `shared Writer typing`: 2.1, 2.2, 1.9 / 14.1, 14.7, 16.3 in base; 2.5, 2.6, 2.5 / 16, 17.1, 15.1 in head.
- `shared long moving peer Split typing`: 9.6, 13.4, 12 / 30.2, 19.3, 21 in base; 11.7, 12.6, 13.1 / 29.8, 32.7, 34 in head.
- `shared long moving peer Writer typing`: 15.9, 33.3, 24.5 / 48.1, 58.1, 64.3 in base; 16.5, 28.6, 31.7 / 45.9, 54.2, 57.7 in head.

`Range.getClientRects` calls per run (base / head):

- `shared Split typing`: 0, 0, 0 / 41, 41, 41
- `shared Writer typing`: 0, 0, 0 / 0, 0, 0
- `shared long moving peer Split typing`: 0, 0, 0 / 84, 83, 86
- `shared long moving peer Writer typing`: 0, 0, 0 / 118, 111, 97

### Reading it

Shared Split and Writer typing p50 rose by 0.3 ms (1.9 to 2.2 ms, +15.8%) and 0.4 ms (2.1 to 2.5 ms, +19.0%). On 300 beats with a moving peer sending carets near the edits, Split typing p50 moved from 12 to 12.6 ms (+5.0%) and Writer typing p50 moved from 24.5 to 28.6 ms (+16.7%), with wide per-round spread in both base (15.9 to 33.3 ms) and head (16.5 to 31.7 ms). The largest measured change across these three rounds under load is moving-peer Split p95, from 21 to 32.7 ms (+55.7%), with two of three head runs (29.8, 32.7, 34 ms) above the highest base run (30.2 ms). The `Range.getClientRects` calls come from measuring peer caret and selection boxes in the overlay; the short Writer fixture recorded zero overlay rectangle reads because the peer was in a visual field with no matching Writer box open. No shared performance budget is set; both moving-peer limits remain open for the owner.

## Bug-fix batch of 2026-11-30 and 2026-12-01, 7da73d6e6 to 15c8a47f5

Recorded 2026-12-01 on the Windows PC with Node 24.22.1 by `node tools/perf-ab.mjs 7da73d6e6 15c8a47f5 --only short,long --rounds 5`, with smoke.lock and perf.lock held by this run. Base `7da73d6e6` is main just before #1873; head `15c8a47f5` is main after #1923. The range holds 28 bug-fix merges, among them the typing and editing changes #1900 (`|` and `^` wraps tag only the words the symbols touch), #1890 (title fields stop at the length a saved file keeps), #1891 (literal angle brackets in typed titles), #1878 (consecutive stage directions kept separate), #1876 (Find stays on the selected occurrence) and #1893 (undo from a focused button inside the script). Limits are the ones the 2026-11-08 batch used.

### Input latency, median of 5 rounds (ms)

| Case | Base p50 | Head p50 | Base p95 | Head p95 | Limit |
| --- | --- | --- | --- | --- | --- |
| short typing | 2.7 | 2.7 | 16.1 | 16.1 | 8 |
| long typing | 2.8 | 2.8 | 15.9 | 14.5 | 8 |
| short new scene | 17 | 16.9 | 30.7 | 29.2 | 65 |
| long new scene | 26.9 | 26.6 | 29.7 | 31.6 | 65 |
| short undo the delete | 11.2 | 11.3 | 11.2 | 11.3 | 45 |
| long undo the delete | 27.4 | 27.6 | 27.4 | 27.6 | 70 |

The undo rows have one key, so p95 equals p50. The other cases (short and long split open tag spaces and name, short and long writer open tag spaces and name, short and long delete every scene, long stamp a scene, long hide shot scenes, long display preference, and the six exports) moved between -51.7% and +15.2% at p50 on base values of 0.5 to 16.3 ms. The largest rise is long split open tag spaces, 3.3 to 3.8 ms (+15.2%); the largest fall is short split open tag name, 6 to 2.9 ms (-51.7%). Limits apply to the p50.

### Reading it

No case is slower than its spread, and every head p50 is well inside its limit (the closest is long undo, 27.6 ms against 70). Typing p50 is flat at both fixtures, and new scene and undo move by 0.3 ms or less. The rises above 5% are all open-tag cases of 3 to 10 ms: long split open tag spaces +15.2% (base runs 3.2 to 8.6 ms, head 3 to 6.3 ms), long split open tag name +14.7% (3.4 to 3.9 ms; base 3 to 4.3 ms, head 3.3 to 5.9 ms), long writer open tag spaces +14.3% (6.3 to 7.2 ms; base 3.1 to 13.4 ms) and short writer open tag spaces +9.3% (8.6 to 9.4 ms; base 7.4 to 11.5 ms). Each head p50 sits inside its base runs, and the short and long writer open tag name cases fell. `Range.getClientRects` calls per run are the same in base and head. With no rise beyond its spread, nothing was rerun or bisected. The watch items from the 2026-11-09 batch stay closed: long undo is flat (27.4 to 27.6 ms) and the long exports stay between 2 and 5.4 ms.

## Bug-fix and tag-rule batch of 2026-12-07 to 2026-12-09, 4613d96bd to 10f8db482

Recorded 2026-12-09 on the Windows PC with Node 24.22.1 and Edge 158 by `node tools/perf-ab.mjs 4613d96bd 10f8db482 --only short,long --rounds 7`, with smoke.lock and perf.lock held by this run. Base `4613d96bd` is main after #1964; head `10f8db482` is main after #2067. The range holds 94 merges. On the typing, editing and undo path it brings the tag text rule (#2028 applying a tag writes the item's name, #2019 and #2046 rename, merge and nested tags as one undo step, #2059 Edit tag, which also runs a prepare step before every command of a single-user script, #2065 pasted mentions, #2067 shared scripts), the paste clean-up for Google Docs, Word, spreadsheets and lists (#2050, #2052, #2053, #2054, #2066), the New Tab page refusing script commands (#2057), the browser tab title following the Writer title as it is typed (#2058) and the tag matcher fixes. Limits are the ones the 2026-11-08 batch used.

The PC was in use during the run, so both builds read slower than in the 2026-12-01 record (long new scene 26.6 ms for that record's head, 35.5 ms for this base). The comparison is between two builds measured under the same load, in alternating order each round. A first run of 5 rounds an hour earlier, under heavier load, is quoted below where it differs.

### Input latency, median of 7 rounds (ms)

| Case | Base p50 | Head p50 | Base p95 | Head p95 | Limit |
| --- | --- | --- | --- | --- | --- |
| short typing | 2.6 | 2.7 | 15.7 | 15.9 | 8 |
| long typing | 3 | 3 | 15.7 | 15 | 8 |
| short new scene | 19.6 | 21.1 | 32.1 | 29.9 | 65 |
| long new scene | 35.5 | 36.4 | 38.4 | 43.7 | 65 |
| short undo the delete | 15.2 | 15.7 | 15.2 | 15.7 | 45 |
| long undo the delete | 39.7 | 39.1 | 39.7 | 39.1 | 70 |

The undo rows have one key, so p95 equals p50. The other cases (short and long split open tag spaces and name, short and long writer open tag spaces and name, short and long delete every scene, long stamp a scene, long hide shot scenes, long display preference, and the six exports) moved between -31.3% and +37.5% at p50 on base values of 0.4 to 16.4 ms. The largest rise is short `.md` project export, 0.8 to 1.1 ms (+0.3 ms); the largest fall is short writer open tag name, 4.8 to 3.3 ms. Limits apply to the p50.

### Reading it

Every head p50 is well inside its limit (the closest is long undo, 39.1 ms against 70). Typing p50 is flat: short 2.6 to 2.7 ms, long 3 to 3 ms, so the prepare step that #2059 added before every command does not show per keystroke. Undo is flat at both fixtures.

One case reads higher in both runs: short new scene, 19.6 to 21.1 ms here (+1.5 ms) and 19 to 21.1 ms in the 5-round run. Six of the seven base runs are at 19.7 ms or below and six of the seven head runs at 20.3 ms or above, so the rise looks real, about 1.5 to 2 ms on a case with a 65 ms limit. Long new scene does not confirm it: +0.9 ms here (35.5 to 36.4 ms, head inside the base runs of 33.6 to 37.7 ms), after +4 ms in the 5-round run (33.8 to 37.8 ms). It is a watch item for the next batch and was not bisected.

The 5-round run also showed short split open tag spaces at 7.5 to 9.9 ms, with the head median above every base run. It did not repeat: 8.3 to 9 ms here, with base runs from 5.5 to 13 ms and head runs from 3.5 to 9.9 ms, and the long fixture reads 3.6 to 3.7 ms. `Range.getClientRects` calls per run are the same in base and head, apart from a few runs that read 82 instead of 80 on the short open tag spaces cases (four head runs here; one base and one head run in the 5-round run). The watch items from earlier batches stay closed: long undo is flat and the long exports stay between 2.6 and 6.1 ms.

## Tag field, typed tag list and caret toolbar batch of 2026-12-09 and 2026-12-10, 226988657 to 2852b9845

Recorded 2026-12-10 on the Windows PC with Node 24.22.1 by `node tools/perf-ab.mjs 226988657 2852b9845 --only short,long --rounds 5`, with smoke.lock and perf.lock held by this run. Base `226988657` is main just before #2059; head `2852b9845` is main after #2093. On the typing, editing and undo path the range brings #2059 (Edit tag, with a prepare step before every standalone command), #2077 (Edit tag in shared scripts), #2080 (title undo by word), #2085 (tag field), #2091 (Tag picks the word at the caret), #2088 (formatting toolbar at the caret, placed again on `selectionchange`, scroll and resize), #2092 (the typed tag list for wrap symbols, which ranks and places the list on every keystroke inside an open wrap), #2094 (the scroll handler with an open typed list) and #2093 (tag field in shared Visual). The PC was quiet: the processor read 0 to 4% before and after each run and no other test ran. Limits are the ones the 2026-11-08 batch used.

### Input latency, median of 5 rounds (ms)

| Case | Base p50 | Head p50 | Base p95 | Head p95 | Limit |
| --- | --- | --- | --- | --- | --- |
| short typing | 2.6 | 2.6 | 15.3 | 16.3 | 8 |
| long typing | 2.5 | 2.8 | 15.5 | 16.9 | 8 |
| short new scene | 18.1 | 17.9 | 20.7 | 21.6 | 65 |
| long new scene | 21.7 | 33.3 | 34.5 | 34.8 | 65 |
| short undo the delete | 15.7 | 15.3 | 15.7 | 15.3 | 45 |
| long undo the delete | 37.5 | 38.5 | 37.5 | 38.5 | 70 |

The undo rows have one key, so p95 equals p50. The other cases moved between -10% and +72.7% at p50 on base values of 0.5 to 16 ms. The largest rise is long split open tag spaces, 3.3 to 5.7 ms; the largest fall among the latency cases is short split open tag spaces, 12 to 10.8 ms. Limits apply to the p50.

`Range.getClientRects` calls per run are the same in base and head except three cases, where only the head reads them: short typing and long typing 2 each, short new scene 53 to 54 and long new scene 91 to 93. They come from the caret toolbar's placement on `selectionchange` (#2088).

### Wrap-symbol typing and caret movement (extra measurement, ms)

The recorder's cases do not type inside a wrap symbol or move the caret with the arrow keys, so a local script in the same style (the recorder's probe, the driver, one real key event every 60 ms, latency from key-down to the frame after it) measured them on the long demo. It is not committed. It ran on six builds in turn, five rounds each, under the same locks, with the build before and after #2088 and #2092 to find where a change came in. Each run types `[pentax k100` (a prefix of an existing Prop) and `[blue tin cup` (no match) in three Visual cells each, presses Left 15 times and Right 15 times in three audio cells, and Down 10 times and Up 10 times in two. A second script reran the long typing and long split open tag cases on the same six builds and timed each arrow key's frame and `selectionchange`. The figures are the median of the five runs' p50 and p95.

| Case | Base `226988657` | Before #2088 `f7afe80dc` | #2088 `317a46717` | Before #2092 `108564c0d` | #2092 `e7a8d1a4a` | Head `2852b9845` |
| --- | --- | --- | --- | --- | --- | --- |
| wrap, matching prefix (36 keys) | 3.1 / 4.2 | 3.4 / 7.3 | 3.1 / 4.6 | 3.2 / 6.8 | 4.1 / 8 | 3.9 / 7.2 |
| wrap, no match (39 keys) | 2.4 / 3.4 | 2.6 / 3.7 | 2.5 / 3.3 | 2.6 / 3.5 | 3.3 / 4.6 | 3.4 / 4.7 |
| arrow Left and Right (90 keys) | 1.3 / 1.7 | 1.3 / 1.7 | 1.9 / 16.4 | 2.5 / 16.1 | 2.4 / 16.2 | 3.1 / 15.8 |
| arrow Down and Up (40 keys) | 1.3 / 1.7 | 1.3 / 1.7 | 2 / 16.2 | 2.9 / 15.8 | 1.9 / 15.7 | 2.3 / 15.9 |
| arrow Left and Right, second script (30 keys) | 1.4 / 1.7 | 1.4 / 1.8 | 5.8 / 16.5 | 4 / 16.6 | 6 / 17.1 | 3.8 / 16.7 |
| long new scene (5 keys) | 34.2 / 34.5 | 33.9 / 34.7 | 33.7 / 35.2 | 34.3 / 35.4 | 33.9 / 34.7 | 33.8 / 34.6 |
| long typing, second script (56 keys) | 2.6 / 15.9 | 2.6 / 15.5 | 2.6 / 17 | 2.6 / 17 | 2.6 / 16.4 | 2.7 / 16.1 |
| long split open tag spaces, second script | 3.7 / 16.9 | 6.4 / 18 | 3.7 / 17.5 | 5.3 / 18.8 | 3.5 / 18.1 | 4.5 / 17.8 |

Each cell is p50 / p95. The script also wrapped the layout reads (`getClientRects`, `getBoundingClientRect`, `offsetWidth` and `offsetHeight`, `getComputedStyle`) to count them and time the work done inside them.

### Reading it

The standard cases show no slowdown beyond their spread, and every head p50 is well inside its limit (the closest is long undo, 38.5 ms against 70). Typing p50 is flat at short (2.6 to 2.6 ms). Long typing reads +0.3 ms (2.5 to 2.8 ms; base runs 2.4 to 2.7, head 2.6 to 2.9), and the second script's rerun on six builds reads 2.6 to 2.7 ms with no step at any merge. The two typing reads per run in the head come from placing the caret and pressing End before the first character, which the case counts; `place()` returns early while typing, so no layout is read per keystroke. Undo is flat, and short new scene, the watch item of the 2026-12-09 batch, reads 18.1 to 17.9 ms.

Long new scene reads 21.7 to 33.3 ms at p50, but the case has two modes, about 21.5 ms and about 33.5 ms, a frame apart. Three base runs fell in the low mode and two in the high one (21.4 to 33.8 ms), and four head runs in the high mode (22.8 to 34.7 ms). The extra script's five rounds on each of the six builds read 33.7 to 34.3 ms with no step, so the median moved between modes and the case is not called slower. It stays a watch item. #2088 adds about 85 `Range.getClientRects` calls per run here, with 14 to 16 ms spent inside them over 5 new scenes and 5 caret placements: the toolbar forces a layout in the `selectionchange` after the redraw. The latency does not show it.

Long split open tag spaces (3.3 to 5.7 ms in the standard run, every head run above every base run) did not repeat. In the second script its runs spread widely on every build (base 3.3 to 6.7 ms, head 3.1 to 9.3 ms), and the medians go up and down along the range (3.7, 6.4, 3.7, 5.3, 3.5, 4.5 ms). That rerun is rough: it counted 20 or 27 keys per run, because the quickly pressed `prop:` keys sometimes landed after the counter was reset. Long writer open tag spaces (8.6 to 10.4 ms) and short writer open tag name (3.8 to 5.3 ms) sit inside their base runs (6.4 to 9.5 and 2.5 to 6.5 ms).

Two changes outside the recorder's cases are real:

- Arrow keys, from #2088. Before it, every run read 1.2 to 1.4 ms at p50 and at most 2.1 ms at p95. From #2088 on, every run reads 14.1 to 18 ms at p95 and 1.6 to 8 ms at p50. The work inside the toolbar's layout reads is about 1 ms per run of 90 keys, so script time is not the cost. The timing per key shows a wait instead: in about a third of arrow presses (46 to 50 of 150 per build from #2088 on, against 0 to 2 before it), the next animation frame and the end of the app's `selectionchange` handling come 13 to 17 ms after the key-down, one display frame, where before #2088 the frame followed within 1 ms. The only work this case gained is the toolbar moving with the caret on each `selectionchange` (`--caret-x` and `--caret-y` set in `place()`). The renderer was not traced, so why that move costs a frame is not established. The p50 stays under the typing limit of 8 ms. The p95 equals one frame on this headless setup; a visible display draws on its own frame clock, so what a writer feels may be less.
- Typing inside an open wrap, from #2092. Every run after it reads above every run before it: a matching prefix 3.8 to 4.4 ms against 3 to 3.5 ms, no match 3.2 to 3.5 ms against 2.3 to 3.1 ms. That is +0.8 to +1 ms at p50, inside the 8 ms typing limit. The cost is the list's placement: `offsetWidth` and `offsetHeight` in `placeTypedList` force a layout on each keystroke, 31 ms inside `offsetWidth` per run of 36 keys against 3.8 to 6.3 ms before (about 0.7 ms a key), and 20.7 ms per 39 keys with no match against 0 (about 0.5 ms a key). The ranking itself is not visible in the time.

Not measured: the Writer's typed list and toolbar, Visual typing in a shared script (#2077, #2093), the tag field (#2085, #2091) and the scroll handler with an open list (#2094), page scrolling, and title undo grouping (#2080).

Follow-up, 2026-12-10. A renderer trace explains the arrow-key frame. Chromium dispatches `selectionchange` after the frame that draws the caret move, so the toolbar's style write there needed a second main frame one display interval later. That kept the renderer listening for begin-frames about 17 ms longer, and a key arriving before the next tick found no missed begin-frame to start its own frame at once. The toolbar is now placed in an animation frame requested by the navigation key, and the `selectionchange` for that same caret is skipped. The same extra measurement, five rounds each on `f7afe80dc`, `0f1081ac8` (main) and the fix: arrow Left and Right 1.3 / 1.8, 3.1 / 16.2 and 2 / 2.7 ms, with keys late by a frame 0, 87 and 0 of 450; Down and Up 1.1 / 1.6, 1.1 / 7 and 1.2 / 2.3 ms. The typed list was left as it is. A build with its layout reads replaced by fixed sizes measured no faster (wrap p50 4.2 and 3.6 ms against 3.8 and 3.5), and a trace showed the layout simply moving to the next read in the same keystroke: style and layout were 74.8 against 79.8 ms over 38 keys. Its cost is the list laying out new rows on every key. `node tools/perf-ab.mjs 0f1081ac8 HEAD --only short,long --rounds 3` showed typing, new scene and undo flat (long typing 2.6 to 2.6 ms) and the same `Range.getClientRects` counts.

## Beat numbering and section totals, 2026-12-19

Measured on Windows with Node 24.22.1, headless Edge 159, 1400 by 900 at 1x, Atkinson Hyperlegible Next and a Ryzen 9 9950X3D. Reproduce with `node tools/perf-ab.mjs 46da415e 3a26c1afd --only mixed --rounds 5 --raw <folder>`. The runner alternates which build runs first. All ten runs completed the fixture checks. The script has 300 beats, ten named scenes and two folded scenes.

Each cell below is the median of five runs' p50 or p95 in milliseconds. The last column counts pairs with a lower p50 on the changed build. Each insertion position has five timed trials per run. Its p95 is the slowest trial.

| Operation | Base p50 | Changed p50 | Base p95 | Changed p95 | Faster pairs |
| --- | ---: | ---: | ---: | ---: | ---: |
| insert near start | 58.5 | 67.7 | 86.3 | 85 | 2 of 5 |
| undo insert near start | 47.7 | 48.8 | 60.2 | 57.8 | 1 of 5 |
| redo insert near start | 59.9 | 59.3 | 67.8 | 62.8 | 3 of 5 |
| insert near middle | 69 | 59.7 | 82.4 | 77.4 | 4 of 5 |
| undo insert near middle | 44.3 | 41.5 | 54.2 | 44.9 | 2 of 5 |
| redo insert near middle | 49.6 | 52 | 62.1 | 57.1 | 2 of 5 |
| insert near end | 49.9 | 55.2 | 57.6 | 59.9 | 2 of 5 |
| undo insert near end | 40.5 | 39.5 | 44.5 | 43.3 | 2 of 5 |
| redo insert near end | 44 | 47.1 | 53.1 | 52 | 3 of 5 |
| sustained typing | 4.9 | 4.3 | 14.5 | 15.8 | 3 of 5 |
| scroll | 14.6 | 15.8 | 28 | 26.8 | 2 of 5 |
| open Writer | 121.2 | 121.8 | 180.6 | 176.4 | 1 of 5 |
| return to Split | 131.6 | 134.1 | 147.1 | 147.5 | 2 of 5 |
| delete every beat | 35.8 | 31.4 | 44.1 | 42.8 | 4 of 5 |
| undo the delete | 193 | 170.9 | 211.2 | 197.3 | 5 of 5 |

In every untimed insertion probe, existing gutters replaced fell from 10, 18 and 1 near the start, middle and end to zero at all three positions. Section-total lookups fell from ten to one. Both builds rebuilt the timeline twice per insertion. Collected JavaScript heap after load went from 22.53 to 21.23 MiB and after typing from 24.98 to 23.77 MiB. These readings exclude native DOM and desktop process memory.

Timing is inconclusive. Insertion near the middle improved in four pairs but fell short of the proposed 15% target. Start and end medians increased and need a quiet rerun before release. All five pairs are included. Other work overlapped this run. CPU use was 95% just after the fifth base run and 92% just before the fifth changed run. Available memory at the start of those two runs was 2.1 and 3.1 GB, compared with 9.7 and 10 GB in pair one. No base-against-base noise estimate was taken. Defer the speed claim until the same workloads can run without competing measurements.

An earlier five-pair comparison on the unsectioned large fixture compared 46da415e to f3feaef0, before the open-menu fallback and section changes. Insertion near the start fell from 199.8 to 122.4 ms in the median and improved in every pair. Base ran first every time and other checks overlapped. The original bulk undo increase from 447.9 to 475.9 ms did not reproduce in a separate 12-sample-per-build exercise on a 300-beat document with the combined edits (379.0 versus 378.4 ms). Keep these separate from the mixed fixture.

Of 22 focused browser suites, 18 passed, including 1332 after a peer connection timeout on its first parallel run. Suites 67, 78, 104 and 288 had the same failures on the original build, covering production-index counts, comment anchors, runtime totals and status effects. These remain open. No assertions changed.

## Incremental timeline updates, 2026-12-19

Measured on the Windows PC above with the timeline visible. Base is `c0da534a3` and the change is `a8df6e821`. The change keeps a timeline block when its beat survives an edit, and moves, renumbers or relabels it in place. It replaces a block when its status, text or B-roll count changes. It rebuilds every block when the order changes, when the page does not match what it last drew, or when more than half the blocks are new or gone.

At 1000 beats the base built all the blocks twice per insertion, about 472 KB of HTML each time, and once for an undo or a status change. The original mixed probe counted mutations that added blocks. These fell from two to one per insertion and from one to none per undo. A single added block counted the same as replacing the entire timeline. The corrected probe counts added and removed blocks separately and only records a full rebuild when one mutation replaces all existing blocks.

Five untraced rounds with `tools/perf-split.mjs --variants full`, alternating which build went first. Each cell is the median in milliseconds.

| Operation | 300 base | 300 changed | Faster pairs | 1000 base | 1000 changed | Faster pairs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| open | 344.6 | 313.5 | 4 of 5 | 1047.2 | 968.5 | 4 of 5 |
| insert near start | 74.5 | 59.0 | 5 of 5 | 246.1 | 163.4 | 5 of 5 |
| insert near middle | 65.6 | 54.9 | 5 of 5 | 189.1 | 135.8 | 5 of 5 |
| insert near end | 63.2 | 41.4 | 5 of 5 | 168.2 | 131.5 | 4 of 5 |
| undo near start | 54.6 | 42.2 | 4 of 5 | 170.1 | 164.9 | 4 of 5 |
| undo near middle | 39.7 | 37.9 | 5 of 5 | 127.0 | 116.9 | 5 of 5 |
| undo near end | 37.2 | 32.1 | 5 of 5 | 123.1 | 104.8 | 5 of 5 |
| change status | 15.9 | 10.3 | 5 of 5 | 50.3 | 28.1 | 5 of 5 |
| typing | 3.3 | 3.0 | 3 of 5 | 6.0 | 6.4 | 3 of 5 |
| scroll jump | 9.7 | 6.4 | 4 of 5 | 9.5 | 9.3 | 3 of 5 |
| resize | 20.4 | 18.4 | 4 of 5 | 66.9 | 79.4 | 1 of 5 |
| return to Split | 124.8 | 129.3 | 2 of 5 | 465.1 | 462.8 | 3 of 5 |

In a two-round trace at 1000 beats, a middle insertion fell from 196.5 to 131.2 ms: script 84.6 to 57.7, style 67.0 to 36.8 and layout 14.6 to 7.4. The remaining timeline cost is mostly geometry. An insertion changes the scale, so every block moves.

`node tools/perf-ab.mjs c0da534a3 a8df6e821 --only large,mixed --rounds 5` agreed on insertion: 84.3 to 64.5 ms on the large fixture, and 20 to 32% lower on the mixed one. Typing was flat there and on `short,long`.

### Slower readings

- **Undoing the deletion of every beat:** the large fixture read 226.8 to 291.1 ms, slower in all five pairs, with one sample per run. It did not repeat in an alternating run of 30 samples per build on a 300-beat script, which read 216.0 and 220.6 ms, or 229.7 and 230.7 ms with garbage collected before each sample. This path uses the full rebuild in both builds. The original reading is unexplained.
- **Resizing at 1000 beats:** the table's increase did not repeat in 72 samples per build, which read 67.8 and 65.3 ms. With garbage collected before each sample it read 68.0 and 86.9 ms. A collection landed inside 45 changed samples and 19 base samples. Samples without one read 66.4 and 64.6 ms. Why collections land there more often is not established.
- **Mixed fixture:** deleting every beat read 9.5% slower and undoing it 6.3% slower, in four and three of five pairs. The isolated run read 25.9 and 26.2 ms for the deletion.

Return to Split does not improve, because it rebuilds no blocks. Its largest single cost is writing `--topbar-height` on the root element, which restyles the whole page. Moving that write to the body is a separate change.

### Timeline and top bar together

The third build in the same five alternating rounds combined the timeline patch with the top-bar height change in `86513d752`. The scrollbar button inherits the measured height from the body. Setting it there avoids a page-wide style update. The benchmark ran before the separate verification fixes were merged. These are medians of untraced run medians, in ms, with the timeline visible.

| Operation | 300 base | 300 both | 1,000 base | 1,000 both |
| --- | ---: | ---: | ---: | ---: |
| Insert at start | 74.5 | 62.8 | 246.1 | 174.0 |
| Insert in middle | 65.6 | 49.4 | 189.1 | 145.4 |
| Insert at end | 63.2 | 44.4 | 168.2 | 120.7 |
| Undo in middle | 39.7 | 37.6 | 127.0 | 127.1 |
| Status change | 15.9 | 10.2 | 50.3 | 26.0 |
| Typing | 3.3 | 3.2 | 6.0 | 6.3 |
| Resize | 20.4 | 20.2 | 66.9 | 74.9 |
| Return to Split | 124.8 | 73.6 | 465.1 | 252.0 |

At both sizes, middle insertion, status changes and returning to Split improved in all five pairs. Resize at 1,000 beats was slower in all five pairs. The isolated resize rerun above covered the timeline patch alone. It does not clear the combined change. Recheck resize and bulk undo before release.

## Desktop window dragging, 2026-12-19

The comparison used Edge 159 at 900 px tall, one untraced round of the full view at each size, with three simulated drags from 1400 to 1180 px and back. The earlier build was 7ff5b5060. The new build holds distant rows at their existing width during the drag, skips gutter isolation while they are held and skips scroll compensation when no earlier rows need rewrapping. CPU use before the runs was 5?6%. Both builds reached the same geometry at seven widths.

| Median, ms | 300 before | 300 after | 1000 before | 1000 after |
| --- | ---: | ---: | ---: | ---: |
| Frame interval during drag | 16.7 | 16.7 | 50.0 | 16.7 |
| Per-drag p95 frame interval | 16.8 | 16.7 | 116.6 | 33.4 |
| Largest frame gap after drag | 16.8 | 16.8 | 50.1 | 66.6 |
| Final page geometry after last resize | 16.6 | 286.6 | 28.5 | 329.7 |
| Exact timeline positions after last resize | 282.7 | 286.6 | 333.6 | 329.7 |
| Isolated resize event to frame | 21.5 | 18.2 | 59.5 | 64.0 |

The existing 250 ms timeline timer now also releases the held rows. The browser keeps drawing during that delay. At 1000 beats the estimated share of missed frames during a drag fell from 68.9% to 23.4%. The isolated resize and the gap after release still need attention. One pair cannot establish the size of a regression or predict native window-manager performance.

## Fixes after 0.9.0, e76e61520 to abcbf02b0

Recorded 2026-12-21 on the Windows PC with Node 24.22.1 by `node tools/perf-ab.mjs e76e61520 abcbf02b0 --only short,long,shared --rounds 5`, with smoke.lock held by this run. Base `e76e61520` is main just before #2299; head `abcbf02b0` is main after #2301. On the typing, editing and undo path the range brings #2299 (pasted web images left out), #2300 (typing inside a link reads the marks on both sides of the caret) and #2301 (multi-beat moves guard scene headers). Machine load was not watched during the run. Limits are the ones the 2026-11-08 batch used.

### Input latency, median of 5 rounds (ms)

| Case | Base p50 | Head p50 | Base p95 | Head p95 | Limit |
| --- | --- | --- | --- | --- | --- |
| short typing | 2.5 | 2.4 | 15.8 | 15.3 | 8 |
| long typing | 2.4 | 2.9 | 16.5 | 17.4 | 8 |
| short new scene | 18.1 | 17.9 | 19 | 19.3 | 65 |
| long new scene | 21 | 21.1 | 33.9 | 34.5 | 65 |
| short undo the delete | 19.6 | 18.5 | 19.6 | 18.5 | 45 |
| long undo the delete | 37 | 41.5 | 37 | 41.5 | 70 |
| shared Split typing | 8.6 | 7.7 | 16.8 | 16.4 | |
| shared Writer typing | 8.5 | 7.9 | 17.3 | 17.1 | |

The undo rows have one key, so p95 equals p50. Every case is inside its limit. The other cases moved between -24.7% and +24.5% at p50 on base values of 0.4 to 14.8 ms. The largest rise is long undo the delete, 37 to 41.5 ms, with the head slower in all 5 rounds. Cases these fixes do not touch, such as long display preference (14.8 to 17 ms), rose by a similar share, so part of the rise is likely load on the machine rather than these changes.

## Fixes from the issue sweep, 6c7385fc9 to 396b8b6f8

Recorded 2026-12-21 on the Windows PC with Node 24.22.1 by `node tools/perf-ab.mjs 6c7385fc9 396b8b6f8 --only short,long,shared --rounds 5`, with smoke.lock held. The printed output of that run was lost, so the solo rows below were rebuilt from its raw records with the tool's own `report`, and the shared rows come from a second run with `--only shared --rounds 5`. Base `6c7385fc9` is main before the sweep's fixes; head `396b8b6f8` is main after #2332, the last of them. On the typing, editing and undo path the range brings #2315 (tags across a join), #2317 (Backspace and Delete at a Visual cell's edge), #2320 (tag renames and tags lost on paste), #2321 (links) and #2323 (paste). The CPU was 5% to 23% busy in the second before each solo round. Limits are the ones the 2026-11-08 batch used.

### Input latency after the sweep, median of 5 rounds (ms)

| Case | Base p50 | Head p50 | Base p95 | Head p95 | Limit |
| --- | --- | --- | --- | --- | --- |
| short typing | 2.4 | 2.3 | 15.5 | 16.4 | 8 |
| long typing | 2.8 | 2.8 | 16 | 16.3 | 8 |
| short new scene | 17.8 | 17.7 | 24.9 | 18.6 | 65 |
| long new scene | 24.8 | 21.3 | 34.9 | 34.9 | 65 |
| short undo the delete | 18.3 | 20.5 | 18.3 | 20.5 | 45 |
| long undo the delete | 43.4 | 46.1 | 43.4 | 46.1 | 70 |
| shared Split typing | 8.7 | 9.2 | 16.6 | 16.7 | |
| shared Split Visual typing | 11.1 | 11 | 19 | 18.6 | |
| shared Writer typing | 9.2 | 9.3 | 17.3 | 17.2 | |

Every case is inside its limit. The undo rows went both ways between rounds: the head was faster in 2 of 5 on the short script and 3 of 5 on the long one. The only case with the head slower in all 5 rounds was typing spaces in an open tag in Split on the short script, 11.6 to 13.1 ms. An earlier run of the same command, stopped in round 5, saved 4 full rounds, and there the head was faster in 3 of the 4 (12.8 to 11.9 ms), so this is read as noise.

## Changes since 0.9.1, 00321312 to 66c717087

Recorded 2026-12-24 on Windows by `node tools/perf-ab.mjs v0.9.1 66c7170871bf8ba52d79732fc4dbe4211d6082a5 --only short,long,large,mixed,shared --rounds 5`. Base `v0.9.1` is `00321312`; head `66c7170871` is main during the work toward the next release.

### Input latency since 0.9.1, median of 5 runs, p50 (ms)

| Case | Base | Head |
| --- | --- | --- |
| short typing | 2.3 | 2.3 |
| long typing | 2.6 | 2.9 |
| large typing | 4.3 | 4.8 |
| mixed sustained typing | 4.0 | 3.7 |
| shared Split typing | 10.1 | 8.6 |
| shared Writer typing | 10.3 | 9.9 |
| large new scene | 68.6 | 58.9 |
| long new scene | 20.6 | 22.2 |
| long undo the delete | 39.1 | 38.6 |
| large undo the delete | 184.4 | 235.2 |
| mixed undo the delete | 133.8 | 109.5 |
| mixed open Writer | 43.9 | 43.2 |
| mixed return to Split | 50.4 | 49.7 |

On the large undo row the head was slower in 4 of 5 rounds, with a wide spread on both sides, and the result is not settled. In round order the base runs were 171.6, 173.1, 249.6, 184.4 and 197.3 ms, and the head runs 171.8, 255.8, 180.8, 235.2 and 271.0 ms.

### Opening a file and heap after load

Opening a file was slower at the head: large 90.7 to 165.5 ms and mixed 53.6 to 78.5 ms. The slowdown was real, and #2648 removed it. On a second computer large took 220 ms on 0.9.1, 375 ms at `66c717087` and 213 ms with #2648, and mixed took 134 ms on 0.9.1 and 133 ms with #2648.

Heap after load grew from 21.69 to 22.53 MiB on large and from 16.97 to 17.72 MiB on mixed. The cause has not been found.

## Comparing two commits

Run `node tools/perf-ab.mjs <base> [head] --only short,long --rounds 3` with dependencies installed. Head defaults to the committed `HEAD`; uncommitted changes are excluded. `--only` accepts the recorder's fixtures (`short,long,images` by default; `large` and `mixed` when named). Odd rounds run base then head and even rounds head then base, one browser at a time. Records made before 2026-12-19 ran base first in every round. Run nothing else on the machine during a comparison. The wrapper creates two detached worktrees under the system temporary directory, links this checkout's installed `node_modules`, builds each with `node build.mjs --test` (or a plain build when the old build script lacks `--test`, reported in the output), and copies the selected head's tools and browser driver helpers into the base tree before measuring. Both builds therefore use the head's recorder and helpers. A standalone `node tools/perf-record.mjs` also builds the test variant before measuring, with the same fallback for older build scripts. Use compatible installed dependencies for the two commits; no install or network access is performed.

Add `shared` to `--only` to compare Split and Writer typing with two editors connected to a local relay. Add `shared-long` to measure both views on 300 beats while a peer moves between beats. Run `node tools/run-presence-browser.mjs` after a test build to check presence with the same two-client fixture.

For a change to how beats are drawn, use `node tools/perf-ab.mjs <base> <head> --only large,mixed --rounds 5 --raw <folder>`. `large` is the long demo ten times over, with no scene headers. `mixed` is a fixed 300-beat script in ten named scenes, two of them folded, with set and estimated lengths, pictures, galleries and links. It times one insert, undo and redo near the start, middle and end, sustained typing, scrolling, opening the Writer, returning to Split, and bulk delete and undo. Every edit also checks the document, the beats and labels on screen, and the caret after an insert; a failed check fails the run, so no timing comes from a wrong result. The scroll case checks where a beat appears on screen instead of the page offset, because the browser adjusts the offset when a beat above changes height.

After its timed cases, `mixed` repeats an insert and its undo at each place with counters on and lists the work each caused: gutters built and replaced, labels changed, cells replaced, timeline blocks added and removed, full timeline rebuilds, scene total lookups, and the controls and elements in the script. These are counts, not limits. The limits belong in the app's own tests.

`--raw <folder>` keeps each run's full record, with its conditions and machine load. To estimate noise, compare a commit with itself.

The first Markdown table lists median p50 and p95, percentage changes from base (positive is slower), every run's p50 then p95 in round order, in milliseconds, and the number of rounds in which the head's p50 was lower. A second table lists long tasks, open times, the collected JS heap and the render work, leaving out readings that are zero in every run. Even run counts average the middle two values. Export and image cases supply only a median, shown in the p50 columns with p95 unavailable; a zero base also has no percentage change. Scratch worktrees are removed on completion or failure. Set `TEMP`/`TMP` to a writable path without spaces on Windows, and `PERF_PORT_BASE` to an unused port if needed (the driver also uses that port plus 1000).
