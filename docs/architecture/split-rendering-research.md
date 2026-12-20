# Split view rendering research

Where Split's time goes at 300 and 1000 beats, and what browser rendering containment would save and break. Nothing here ships: the prototype is a style the test harness adds to the page.

**These results are preliminary.** The measured app is `3a26c1afd`, before performance plan phases 3 to 5. Measure again once those are integrated.

## Integrated timeline check

The combined local build at `bd7aceb6b` includes the controls, desktop and undo work on top of `0dc18e750`. On 2026-12-19, three traced rounds per size compared the full view against a diagnostic style hiding the rundown. Machine load was 5 to 9% before the runs. Each value is the median of the three run medians in milliseconds.

| Operation | 300 full | 300 hidden | 1,000 full | 1,000 hidden |
| --- | ---: | ---: | ---: | ---: |
| Insert in middle | 61.0 | 37.2 | 176.3 | 104.3 |
| Undo in middle | 42.5 | 29.1 | 132.3 | 85.6 |
| Change status | 18.0 | 8.8 | 53.7 | 22.4 |
| Return to Split | 124.0 | 61.2 | 459.6 | 226.1 |

The timeline remains a worthwhile target. At 1,000 beats, the middle insertion spent 57.5 ms on style with the timeline visible and 22.9 ms with it hidden. Script time fell from 77.9 to 56.3 ms. Typing was similar at 6.9 and 7.3 ms. The hidden variant removes the timeline from layout and can skip its rendering work. These differences do not predict the gain from an incremental update. Measure block replacement and geometry separately before changing either. Keep the timeline visible in production.

Reproduce after a test build with `node tools/perf-split.mjs <out-dir> --variants full,no-timeline --rounds 3`. The containment and accessibility findings below are from the earlier build. The integrated check did not enable containment or windowing.

