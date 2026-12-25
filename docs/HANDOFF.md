# Splitpage — developer handoff

Written 2026-08-28, condensed 2026-09-15. For whoever (or whatever) picks this up next.

**Current status:** [ROADMAP.md](ROADMAP.md) names the current release. Start there and with the issue's latest owner decisions. Historical checks below apply to their named commits.

`docs/help.md` is the **user-facing** doc — what the features are and how to
use them, and the file `build.mjs` renders into the in-app Help page. Read it
first; this file deliberately does not repeat it.

**What's new.** A user-facing change puts a "Suggested CHANGELOG line" in its
pull request description. It does not edit `docs/help.md` or `CHANGELOG.md`:
the maintainer writes those entries together
([review.md §7](architecture/review.md#7-fixes-evidence-and-merge)).
[DEVELOPING.md](DEVELOPING.md)
holds building, releasing and the map of the tree. `README.md` introduces
the app with screenshots and download instructions.

---

## 1. Orientation

Splitpage is Adam's personal tool for scripting videos: a two-column
visual/audio editor with a teleprompter, review comments, and a production
breakdown for props/locations/cast/VFX/sound.

- **Edit `src/`, never `index.html`.** Source is `src/page.html` (shell),
  `src/styles/`, `src/seed-state.json` (demo document) and the owned folders
  (`core/`, `application/`, `adapters/`, `features/`, `bootstrap/`). `src/bootstrap/main.ts` is the bundle entry, which mounts the
  owners and features in a fixed order; `src/js/` is gone.
  `node build.mjs` bundles from `main.ts` with
  esbuild and inlines the result into `index.html`; `node build.mjs --check`
  says whether the copy on disk is in step. `node build.mjs --test` is the
  test build, which keeps the `window.__*Test` hooks and `window.__splitpageFormats` the suites and the
  desktop smoke drive; the plain build leaves them out. `index.html` is **not in the
  repository** since #80 — it is generated, it is ignored, and a fresh clone
  has none until you build one. Run `npm ci` once first — esbuild is the
  one devDependency the build needs.
- **The build writes two files, not one.** `index.html` and, since #79,
  `sw.js` — whose cache name is stamped from `VERSION`, which is what makes a
  deploy take effect on the next load instead of the one after it. `sw.js` is
  stamped in place rather than generated from `src/`, because a worker needs
  its own URL so it cannot be inlined, and `tools/package.mjs` and
  `desktop/stage.mjs` all copy the repo-root file out verbatim. `--check`
  reports on both, separately, so two stale outputs are not found one at a
  time.
- **There are two editor engines.** Solo and shared scripts open on the
  native editor, over a Yjs document. The old engine (`DocumentSession` and its
  own undo owner) runs only before the first script opens, when Format 4 is
  switched off, and when Format 4 cannot open a script.
  `src/bootstrap/wiring/session-owner.ts` holds whichever session is running.
  Parts of this file name the old engine's functions for typing, splits and
  undo. [session.md, What runs today](architecture/session.md#what-runs-today)
  has every case, and the rest of that file describes the session, the effect
  scheduler and the command shape as built.
- **The shipped app must stay one self-contained file.** Save writes
  `"<!doctype html>" + document.documentElement.outerHTML` with the document
  spliced into `#state-data` (`buildPublishHtml`, `PAGE_SHELL`). That's why
  there's an inlining build step instead of `<script src>`.
- Supporting files: `README.md` (project overview), `docs/DEVELOPING.md`
  (development setup) and `docs/help.md` (the user
  guide, and a build input — it becomes the in-app Help page), `start.mjs`
  with thin `start.bat`/`start.sh`
  wrappers (local launcher), `update.mjs` (says whether a newer release
  exists; installs nothing), `server/server.ts` (the static file server
  `start.mjs` runs),
  `tools/package.mjs` (the portable zip), `desktop/` (the Electron app and its NSIS
  installers). #75 deleted the rest of the packaging: `installer/` (the
  IExpress setup), `tools/fetch-runtime.mjs`, `start.ps1` (a third HTTP server
  implementation), `uninstall.*`, and the launcher's in-place self-update.
- Began life as a prototype, converted to standalone. Stale "the
  artifact" wording anywhere is a bug, not a quirk.

---

## 2. Running and testing it

`start.bat` serves on `http://localhost:8791`. `file://` works for editing
but disables PWA install, IndexedDB, and the microphone — test over http.

**`index.html` is not in the repository** (#80). It is generated from `src/`,
`docs/help.md` and `VERSION`, it is in `.gitignore`, and a fresh clone has
none until you build one:

```bash
npm ci                         # once: esbuild, eslint, jsdom
npm ci --prefix desktop        # once: needed for type checks and tests
npm ci --prefix collab-server  # once: needed for type checks and tests
node build.mjs                 # writes index.html, stamps sw.js from VERSION
```

Two kinds of generated file are committed, and CI fails when either is out of
step:

- `sw.js`. It cannot be inlined into the page, so it is the file you edit as
  well as the file that ships, and the build only stamps its cache name.
  Rebuild after a version bump and commit it.
- `desktop/preload.js`, `desktop/tabstrip-preload.js` and
  `desktop/tabstrip/tabstrip.js`. After editing one of their `.ts` sources, run
  `node tools/build-preload.mjs` and commit the result.

Rebuild (`node build.mjs --test`) before testing any `src/` change; a stale
`index.html` looks exactly like a change that had no effect. Which tests a
change needs, and when the full browser regression runs (milestone and
release gates), is the table in
[docs/architecture/testing.md](architecture/testing.md#what-to-run-for-which-change);
how to drive the suites, and their gotchas, is
`.claude/skills/run-splitpage-app/SKILL.md`.

On Windows the suites run under `run-tests.ps1`, which drives headless Edge
over CDP and mints its own 8-hex `$RunId` per run so two runs can share the
machine without one's orphan-process sweep killing the other's browser.

**Away from Windows**, `.claude/skills/run-splitpage-app/driver.mjs` is the
same driver in Node — same `tests/*.txt`, same commands, same `RESULT:` line —
so a `src/` change can be driven from the Linux cloud container, which has
neither PowerShell nor Edge. `tools/run-suites.mjs` runs suites through it in
parallel lanes, selected by a regex over full filenames; `driver.mjs --script`
runs one:

```bash
node build.mjs --test
node tools/run-suites.mjs ../splitpage-runs/latest '^01-core\.txt$'
node .claude/skills/run-splitpage-app/driver.mjs --script .claude/skills/run-splitpage-app/tests/01-core.txt
```

It finds Playwright's Chromium under `$PLAYWRIGHT_BROWSERS_PATH` on its own.
Google Fonts does not load there (the proxy's CA is untrusted), so the app
falls back to generic sans/mono and **width assertions can disagree with the
Windows result** — SKILL.md has the CA-pinning recipe that fixes it. Since
#57 `driver.mjs` exits 1 for a failed assertion, and for a suite that
asserted nothing at all, which is what lets CI gate on it; `driver.ps1` still
only exits non-zero for a command that throws, so read its `RESULT:` line.

**CI** (`.github/workflows/ci.yml`) classifies paths before running code checks.
Markdown prose skips them except `docs/help.md`, an app build input. Code changes
run lint, types, the dependency and comment gates, generated-file checks and
ten root test shards, on pull requests and pushes to `main`. App changes also
run core/CSP and the selected save, typing, undo, export and Writer suites.
[docs/architecture/testing.md](architecture/testing.md#ci) lists the
jobs. A separate job, `desktop-smoke`, runs `desktop/test/smoke.mjs
--only-target dev` against an Xvfb display (#89) on pull requests and pushes that touch app or desktop code — that
is where `main.ts` and the generated preloads are actually executed.
It is its own job because it launches ~60 real Electron processes — 6.3
minutes on a Windows 11 x64 machine, far longer on a slow shared runner —
which is more than everything else together. None of this is the full
regression: every suite through `tools/run-suites.mjs` on Linux and
`run-tests.ps1` on Windows, plus the packaged targets, runs at milestone and
release gates.

Since #80 CI also **produces** the app. It builds `index.html` and uploads it,
with `sw.js`, `manifest.webmanifest`, the icons, `VERSION` and `server/`, as the
`splitpage-app` artifact. The upload is the last step, so an
artifact only exists for a run whose checks all passed. Since 2026-10-31 only
push runs upload it; pull request runs do not (artifact storage quota).

**`.githooks/` is gone** (#80). It held a pre-commit hook that did two jobs:
it re-ran `build.mjs --check` against the staged tree so a commit could not
ship a stale `index.html`, and it refused any `index.html` whose `#state-data`
line was not byte-for-byte `.githooks/demo-state.json` — the guard against
saving your own script into the app's own page and pushing it to GitHub.
Untracking `index.html` retires both: there is no committed build output to
go stale, and a script saved into your local `index.html` is an ignored,
untracked file that `git add` will not pick up. `git config core.hooksPath`
is no longer part of setting this repo up.

What still needs the Windows machine: `npm run dist:win`, `verify-dist.mjs`,
NSIS, and anything touching a packaged binary — plus, inside
`desktop/test/smoke.mjs`, the packaged `dist/*-unpacked/Splitpage.exe`
targets and the one `MainWindowHandle` probe. The **dev target of the
desktop smoke suite runs anywhere** since #89, which is what matters: it is
the only thing that executes `main.ts` and `preload.js`. `build.mjs --check`,
`desktop/test/drafts.test.mjs`, `desktop/test/ipc-table.test.mjs` and
`tools/test-server.mjs` already ran anywhere before that. The running list of
what is genuinely left is `docs/WINDOWS-CHECKS.md`.

**Desktop shell:** `desktop/test/smoke.mjs` drives a real Electron window
over CDP — the only thing exercising `main.ts`/`preload.js`. Always launch
through it (`launchApp`, sets `SPLITPAGE_TEST=1` + a temp profile), never the
app directly.

```powershell
$env:PATH = "...\.cache\node-win-x64;" + $env:PATH
node test/smoke.mjs                    # dev + every packaged exe in dist/ and dist-test/
node test/smoke.mjs --only-target dev  # dev only, fastest loop
node test/smoke.mjs --only-target dev --shard 1/3  # a third of the groups, as each CI leg runs
```

The release packages in `dist/` run only the hook-free groups; the full
smoke runs on the test package in `dist-test/` (`npm run dist:win:test`,
never published). See [WINDOWS-CHECKS.md, Before you start](WINDOWS-CHECKS.md#before-you-start).

On Linux (#89) the same dev target runs for app/desktop-affecting pull requests
and pushes. It needs a display of its own and, on a first checkout, an explicit
fetch of the Electron binary — Electron 45 has no postinstall. The fetch
script selects the machine architecture, including Windows ARM64 with x64
Node running under emulation:

```bash
node build.mjs --test                    # main.ts serves index.html from APP_ROOT
cd desktop
npm ci
npm run fetch-electron
xvfb-run -a node test/smoke.mjs --only-target dev
```

The suite adds `--no-sandbox` itself, for the Linux dev target only:
`node_modules/electron/dist/chrome-sandbox` is not setuid and these
containers have no user namespaces to fall back on, so Electron will not
start without it. It is a harness launch argument and reaches nothing that
ships. Every check the platform cannot answer is printed as a `SKIP` line and
listed again under `SKIPPED (n)` at the end of the run, above the pass line —
so a thinner run never reads like a full one.

A full dev-target run took 6.3 minutes on Windows 11 x64; the ~55 minutes
first quoted here was the slow cloud container, not the suite.
`--only-group <text>` (debugging only, same spirit as `--only-target`) runs
just the groups whose registered name (`open/boot/security`, not the printed
tag `boot+security`) contains the text; it prints a banner and tags the
summary `PARTIAL RUN`, so a one-case run can never be mistaken for the suite,
and a filter that matches nothing exits 1. Launches that end with a dirty
tab are torn down with `expectForceKill` — the same 15 needed the kill on
Windows as on Linux, so it is how those cases end, not a platform quirk;
any other teardown that needs it is listed under `FORCE-KILLED (n)`.

After `npm ci` in `desktop/`, run `npm run fetch-electron` on every machine.
`desktop/electron-arch.mjs` detects native Windows ARM64 even under x64 Node
emulation; elsewhere it uses Node's architecture. Explicit `npm_config_arch`
or `ELECTRON_ARCH` overrides detection, in that order; unknown values fail.
Never run `npm run dist`/`dist:win` outside a deliberate release build.
`desktop/test/drafts.test.mjs` unit-tests `desktop/drafts.ts` directly, no
Electron. `tools/test-server.mjs` drives real `server.ts` processes.

### The test harness lies to you — suspect the test before the code

- A typing shortcut never fires: `computer.type` commits the whole string as
  one `insertText` event — type the trigger character in its own call.
- Enter/Ctrl+Z do nothing: `computer.key` often isn't recognised — dispatch a
  real `KeyboardEvent` or call `document.execCommand` directly.
- A click does nothing on the 2nd element: a stale `NodeList` — panels
  re-render and replace DOM wholesale; re-query after every action.
- A hover/transition assertion fails: `getComputedStyle` right after a class
  change returns the pre-transition value — wait past the transition.
- **The app renders nothing, throws nothing:** a pending stylesheet blocks
  every classic script after it. Seeing the topbar proves nothing — it's
  static markup. Assert on `#rows` having children.
- Focus jumps mid-batch: editing `index.html` fires a hook that opens a
  stray `file://` preview tab — close it, re-select the localhost tab.
- Microphone capture is blocked in an agent sandbox, so Follow My Voice can
  never be verified end to end there.
- `document.visibilityState` reads `"visible"` even in desktop test mode;
  check `MainWindowHandle -eq 0` instead. A CDP `Runtime.evaluate` is not a
  user gesture unless `userGesture: true`.
- A suite that passes alone but fails in the full run with an aborted CDP
  socket on its first command is orphaned browsers, not your code.

### Three techniques that make this app testable

**Load any document you like.** Copy `index.html`, splice your own JSON into
`#state-data` (what `buildPublishHtml()` does), open it — byte-for-byte a
"saved project", exercising the real load path including `migrateRows()`.

**Catch an export without a download.** Every export goes through
`deliverFile()` → `URL.createObjectURL`; hook that and guard
`HTMLAnchorElement.prototype.click` against `this.download`, then read
`await window.__caught[0].text()`. The `.docx` zip is store-only; the PDF's
content stream is uncompressed (`Tm \((.*)\) Tj` gives every drawn string —
one *word* per `Tj`).

**Drive the three-way merge.** Write `{base, mine}` into
`sessionStorage["splitpage-conflict-stash"]` and reload —
`applyStashedWork()` merges on load. Never round-trip that JSON through
PowerShell's `ConvertFrom/To-Json` (mangles non-ASCII); slice raw `"state"`
bytes instead.

---

## 3. Architecture

### 3.1 The page is the database *at boot*

`#state-data` holds the seed document from `src/seed-state.json`. That's its
whole job — **documents live in files, not copies of the app**. Save writes
`.md` (table + fenced `splitpage` data block) or `.splitpage` (that record
alone). The format codecs in `src/adapters/formats/` build and parse both; `openProjectFile()` (`src/application/transitions/local-files.ts`) dispatches
into `adoptProjectState()`, the one place a parsed project becomes *the*
document. `PAGE_SHELL`/`buildPublishHtml()` (`src/adapters/page/page-shell.ts`) exist only for Standalone HTML
export. A standalone script saves to files only. A shared script (since 0.5.0)
keeps a copy on the device and syncs through the relay in `collab-server/`:
[saving.md, Shared scripts](architecture/saving.md#shared-scripts). The older
server and collaboration features (2026-08-28 to 2026-10-28) were removed and
are unrelated to it.

### 3.2 `migrateRows()` is the only door

Everything from outside the page goes through `migrateRows(s)` — the single
choke point where untrusted input becomes trusted state. A new top-level
field must be added to `STATE_FIELDS` in `src/core/document/fields.ts`,
which drives migration and merge policy.

### 3.3 Finished tags are protected

Canonical `.tag-anchor` spans carry `contenteditable="false"`. Edit tag
temporarily opens one occurrence so its words can be selected and edited;
Done protects it again. New tags never nest, but older scripts hold nested
ones, so the model stores ordered enclosing tag marks. The temporary editing
state never enters saved HTML. Other text operations retain their tag protection rules:
[INV-03](architecture/invariants.md).

### 3.4 Tags are derived; the *registry* is not

Which beats a tag appears in is read live (`collectTags()`). Which items
are tracked at all is real storage, `state.productionTags`. A mention is
one stretch of one tag in the cell's document model (`tagsInField()`, via
`cellOf()`, #85), not one tag span: two spans of one tag side by side,
which older copies stored, are one mention, and an empty span is none —
the count a cell keeps once anything edits it (`docs/DOCUMENT-MODEL.md`
§10 step 3).
`productionEntries()` merges registry + live mentions + owner/notes/status.
It is a pure read since #84: one production index, derived lazily and kept
until its inputs change — each row's id and two fields, each registry
entry's five fields, compared rather than tracked (the `contentMemo()`
reasoning: a key that is the input cannot go stale). The badges, both
panels, the untagged scan and Tab completion all share it, so a render or an
idle refresh derives it once. A live tag missing a registry entry still
*shows*; accepted edits reconcile records through `withRecords` in
`src/application/session/document-session.ts`. Explicit healing uses
`healTagRegistry()` through a session stamp, without dirtying. `migrateRows()`
also fills missing registry entries for incoming documents. Bulk
delete must still also call `removeTag()`, or the heal puts the item back.
Selection state is UI-only, never serialised. Read the panel through
`productionEntries()`, never `collectTags()`.

### 3.5 Comment boxes share the script's event handlers

Comment composer/reply boxes use the same `.cell-editable` class as script
cells — gate script-only behaviour on `isScriptCell(cellEl)`. The writer's
paragraphs are script cells too (`isScriptCell` accepts `#writer-doc`), which
is how the writer inherits tagging/Tab/Ctrl+B/sanitising for free (§3.9).

A comment or reply box (`isDraftBox`, `src/features/editing/cell-page.ts`) is edited through
the document model like a script cell — `throughModel` in `src/features/rows/render.ts` sends
a format, a link or Enter to `editCell` or `editDraft` — but it is not the
document: its pictures and video cards ride through the model as
placeholder characters, and Ctrl+Z there is the box's own history, never the
document's and never the browser's (invariant #55). No edit uses
`execCommand` any more.

### 3.6 The merge was dormant for months — now it runs

The merge is three-way: `(baseState, state, theirs)`. **`baseState` must be
exactly what the other side last confirmed** — any new save path sets it to
what it successfully wrote, nothing else. Since #72 the
merge paths do not write it themselves: `applyMerge()` (`src/bootstrap/wiring/document-merge.ts`) is the
one orchestration — snapshot, undo point, `baseState`, autosave, chips,
toast — and the only writer of `baseState` on a merge; since #96 that
includes the boot stash and the crash-draft file merge, the latter storing
its undo point before it opens the file and passing it as `undoPointKept`
(the undo point is on disk before the merge is on screen).
Every other write is "adopt what the other side just confirmed" after a
successful write or open (or `null`: no ancestor), and goes through
`setBaseState(next, why)` next to it, each call with its reason — so
`setBaseState(next, why)` (`src/application/session/session-merge.ts`) is the one writer of the base, called through `applyMerge`. `reportMerge(result, {alreadySaved:true})`
avoids re-queuing an autosave for a mid-save merge.

### 3.8 Untagged mentions are painted, never wrapped

`scanUntaggedMentions()` finds registry items written as plain text, painted
via `CSS.highlights.set()` over live `Range`s — never a span (would dirty the
file, land on undo). `buildUntaggedIndex()` breaks same-name ties with
`tagCompletionBeats()`. One alternation regex for the whole registry,
longest-name-first, word boundaries **inside** the pattern
(lookarounds, `\p{L}`/`\p{N}`, wrapped in try/catch with an ASCII fallback) —
checking neighbours after the match breaks on rejected longest-first
alternatives and accented names. The offer re-checks
`String(s.range) !== s.text` before accepting (a live Range can grow).
Accepting is a model edit of the cell (`tagTextRange`). Tab is shared with the
completion ghost, which wins outright. Visual column only, deliberately.

### 3.9 The writer edits rows, it does not import a document

Paragraphs derive from the saved beat flags and implicit scene boundaries.
`flowOf` supplies headings and paragraphs to one narration host; beat spans
retain their row identity, with no second document or import step. On the old
engine the browser's own input syncs one beat, structural operations run
through `flowCommand`, and the session reconciles comments and records the
directed before and after selection. On the native editor
`src/bootstrap/wiring/native-shared-input.ts` takes the input instead. Full
repaints map incoming changes through the shared text
selection logic; paint, undo and stale-screen guards prevent stale text
from being written back during focus changes.

The writer now has one editing host and a range over beat and heading
positions. Enter starts a beat, a second Enter starts a paragraph, and
Shift+Enter inserts a line break. Alt+Enter has no writer action. Alt+Backspace
or Join combines visuals and pictures and retains the higher status. The
Visual box and numbered ticks replace the old gutter modes. Text size
(`--wr-font`) remains a reader preference, with a 16px floor.
Narration exports mirror this outward: one paragraph per row, read back by
`splitImportText()` in paragraph mode.

### 3.10 Field splits and writer structure use the same text primitives

Alt+Enter in `#rows` splits the focused field at the caret, leaving the
other column untouched on the original row. `splitField(cellEl)` in `src/features/rows/beats.ts`
reads `field` off `data-field` and runs `splitBeatCommand`. The native editor
takes Alt+Enter itself (`split` in `native-shared-input.ts`). The writer's
flow commands implement its beat and paragraph decisions using the same
text primitives. A split operates on the cell's model (#85): the caret as a
model position (`cellSelection`), a selection deleted first, `splitCell`,
each half written back with `toHtml`, the comments re-pointed by the
session's reconciliation (invariant #18) — one undo entry. A cell still holding a picture
(pasted before design D7) is split through the model as well: a picture is one atom, so the split is a text cut (INV-10 in [invariants.md](architecture/invariants.md)). Alt+Enter has no action in the writer.

`keepCaretInView(cellEl)` is a near-always-no-op scroll (only fires outside a
32px viewport margin), and then moves only until the caret sits on the margin
(`caretScrollAmount` in `src/features/editing/caret-scroll.ts`). When the page
scrolls, the top margin starts 32px under the sticky top bar (`chromeBottom`).
It scrolls at once, so the typed tag list is placed after it, and
`scrolledToCaret` lets that list ignore this one scroll, within its frame, while
any other scroll still closes it.
**Scroll to the caret's own rect, never the cell's**
— `scrollIntoView({block:"center"})` centres the *element*, which can leave
the caret off-screen on a cell taller than the viewport. Walks the nearest
scrolling ancestor (`#writer-doc` scrolls `.writer-scroll`, not `window`).

### 3.11 A comment card is its own "jump to text" control

`.comment-card.is-jumpable` resolves clicks to `jumpToAnchor()` unless on
`.reply-composer`, an `<a>`, or a button, gated on
`window.getSelection().isCollapsed` so finishing a drag-select never also
fires a jump. `commentPositionCompare()` (row index, Visual-before-Audio,
post time) is the shared comparator the export appendix always uses,
independent of the panel's live sort mode (`commentLastActivity()`, where a
reply counts as activity) — a reader preference in `localStorage`, not part
of the document.

### 3.12 Gear is a category, and its panel is not a second copy of anything

Adding Gear was one `TAG_CATEGORIES` entry, one `TAG_SHORTCUTS` entry, and
one matching `.tag-anchor[data-tag-cat="gear"]` CSS rule (invariant 14;
since #143 also its `--tag-gear` tokens) —
everything else already iterates `TAG_CATEGORIES` generically. `#gear-panel`
reuses `tagEntityHtml()` cards filtered by `gearEntries()`.
**`wireTagEntityContainer(id)`** is `#production-panel`'s event wiring
pulled out so `#gear-panel` gets it by a second call; **`renderProduction()`**
is a two-line dispatcher so every existing call site refreshes both panels
for free. `applyGearQuickAdd()` diffs the textarea against `gearEntries()`:
a new line registers a tag (orphaned from creation); a removed line deletes
the registry entry only if already orphaned (a live one self-heals back,
§3.4). The packing list prints through `buildPackingListPrintPage(catId)`
(`src/adapters/formats/list-print.ts`), on the same print-page shell as the
script ([print-layout.md](architecture/print-layout.md)).

A harness gotcha, not an app bug: renaming a live tag via a panel opened
with `jsclick` right after typing can look like registry corruption —
`jsclick` never blurs the focused cell, so its stale, detached node's
blur/focusout fires after `render()` and syncs stale content back over a
correct rename. Fix: blur before `jsclick`.

### 3.13 The desktop shell

`desktop/main.ts` + generated `desktop/preload.js` (Electron 45 + electron-builder 26)
turn the web app into a native Windows app; optional shell. Since the
2026-09-14 tabs build it manages **multiple windows, each with multiple
tabs**.

- Page loads from `splitpage://app`, not `http://localhost:<port>/`, so
  origin-keyed storage survives port changes. `splitpage://tabstrip` is a
  second privileged origin for the title-bar strip, own preload, own
  allowlist, no file/draft/history bridge methods (#43).
- `preload.js` exposes `window.splitpageDesktop` only on `splitpage://app`;
  every `ipcMain` handler re-checks the sender frame (`isTrustedSender` /
  `isTrustedTabStripSender` in `ipc-setup.ts`). Renderer never
  sends file paths to main (#34) — main keeps an id → path registry; writes
  are atomic (temp+rename).
- `createTabWindow` (`main.ts:985`) makes a `BrowserWindow` whose primary
  view loads the tab strip; each tab is a `WebContentsView` from
  `createTab(windowId, opts)` (`main.ts:1104`). `tabId`/`windowId` are
  32-hex, validated at every trust boundary (#42), stable across tear-off
  and relaunch, and double as the crash-draft folder name (§4). A crashed
  tab closes with no prompt, reports `dirty: false` regardless of the
  page's last word.
- Opening a document funnels through `splitpage:route-open` →
  `'this-tab' | 'other-tab' | 'new-tab'` — same logic for argv,
  second-instance hand-off, and macOS `open-file`.
- **Close/quit authority is per tab and per window; a quit asks at most one
  dialog** (#44). `unsaved(tab) = tab.dirty || drafts.isHeld(tab.id)`. One
  unsaved tab: 2-button dialog. Window close/quit with 2+ unsaved tabs: one
  3-button dialog listing every title. `session-end` asks nothing.
- Session restore: `<userData>/desktop-state.json` v2 — windows, bounds,
  tabs, each tab's *source*, no docId, no draft id; one serialized write
  queue, frozen once quit begins. `splitpage:tab-boot-sync` (sendSync,
  resolves before page boot) returns `{tabId, windowId, launchIntent:{type},
  hadPriorSession, hasDraftToRestore}` — no path, no server doc id (#34
  again). Crash reload/loop guard: twice per 60s per tab, third crash
  leaves it `crashed`, no reload, no prompt. An inactive file tab known to
  have no draft is restored with `view: null` and gets its page when shown
  ([desktop-build.md](architecture/desktop-build.md)).
- **No white frame before a page paints** (#214): every tab's
  `WebContentsView` gets `setBackgroundColor(backgroundColorForTheme())`
  in `createTabView()` before it loads, and `nativeTheme`'s `updated` handler
  repaints every view as well as every window. `<userData>/theme.json`
  (`{"theme":"system"|"light"|"dark"}`, written by `splitpage:set-theme`)
  sets `nativeTheme.themeSource` before the first window, so a launch with
  Settings ▸ Theme differing from the OS starts in the right colours.
- **Crash-safe drafts** (`desktop/drafts.ts`, plain CommonJS) live under
  `<userData>/drafts/<tabId>/`: two-generation writes, `base-<sha12>.json`,
  `session.json`. Write is fsync then one sync tick renaming
  current→previous, tmp→current. **Hold/discard ordering is load-bearing**
  (#40): a tab with `hasDraftToRestore` is `hold()`-ed immediately;
  `write()` on a held tab returns `HELD`, touches nothing; released only by
  `splitpage:draft-restore-done` or an explicit user decision — never
  crash/kill/session-end/quit. `buildDraftHeader` (`main.ts:300`) is built
  only by main from allowlisted scalar fields, never a PIN/token (#29).
- **The browser keeps no drafts.** Crash-safe drafts are desktop-only. The
  browser draft store, its writer and its Web Lock were removed with the
  last server leftovers; a browser draft a former server document left in
  IndexedDB is no longer read.
- **Desktop version history** (#83, `main.ts` §8b): one
  `shared/history-store.ts` (the store the browser runs too; policy from
  `shared/history-policy.ts`) over `desktop/history-fs-backend.ts`, both
  made once in `whenReady` before `registerIpc`. `<userData>/history/`:
  `FORMAT` `"2"` (higher → read-only), `index.json` + `index.prev.json`
  (every bucket in one index, two durable generations; a torn current
  falls back to prev and is kept as `.corrupt-<ts>`), `bodies/` (a
  `createBlobStore` folder of its own, content-addressed, refcounted by
  the index; a dropped body waits in the index's `trash` and is unlinked only
  after the next generation is durable, because `index.prev.json` still names
  it. On a full disk `tx.reclaim()` writes that next generation at once, with
  the same versions, and then unlinks what waits: neither index names it any
  more). Body before index; no fsck — a missing body drops its entries
  on read. Ids validated in renderer and main (#38); the renderer names
  only `(docId, snapshot id)`. Per-tab holds (`historyHolds`, dropped in
  `forgetTab`) join every eviction. **Channels** (six since #83 step 4,
  all `invoke`, app origin, table in `desktop/ipc-channels.ts`):
  `history-put(docId|null, meta, stateJson, {protect?, older?, imported?})` →
  `{ok, sizeBytes, duplicate, evicted, overCap}` or `{ok:false, code,
  evicted?}` — `{older:true}` (literally `true`) with a **null** docId
  writes into Older, put-if-absent with no stamp (what
  `history-import-older` was; the renderer's `importOlder` is one such put
  per entry); `{imported:true}` with a docId is an app-data import's put:
  it keeps the snapshot's own `atMs` and is not protected from the trim
  it causes; its quota retry plans the room with the import present and
  evicts nothing when that plan drops the import; `history-list(docId|null)` → `{entries, older,
  olderExpiresAt, usage}`, `usage` = `{totalBytes, capBytes, overCap,
  docCount, readOnly}` or null (what `history-usage` was; the panel always
  asked for both);
  `history-get({docId}|{older:true}, snapshotId)` (the query also carries
  the page's holds as `protect`) → `{meta, stateJson}` or null; `history-copy(from, to)` → `{ok, copied, code?}`;
  `history-touch(docId, title)` → nothing; `history-list-docs()` →
  `[{docId, title, lastOpenedAt}]`, Older excluded. Wire metas carry no
  docId (the renderer stamps it). A malformed call rejects (the renderer
  reads that as `invalid` and drops the entry); everything a retry could
  fix is a code. #83's one-time move of the v1 folder tree shipped in
  3.0.0 and was deleted in #100. Since then main deletes 3.0.0's
  `history/v1-backup/` at launch (`removeHistoryV1Backup`, fire-and-forget
  3 s after the folder opens, skipped when read-only, retried next launch
  on failure). A raw v1 `docs/`/`older/` (someone who skipped 3.0.0) is
  left dormant: never read or deleted, and a fresh index starts beside
  it. Test-mode faults:
  `SPLITPAGE_TEST_HISTORY_FAULT` = `exit-after-body`, `enospc-once`/`-always`;
  `SPLITPAGE_TEST_HISTORY_CAP_BYTES`.
- **Content-addressed blobs** (#82, `desktop/blob-store.ts`, `main.ts`
  §8c). Images leave the document state and live in `<userData>/blobs`:
  `FORMAT` (`"1"`) and `sha256/<aa>/<sha64>`, the raw bytes named by their
  own SHA-256 (`<aa>` = its first two hex digits). Plain CommonJS, no
  Electron, like `drafts.ts`. A put checks the bytes hash to the sha, writes
  `.tmp-<hex>` in the shard folder, fsyncs, renames (retrying a held target
  on Windows), then fsyncs the folder best-effort (a no-op on NTFS); a sha
  already there at the same size is `stored:false` and nothing is written.
  A get re-hashes what it read and, on a mismatch, **deletes the file** and
  answers null — the name is the checksum, so that file is provably not
  anyone's bytes, and a document file still inlines every image (#82 D1) to
  put it back. Per-sha operations are serialised, so a get that deletes a
  damaged copy cannot race a put's good one. The launch sweeps leftover
  `.tmp-*`; a `FORMAT` other than ours makes the store read-only (reads
  still work, every file is checked against its own name). Nothing else
  ever deletes (#82 D4: no GC); `list()`/`delete()` exist for a later
  collector and no channel reaches them. The store is not image-specific —
  #83 means to keep snapshot bodies there — so the image rule
  (`imageBlobRefusal`: PNG/JPEG/GIF/WebP by magic, never SVG, ≤16 MiB) is
  the **IPC door's**, exported from the same file only so main and the unit
  test share one copy. **Channels** (all `invoke`, app origin, a new
  `sha256` arg type in `ipc-channels.ts` — 64 lowercase hex):
  `blob-put(sha, bytes)` → `{ok, stored}` or `{ok:false, code}`
  (`BAD_BYTES` for a string, `EMPTY`, `TOO_LARGE`, `NOT_AN_IMAGE`,
  `HASH_MISMATCH`, `READ_ONLY`, `UNAVAILABLE`, or a write errno such as
  `ENOSPC`); `blob-get(sha)` → `{bytes, mime}` (mime sniffed from the
  bytes, never remembered from a put; a non-image answers null) or null;
  `blob-missing(shas)` → the subset not held, ≤2000 shas per call, anything
  else rejects. A store that could not be created leaves the app running:
  puts answer `UNAVAILABLE`, gets null, every sha is missing. The renderer
  side is `makeDesktopBlobBackend(bridge)` in `src/adapters/desktop/desktop-blobs.ts` (the page
  registry's `get`/`put`/`missing` interface; `put` rejects with
  `err.code`), and `makeFakeDesktopBackend({blobs:true})` fakes the three
  bridge calls for browser suites.
- **YouTube and Vimeo in the gallery** (#141, #168, `main.ts` §9e,
  `shared/video-embed.ts`). The page's policy is build.mjs's, re-served
  as a header (§10), so its `frame-src` — `'self'` plus YouTube's no-cookie
  embed and Vimeo's player — needed no second edit here; `TABSTRIP_CSP`
  keeps `frame-src 'none'`. Three things main does for it: (1)
  `splitpage:video-thumbnail(host, ref)` — typed `videoHost`
  (`youtube`|`vimeo`|`dropbox`) and `videoRef` (an 11-character YouTube id,
  Vimeo digits with `:hash`, or a Dropbox file id with `:rlkey`), never a
  URL — fetches the thumbnail with Node's fetch from the fixed hosts, no
  redirect, no cookie, no referrer, JPEG/PNG/WebP ≤ 1 MiB, answering `{ok,
  bytes, mime}` or `{ok:false, code}`. Dropbox answers with one redirect,
  followed only to `*.previews.dropboxusercontent.com/p/thumb/`; it sends no
  CORS header, so a browser tab cannot fetch it, and the link gets a
  thumbnail but no player. Its thumbnail address is undocumented: if it
  changes, the fetch fails and the tile stays plain; (2) YouTube's player refuses a request with no Referer ("Error
  153", checked server-side — confirmed with curl 2026-09-24), and a
  `splitpage://` page sends none, so `installPlayerReferer` adds
  `Referer: https://com.retrogorilla.splitpage/` (the app id, as YouTube
  asks embedding apps to) to the `…/embed/*` subframe request from one of
  this app's tabs, and to nothing else; (3) the permission handlers now
  judge by the asking frame (`details.requestingUrl`, or the origin for a
  cross-origin frame's check), so a player frame inside a tab gets no
  microphone or clipboard. Links a player opens in a new window go to the
  system browser through the existing window-open handler; frame
  navigation needs no handler of its own — `will-navigate` is the main
  frame's, and the page's `frame-src` already bounds the frame.
  `SPLITPAGE_TEST_VIDEO_BASE` (test mode only) points every host at a fake;
  `caseGalleryVideoThumbnail` in smoke.mjs uses it.
- **A dropped video file's stored path** (#259,
  [rows-video-files.md](architecture/rows-video-files.md#stored-paths-259)).
  `splitpage:video-path-open(path)` takes the path a script stores on a
  video link and opens it with `shell.openPath` only after main's own
  check (`videoPathProblem`, then `openableVideoPath` against the disk);
  the one bridge method that takes a path (INV-34). `caseGalleryVideoFile`
  in smoke.mjs drives it with a real file, refused paths and a deleted file.
- **A dropped video copied beside the script** (#259,
  [rows-video-files.md](architecture/rows-video-files.md#copies-beside-the-script-259)).
  `splitpage:bundle-file(token, job)` copies a drop's granted file into the
  `<name> files` folder of the script the tab had when the copy was accepted
  (`desktop/bundle-jobs.ts` binds it then). Save As first waits for the
  page's copies, and a running Save As copy, to finish (`beginSave`); then
  it asks "Save the files with this script?" (`splitpage:bundle-save-plan(fileId, names)`
  for the counts, `splitpage:bundle-save-choice(fileId, "copy" | "link")` for
  the answer). The old folder is the one of the script the tab held when the
  save dialog opened (`noteSaveTarget`), not of a script opened while it was
  up. A linked file missing from the old folder stops the save
  before anything is written, for either answer. For Copy files, main checks
  the names the written bytes link against the new folder as one job in the
  same queue, failing the save on a clash, then writes the script and copies
  the files in the background in that same job, reporting on
  `splitpage:bundle-carry`; until a file lands, the tab's bundled open of a
  name the job lists falls back to the old folder, and that fallback dies
  with the job. For Don't copy, the choice answer gives the old files' paths
  for the planned names; the save writes them, and the document adopts them
  as part of the save with no undo step (`relinkVideoPaths` on the native
  editor, `amendRows` on the old engine's undo owner), so
  main remembers nothing. Every Save As that retargets the document clears
  its undo and redo history at the commit, and Undo and Redo do nothing while
  that save is under way, so no undo restores a bundled name the new folder lacks.
  `splitpage:bundled-file-open(name)` opens one name after
  `resolveBundledFile`. None takes a path (INV-34). Copies publish through a temporary name, and quitting while they
  run asks Wait or Quit anyway (`close-quit.ts`). `desktop/test/bundle-ipc.test.mjs` holds the refusals and
  `caseGalleryVideoBundle` in smoke.mjs runs drop, copy, restart, open and
  Save As.
- **Any attached file** (#256,
  [rows-video-files.md](architecture/rows-video-files.md#attached-files-256)).
  The same channels take any file type except the ones `ATTACHABLE_FILE`
  (`shared/video-path.ts`) refuses: programs, scripts, shortcuts,
  installers and files without an extension. Main checks the rule itself,
  on the path it is given and again on the real path, for a grant, a token
  open, a stored path, a copy, a carry and a bundled open.
  `desktop/test/attach-ipc.test.mjs` holds the refusals and
  `caseGalleryAttachFile` in smoke.mjs runs a PDF through drop, copy,
  restart and open.
- **Moving a dropped file into the folder** (#260,
  [rows-video-files.md](architecture/rows-video-files.md#moving-into-the-folder-260)).
  `splitpage:bundle-move(token, job)` moves only the path main's session grant
  holds for a drop's token (`moveIn` in `desktop/bundle-copy.ts`, a queued job in
  `bundle-jobs.ts`): a rename on the same volume, otherwise copy, check byte for
  byte, publish, then delete the original only if it is unchanged since the
  grant. A grant is bound to its tab and records the file's stamp; one
  checkpoint (`guarded`) runs before each rename, delete and publish. A missing
  stored path falls back to the same name and size in the tab's script folder.
  `desktop/test/bundle-move.test.mjs` holds the steps and refusals.
- **Create bundle (#260).** `src/features/gallery/create-bundle.ts` inspects path links after an open, after the first landed save and from File > Create bundle…. It uses the existing bundle dialog, queue, progress panel, Hide chip and Cancel. Main validates paths with the open-path checks; Copy creates no grant, and Move requires the tab's existing file-stamped grant and reuses `moveIn`. Files already in the script's folder become bundled names; missing files stay paths. See INV-34 and `desktop/test/bundle-move.test.mjs`.
- Duplicate document-id claims reassign in memory only (§4, #36).
  `chooseDuplicateLoser(a, b)` (now `shared/doc-id-policy.ts`, #76): server
  home beats file home; birthtime is **not** consulted between two files —
  `atomicWrite` measurably moves NTFS birthtime on save — so the loser is
  decided by claim order instead. #76 deleted the `DUP_TRUST_BIRTHTIME =
  false` flag, the `stat` behind it and the deferral it forced; the verdict
  is unchanged and `src/test/doc-id-policy.test.mjs` stays as the guard against
  a birthtime rule being written back in. The reassigned tab doesn't
  dirty/autosave.
- Test mode: `SPLITPAGE_TEST=1` — window never shown/taskbarred, an
  unanswered dialog resolves Cancel, an uncaught main-process error exits
  to stderr instead of a modal. `SPLITPAGE_USER_DATA` gives a temp profile;
  `SPLITPAGE_TEST_DIALOGS` pre-answers dialogs. Test bridge:
  `__testRequestClose/Quit/CloseTab`, `__testShell(op, args)`. A page-run
  `window.close()` never fires the `BrowserWindow`'s `'close'` event —
  Chromium tears the page down without asking main; nothing in `src/`
  calls it.
- `desktop/test/smoke.mjs`: Node built-ins only, drives real window(s) over
  CDP. Covers boot/security/save/export/update plus the tabs surface,
  route-open dedupe, one-dialog-per-quit, session restore, crash
  reload/loop, duplicate-id reassignment, crash-safe drafts, the blob
  folder (#82). Runs on
  Windows and Linux since #89 — the dev target on both (under a virtual
  display on Linux), the packaged `.exe` targets on Windows only. macOS is
  written for but unrun. A check this platform cannot answer prints `SKIP`
  and is listed again in the run summary; it is never quietly dropped and
  never rewritten weaker.

### 3.14 Motion is a token layer, and `render()` stays synchronous

`src/styles/base.css` defines one motion vocabulary on `:root` — `--dur-press`,
`--dur-fast`, `--dur-enter`, `--dur-exit`, `--dur-move`, plus
`--ease-standard`/`--ease-enter`/`--ease-exit`. Every transition and
animation in the file reads from it. Add motion by reaching for a token, not
by picking a number: before this existed there were eight ad-hoc durations
and `ease` almost everywhere, and nothing matched anything else.

`prefers-reduced-motion` is handled **once**, by collapsing the movement
tokens to `0.01ms` in a single `@media` block. Near-zero rather than zero so
`transitionend`/`animationend` still fire. `--dur-flash`, `--dur-highlight`
and `--dur-pulse` are deliberately left alone: a colour flash is not
movement, and collapsing an *infinite* animation (`pp-rec-pulse`) towards
zero would spin the style engine. A component only needs its own
reduced-motion block if a duration change is not enough — dropping a
transform, or standing an effect down entirely.

Things that appear must also disappear. `[hidden]` is `display: none`, so a
keyframe animation can only ever play one way; the pattern for an exit is
`transition: … display <dur> allow-discrete` plus an `@starting-style` rule
for the entrance. Side panels, the File drawer and every `.modal-backdrop`
use it. A transition declaration outranks `!important` in the cascade, so
the global `[hidden] { display: none !important }` does not defeat it.

Present and the Writer use it too (#133, #136): each fades in over the view
it covers and back out, opacity only, on the container. Three rules keep a
fade from costing anything but pixels, and a change to either mode keeps
them:

- **`hidden` flips in the open/close call, and everything the mode needs is
  done in that call.** Keys, Play, Mirror/Flip and the Writer's caret work
  mid-arrival; the split view is painted when `closeWriter()` returns. Suites
  read `.hidden` straight after a click and must keep being right to.
- **`closeWriter()` syncs the focused paragraph (`syncFieldFromDom`) before
  anything about leaving happens** — then blurs it, then sets `inert` and
  `hidden`. A fading writer that still held the focus would go on taking
  keystrokes nobody could see. `closePrompter()` likewise stops playback,
  voice and the wake lock first. A leaving layer is `inert` with
  `pointer-events: none`, so a click during the fade reaches the view
  underneath.
- **No transform on either container.** Mirror/Flip are transforms on
  `.prompter-scroll`, the caret's `scrollIntoView` and the beat cue measure
  the page, and a transform would make the container a containing block for
  anything fixed inside it.

Present leaves in two steps inside one movement: its words and controls clear
first, then the dark ground lifts. `body.pp-leaving` lasts until that fade ends
and keeps the prompter over the Writer and side panels, and the flow nav over
the prompter. `body.pp-nav` goes when the lift starts, so a fullscreen hold
keeps the dark nav.

Two exceptions to "CSS only": a fullscreen prompter is held opaque
(`.is-holding`, the one rule that overrides the global `[hidden]`) until
`exitFullscreen()` settles (or 1s), so the browser's own exit and our fade
never run together; and `body.prompter-open` (the page scroll lock) goes on
when the arrival finishes, not in the frame it starts, so the scrollbar
leaving does not shift the editor under a still-clear layer.
`.claude/skills/run-splitpage-app/tests/150-mode-transitions.txt` slows the fades by setting the tokens inline
on the two elements and checks all of it.

**`render()` must stay synchronous.** `src/features/rows/row-motion.ts` animates beat
reorder/insert/delete/collapse with FLIP — measure, let render() reconcile
`#rows` (§3.16), measure again, put things back with a transform and animate
it away. It is FLIP and *not* the View Transitions API for one reason:
`startViewTransition()` runs its callback asynchronously, and roughly 120
assertions across `tests/` read the DOM immediately after a click with
nothing in between. `withRowMotion(rowsEl, paint)` calls `paint` exactly
once, synchronously, and defers only the pixels. When a whole block of beats
comes or goes in one place, nothing glides: the rows below would cross the
block's place and draw over its beats.

Folding a scene and switching Compact beats have their own slide, in
`src/features/rows/row-slide.ts`. `withFoldMotion` marks the fold click and
`withBeatSlide` wraps the compact switch. The page, scroll and focus are final
at once; only rows on the screen are measured and moved, so there is no row
limit. The fold draws the closing or opening beats as a picture
(`beats-picture.ts`) whose lower edge moves with the next scene. Compact beats
clips each beat where the next one starts, and never moves the beat being read.
A press, a key, focus in a cell, a scroll or any repaint ends the slide
(`endRowSlide`), and so must anything new that measures rows.

Two traps it already works around:

- **Measure in document space**, not viewport space (`rect.top + scrollY`).
  `render()` can refocus the cell that had the caret, and focusing can scroll
  the page — measured in viewport space that scroll reads as every beat in
  the document having moved, and the whole script slides on a render that
  changed nothing.
- **Nothing is animated out as a clone in the page.** The fold's picture is the
  one exception: its copies sit in a closed shadow tree, inert, without ids or
  anything focusable, where no selector reaches them. The
  obvious fade-out for a departing beat is to clone it into a layer and
  fade the clone. That was written, and removed: for the length of its fade
  a clone is a second copy of real interface sitting in the document, where
  every selector in the app and every assertion in `tests/` can reach it.
  Stripping `id`/`data-id` off it is not enough — the **classes** are
  selector hooks too. Both `.row` and `.hidden-shot-strip` are queried
  unscoped here (`48-hide-shot.txt` asks
  `document.querySelectorAll('.hidden-shot-strip').length == 0` to mean "the
  run is expanded"), so a fading clone would have answered those queries
  with a beat that no longer exists. A departure is announced by the FLIP
  instead: everything below closes the gap, which is what actually reads as
  "it went away".

### 3.15 One loading indicator, and it waits before showing

`src/features/notices/busy.ts` owns the only "something is happening" affordance in the app:
a 2px indeterminate bar at the top of the window. `withBusyBar(label, fn)`
wraps an async operation; the result and any thrown error pass straight
through. Currently wrapped: every export (they all funnel through
`exportAs`) and the file parse in `loadFileIntoEditor`.

Two things keep it from becoming noise. It is a **counter**, not a flag, so
overlapping operations raise it once and drop it once. And it does not
appear for `BUSY_SHOW_DELAY_MS` (250ms) — a bar that flashes up for 30ms
reads as a glitch, so most exports on most scripts show nothing at all.

It is **`withBusyBar`, not `withBusy`**: `20e-connect.js` used to declare
`withBusy(button, label, work)`, and the fragments shared one function scope,
so the later file simply won. #66 ended that whole class of hazard — modules
have their own scope and a collision is now an esbuild error rather than a
silent last-one-wins.

### 3.16 `render()` reconciles `#rows`; `renderRow()` repaints one row

Until #84 every `render()` rebuilt all of `#rows` through `innerHTML`, so a
structural change anywhere (add, delete, move, a comment posted, a tag
applied) cost every row, and the focused cell came back with its caret at
the end. Now:

- **A row is five parts** — its class, gutter, visual media and two fields —
  built by `rowParts()` in `src/features/rows/render.ts`. The part strings are the change
  detection: each row element carries the parts it was last painted from
  (an expando, never an attribute), and a part whose freshly built string is
  identical is not touched. `rowHtmlFromParts()` in `src/features/rows/render.ts` is those parts joined, byte for byte
  what it always produced.
- **`render()`** keys `#rows` by row id (a shot strip by the ids it covers —
  `hiddenShotStripHtml()` in `src/features/rows/hide-shot.ts`, the key `rowMotionKey()` in `src/features/rows/row-motion.ts`
  uses), reuses every element still wanted, repaints only changed parts,
  creates new rows, drops gone ones, and moves the rest with a
  longest-increasing-run pass that never moves the row holding focus (a
  moved node loses focus). A focused field that was reused keeps its node,
  its content and its caret, untouched; one whose text changed underneath it
  is rebuilt and gets the caret at the end, as every render used to. A
  row's own attributes and its column wrappers' classes are reset each time
  (a drag's `draggable`/`is-dragging`, an image drag's `drag-over`), as a
  rebuild did.
- **`renderRow(rowId)`** is the same repaint for one row, and returns false
  when the row is not on screen (folded into a strip) so the caller renders
  instead. `cycleRowStatus()` uses it; `paintRowStatus()`, which mirrored
  `rowHtml()` by hand, is gone.
- **Typing keeps the signature current.** `syncFieldFromDom()` records that
  the field now shows what state says (`noteFieldPainted()`), so the next
  render leaves it alone. Only a `#rows` cell counts: the writer edits the
  same row and the `#rows` copy is repainted when it next renders.
- **One cell builder.** `editableCellHtml()` builds the script field, the
  writer's paragraph and the reply box.
- **One idle refresh.** `scheduleProductionRefresh()`, `scheduleUntaggedScan()`,
  `scheduleBrollRefresh()` and `scheduleWriterStats()` only mark their job
  pending on `scheduleIdleRefresh()` (`src/features/tags/production-tags.ts`): one 180ms
  debounce, capped at 1s of unbroken typing, runs everything pending against
  one production index (§3.4). They used to be four timers (180/200/220/400ms)
  each deriving the breakdown for itself.

What a rebuild used to give for free and a reconcile has to do on purpose:
`render()` still re-applies `ensureCaretSpots()` to every field,
disarms an armed row delete, and drops a saved link-popover Range only
if its cell is gone. `.claude/skills/run-splitpage-app/tests/67-render-perf.txt` holds the numbers: typing in a
300-beat document renders nothing and derives the breakdown once per idle
refresh; an insert elsewhere keeps the focused cell's node and caret and
builds two fields.

---

## 4. State schema

Section headers (I-31) are an optional `sections` list of
`{ id, name, firstSceneId }` records. They are boundaries anchored to real
beat IDs, never beat rows. Beats before the first boundary belong to automatic Scene A.
The list is absent when empty, so sectionless files retain their old bytes.
Both `.splitpage` and the authoritative Markdown data block carry the list;
the legacy Markdown project table remains unchanged. Migration orders valid
boundaries by beat order and removes invalid, duplicate or orphaned entries.
Names are plain text, limited to 200 code points. See
[sections.md](architecture/sections.md) for editing, undo and merge rules.

```jsonc
{
  "title": "string ≤300 chars",
  "schema": 3,                  // SCHEMA_VERSION — docId did NOT bump it (#35)
  "docId": "d0123…(32 hex)",    // /^d[0-9a-f]{32}$/, minted by migrateRows if missing
  "rev": 0,                     // the in-document merge counter (max-plus-one)
  "lastEditedBy": null, "lastEditedAt": null,
  "wordsPerMinute": 150,        // clamped 60–400
  "targetSeconds": 120,         // #170 — whole seconds 1–86400, ABSENT for no target
  "rows": [{ "id": "r1", "visualText": "sanitised HTML", "audioText": "sanitised HTML",
    "imageRef": { "sha256": "64 lowercase hex", "width": 1, "height": 1,
                  "mime": "image/png | image/jpeg | image/gif | image/webp" },  // or null
    // the scene's gallery (#135, 02d-gallery.ts), each key absent when empty:
    "imageName": "wide.png",
    "imageLinks": [{ "href": "https://…" } | { "name": "clip.mp4", "size": 1 }],  // + "duration", "poster": true
    // a file link dropped in the desktop app (#259) also has
    // "location": { "kind": "path", "path": "C:\\Videos\\clip.mp4" }; an older build drops it
    // or, for a copy in the "<script name> files" folder beside the script,
    // "location": { "kind": "bundled", "name": "clip (2).mp4" }
    // a poster link's item's imageRef is its still: a file's first frame, or
    // a YouTube/Vimeo link's fetched thumbnail (#141) — an ordinary blob
    "moreImages": [{ "imageRef": { /* as above */ }, "name": "…", "links": [ /* as imageLinks */ ] }],
    // a length set by hand (#179): whole seconds 0–86400, absent = the estimate
    "lengthSeconds": 90,
    "status": "todo | ready | shot", "updatedAt": "ISO", "updatedBy": "name" }],
  "comments": [{ "id": "c1", "rowId": "r1", "field": "audioText | visualText | visualImage",
    "anchorId": "c1", "quotedText": "plain text", "author": "name", "body": "sanitised HTML",
    "resolved": false, "resolvedBy": "name or null", "resolvedAt": "ISO or null",
    "assignee": "name or ''", "kind": "anchor | conflict", "createdAt": "ISO", "updatedAt": "ISO",
    "imageValue": { /* an imageRef, or null */ },  // image conflict cards only
    "replies": [{ "id": "rp1", "author": "name", "body": "HTML", "createdAt": "ISO" }] }],
  "people": [{ "id": "p…", "name": "Jordan" }],
  "productionTags": [{ "cat": "prop | location | cast | vfx | sound", "name": "Camera Rig",
    "owner": "p… or ''", "notes": "plain text ≤2000",
    "status": "needed | sourcing | have | returned" }],
  "brollShots": [{ "id": "bs…", "name": "the line's words", "desc": "plain text",
    "status": "unshot | shot", "reshoot": false, "notes": "plain text ≤2000",
    "owner": "p… or ''", "audioRef": "plain text", "location": "plain text ≤80",
    "origin": "script | list",
    "props": [{ "id": "t_… (a productionTags id) or ''", "name": "≤80" }] }],  // ≤40, hand-added only (#149)
  "personColors": { "Adam": "#CBA1FA" }  // #194 — ABSENT until somebody picks; see below
}
```

**Plain text is literal from schema 3.** Names, notes, paths, Packaging words
and comment authors, assignees and quotes are kept as typed, angle brackets
included (`typedText`), and every place that shows them escapes them. Below
schema 3 the loader first takes HTML tags out of those values
(`stripSavedMarkup`), as earlier versions did on every load. A shared script
stores them literally whatever its number, so the readers report at least 3.

**Filename naming (I-32)** uses optional `titleOrigin` (`file` or `user`)
and `titleVersion` (`v` followed by digits) fields. Neither has a default,
so older documents remain without them. `STATE_FIELDS` normalizes them,
keeps them in both project formats and includes them in undo. Their optional
scalar merge takes the changed side, including deletion; competing changes
take theirs. Schema remains 2. First picked save derives an untouched
untitled title, while later Save As changes only the tag for file-derived
titles. Explicit title edits retain the tag and mark the origin `user`.
Download-only browsers change neither field. See
[saving.md](architecture/saving.md#first-save-title-and-version-i-32) for
capture, completion, concurrency and undo rules.

**`personColors`** (#194) is the colour each person picked for themselves,
`{name: colour}`: a name (trimmed, ≤80 characters) to one of the eight
`PERSON_COLORS` (`src/core/document/person-colors.ts`), at most 200 of them. It has **no
default**: a document nobody picked in has no key at all, so a file from
before #194 reads, merges and saves byte for byte as it did, and an older
client that meets the key just carries it. Your pick lives in your prefs
(`splitpage-person-color`) and a session effect writes it under your name
into each document you edit (`src/application/save/session-effects.ts`). It
is bookkeeping, not content: `src/core/document/fields.ts` (`undo: false`) keeps it out of
the undo stack. `migrateRows()` cleans it (`normalizePersonColors`: garbage
dropped, names that differ only in case or padding kept once, the key
deleted when nothing valid is left); `mergeStates()` merges it per name with
`mergePersonColors` — the side that moved a name off the base wins, both
moved it is mine, a name either side (or only the base) has is kept, nothing
is ever removed. Both project formats carry it unchanged (it is just a
state key). A person's colour is resolved by `personColor(name)`
(`src/bootstrap/wiring/ports/person-colors.ts` over `resolvePersonColor`):
your own pick for your name, then this map, then the hash of the name — which is what everyone got before #194 and still gets until they
pick.

`ROW_FIELDS = ["visualText","imageRef","audioText","imageLinks","moreImages"]`
merges as content. The gallery fields merge as one list of items
(`mergeGallery` in `src/core/merge/gallery.ts`, #2500): a video is matched by
its poster link, a picture by its sha or the picture it was drawn on, and a
links-only cover by the links its replacement carries, so an edit follows its
item between the cover and the strip. Both sides' additions are kept (#135), and
an item deleted on one side stays when the other edited it or chose it as the
cover. Two different covers, or two names for one picture, keep theirs and put mine on a "Visual image" card;
a losing cover with a name or drawing also stays in the gallery. A copy chose its
cover when it added, moved or put in a replacement picture there. An item that is
first only because the old cover was deleted was not chosen: it stays deleted when
the other copy deleted it, and it makes no card. If a new picture that can be the
old cover's replacement comes right after it, the two can have been swapped, so it
counts as chosen and nothing is lost. An emptied gallery against a new cover keeps
the new cover and puts an empty "Visual image" card beside it. A link
both sides keep takes the `location` the side that changed it gave, and a
side without one never removes it, #259); `rows[].status` and
`productionTags[].status` merge by rank (further-along wins);
`owner` and a tag's `notes` take the side that changed them since the base,
clearing included. A tag's notes both sides changed keep theirs and carry
mine as an "Unmerged edit" (`unmergedEdits`). New notes alternatives leave
the same-name fold's owner and status rules as they were. When each side has
a tag of one name and the base has neither, the merge keeps every notes,
owner, status and path value it displaces as an unmerged edit, except an
empty value, a status of "needed" or a person who does not survive the
merge. A new tag's id is a hash of its category and name, so two such tags
normally share an id and merge by it; two ids fold by name (#2329). A merge
with no base treats every tag this way. An unmerged edit the base held and one
copy no longer has stays gone. If that copy picked its value and the merge
ends up with another one, a note or path stays as an unmerged edit, and so does
a status when the other copy picked none; of two owners or two statuses each
picked by one copy, only the one the merge uses is kept. A value the merged
tag holds is never also an unmerged edit of it (#2361). A shot's `notes`,
`audioRef` and `location` take a one-sided edit only when the shot ID occurs
once in the base and each copy. In other cases, filled beats empty and the
incoming value wins when both values are filled (#1899). Under the same
condition its `name`, `desc`, `origin` and `reshoot` take the side that changed
them, clearing included; `status` still only moves forward. When both copies
changed one of its texts, or a packaging title, thumbnail name or thumbnail
note, theirs is live and mine is an "Unmerged edit" comment, as for a beat's
text. That card has `field: "record"`, no `rowId`, the lost words in
`titleValue` and the place in `conflictRecord` (`{ list, id, field }`,
`src/core/document/record-conflict.ts`). A merge in the app first gives people, shots, comments and replies that repeat an id their own ids on every side (#2646 follow-up, `src/core/repeated-ids.ts`), so a repeat never reaches the list merges; `mergeBrollShots` called with repeats makes no cards.
A shot's name and description make none when a beat of my copy holds its line,
whatever its `origin`: they came from that beat, which merges them. "Use my
version" of a name or description is refused while a beat holds the shot. A scene heading named
differently in both copies makes the same card (`list: "sections"`, `field: "name"`), and so do two new
headings that both copies put on one beat. A copy that already holds such a card, one the base lacks, has met
that conflict: merging it again changes nothing. A heading one copy added or renamed is not dropped with its
beats: when the other copy deleted every beat of its scene and none of them was changed, its first beat comes
back (a changed beat stays anyway and holds the heading), and when the other copy moved them away the heading takes them back, or becomes a card on the scene it would empty
(`src/core/merge/scenes.ts`). A new heading named "Opening" (`OPENING_SCENE_NAME`) counts as not typed, because
moving a scene to the top makes it. A tag renamed differently in both copies keeps their name and carries mine
as the notes alternative "Other name: …", because older versions drop an unmerged edit of a field they do
not know. Names that differ only in case or spaces make none. A comment's `assignee` takes the side that changed it, clearing
included; when both changed it, or with no base, a set person stays.

**A beat's length** (#179) is `rowSeconds(row)` (`src/core/production/timing.ts`):
`rows[].lengthSeconds` when it is set, which replaces the estimate outright,
otherwise the Audio words at `wordsPerMinute`. Every consumer — the gutter's
start times, the program clock, the rundown strip, the Production and B-roll
panels, the CSV, Present's clock — reads `rowSeconds()`, never the words
directly (Present's *scroll speed* is still words and reading speed).
`migrateRows()` keeps a whole number 0–86400 and drops anything else, so a
file from before #179 reads as the estimate. It is set from the rail's Read
time (`src/features/rows/read-time.ts`; typed as `1:30`, `90`, `90s`, `1m30`, `1m 30s` —
`parseSceneLength()`). It is not in
`ROW_FIELDS` (not text): `mergeRow` takes the side that changed it since the
base, theirs when both did (no conflict card), and with no base a set length
beats none; `rowContentEqual()` counts it, so setting it outranks the other
side's delete. Undo needs nothing — `diffStates` makes it a `rowField` step.
A `.splitpage` and the `.md` data block carry it as any row key; the `.md`
table does not show it. Present counts it too, for a beat with no Audio
words as well (its clock steps over that beat's length as the reading
passes it, and the running order gives it a block); only Present's scroll
speed is words at the reading speed.

**A target length** (#170) is the document key `targetSeconds`, whole
seconds 1–86400, and — like `personColors` — has **no default**: no target
is no key, so a file from before #170 reads, merges and saves byte for
byte as it did. `migrateRows()` keeps it through `normalizeTargetLength()`
(`src/core/document/timing.ts`; 0 and garbage delete the key). `mergeStates()` uses
the `target-length` strategy, `mergeTargetLength()` (`src/core/merge/scalars.ts`): merged
like the title — the side that changed it since the base wins, and taking
it away is a change too (which `changed-side-wins`' `m || fallback` would
lose) — but both sides changing it keeps theirs with no conflict card, as a
beat's length does; with no base a set target beats none. Both project
formats carry it as a plain key; the `.md` table does not show it and no
export prints it. It is set only through `setTargetLength()`
(`src/features/rundown/target.ts`), one `markDirty()`, so undo sees a `docField` step. What reads it:
the script's length (`updateScriptStats()`: `1:35 / 2:00` and `0:25 left` /
`0:05 over` in `#runtime-slot`, via the pure `targetClock()`; since #207 a
label at the end of the rundown, `#runtime-chip`, placed by
`rundownLengthPlace()`, and at phone widths `#length-status` in the
header's status line — it was the header's program clock before; the
target is measured against the whole script — with filmed beats hidden the
remaining-to-shoot figure moves to the tooltip), and the rundown
strip (`setRundownExtraSeconds(target)`, so the span is
max(target, total) + 10s; `src/features/rundown/target.ts` draws the line, "Target 2:00" and
the hatching on `#rundown-overlay` from `rundownLayout().x` — the layout at
rest, never `rundownX()`, because the overlay is faded while the lens is on
and must be right when it settles; and never seconds × `pxPerSecond`, since
the rest floor (`REST_MIN_PX`, `rundownRestLayout()`) keeps short beats'
blocks wider than to scale; minimized, CSS leaves only the line as a tick).
Present does not show it.

**Per person, not per document:** the script's zoom (#191) is
`localStorage["splitpage-script-scale"]` (a number, 1 = 100 %, absent at
100 %), applied as `--script-scale` on `#root` by `src/features/script-zoom/script-zoom.ts`, which
also re-applies on a `splitpage:pref` event (`detail.key` that key) and on
another window's `storage` event.

**The two script cells merge a word at a time** (#85,
`docs/DOCUMENT-MODEL.md` §8). `mergeRow` hands each to `mergeTextField()`
(`src/core/merge/text-field.ts`), which reads base, mine and theirs into the document model
(`fromHtml`, `src/bootstrap/richtext.ts`), **each through its own side's registry**
(`textMergeContext` → `registryTagHooks`), so a tag renamed on one side is
the same tag id on all three and a rename alone is not a change. Two
strings that read as the same cell are the same cell (a re-serialisation
never counts as an edit; theirs' string is kept). Both sides changed it:
`mergeCells` merges the words and then the marks, and only the same words
changed differently on both sides is a conflict — handled exactly as the
whole-cell conflict always was: theirs stays live, my **whole** cell goes on
an "Unmerged edit" card (design D3). The result names every tag the way the
**merged** registry does (the registry is merged before the rows for that),
so a rename from the other side reaches a cell taken from this one. A cell
holding a picture or video card (which the model leaves out, D7) is still
compared as a string, whole. The on-disk merge review (`src/features/merge/local-merge.ts`)
decides each cell with the same `mergeTextField()`, and shows "both sets of
changes are combined" for an outcome of `merged`.

**A stage direction** (#167) is the model's `dir` mark on words of the
Audio column, stored as `<span class="stage-dir">` (the sanitiser keeps the
class and nothing else), nested just inside the comments so only a comment
edge can cut one; never on a b-roll key; a tag is all in one or not
(`normalizeCell`). Its brackets are never stored: the stylesheets in `src/styles/` draw them in the
editor, the Writer and the prompter, and every text reader adds them —
`toPlainText` "(beat)" (its `directions: "omit"` and `spokenText()` leave
them out), `toMarkdown` `*(beat)*`, the stacked Markdown export
(`toCommonMark`) `((beat))`, which its CommonMark reader turns back into a
direction, `toDocxRuns` a `(`/`)` run each side with
`dir: true` (the .docx writes the `SplitpageDirection` character style,
or `SplitpageCueDirection` inside a sound cue, which `docxToRows` reads back;
the PDF prints them grey italic), and
`htmlToMarkdown` — the `.md` project's table — `((beat))`, the typing
notation, so a hand-edited table cell gets them back (`audioDirectionsHtml`,
`src/adapters/formats/docx.ts`, also run on a `.docx`'s, a `.csv`'s and a paste import's Audio). An older
copy's sanitiser unwraps the span, so there a direction reads as narration;
its `.md` table shows the `((beat))` literally. `wordCount` (so
`rowSeconds`) counts `spokenText`; `prompterSceneHtml` leaves a direction's
words out of the `.w` spans voice follow listens for. Typing: `((words))`
converts on the second `)` in the Audio column only (`directionShortcut`,
`src/core/text/directions.ts`, where the typing convention Adam signed off is recorded;
`maybeDirectionShortcut`, `src/features/rows/render.ts`), one undo entry of its own; a
character typed at either edge of one is narration (`typingMarks`,
`typeAtDirectionEdge`). The narration export's "Include stage directions"
is `localStorage["splitpage-export-directions"]` (`"0"` off, absent on).

**A sound cue in a .docx** (#1919) is marked by its runs' character style:
`SplitpageCue`, or `SplitpageCueDirection` on a cue's words that are also a
direction. `docxToRows` reads a line holding either style as a cue, whatever
its font or size. A file whose `styles.xml` defines `SplitpageCueDirection`
marks every cue, so there an unmarked line is never one. In any other file
(an older export, a hand-made one) a line is a cue when it starts with
`SFX:`/`Music:` outside a direction (`importCues` with `directionsNeverCue`).
Saving an export in Word renames these ids to the style's name without spaces
(`Soundcue`, `Soundcuedirection`, `Documentdetails`...). In a file that still
defines `SplitpageTable`, `restoreOwnStyleIds` maps them back before anything
is read.

**Images are references, not bytes** (#82). The document state never holds
image bytes; the bytes live once, content-addressed by SHA-256, in a blob
store (browser IndexedDB `splitpage-blobs`, desktop `<userData>/blobs`), and
`src/adapters/storage/02c-blobs.ts` is the page's registry of them. The relay
keeps a shared script's pictures separately (`collab-server/pictures.ts`).
- A row's picture is `imageRef`, a record gated by `normalizeImageRef()`
  (`shared/blob-policy.ts`): exactly those four fields, the type sniffed
  from the bytes, never SVG. The old key `visualImage` (a `data:` URI) is
  read, interned and deleted by `migrateRows()`; a valid one wins over an
  `imageRef` on the same row. The comment `field` value `"visualImage"` keeps
  its name (#82 D5).
- An image inside HTML — comment and reply bodies, pasted cell HTML — is
  `<img class="comment-img" data-blob="<sha>" data-w data-h data-mime>` with
  **no stored `src`**. `sanitizeHtml()` interns an inline `data:` image into
  that form, keeps a valid `data-blob` (attributes from the registry when it
  holds the bytes), strips any `src`, and drops everything else.
  `storedImageHtml(ref)` is the same string for HTML built outside it.
- The hydrator (a MutationObserver in `02c-blobs.ts`) gives every
  `<img data-blob>` in the live DOM a `blob:` `src` once `ensureBytes()`
  has the bytes (memory, then the backend); one nobody has
  is marked `data-blob-state="missing"`, alt "Image unavailable". The mark
  lives on the element only, so a re-render (the comments list rebuilds on
  every change) makes a fresh `<img>` and asks again. Anything
  that reads the DOM back into state without sanitising
  (`syncFieldFromDom`) passes it through `storedHtmlFromDom()`, which strips
  those attributes again.
- An image conflict card (`kind:"conflict"`, `field:"visualImage"`) holds the
  user's picture as `imageValue`; its `body` shows the same picture in the
  stored form. `imageValue` is the source of truth: "Use my version" puts
  it back, and the card draws it.
- `refsIn(state)` (`shared/blob-policy.ts`)
  lists every sha a state names: `imageRef`, `imageValue`, and `data-blob`
  on an `<img>` in any row, comment or reply HTML. Every writer that must
  not name an unstored blob persists `refsIn` first (#52).
- The crash stash (`splitpage-conflict-stash`) names pictures by
  ref too, and carries `blobs: {sha: data URI}` for any the durable store
  does not hold yet; `acceptStash()` interns them on the way back in.

**`docId`** (`src/core/document/ids.ts`, frozen `sha256Hex`/`deriveDocId`) is
minted by `migrateRows()`, carried through `mergeStates()` via
`mergedDocId()`, derived deterministically for legacy files with none.
Never in the seed, `#state-data`, or Standalone HTML export. Join key for
per-document history, drafts, duplicate-tab detection. Invariants #35–#37.

**Per-document version history**, capped 50 snapshots/document, keyed by
`docId`. ONE store since #83, `shared/history-store.ts` (put-if-absent by
snapshot id, the stamp after the bucket's newest (an imported put keeps
its own), the trim to 50, cap
eviction, the quota retry, Older's creation and expiry, holds, index-only
copy, which bodies may go), run over a backend per place: in the browser
over `03c-history-idb.ts`'s IndexedDB (`splitpage-history` v3: an `index`
store, one DocRecord `{bucket, title, lastOpenedAt, migratedAt?,
expiresAt?, snapshots:[meta + sha]}` per bucket, and a `bodies` store,
`{sha, stateJson}`, one row per distinct content, shared by every entry
naming it), or over the shared memory backend when IndexedDB will not open
(for the rest of that page; the panel then says that earlier versions could not
be read); on the desktop in main, over its folder
backend (§3.13), with `src/adapters/storage/history-backends.ts`'s `desktopHistoryBackend` a
thin IPC client. Totals are computed from the index (no stored counters);
a body goes only in the commit that stops naming it, and is written before
the commit that names it. Pre-tabs shared history migrated once into a
synthetic "Older" document, expiring 90 days after that migration
(`HISTORY_OLDER_TTL_MS`; an expiry ≤ 0 is "not stamped", never "expired").
Eviction order: expired Older, trim every doc to 50, Older oldest-first,
then docs by `lastOpenedAt` ascending — a doc's newest snapshot is never
evicted. The total counts a body once, however many entries name it (Save As
copies entries, not bodies), so the cap only deletes entries that free a body:
an entry whose body another one still needs waits until the last of them is
reached, and then they go together. When a write finds no room
(`shared/history-room.ts`), the bodies already waiting go first and the write is
tried again. Only then are versions evicted, only if they can free the size of
the new one, and their bodies go before the retry. If the retry is refused too,
or no version may go at all, nothing more is evicted until a write lands. A
version too big for what may go is refused alone: a smaller one still gets its
room.

Damaged entries are opaque: writes preserve their values and body references,
and exclude them from sorting, counts and sizes. A first write to a malformed
`snapshots` value keeps it in `damagedSnapshots` and creates a normal array for
new backups; a bucket that is not a record is kept there whole. An existing
quarantine is never replaced; a later malformed payload is retained as an
opaque array element. Reads alone do not quarantine.
Storage versions stay unchanged. Older builds can read the ordinary array,
but an older build's write may discard the quarantined payload.

3.0.0 moved the browser's v1 layout (`docs`, `snapMeta`, `snapBody`,
`meta`) into v2 with a one-time migrator; #100 deleted it. The v3 upgrade
(`upgradeDb`) counts `snapMeta` and `snapBody` inside the versionchange
transaction and drops the four v1 stores only when both are empty, which
is what a finished 3.0.0 move leaves. v1 stores that still hold rows
(3.0.0 skipped, or its move unfinished) are kept dormant, never read or
written: there is no reader left, and dropping them would destroy
history. A database a newer build wrote is served read-only: every write
answers `read-only`, and captures stay pending in the page with ONE toast
and one panel line.

History fault injection and inspection controls are test-build-only. The
factories in `src/adapters/storage/history-*-testing.ts` and
`history-fault-queue.ts` are selected by `src/bootstrap/wiring/history.ts`;
the storage backends and recovery owner receive no-op defaults in release
builds. The shared memory backend takes the same injected write observer.
See [testing.md](architecture/testing.md) for the release-name scan and test setup.

**Crash-safe drafts** (§3.13): a `stateJson` full `state`
object plus a separate `DraftHeader` (never document fields) — not document
schema. Desktop only, one per tab, for every kind of document; the browser
keeps none. **`desktop-state.json` v2**: no document content and no docId, just
windows/bounds/tabs/each tab's *source*/`lastKnownTitle` — a launch recipe,
not a backup (§3.13).

**The two file formats**, both through the format codecs in `src/adapters/formats/`, entering state
only via `migrateRows()` (#2): **`.splitpage`** is
`JSON.stringify(inlineStateImages(migrateRows(cloneState(state))), null, 2)`,
no envelope (#31). Files carry their pictures inline, as they always have
(#82 D1): `inlineStateImages()` turns each `imageRef` back into
`visualImage: "data:…"`, each `<img data-blob>` into
`<img src="data:…" class="comment-img">`, and writes an image conflict
card's picture into its body — what an older client wrote and reads. A
picture whose bytes nobody has stays a ref and the save says "N images
could not be included". Standalone HTML gets the same inline form; the page
keeps the refs.
**`.md`** is `toMarkdownTableDoc()` (title, beat table, breakdown,
comments) followed by a fenced `~~~~splitpage` block holding the exact
`.splitpage` bytes (so its images are inline there too, and a row's picture
also inline in its Visual cell, #82 D2; HTML images are only in the block —
the table's text never showed them), fence length computed per file so a quoted example
can't shadow the real block. Reading reconciles hand edits cell-by-cell
against `mdSceneCellSource()`: equal keeps the block's HTML intact,
different rebuilds via `legacyMdToHtml()` + `sanitizeHtml()` (comment
anchors lost, `quotedText` kept); a differing row count asks
(`#md-rows-modal`), never reconciles silently; no data block ⇒ ordinary
lossy import (#32). The table's cells are `htmlToMarkdown()` of the
block's HTML, **not** the document model's `toMarkdown()` that the plain
Markdown export uses (#85): every copy of the app, older ones included,
compares the table with its own `htmlToMarkdown()` of the block, so a cell
written any other way is rebuilt from the table there, and an unchanged
document would stop re-saving byte for byte. Reading also accepts the
model's form as unchanged, so the writer can switch once no older copy is
in use (`mdSceneCellSource()`, `sceneCellEdits()`).

**Browser storage** (follows the reader, not the file): `splitpage-comment-author`,
`splitpage-snapshots` (legacy, read-once Older-bucket migration source, do
not write to it), `splitpage-conflict-stash`/`-reloaded` (sessionStorage),
`splitpage-tagging-help-dismissed`, `splitpage-files` (IndexedDB,
`FileSystemFileHandle` for resume-on-launch), `splitpage-history`
(IndexedDB v3, per-document history: `index` + `bodies`, plus the v1
stores until the one-time move has emptied them — see above), `splitpage-blobs` (IndexedDB, store
`blobs`, key = sha256, `{mime, size, bytes: Blob, addedAt, usedAt}`; image
bytes, #82 — nothing deletes them yet, D4).

**Per-person settings** (#181, the Settings dialog, `src/features/settings/settings.ts`), all
localStorage, none in the document: `splitpage-theme` (`light`/`dark`,
absent = system; sets `data-theme` on `<html>` and, in the desktop app,
`nativeTheme.themeSource` through `splitpage:set-theme`), `splitpage-clock`
(`12`/`24`, absent = system; `formatClock()` in `shared/clock.ts` is the one
clock formatter, #180), `splitpage-person-color` (#194),
`splitpage-default-wpm` (the reading speed a NEW script starts at),
`splitpage-video-thumbs` (#141: `"0"` = don't fetch a pasted YouTube or
Vimeo link's thumbnail; absent = fetch, the default — `preferences().videoThumbs()`),
`splitpage-rundown-min` and `splitpage-script-scale` (other lanes' own
controls; Settings only reads and writes them), plus the keys that already
had homes (`splitpage-hide-shot`, `splitpage-autosave`,
`splitpage-writer-size`, `splitpage-prompter-mirror`/`-flip`/`-scene-mode`,
`splitpage-comment-author`). The keys are private to the preferences owner
(`src/application/preferences/preferences.ts`); every announced write
stores the value and then fires `document`'s
`"splitpage:pref"` CustomEvent (`{detail: {key, value}}`); whatever draws a
setting listens for its key, so a change made anywhere shows everywhere.
Settings ▸ Data ▸ Export app data carries them (`settingsAppData()`).
`splitpage-microphone` (#1162: the `deviceId` Follow My Voice listens on,
absent = the system default) is the exception: device ids belong to one
browser on one machine, so it is neither exported nor imported. Both the
teleprompter's `#pp-mic` and Settings' `#settings-microphone` read and write it
through `preferences().microphone()`. The browser recognizer has no device
setting, so a chosen device is opened with `getUserMedia({audio: {deviceId:
{exact}}})` and its track is passed to `recognition.start(track)`, which needs
Chromium 135 or later on Windows, macOS or Linux (`recognitionTakesTrack`;
133 ships it switched off); elsewhere the choice is not offered and the
system's default microphone is used. In the desktop
app the value is instead a Windows capture endpoint id (`isDesktopMicrophoneId`,
`{0.0.1.00000000}.{guid}`): the list comes from `desktop/voice/listen.ps1 -List`
over `splitpage:voice-microphones`, and `splitpage:voice-start` passes the id
on as `-Device`, which opens that endpoint through the wave API and feeds the
recogniser a stream. A chosen endpoint that is not active falls back to the
default with a `fallback` line; one that goes away mid-session sends
`device-lost` and the helper exits. An id that is not an endpoint id (one
saved by a browser) is never sent, and the default is used and said.
The window Present in Browser opens from the desktop app (the voice relay)
offers the same desktop list: it reads `GET /prompter-voice/<voice token>/microphones`
from the share server and opens the stream with `?microphone=<id>`. Main
accepts only an endpoint id (anything else is a 400 and starts nothing), and
passes it to the helper only if the helper's latest list, asked again if
needed, contains it; otherwise it starts the default and sends `fallback`
first. The choice is stored under the same key, in that window's origin.

---

## 5. Invariants — break these and data goes quietly wrong

The rules live in [docs/architecture/invariants.md](architecture/invariants.md), numbered from `INV-01`, each with the behaviour it protects, its tests and its owner. Older notes that cite "invariant #N" mean `INV-N` there. Read it before touching saving, merging, history, undo or the document format.

---

## 6. Map of the source

`src/js/` is gone: every numbered module moved into the owned folders below
or was removed with the old server and collaboration features. The old module
map is in git history (`git show 84282e24:HANDOFF.md`). For a feature,
`node tools/code-map.mjs` prints its files, wiring,
shared ports, actions and tests; [AGENTS.md](../AGENTS.md) has the layer rules.

| Folder | What is in it |
| --- | --- |
| `src/bootstrap/main.ts` | the composition root and build entry: calls `wireLegacyApp` (`src/bootstrap/wiring.ts`), then mounts owners and features in a fixed order (`tests/bootstrap/composition-root.test.ts`) |
| `src/bootstrap/` | `app.ts` (start and stop), `actions.ts` (the one ordered action list), `native-menu.ts` (the desktop menu's runner), `startup/` (page entry, the initial document, DOM ready, page lifetime) |
| `src/bootstrap/wiring/` | one module per feature or owner: builds its ports from the real owners and mounts it; the `*-owner(s).ts` modules hold the app's single owners (session, location, preferences, saves, recovery, editor) |
| `src/bootstrap/wiring/ports/` | shared ports, one module per responsibility (document, editing, effects, files, saving, screen, text, transitions…) |
| `src/features/<name>/` | one part of the screen each (rows, writer, prompter, tags, broll, file-menu, find, gallery, comments, history, settings, title…); `features/common/` holds stateless DOM helpers |
| `src/application/session/` | the old engine's document session (`document-session.ts`), the native editor's solo and shared session (`shared-session.ts`), change sets, merge (`apply-merge.ts`, `merge-incoming.ts`, `session-merge.ts`) |
| `src/application/commands/` | document edits as session commands: cell text, split and join, clipboard, scene length and status, rows, comments, b-roll and production records. The old engine runs them all; the native editor takes only a few ([session.md, What runs today](architecture/session.md#what-runs-today)) |
| `src/application/editing/` | cell editing, the selection, focus memory, the paint guard, row drag, delete confirmation, and the old engine's undo stack (`undo/`) |
| `src/application/save/` | the save coordinator, autosave, file saving and import write-back (deprecated, switched off 2026-10-30), save completion, export capture, the status selector |
| `src/application/recovery/` | crash-safe drafts (`drafts.ts`), the capture schedule, draft restore and resume, the history owner (`history.ts`) |
| `src/application/transitions/` | bringing a document in: new, open, import, restore (`transitions.ts`, `local-files.ts`) |
| `src/application/` (other) | preferences, document location and identity (with the document guard), production index and b-roll records, media and picture store, files and recents, export registry and services, screen and screen state, actions, shortcuts |
| `src/adapters/` | `collab/` (the Yjs document under the native editor: `format4/` for solo scripts and new shares, `native/` for older shares and the relay connection), `richtext/` (HTML in and out of cells), `formats/` (DOCX, PDF, CSV/XLSX, Markdown, the `.splitpage` file), `storage/` (blobs, gallery, history IndexedDB, desktop drafts), `files/`, `desktop/`, `page/`, `identity/`, `production/` |
| `src/core/` | pure rules: `document/`, `text/` (runs, marks, steps, anchors), `merge/`, `production/`, `migrate.ts` |
| `src/starters/` | the starter scripts and the 30-scene long demo |
| `src/styles/` | `base.css`, `layout.css`, `components.css` and the `overrides*.css` files that must follow specific feature styles |

**Desktop files** (optional; the web app runs without them):

| File | What is in it |
| --- | --- |
| `desktop/main.ts` | Electron main: scheme handlers, window and tab creation, route-open dedupe, startup, the history store (`shared/history-store.ts` over `history-fs-backend.ts`), draft headers, native menus, updates, test mode. The pieces below were split out of it; [desktop-build.md](architecture/desktop-build.md) says what each holds |
| `desktop/desktop-state.ts`, `file-service.ts`, `save-picks.ts` (files picked for a save that has not settled), `doc-claims.ts`, `recents.ts`, `tab-registry.ts`, `window-appearance.ts`, `restore-notice.ts`, `unsaved-dialog.ts`, `update-release.ts` | the state file (windows, tabs, recents), opaque file ids, the atomic write and its stamp, doc-id claims across tabs, the recent documents list, the tab and window maps, theme and window colours, the after-restore notice, the unsaved-changes question's wording, which release an update offers |
| `desktop/close-quit.ts`, `session-restore.ts` | closing a tab or window, quit and Windows session end: the unsaved-changes question, the kept-copy wait, draft settlement, the session-write freeze and the quit-to-install; restoring the last session at launch and reopening a window on macOS activation |
| `desktop/ipc-setup.ts`, `ipc-files.ts`, `ipc-shell.ts`, `ipc-document.ts`, `ipc-history-blob.ts`, `ipc-tabstrip.ts`, `ipc-test-mode.ts` | how an IPC channel is registered (the wrappers, the sender and argument checks, `registerIpc` and the order of the handler groups); the file, file dialog and recents channels; the tab boot, theme, video file, update, teleprompter browser and Follow My Voice channels; the document state, route-open and crash-draft channels; the version history and image blob channels; the tab strip's channels; the `__test` channels, registered only in test mode |
| `desktop/preload.js` | preload for `splitpage://app`: origin-gated `window.splitpageDesktop` bridge |
| `desktop/ipc-channels.ts` | the IPC channel table (IPC-TABLE): every channel's name, direction, argument schema and allowed origins, and the one validator main runs on every inbound message; the preloads get their slice over `splitpage:ipc-table-sync`. Version history is six channels (§3.13) |
| `desktop/tabstrip-preload.js` | preload for `splitpage://tabstrip` only — no file/draft/history methods (#43) |
| `desktop/tabstrip/` | title-bar tab strip: `tabstrip.css`/`.js`/`index.html`, served only under `TABSTRIP_ALLOWLIST` |
| `desktop/voice-helper.ts` | Follow My Voice's listener process (#8): runs `desktop/voice/listen.ps1` with Windows' `powershell.exe`, rebuilds each JSON line it prints, one session at a time (#45–#47) |
| `desktop/drafts.ts` | crash-safe draft store, plain CommonJS, no Electron dependency (§3.13, #40–#41) |
| `shared/history-store.ts` | THE version-history store (#83), synchronous ESM run by the browser (03a, over 03c's IndexedDB or the memory backend) and desktop main (over `desktop/history-fs-backend.ts`): put-if-absent, the stamp, the trim to 50, the cap, the quota retry, Older, holds, which bodies may go; also `createMemoryHistoryBackend` |
| `shared/history-room.ts` | the room history uses (`textsSize`: each text once) and what a write that finds no room does next (`createHistoryRoom`): empty the waiting list, retry, evict once, retry |
| `shared/history-policy.ts` | the history rules both stores share: `sanitizeHistoryMeta`, `planHistoryEviction`, `historyStampAfter`, the Older key/TTL and its one expiry predicate, `historyUtf8Length` |
| `shared/blob-policy.ts` | synchronous ESM shared by the page, `desktop/main.ts` and the unit tests (#82): `normalizeImageRef` (the record gate), `refsIn(state)` (every sha a state names), `sniffImageMime`/`imageDims` (PNG/JPEG/GIF/WebP by magic, never SVG) |
| `shared/video-embed.ts` | synchronous ESM shared by the page, `desktop/main.ts` and the unit tests (#141, #168): which links are a YouTube or Vimeo video (`parseVideoLink`), the player's address (`playerUrl`; `PLAYER_ORIGINS` is build.mjs's `frame-src`), the desktop IPC's `videoRef`/`parseVideoRef`, and `fetchVideoThumbnail` over a fetch it is handed — fixed hosts, no redirects/cookies/referrer, JPEG/PNG/WebP ≤ 1 MiB. Staged into the desktop build by `stage.mjs` |
| `desktop/blob-store.ts` | content-addressed blob folder (`<userData>/blobs`, images since #82), plain CommonJS, no Electron dependency; also the IPC door's image rule (§3.13) |
| `desktop/history-fs-backend.ts` | version history on disk (#83, §3.13): `<userData>/history` index in two durable generations + content-addressed bodies, the backend `shared/history-store.ts` runs over in main; plain CommonJS, no Electron dependency; a raw v1 `docs/`/`older/` is left dormant (#100) |
| `desktop/history-waiting-list.ts` | which dropped bodies of `history-fs-backend.ts` still wait to be unlinked, and unlinking them (§3.13) |
| `desktop/electron-arch.mjs` | pure architecture selection and the `fetch-electron` entry point; passes the selected architecture to Electron's installer (§2) |
| `desktop/electron-arch.test.mjs` | pure architecture and override tests, including Windows ARM64 under x64 Node emulation |
| `desktop/electron-builder.yml` | packaging config, x64 + ARM64 Windows |
| `desktop/build/installer.nsh` | NSIS include: deletes the old "Splitpage (shared session)" Start Menu shortcut; 1.0.x removal (`customInit`); the running-app check (`customCheckAppRunning`), which never force-kills while the app has a visible window, so a save prompt is waited for, not killed (#198) |
| `desktop/stage.mjs` | build step: runs `build.mjs`, verifies version, stages files for packaging |
| `desktop/verify-dist.mjs` | post-`dist:win` check: PE machine field per binary, NSIS stub arch, installer freshness, installer payload actually extracts (#6) |
| `desktop/verify-dist-payload.mjs` | verify-dist.mjs's payload-extraction half: pulls the app package back out of a built setup.exe with 7z.exe + 7za and diffs its top-level PE files against the unpacked dir (#6) |
| `desktop/test/smoke.mjs` | integration suite over CDP (§3.13) |
| `desktop/test/drafts.test.mjs` | unit suite for `desktop/drafts.ts` alone |
| `desktop/test/blob-store.test.mjs` | unit suite for `desktop/blob-store.ts` alone (atomic put, hash checks, damaged-file delete, temp sweep, the image rule) |
| `desktop/test/history-fs-backend.test.mjs` | unit suite for `desktop/history-fs-backend.ts` (two-generation write, torn index → prev, deferred unlink, kills via test hooks, a raw v1 tree left untouched) |
| `desktop/test/verify-dist-payload.test.mjs` | unit suite for verify-dist-payload.mjs's comparison logic, no 7-Zip or real build needed (#6) |
| `.claude/skills/run-splitpage-app/driver.ps1` | the test driver: static server + headless Edge over CDP, Windows only (§2) |
| `.claude/skills/run-splitpage-app/driver.mjs` | the same driver in Node, for the cloud container — same suites, same output (§2) |

Other source: `src/page.html` (shell), `src/styles/` (visual),
`src/seed-state.json` (demo document). `docs/help.md` is a build input too —
`build.mjs`'s `mdToHtml()` renders it into the Help modal at build time. It
was `README.md` until #80, with developer-only sections fenced off by
the old Help skip markers; splitting the user guide out into its
own file retired the markers, and means editing the repo's README no longer
rebuilds the app. An HTML comment left loose in `docs/help.md` now renders as
visible text on the Help page — keep any inside a fenced code block.

**Choosing a File menu item:** one click listener on `#file-menu`
(`mountFileMenu` in `src/features/file-menu/mount.ts`, wired by `src/bootstrap/wiring/views.ts`) hands an enabled item's id to `handleFileMenuAction()`
(`src/features/file-menu/local-files.ts`), which runs the `onFileMenuChoice()` listeners, closes
the menu, remembers an export and invokes the action from the registry
(`docs/architecture/actions.md`). Help, Tour and Set up are actions
like the rest; the capture-phase listeners `20c-help.js`, `20e-connect.js`
and `20b-onboarding.js` once added are gone. The setup wizard registers with
`onFileMenuChoice()` and closes on *every* choice before the action is asked
whether it can run, keeping only one full-screen modal open at a time
(invariant #19); so a File menu command from the desktop app's native menu
closes the wizard and runs where its shortcut is refused under the wizard,
as in 3.1. The wizard's own Escape/Tab handling listens in the bubble phase
instead, since it can sit open, unnoticed, during an unrelated test.

Since #145 the menu is a dropdown (`src/features/file-menu/file-menu.ts`), but every item is
still one `<button data-file-action>` inside `#file-menu`, exactly once. The
desktop native menu no longer clicks them: `runDesktopMenuCommand` hands the
command to `nativeMenuRunner()` (`src/bootstrap/native-menu.ts`), which runs a
File menu item's action through `handleFileMenuAction(id, "native-menu")`,
reading no rendered state; only a command it does not know (an export
format) still clicks its item. What an item's
state is lives on the button (`hidden`, `disabled`, the `.mi-why` second line
through `setMenuItemReason`), and a label is rewritten through
`setMenuItemLabel`, never the button's `textContent`, which would take its
icon with it. Items that are not actions (the Open recent / Import submenu
parents) carry `data-submenu` instead, so no listener mistakes them for one.

### Merging main into a branch that has `src/`

The old split-file merge recipe is retired. `main` uses `src/`, and
`index.html` is generated and ignored. Merge source changes, then rebuild.

---

## 7. Where to pick up

Read [ROADMAP.md](ROADMAP.md), then check the assigned issue on GitHub.
The architecture milestones and AQ queue are finished. Do not restart them.

**Bugs and features live in GitHub Issues** —
https://github.com/RetroGorilla/splitpage/issues. That is the tracker: open
one before starting work, close it with the commit that fixes it
(`Fixes #12` in the message), and don't keep a second list in a Markdown
file. Labels: `bug` / `enhancement` for the kind, `area:*` (editor,
desktop, installer, server, export, ui) for where it lives,
`needs-decision` for anything waiting on Adam, `blocked` for work that
can't start yet. Issue forms are in `.github/ISSUE_TEMPLATE/`.

Follow My Voice on desktop (#8) runs Windows' own recogniser (System.Speech, offline) through
`desktop/voice/listen.ps1`, driven by `desktop/voice-helper.ts`, which
`desktop/voice-composition.ts` creates and routes (invariants #45–#47).
AQ-37 merged in #1016. Microphone selection later merged in #1258 and
#1292. These merges do not prove a manual real-microphone check passed;
that check has no current confirmation in this record. The manual recipe
is in `docs/WINDOWS-CHECKS.md` §3.

### Historical implementation notes

These notes explain earlier changes. They are not tasks to pick next.

**The header after Direction B (#169).** The row no longer overlaps
itself at any width (#174): its right column is never narrower than its
buttons (`minmax(max-content, 1fr)`), and "the header's widths" in
the stylesheets in `src/styles/` drop what they can as the window narrows — Search to its word
and then its magnifier (#175), the panel toggles to icon + count below
1300, the File button to its mark below 1180, Write to its
icon below 1000, the save status to a dot below 880 — each label staying
the button's name and tooltip. Since PR #233 the panel toggles' and
Write's labels close and open as an animation on the motion tokens
rather than leaving the layout in one frame, and a closed toggle
opens its name on hover (not touch) or keyboard focus over its
neighbours: a negative margin equal to the growth keeps every layout slot
still, the open button is `pointer-events: none` but for a `::before` over
its closed box so the neighbours it covers stay reachable, and the pill is
carried to a neighbour's edge (`--label-x`). Keep the margin, the label's
max-width, the padding and the `::before` edge on one duration, curve and
delay, or the row shivers while it opens. The mark and name are the File button (#166,
still `#btn-file`); the mark is ONE symbol, `#i-mark` in the sprite, which
the header and the New Tab page both `<use>` — a new logo changes that
symbol and nothing else. The title gives way before the facts and your
name never does (#183). `#root` spans the window and only the script is
held to 1800px (#190); the rundown strip runs the window's width, less an
open panel (#189), below 1100px too. One slim scroll-bar style app-wide,
and the page's own bar hidden while a panel is open (#187, #188), its
width handed back (`--page-gutter`, `src/features/panels/script-place.ts`) so nothing steps
sideways; a panel opening or closing keeps the scene at the top of the
view put (`holdScriptPlace`, as the script zoom does). `.claude/skills/run-splitpage-app/tests/85-header-fit.txt`
measures all of it by resizing an iframe; 250–251 the rest.

**#83's temporary migration code is gone (#100, after 3.0.0).** Both
migrators, their faults and tests are deleted; desktop main deletes
`history/v1-backup/` at launch, and IndexedDB v3 drops the v1 stores. One
deliberate difference from the issue's plan: history that was never
migrated (a user who skipped 3.0.0) is kept dormant, not deleted — the
desktop's raw `docs/`/`older/` and any v1 IndexedDB store with rows. It
isn't shown; installing 3.0.0 first is the way to carry it over. A
recovery tool, if ever wanted, finds it by `docs/`/`older/` with no
`migratedFrom` in `index.json`, or by v1 stores surviving in v3.

**Decided and changed (issue #7):** opening a `.docx`/`.md`/`.txt`/`.csv`
starts a **new document** — `loadFileIntoEditor` (`src/application/transitions/file-import.ts`)
now builds a fresh state through `migrateRows()`, so the document gets a new
`docId` and empty `productionTags`, `people`, `brollShots` and `comments`,
and, since #982, it has no save destination. It used to replace only `state.rows` and the title and keep the rest, which meant an
unrelated Word file inherited the last script's breakdown, cast list and
review comments, and Save still pointed at the previous project's file.

**Deprecated: import save-back (Adam, 2026-10-30).** An import now opens
with no home at all (`NO_DESTINATION`), like a new untitled script, and
Splitpage never writes to the imported file: the File menu's and the
desktop menu's Save to file and the conflict dialog's import overwrite are
gone, so nothing calls `saveBackToFile`. The save-back owner, its save
kinds and the `import` home kind stay in the code, unused; see
[saving.md, Deprecated: import save-back](architecture/saving.md#deprecated-import-save-back).

"Draft 2 of the same script" — the workflow that behaviour was useful for —
is the **Paste/Import modal** (`openImportModal`, `src/features/imports/imports.ts`),
which is unchanged in what it keeps and now takes a picked `.docx`/`.md`/
`.txt`/`.csv` as well as pasted text. A `.docx` or `.csv` picked there
bypasses the textarea (`pendingFileRows`) so its columns and formatting
survive.

The one caller that is NOT an open keeps the document: `reloadFileFromDisk()`
passes `{reload: true}`, because re-reading the same `.docx` after it changed
under us is the same document with newer bytes.

**Recent documents (issue #15), contract DESKTOP-RECENTS.** Desktop only.
`recents: [{absPath, title, at}]` sits beside `windows` in
`desktop-state.json`, most recent first, capped at 20 and de-duplicated by
path on read. The list held by `createRecents` in `desktop/recents.ts` is the
authority once the process is up (`recents.load()` at `whenReady`, and
`shellStateAsV2()` carries it into every session write, because that object
REPLACES the file). It is recorded on `deliverOpenFile` and refreshed on
every `set-document-state` report of a file tab, and only a real change
writes. Three IPC calls — `recents-list` / `recents-remove` /
`recents-clear` — all app-wide, all answering with the list as it stands
after. The renderer never sees a path (invariant #34): an entry is
`{fileId, name, title, at}`, and the `fileId` is the same opaque key
`routeOpen({kind:'file', fileId})` takes. It is deliberately NOT in the
app-data bundle (§5 #48) and must not be put in a draft header or anything
a shared session can read — it is a record of what someone has been working
on. The recents list itself is in `src/features/newtab/newtab.ts`.

**The old server and collaboration features are removed** (Adam's decision,
2026-10-28): the first live collaboration, server connections, documents on a
server, share and review links, review mode, Google Drive and the launcher API.
Today's shared scripts are a rebuild on Yjs and `collab-server/`, shipped since
0.5.0: see [native-adapter-design.md](collaboration/native-adapter-design.md). The
standalone HTML export stays a dead copy by design — `standaloneHtmlFor`
still strips `docId`, and nothing in the export connects anywhere. A draft
or session whose home was a server document restores as an unsaved local
copy with all its content.

---

## 8. Working with Adam

- **Get sign-off on anything that changes what they type** — delimiters,
  shortcuts, auto-formatting. Syntax used daily becomes muscle memory and is
  expensive to change.
- **Everywhere else, they hand over full autonomy** and expect work
  delivered, not discussed: *"Build em!"*, *"whole file, fix everything you
  find"*.
- **They report bugs precisely — take the details literally.** *"it seems
  to ask for permission every 60 seconds"* was the entire diagnosis of the
  microphone bug; 60s is exactly Chrome's speech-session limit.
- **Report honestly.** State what was verified, how, and what wasn't. If
  something went wrong — including your own mistake — say so plainly and
  show the repair.