The incremental update that followed is measured in the [performance record](performance-record.md#incremental-timeline-updates-2026-12-19). At 1,000 beats it lowers a middle insertion by 28% and a status change by 44%. Return to Split is unchanged, because that step rebuilds no blocks.

## Recommendation

Do not ship containment, and do not start windowing.

- **It breaks working features.** Offscreen beats leave the accessibility tree, comment numbers restart in every row, Find scrolls to the wrong place, and drag autoscroll misbehaves.
- **It helps edits least where they cost most.** Inserting a beat in the middle gets 10% faster at 300 beats and no faster at 1000. The plan asks for 15%.
- **Smooth scrolling gets slower,** in every pair at both sizes.
- **The timeline is the better target.** Hiding it saves more on inserting, undoing and changing a status than containment does, with no change to the rows.

Containment does clearly help returning to Split, resizing and opening a script. If those become the priority, the failures under Correctness have to be solved first.

## Method

- `tools/split-lab.mjs` builds the script: 25 beats to a scene, varied text lengths, pictures in four shapes, galleries, links and comments. It also serves the app and drives a headless browser.
- `tools/perf-split.mjs` times each operation and checks the content, caret and undo result after it.
- `tools/split-parity.mjs` compares behaviour with and without containment.

| Variant | What the harness changes |
| --- | --- |
| full | Nothing |
| contain | `content-visibility: auto` on each row, with a 150 px remembered size. The focused row, an open beat menu and a row being tagged stay fully rendered |
| no-timeline | Hides the timeline, so the app skips rebuilding it |
| contain-no-timeline | Both |
| folded | Folds every scene but one, so the app leaves the other rows out of the page. This stands in for the most windowing could save |

Latency runs from the key press or call until the task after the next frame. Untraced runs give the latencies to quote. Traced runs give the split by cost, and tracing adds some time of its own.

```
node build.mjs --test
node tools/perf-split.mjs <out-dir> --variants full,contain --no-trace
node tools/perf-split.mjs <out-dir> --rounds 3
node tools/split-parity.mjs <out-dir>
```

Conditions: 2026-12-19, Windows 11, Ryzen 9 9950X3D2, 31 GB, Node 24.22.1, headless Edge at 1400x900. No other measured work was running, and the machine was 4 to 11% busy before each run.

## Latency

Median of five paired rounds, untraced, in ms. "Better" counts the pairs in which containment was faster.

| Operation | 300 full | 300 contain | Change | Better | 1000 full | 1000 contain | Change | Better |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Open | 343.3 | 260.1 | -24% | 5/5 | 1090.7 | 823.4 | -25% | 5/5 |
| Insert at start | 77.6 | 62.7 | -19% | 4/5 | 253.6 | 197.0 | -22% | 5/5 |
| Insert in middle | 59.7 | 53.9 | -10% | 5/5 | 207.5 | 211.7 | +2% | 3/5 |
| Insert at end | 56.0 | 52.7 | -6% | 4/5 | 200.3 | 187.2 | -7% | 4/5 |
| Undo at start | 54.9 | 42.9 | -22% | 5/5 | 192.2 | 138.8 | -28% | 5/5 |
| Undo in middle | 44.4 | 36.4 | -18% | 5/5 | 164.3 | 135.5 | -18% | 5/5 |
| Undo at end | 40.6 | 35.6 | -12% | 5/5 | 155.1 | 127.6 | -18% | 5/5 |
| Change status | 19.7 | 17.1 | -13% | 5/5 | 61.4 | 49.4 | -20% | 5/5 |
| Type a character | 3.5 | 2.8 | -20% | 5/5 | 6.6 | 4.6 | -30% | 5/5 |
| Jump to a far beat | 7.4 | 3.1 | -58% | 5/5 | 10.6 | 9.0 | -15% | 5/5 |
| Smooth scroll, per frame | 16.8 | 17.8 | +6% | 0/5 | 16.7 | 19.4 | +16% | 0/5 |
| Resize | 21.1 | 10.1 | -52% | 5/5 | 74.0 | 27.1 | -63% | 5/5 |
| Return to Split | 131.3 | 64.6 | -51% | 5/5 | 474.0 | 200.4 | -58% | 5/5 |

The far jump at 1000 beats is not a real gain: containment adds about 17 ms of work after the measured frame.

## Where the time goes

Full variant, median of three traced rounds, in ms. "Forced" is style and layout the app's script triggered early, and is already counted in those columns. "After" is work that follows the measured frame.

| Beats | Operation | Latency | Script | Style | Layout | Paint | Other | Forced | After |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 300 | Insert in middle | 61.4 | 29.4 | 19.4 | 3.8 | 6.8 | 4.8 | 22.9 | 8.0 |
| 300 | Change status | 24.0 | 9.3 | 8.7 | 2.1 | 2.8 | 1.0 | 3.4 | 8.4 |
| 300 | Return to Split | 130.1 | 17.0 | 66.3 | 16.0 | 27.7 | 4.1 | 81.5 | 37.3 |
| 1000 | Insert in middle | 220.9 | 101.3 | 63.1 | 12.7 | 20.0 | 21.7 | 76.0 | 18.0 |
| 1000 | Undo in middle | 167.3 | 73.7 | 52.4 | 9.4 | 20.7 | 9.8 | 54.1 | 15.8 |
| 1000 | Change status | 63.8 | 22.9 | 26.0 | 5.6 | 7.1 | 2.2 | 9.4 | 27.2 |
| 1000 | Return to Split | 457.8 | 70.1 | 215.0 | 53.8 | 102.0 | 15.5 | 266.1 | 104.2 |

Columns are separate medians, so they do not add up exactly.

Traced latency with each cost removed, in ms:

| Beats | Operation | full | contain | no-timeline | contain-no-timeline | folded |
| --- | --- | --- | --- | --- | --- | --- |
| 300 | Insert in middle | 61.4 | 56.4 | 41.6 | 36.5 | 53.6 |
| 300 | Undo in middle | 48.1 | 38.1 | 36.1 | 26.8 | 32.4 |
| 300 | Change status | 24.0 | 17.8 | 10.9 | 9.1 | 14.2 |
| 300 | Return to Split | 130.1 | 64.6 | 69.8 | 40.9 | 47.2 |
| 1000 | Insert in middle | 220.9 | 189.8 | 153.6 | 117.0 | 132.3 |
| 1000 | Undo in middle | 167.3 | 137.2 | 121.5 | 93.7 | 74.1 |
| 1000 | Change status | 63.8 | 50.0 | 31.8 | 19.9 | 35.0 |
| 1000 | Return to Split | 457.8 | 203.9 | 256.7 | 129.3 | 122.7 |

- **Timeline:** hiding it removes 67 ms of a 221 ms insert at 1000 beats, and half of a status change. Part of that is its script. The rest is the style and layout forced when `renderRundown` and `paintRowTimes` read a width after writing to the page.
- **Script:** containment leaves it alone, at about 100 ms for an insert at 1000 beats.
- **Offscreen rows:** containment saves 31 ms on that same traced insert, but the untraced runs show no gain.
- **Windowing:** the folded variant saves 13% on a middle insert at 300 beats and 40% at 1000. The timeline still covers every beat, so windowing would not remove its cost.
- **The 50 ms goal:** at 300 beats, a middle insert is under 50 ms with the timeline's work gone and containment off. Hiding the timeline is a limit, not a design, so a real fix will save less.

## Correctness

`tools/split-parity.mjs` at 300 beats, and 97 Split-related browser suites on a throwaway build with the containment style added.

What containment breaks:

| Area | Normal | With containment |
| --- | --- | --- |
| Accessibility tree | 600 of 600 cells | 40 of 600. An offscreen beat is missing from the tree |
| Comment numbers | Comments 10 and 21 show 10 and 21 | Both show 1, because each row restarts the count |
| Find in Splitpage | Suite 1403 passes 4 of 4 runs | Fails 4 of 4: the next match ends 425 px too high, above the visible area |
| Autoscroll while dragging | Suite 33 passes 4 of 4 runs | Fails 4 of 4: the page is not where it stopped |
| Dragging across beats to select them | Suite 190 fails the same 5 checks in 4 of 4 runs | 12 more checks fail in 3 of 4 runs. The plain three-beat drag in the parity tool still works |
| Page text read by script (`innerText`) | 300 beats | 11 beats |
| Page height while scrolling | Steady | Changes as rows are measured |

Minor differences: text moves by up to a pixel, text read from a native selection is one character shorter with every beat present, and a timeline click lands one pixel away.

The same in both at 300 beats:

- Jumping to unseen beats, and scrolling up without jumps.
- The browser's text search (`window.find`).
- Copying every beat, from a synthetic copy event.
- Input-method composition while scrolled away, with focus kept.
- Tab order over 80 stops, the beat menu and the format bar.
- Dragging a beat and undoing it.
- Caret position in an unseen beat. This is the measurement remote carets use, not a two-person test.
- Printing the page (59 pages), and complete Splitpage, Markdown and HTML exports.

The suites prove less than their number suggests. With containment 66 of 97 passed. Of the 31 that did not, 29 also fail or time out on the normal build with this runner and Edge. The cause is not known, and those suites cannot clear containment.

A real Ctrl+C with beats selected closes the page connection in this headless setup, on the normal build too. Whether that can happen outside the harness was not checked.

## Limits

- Drawing was done in software, with no graphics card. Real scrolling and paint costs will differ.
- The accessibility result comes from the browser's accessibility tree, not from a screen reader.

## Deferred

- Measure again after phases 3 to 5 are integrated.
- Find out why 29 suites fail on the normal build here, and whether Ctrl+C can close the page in normal use.
- The browser's own find bar. Only `window.find` was tested.
- A screen reader, two people editing with remote carets, phones and touch, scrolling with a graphics card, and desktop memory.
