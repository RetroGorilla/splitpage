# Design: the shared-document layer on standard Yjs

Round 8, 2026-11-19.

When several people open one script together, each copy holds a shared document that the library Yjs keeps in
step. This note designs that layer. It replaces `src/adapters/collab/` under rule 12 of `AGENTS.md`: a library's
standard behaviour is the default. Every figure names its result file ([appendix A](#a-sources)). "Generated" marks
counts from generated test histories, built to hit bad cases, so not rates in real use. The round 8 design left
accounts, invitations, pictures and screen design out of scope; later sections record what was built.

**How to read this file.** It mixes the current design with the record of how it was reached.

- **Current:** [Format 4](#format-4-and-the-f1-hybrid-schema), the
  [desktop file copy](#the-desktop-file-copy-stage-4-part-8) and the
  [known differences](#known-differences-from-standalone-editing). For saving and **Saved to server**, read
  [saving.md](../architecture/saving.md#shared-scripts). To run a relay, read [relay-setup.md](relay-setup.md).
- **Formats 1 to 3:** sections [1](#1-stored-shape) to [12](#12-what-changed-in-round-8) describe the segment, rank
  and join design. All sharing uses Format 4. A device copy left in an older format opens read-only and never
  connects, and an invitation to such a script is refused. The code that reads these formats is in
  `src/adapters/collab/native/`. The commands that edited them have been removed. Format 4 is in
  `src/adapters/collab/format4/`. Where these sections and the Format 4 section disagree, Format 4 wins for a
  Format 4 script.
- **Records of their date:** [build status](#build-status), the [server-stop results](#server-stop-results-and-backup-runbook),
  [where the older plan disagreed](#where-the-older-plan-and-this-note-disagree) and the appendix.
- **Replaced since:** there is no longer a 15 MB size limit (relay storage v9), and decision 19's "no update journal,
  no receipts, no saved to server claim" was reversed on 2026-11-29. Read any later mention of either as history.

## Format 4 and the F1-Hybrid schema

New shared scripts and Format 4 relay sessions use the live adapter in Split and Writer.
Version history reads earlier formats from their own snapshots or the conversion baseline.
A returning device can replace an older copy only when that baseline covers its edits.

A Y.Array orders beat and heading occurrences independently of text storage. Narration lives in
Y.Text strands with embedded beat markers. Conversion starts a strand every 60 beats. A beat
can span several marked ranges after concurrent edits. Each Visual and heading has its own Y.Text.
Maps hold scalar fields, gallery ownership and rank, records and metadata. Splits and Visual
assignments partition narration with markers. Moves change order. An adjacent join removes
markers and inserts any glue in place.

The `order` array stores `b:<id>#<count>` for beats and `h:<id>#<count>` for headings.
The initial count is zero and the run ID is empty. Moving a block increments its count and
appends `@<runId>` with a fresh UUID for that block. Splits and Visual assignments inherit
the parent's count and run ID. The highest count wins, with ties going to the first array slot.
Within each `(strand, runId)` group across the `order` array, the reader places any beat whose
first marker precedes an already-placed member directly before the earliest such member, keeping
narration in reading order even when headings or other-strand beats arrive concurrently. Headings
and spanless beats keep their array positions. A heading or beat inserted right after a beat while
a peer concurrently splits that beat can land between the two halves (standard Yjs same-gap tie,
accepted). Live documents use `gc: false` to retain deleted items.

Decision 7 has two narrow exceptions. A join copies and deletes lower narration when the ranges
are stored apart, and copies and deletes the lower Visual when it has content. Relative positions
follow retained items through splits, moves and adjacent joins. A removed cell cannot supply a
caret for a new copy.

Every join stores one small field entry on the lower beat per cell (`comment-copy-narration`, and `comment-copy-visual`
when the Visual had content): the upper beat's ID and which letters were copied where. A comment being written
while the join arrives follows its words through it. A comment that has no mark left and whose stored beat is not
shown is read as belonging to the beat that beat was joined into, through further joins, and its card says "No
longer marked in script" while the quoted words are still there. "Deleted beat" is left for a beat that was deleted,
or was joined into one deleted later.

Local typing groups until an explicit word boundary or a structural command. For a copy join,
Undo checks the copied destination and Redo checks the restored source. Relative bounds, length,
formatted content and local authorship guard just those ranges. An edit elsewhere leaves the
operation available. A failed guard consumes that entry and returns `skipped`. The next press can
reach an older entry. Empty history items can be passed over in the same press. If two peers
independently copy-join the same text and both undo, both restored copies can appear in the lower
beat. These two outcomes are accepted.

The upgrade reads a complete Format 1, 2 or 3 head once, projects it into a fresh Format 4
document and checks the projection again after reopening. Metadata records conversionId,
generation, sourceFormat, sourceStateVector and sourceBaseline. Keeping the full source update
adds its byte length to the seed and lets a returning device prove content and deletions at its
own snapshot, even with reused client clocks. Format 4 input is refused. A covered old copy can
be retired. A divergent copy needs recovery with its original bytes and a file without the shared
document ID. Invalid metadata, incomplete input or a different script cannot authorize retirement.
Old updates never merge into the new generation.

### Relay upgrade and admission

For a rehearsal, stop the relay and run the following command from the repository root on a copy
of the relay directory. Keep the original directory and picture store.

```sh
node tools/upgrade-format4.mjs <relay-directory> <script>
```

The command takes the relay writer lock, replays outstanding journal entries and refuses a
quarantined script. It stores the converted head and history marker in one transaction. A repeat
run returns the existing generation. The history worker reads earlier snapshots against the
source baseline embedded in the converted head.

After restart, a read-only invitation snapshot lets the device learn the generation. Format 4
writers present `gallery=4` and the exact `generation` on schema 3. Format 3 still uses `joins`.
The app reads the invitation with `readInvitationSeed` and seeds its device replica; a replica the
converted script does not cover is refused with a notice. Reopen an existing Format 4 replica with
`openFormat4LiveSession` and `openFormat4Relay`.

## The desktop file copy (Stage 4 Part 8)

Decision 10 adds a one-way copy for a script shared from a saved desktop
`.splitpage` or Markdown file.
INV-51 still governs autosave. A shared session keeps both `autosave` and
`saveDestinations` off. The file-copy owner watches shared revisions and
picture availability, then captures and formats the current script after idle.
The ordinary file keeps its original document ID. A fresh share leaves the
source bytes alone until an edit, unless the script held a place of a linked
file that the saved file lacks.

The desktop reserves the path and stores its SHA-256 fingerprint in desktop
state. It checks the file before writing, uses the existing atomic writer and
checks the bytes after writing. Opening a reserved path routes to the retained
replica. An external change requires a choice. Before Leave or Stop sharing,
the owner requires a complete, checked write or an explicit decision to proceed
without updating it. Close and quit keep the replica and path association.

A new shared script holds no local place of a linked file. Versions up to 0.9.2
stored those places in the shared data, and an older co-writer can still add
one. Every reader of a shared script leaves them out (`showsPlaces` in
`format4/session.ts`): the open script, its exports, versions and copies. They
stay in the stored data. Each link is one value under one key, so taking a place
out means writing the whole link again. If a co-writer removes that link at the
same time, the write brings it back, and if they change it, one of the two
writes is lost.

The owner of the file copy therefore remembers the
place of each link by beat ID, file name and size. Each write fills those places
into its own copy of the script, and Leave and Stop sharing fill them into the
script that opens. The shared document never receives a place. A link gets none
when equal links in one beat had different places, or when the beat now has more
equal links than before. A copy saved under a new name holds none.

- **A new share** takes the places from the script being shared, which can be
  newer than its file. The file is not read. When it lacks one of these places,
  or holds fewer equal links, the first write starts at once instead of after an
  edit and the idle delay.
- **A shared script that is opened again** has them only in its file. The owner
  reads it before the first write, and again after a refused one, and takes
  nothing else from it. A failed read writes nothing and counts as
  `unavailable`. A file that was read but is not a script is written without
  places.
- **The bytes read are the bytes replaced.** The write carries their fingerprint,
  and the desktop refuses it as stale when the file holds other bytes. The owner
  then reads and tries again, at most twice, before it reports `unavailable`.

For Open #2, use a 2-second idle delay and at least 30 seconds between
background writes. Close, quit and explicit actions bypass the interval.
To reproduce the measurement, run this command from the repository root.

```sh
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tools/measure-file-copy.mjs
```

On Windows with Node 24.22.1, the benchmark formats a 900-beat script from the
long demo (933,319 bytes, no picture bytes) and times 25 writes after three
warmups. The first run took 171 ms median and 218 ms p95 in total. A later run
with separate timers recorded the following wall-clock times.

| Step | Median | p95 |
| --- | ---: | ---: |
| App capture and project formatting, including normalisation | 150.0 ms | 184.5 ms |
| Desktop write, including SHA-256 checks, sync, rename and readback | 9.0 ms | 9.7 ms |
| Total per sample | 158.5 ms | 193.3 ms |

The app test harness runs in Node. These times cover capture, formatting
and checked disk I/O. Electron IPC, desktop state persistence and picture
loading are outside the benchmark.

## Build status

Slice 7's open acceptance cases are listed in [appendix O](#o-acceptance-cases-from-the-outside-review). The Slice 8
adapter removal landed on `main` at `0b7102f6a` ([#1745](https://github.com/RetroGorilla/splitpage/pull/1745),
[#1746](https://github.com/RetroGorilla/splitpage/pull/1746),
[#1747](https://github.com/RetroGorilla/splitpage/pull/1747),
[#1750](https://github.com/RetroGorilla/splitpage/pull/1750)). The native session runs Split and Writer with buffered
narration and Visual input, composition, local undo and selection replay. The editor routes include beat and
heading structure, anchored blank-beat insertion, Writer Markdown headings, Find and replacement, plain inline
formatting, beat status and duration, picture galleries, comment threads and production registries.

Stage 3 Parts 1, 2, 3a, 3b, 4, 5, 6 and 7 of the [Stage 3 plan](stage-3-service-plan.md) are on `main` through
`5a066c535`, alongside Part 8 evidence/runbook preparation ([#1762](https://github.com/RetroGorilla/splitpage/pull/1762)),
management-secret rotation coverage ([#1763](https://github.com/RetroGorilla/splitpage/pull/1763)) and synthetic hook-throw boundary coverage ([#1764](https://github.com/RetroGorilla/splitpage/pull/1764)):

- **Part 1 ([#1754](https://github.com/RetroGorilla/splitpage/pull/1754)):** versioned SQLite storage, per-script
  lifecycle (`pending`, `active`, `deleted`), hashed revocable invitations and wire/schema version checks; the
  environment-wide access token is removed.
- **Part 2 ([#1757](https://github.com/RetroGorilla/splitpage/pull/1757)):** constant-time management-secret `/api/`
  owner HTTP endpoints (`POST /api/scripts` with `Idempotency-Key`, issue, list, revoke, delete — covered by HTTP
  tests, plus clean-restart management-secret rotation in `server-owner.test.ts` via
  [#1763](https://github.com/RetroGorilla/splitpage/pull/1763)) and the `collab-server/owner-command.ts` CLI (`issue`,
  `list`, `revoke`, `delete` over `https:`; CLI wrapper not yet covered by automated tests).
- **Part 3a ([#1756](https://github.com/RetroGorilla/splitpage/pull/1756)):** authenticated `/api/scripts/<id>/pictures/<sha>`
  PUT and GET validated through `shared/blob-policy.ts` (16 MiB per picture, 200 MiB per script, four 16 MiB staging
  slots, storage version 3 upgrade).
- **Part 3b ([#1761](https://github.com/RetroGorilla/splitpage/pull/1761)):** client-side shared picture upload and
  download retries using existing IndexedDB and desktop picture stores, placeholder rendering and replacement,
  required-picture join hydration, missing-picture export reporting across shared file and PDF formats,
  [Picture availability (Stage 3 Part 3b)](#picture-availability-stage-3-part-3b) and the updated
  [INV-52](../architecture/invariants.md#inv-52--persist-local-pictures-before-writing-their-references) (PR CI
  [`45113976544`](https://github.com/RetroGorilla/splitpage/actions/runs/45113976544) passed `checks`, all 8 `Tests`
  shards, `relay-container-smoke` and `desktop-smoke`; `main` push
  [`45114718488`](https://github.com/RetroGorilla/splitpage/actions/runs/45114718488) passed all 8 `Tests` shards;
  browser suites `03`, `384`, `954`, `1010` and `relay-invitation.mjs` passed locally on `#1761`, with scheduled
  nightly execution of `1010` still pending).
- **Part 4 ([#1755](https://github.com/RetroGorilla/splitpage/pull/1755)):** production desktop `splitpage:native-replica`
  IPC with OS key store encrypted membership (test-only `splitpage:test-native-replica` channel removed), separate
  browser IndexedDB invitation store, scoped `enterRetained` entry, one-writable-tab/window enforcement and leave
  erasure.
- **Part 5 ([#1758](https://github.com/RetroGorilla/splitpage/pull/1758)):** relay-served release browser shell
  (`SPLITPAGE_APP_DIR=/app`, `Splitpage-Deployment` header) and test-build-gated (`node build.mjs --test`)
  `/?join=<id>#<token>` fragment scrubbing before logging. Release builds (`node build.mjs`, including the shell
  bundled in `collab-server/Dockerfile`) omitted `?join=` handling and fragment scrubbing until Stage 4 Part 16 and
  never include `__sharedTest`.
- **Part 6 ([#1759](https://github.com/RetroGorilla/splitpage/pull/1759)):** bounded runtime limits (total connections,
  per-invitation connections, per-socket message rate, in-flight uploads, WebSocket and HTTP bounds), distinct temporary
  vs permanent refusals, private `GET /api/status` and the read-only container verified in CI `relay-container-smoke`
  when relay-affecting paths change.
- **Part 7 ([#1760](https://github.com/RetroGorilla/splitpage/pull/1760)):** consistent verified SQLite + picture bundle
  backups (`relay-*.backup`), atomic `last-backup.json` marker recorded after sync, and isolated restore revoking every
  invitation while keeping deleted scripts deleted.
- **Part 8 evidence and runbook prep ([#1762](https://github.com/RetroGorilla/splitpage/pull/1762),
  [#1763](https://github.com/RetroGorilla/splitpage/pull/1763)):** fail-closed cutover recipe (final 13 cutover fixture
  checks on `#1762`), runbook archive-publication record and loopback verification proxy, management-secret rotation
  regression in CI (PR CI [`45115423148`](https://github.com/RetroGorilla/splitpage/actions/runs/45115423148) and `main`
  push [`45116283823`](https://github.com/RetroGorilla/splitpage/actions/runs/45116283823) green; closing local gate hit
  a Windows cleanup `EPERM`, then focused rerun passed), and synthetic hook-throw boundary regressions in
  `tests/adapters/collab/native/server-admission.test.ts` (valid provider traffic with synthetic throws; actual
  invalid-frame runtime outcome/state remains unverified, as noted in the evidence table).

### Stage 4 and 5: sharing, joining, version history and presence

The Stage 4 and 5 plan of 2026-11-23 is on `main` through `452ce26d8`. Part 16 turns the collaboration build setting on for release builds, and Part 15 adds remote carets and selections.

- **Part 1 (`5b490a29e`):** relay storage v4. Invitations have an `owner` or `guest` role and record the creation
  that issued them. A creation carries a content hash and stays untouched until its first authentication. A retry
  with the same hash replaces only that creation's credentials, and only while the script is untouched. Abandon
  deletes only an untouched script. Reset link revokes guests only. Guests have their own connection limit, and the
  command-line tool gains roles, reset and a script list.
- **Part 2 (`fb9e74e1b`):** collaboration state owners, the shared save status wording on `#btn-save`, the File
  menu card and the Writer top bar, and a banner layer that stays visible over Writer.
- **Part 3 (`ddcdc36a3`):** the desktop relay setup window at `splitpage://relay-setup` (`connect-src 'none'`, one
  channel to main), the management secret kept by main in the operating system's key store, and the build setting
  that gates every collaboration entry point.
- **Part 4 (`8f8cd72e0`):** **Share this script…**, the stored membership record with role and guest link token
  (single-token records read as guest), and `wss:` in the connection policy.
- **Part 5 (`5101997ea`):** the **Shared** pill and popover, **Copy link**, **Reset link**, **Stop sharing**,
  **Leave**, the shared File menu, and owner controls for a second owner desktop.
- **Part 6 (`e021af8b4`):** the Join screen, fragment removal before any log, the name and colour prompt, and
  progress-based waits: 30 seconds and one restart for loading the script, and pictures that fail only when they
  stop arriving.
- **Part 7 (`fb19f18d4`):** the desktop `shared` tab source, restore after restart including offline, shared
  scripts in Recent with a `Shared` badge, and reopening in the browser app.
- **Part 8 (`b59df5a91`):** [the desktop file copy](#the-desktop-file-copy-stage-4-part-8).
- **Part 9 (`1366646e2`):** presence: initials in the pill, **Here now**, jump to a person's beat, Rundown markers,
  the dot beside a beat and the Writer sign on a visual being edited.
- **Part 10 (`6e8786bf6`):** the shared **+ Add beat** bar, the editable shared title, and the first-beat input in
  an empty shared Writer.
- **Part 11a (`a5146d906`):** [relay version history](#relay-version-history-stage-4-part-11a), storage v5.
- **Part 11b (`bb1d7082b`):** the History panel lists relay versions and opens one read-only, with **Save a copy…**
  and **Put this beat back**. A version names the people who edited since the previous version (option C), not the
  people present when it was stored. The relay records the presence name of each connection that sends a change.
  Storage v9 includes those names in the atomic store. Names come from the presence profile and are unverified.
- **Parts 12a (`6da0ce294`) and 12b (`c312eaf69`):** the pending-edit journal stored with the local copy, the
  offline clash banner and the **What changed while offline** screen with **Put it back**.
- **Part 13 (`b26c644cb`):** the link password. Storage v6 holds a salted `scrypt` key per guest link, a password
  is exchanged for a device credential, and a password change refuses with `password-changed`. Storage v7 ties
  each device credential to its guest link.
  Revoking a guest device withdraws that credential. Anyone who still has the active guest link and password can
  join again. Use **Reset link** to withdraw guest access and issue a new link.
  Before offering **Re-enter password**, a returning copy checks that the stored guest link is active and the
  script is still shared. It posts `{"password":null}` to the existing password exchange, which returns HTTP 428
  for a protected link or echoes the active unprotected link token. Neither response issues a new credential.
  A temporary failure lets the guest retry. For a protected link, **Re-enter password** uses the successful
  check to open the password prompt. The relay checks the link again at submission. The client can update before the relay.
- **Part 14 (`f6b609cb9`):** phone layouts, keyboard use and announcements, the Collaboration section of the help,
  and the [relay setup guide](relay-setup.md).
- **Part 15 (`452ce26d8`):** remote carets and selections. Peers send their caret or selection as two Yjs relative
  positions in presence, checked strictly on receive. An overlay outside the editable cells draws marks in Split and
  Writer, mapped through painted-but-unshared text, only after the shared session connects and syncs and only for a
  resolvable position in a visible beat field. A Writer visual caret needs the matching visual box open in the receiving
  view; otherwise only the "Visual in use" indicator can appear. Present mode suppresses marks on either side, and
  scene headings have no remote mark. Writer selections that cross beats clamp to the focus beat. Redraws are queued
  on presence, view, focus, scroll, resize and changes to the shown text surface.
- **Part 16 (`4c402da29`):** release builds (`node build.mjs`, desktop staging, the portable package and the relay image) include
  the collaboration UI, its help section and `wss:` in the connection policy. Test hooks, `__sharedTest`, the test
  build's `ws://127.0.0.1:*` policy and the loopback HTTP relay stay in test builds only. The desktop build setting
  records `testRelay` separately, and only that flag lets the relay owner accept `http://127.0.0.1:<port>`. In the
  app, `relay-address.ts` holds the same rule for joining, sharing, restored tabs and reopened shared scripts, so a
  release build refuses a saved loopback reference before it sends any request. The
  [performance record](../architecture/performance-record.md#collaboration-stage-4-and-5-624bf5a25-to-ac0d3bc4b)
  holds the final standalone and shared comparison.

### Stage 3 deployment evidence

This records the November 2026 cutover, not where the relay runs today. The owner's relay has since moved to a
hosted container service and is deployed by hand: merging to `main` does not update it.

On 2026-11-23, the owner's relay switched to the image built from `f5918ba78` on a fresh direct-pool volume.
The legacy relay stopped cleanly and its data directory was kept aside. The new relay passed startup checks,
served the release shell over HTTPS and refused unauthenticated management requests.

- A disposable script was created through the owner API. The laptop loaded a desktop edit, and an
  already-connected desktop browser received the laptop edit. A fresh laptop session decoded the 47 × 29
  picture uploaded from the desktop editor.
- Revoking a test invitation disconnected both live browser sessions and refused a fresh join. The temporary
  laptop invitations were revoked after their checks.
- An encrypted picture-inclusive backup was uploaded to an off-machine archive and downloaded for SHA-256
  comparison. The isolated restore contained one document and two pictures with all previous invitations revoked.
  The restored relay started without external network access, and a fresh invitation downloaded both pictures
  with matching SHA-256 hashes.
- A daily backup job was installed with a failure notification. A one-time cron run of the same job verified
  off-machine publication separately from the local relay backup marker.

The [Stage 3 evidence status](../COLLABORATION-PLAN.md#stage-3-evidence-status-main-at-5a066c535) records the
remaining wire-level validation gap. CI covers recovery from synthetic hook exceptions with valid provider
traffic. The runtime outcome of an invalid authenticated WebSocket frame remains unverified.

The standard shared test hook `__sharedTest` opens only the native session and exists only in test builds. Since
Stage 4 Part 16, release builds (`node build.mjs`) enter shared mode through sharing, joining and reopening, with
`?join=` handling and fragment scrubbing, and accept only HTTPS relays.

All legacy shared-adapter code (112 source files outside `src/adapters/collab/native/`), its 183 dedicated test files,
the legacy app fixture (`tests/collab/legacy-app/`) and generated `_legacy-shared-tests.html` page, 29 legacy
`src/test/shared-*` suites, the old editor wiring and Recovery panel, 16 legacy-only mutation manifests (including
`undo-slow-mutants.json`), and the "Old adapter tests" CI job are removed. Across `5fceae0c2..0b7102f6a` that totals
494 tracked deletions (187 `src/`, 303 `tests/`, 4 `tools/`), reducing discovered root tests from 1,132 to 887 (258
removed, 13 added, net -245 files; zero browser suites removed in range). `src/adapters/collab/` then held only `native/`
(34 source files). The [slice 8 app test mapping](slice-8-test-mapping.md) is closed with zero retained legacy rows,
and [stage 3 removal evidence](stage-3-removal-evidence.md) records the deleted-test dependency table and baseline
mutation IDs. Issues [#1748](https://github.com/RetroGorilla/splitpage/issues/1748) and
[#1749](https://github.com/RetroGorilla/splitpage/issues/1749) were separate defects and are closed. Post-merge standalone
performance (`5fceae0c2` vs `0b7102f6a`, 3 rounds on Windows/Edge 158) is recorded in
[performance-record.md](../architecture/performance-record.md#collaboration-legacy-adapter-removal-slice-8-5fceae0c2-to-0b7102f6a)
(no p50 budget crossed, zero long tasks, unchanged layout read counts), and before/after `main` push CI runs
([45046093872](https://github.com/RetroGorilla/splitpage/actions/runs/45046093872) vs
[45078179364](https://github.com/RetroGorilla/splitpage/actions/runs/45078179364)) dropped workflow time from 691 to
404 s, root wall time from 660 to 379 s, aggregate shard job-seconds from 3,890 to 2,077 s, and test shard jobs from
11 to 8.

A successful native switch restores a Writer or Split selection only when focus stayed in that editor and the
touched beats, joined narration members and headings keep their identities, order and text. If a captured
selection cannot be restored, there is no caret and typing waits until the person places one. Leave ends an
existing entry wait. If Leave itself cannot restore a captured selection, it clears the stale selection and
waits for a new caret. App stop and entry rollback release any active wait.

## Known differences from standalone editing

Most rows were written before 2026-12-18, when solo scripts still used the old engine, so "standalone" in them means
that engine. Solo scripts now open on Format 4 in this same editor. Try a difference in the app before relying on it.
[session.md, What runs today](../architecture/session.md#what-runs-today) says which engine runs when.

| Area | What a person sees in the native shared editor | Source |
| --- | --- | --- |
| Empty Writer | An empty shared script in Writer shows a first-beat input (`.empty-script-input`) for typing and IME composition, placing the narration caret after the first committed text. On app stop, an unfinished composition in that field is discarded and the empty script lands as an unsaved standalone copy. | [Native hook app tests](../../src/test/shared-native-hook-mapped-app.test.mjs), [native app stop test](../../src/test/shared-native-routes-lifecycle-app.test.mjs) |
| Script title | Shared title edits write the title text without changing `titleOrigin` (local file-naming metadata). | [Shared editor fixes app tests](../../src/test/shared-native-editor-fixes-app.test.mjs) |
| Target length and reading speed | The rundown target, the title panel target and the words-per-minute field write the script's `targetSeconds` and `wordsPerMinute` for everyone in one native write, so every copy shows the new target and recomputes durations. Concurrent sets end on one value. The author's Undo restores the previous value. | [Native meta tests](../../tests/adapters/collab/native/meta-commands.test.ts), [browser suite 1269](../../.claude/skills/run-splitpage-app/tests/1269-shared-target-wpm.txt) |
| Saving | The header, File menu and Writer use the same status. **Saved to server** requires a written local copy, a confirmed durability barrier and positive relay evidence for every required picture. Other states use the device wording, such as **Saved on this device · syncing** or **Offline · saved on this device**. Autosave and **Create bundle…** are hidden. | [Shared save status tests](../../tests/features/title/shared-save-status.test.ts), [Shared scripts](../architecture/saving.md#shared-scripts) |
| The original file | On the desktop that shared a saved file, the shared script writes itself into that file one way, after edits settle and on close. Only the local places of linked files are read back from it, when a shared script is opened again, and they never enter the shared document. Leave and Stop sharing first need a checked write or a choice. Other devices keep no file copy. | [File copy departure tests](../../tests/adapters/collab/native/file-copy-departure-app.test.ts), [the desktop file copy](#the-desktop-file-copy-stage-4-part-8) |
| Version history | The History panel lists versions kept by the relay, not this device's snapshots, and needs a connection. A version opens read-only. **Save a copy…** makes a standalone file with a new `docId`, and **Put this beat back** adds a fresh beat as one undo step. It also brings back a deleted B-roll shot, Production item or owner the beat points to, as that version held it. A record that still exists keeps today's values, and a new record with the same name is used instead of a duplicate. **Show changes** marks up the words and names the other parts that differ, such as Production items, B-roll shots or comments. It says “No changes” only when nothing a person can see differs. **Restore for everyone** replaces the shared script with a version. The owner can do it, and so can account Editors when the owner allows it. The script from before the restore stays at the top of the list for 7 days, and Undo and Redo are cleared for everyone. A version names the people who edited since the previous version, by the names they typed. The source file's own versions appear only when it is opened as an ordinary document. | [Shared history app tests](../../tests/adapters/collab/native/shared-history-app.test.ts), [put-back record tests](../../tests/adapters/collab/format4/put-back-records.test.ts), [comparison tests](../../tests/adapters/collab/format4/history-other-changes.test.ts) |
| Joined row removal | A joined row keeps its member beats. The row's Remove acts on its visible head. | [#1682](https://github.com/RetroGorilla/splitpage/pull/1682) |
| Joining beats in Writer | **Join Back** and **Join Next** in the beat menu and Alt+Backspace join two beats in one transaction and one undo step, with the standalone result: the text with its formatting, tags and comment marks, both Visual texts with a line break between them, both galleries, B-roll and the higher status, the caret at the seam and “Joined the beats and kept both visuals.” when both had visuals. A join into or out of an already joined row with an empty beat at its head, middle or end gives the standalone text and spacing, and Undo puts back the selection held before the join, forward or backward. Across a scene heading the join is refused with the standalone notice. The join sets the existing join flag on the lower beat, so a co-writer typing in either beat at the same moment keeps every letter, and the author's Undo separates the beats and keeps that typing. If an unseen co-writer change put another beat between the two, the join is refused with “This is not available in a shared session yet.” Comments follow their highlighted words to the joined beat and back when the join is undone. The shared reader uses the first visible highlight in script order. If all highlights are deleted, the comment stays on the joined beat until the join is undone. | [Native Writer join tests](../../src/test/shared-native-writer-join-app.test.mjs), [Writer boundary cases](../../src/test/shared-native-undo-caret-mapped-app.test.mjs) |
| Cue colon replacing a line break | If the second line still carries a cue mark from a deleted `Music:` prefix, replacing the break between `SFX` and `tone` with `:` creates the cue. The first shared Undo restores both lines. The first standalone Undo leaves plain `SFX:tone`. | [Native sound cue app tests](../../src/test/shared-native-audio-cues-app.test.mjs) |
| Split Remove with an unseen peer change | The first click arms Remove while buffered typing and the held peer change can remain out of the projection. Confirmation settles the typing and then removes the intended beat. If a peer join hid that beat, confirmation clears the arm and warns once. | [Native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs) |
| Moving past a heading | Scene headings have their own positions in the ranked outline. Moving a beat across a heading can change which beat follows that heading. | [#1682](https://github.com/RetroGorilla/splitpage/pull/1682) |
| Moving a scene | **Move scene ↑**, **Move scene ↓** and dragging a scene header move the heading and all its beats in one transaction and one undo step, as in standalone. The beats are read from the live outline when the move is written, so a beat a co-writer added to the scene earlier moves with it. A beat a co-writer adds to the scene at the same moment stays at the scene's old place, under whatever comes before that place. A beat a co-writer moves out of the scene at the same moment ends up in one of the two places, the same on every copy. If an unseen co-writer change alters where the scene would land, the move is refused with “This is not available in a shared session yet.” and nothing changes. | [Scene move tests](../../src/test/shared-native-scene-move-app.test.mjs), [native undo app tests](../../src/test/shared-native-undo-structure-app.test.mjs) |
| Entering shared mode with Writer open | With the caret at offset 5 in the first beat, Writer stays open and the text stays intact. Focus moves to the page body and the visible caret disappears. Typing immediately inserts nothing. Returning focus to Writer without placing the caret puts it at offset 0 of the first beat, where typing inserts before the existing text. Entry through the old backend kept the caret at offset 5. | [#1694](https://github.com/RetroGorilla/splitpage/pull/1694) |
| Writer move with stale paint | A cross-beat Alt+Arrow move refuses if a peer edit has invalidated the paint needed to resolve the selection. The selection and buffered typing stay in place. | [#1683](https://github.com/RetroGorilla/splitpage/pull/1683) |
| Writer command with missing paint | Enter leaves the text and beats intact on both copies and shows “This is not available in a shared session yet.” ArrowRight on a line whose paint is out of step leaves both copies intact without a warning. The legacy editor showed “This line changed. Try writing again.” on ArrowRight. | [Native hook app tests](../../src/test/shared-native-hook-mapped-app.test.mjs) |
| Writer heading name | Deleting all of a heading's text keeps the heading on screen, empty, while the caret stays in it, as in standalone. Nothing is written until the person acts, so co-writers keep seeing the stored name. Typing renames the heading through the text it replaced, so a co-writer's concurrent rename keeps its letters. Moving out of the heading, Backspace, Enter, Delete, closing Writer and leaving the shared session remove it in one transaction and one undo step, with the standalone caret; a stopped session lands a copy without it. Undo, Redo and a co-writer's rename, removal or move of that heading drop the empty state at once and show the live heading. Backspace at the start of a scene's first beat moves the caret to the end of the heading, and Delete at the end of the beat before a heading moves it to the start of the heading. Delete at the end of a heading moves to the scene's first beat. None of these writes anything, as in standalone. | [#1682](https://github.com/RetroGorilla/splitpage/pull/1682), [empty heading tests](../../src/test/shared-native-writer-empty-heading-app.test.mjs), [heading edge tests](../../src/test/shared-native-writer-heading-edges-app.test.mjs) |
| Backspace at a heading's start | The heading goes and its words become a beat above the scene's first beat, in one undo step, as in standalone. The step stores `removed` on the heading and leaves its stored name alone; the beat holds a copy of the words. A co-writer's rename at the same moment is hidden with the heading, and Undo shows it. Two people doing it at once get two such beats, and undoing both gives the one heading back. | [Heading edge tests](../../src/test/shared-native-writer-heading-edges-app.test.mjs), [Browser checks](../../.claude/skills/run-splitpage-app/tests/1430-shared-writer-heading-edges.txt) |
| Splitting a heading into narration | Enter at the start of a heading inserts a beat above it. Enter at the end moves to narration. Enter or paste that would move an existing heading suffix into a new narration beat is refused so a concurrent deletion of those letters stays effective. | [Writer heading tests](../../tests/adapters/collab/native/writer-edit.test.ts), [Writer browser checks](../../.claude/skills/run-splitpage-app/tests/1216-shared-writer-flow-clipboard.txt) |
| Writer Enter on a blank | A second Enter on the blank between `Hello` and `World` in one paragraph removes the blank and starts a paragraph at `World`, with the caret at its start. Undo restores the blank and its caret. | [Writer paragraph checks](../../.claude/skills/run-splitpage-app/tests/1473-shared-writer-second-enter.txt) |
| Writer Enter on a selected prefix | Enter with `Wo` selected at the start of the second beat `World` keeps `rld` in that beat and starts a paragraph there, with the caret at its start. | [Writer Undo tests](../../src/test/shared-native-undo-structure-app.test.mjs) |
| Writer Enter deleting and inserting | Enter can delete a selection and insert an adjacent blank in one edit. Undo restores the original selection. | [Writer Undo tests](../../src/test/shared-native-undo-structure-app.test.mjs) |
| Peer text inside a pending split selection | A split deletes a peer character inside the resolved selection if the update arrived before the press, even while the editor still shows the earlier text. Both copies show the split without that character. Undo restores what the split deleted. | [Owner decision and native coverage](slice-8-test-mapping.md#peer-insertion-inside-a-pending-split) |
| Peer text inside a Writer composition replacement | A composition replacement removes a co-writer's character that arrived inside the replaced selection before the editor painted it. Replacing `bc` in `abcd` with `β` after a peer inserts `X` between `b` and `c` leaves `aβd` on both copies. Undo restores `abXcd`. | [Native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs) |
| Split shortcut after an unseen structural edit | Alt+Enter or Ctrl+Enter can warn once when a peer split or join changes the target or insertion gap. The person's buffered letters settle and the peer's structure remains. After placing a new selection, the person can press again. | [Native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs), [pending-structure tests](../../src/test/shared-native-pending-structure-app.test.mjs) |
| Alt+Arrow on a live narration beat | Alt+Up and Alt+Down move an addressable beat and preserve its narration caret. The legacy shared editor refused the gesture. On the first beat, Alt+Up stays quiet at the top boundary and settles buffered typing (see [Slice 8 editor decisions](#slice-8-editor-decisions)). | [Native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs), [native undo tests](../../src/test/shared-native-undo-structure-app.test.mjs), [native Audio refusal matrix](../../src/test/shared-native-split-audio-refusals-app.test.mjs), [native suite 1005](../../.claude/skills/run-splitpage-app/tests/1005-shared-native-split-audio-refusals.txt) |
| Writer Markdown undo | With separate keypresses, both modes undo the conversion of `# Intro`, then remove `Intro`, then `# `. When a script dispatches all the input events synchronously in one turn, solo editing records the typed line as one change. | [Browser keypresses](../../.claude/skills/run-splitpage-app/tests/1500-writer-markdown-word-undo.txt), [Synchronous input](../../src/test/shared-native-undo-app.test.mjs) |
| Writer Markdown in a joined row | Enter turns the words before the caret into a heading, even when they span joined beats. The remaining narration keeps its part of the separator and the beat keeps its Visual. Leaving a complete heading line can move the heading to the following beat. | [Joined heading checks](../../.claude/skills/run-splitpage-app/tests/1499-shared-writer-joined-heading.txt) |
| Concurrent Writer Markdown conversion | Two conversions of the same line can leave two stored headings and one visible title. Text that survives only in the other title is hidden. This can be the suffix after the earlier Enter position, or letters one writer added before converting. | [#1687](https://github.com/RetroGorilla/splitpage/pull/1687) |
| Undo after typing and forward Deletes | In Writer and Split, start with `a\|bcd`, type `Z`, then forward-delete `b` and `c`. The first undo restores `aZ\|bcd` and the second restores `a\|bcd`. The legacy shared editor restored `abc\|d` in one undo. | [Native app tests](../../src/test/shared-native-measure-undo-mapped-app.test.mjs) |
| Cross-beat text | In Writer, selections can span beats and headings for cut, paste, typing, deletion, formatting, and Enter. | [Writer edit comparisons](../../tests/adapters/collab/native/writer-edit.test.ts) |
| Joined text | Joining merges the two beats into one, so the words around the old seam are edited like any other words. | [Mounted joined input tests](../../src/test/shared-native-join-delete-app.test.mjs), [separator tests](../../tests/adapters/collab/native/join-separators.test.ts) |
| Visual split | In Split, Alt+Enter removes selected text and starts a new beat at a Visual boundary. Concurrent cuts share the original text. Identical cuts can leave an empty beat. Narration and the gallery stay on the original beat. Ctrl+Enter adds a blank beat. | [Visual race tests](../../tests/adapters/collab/format4/visual-races.test.ts), [Split Visual tests](../../src/test/shared-native-split-visual-refusals-app.test.mjs), [browser suite 990](../../.claude/skills/run-splitpage-app/tests/990-shared-native-refusals.txt) |
| Person suggestions in Split Visual | Ordinary shared Split Visual typing opens and refreshes `@` person suggestions as in standalone. Collapsed-caret Tab cancels, closes the picker and warns once without writing. Selected Tab before `selectionchange` cancels silently, closes the picker and keeps Visual focus and selection; after `selectionchange` naturally closes the picker, Tab is uncanceled and moves focus. During CDP preedit, the picker stays refreshed until uncanceled composing Tab moves focus, closes the picker on blur and commits the preview once without warnings. Physical OS IME behavior remains unverified. | [Native picker app tests](../../src/test/shared-native-split-visual-person-picker-app.test.mjs), [native Visual refusal matrix](../../src/test/shared-native-split-visual-refusals-app.test.mjs), [native suite 1004](../../.claude/skills/run-splitpage-app/tests/1004-shared-native-split-visual-person-picker.txt), [Slice 8 test mapping](slice-8-test-mapping.md#split-visual-refusal-matrix) |
| Formatting at a caret | A collapsed format toggle warns once and settles any buffered unformatted text immediately across shortcut (`Ctrl+B/I/U`) and input (`formatBold`/`formatItalic`/`formatUnderline`) forms. Plain inline formatting can be applied to an addressable selection (see [Slice 8 editor decisions](#slice-8-editor-decisions)). | [#1684](https://github.com/RetroGorilla/splitpage/pull/1684), [native Audio refusal matrix](../../src/test/shared-native-split-audio-refusals-app.test.mjs), [native suite 1005](../../.claude/skills/run-splitpage-app/tests/1005-shared-native-split-audio-refusals.txt), [Slice 8 test mapping](slice-8-test-mapping.md#split-audio-refusal-audit) |
| Concurrent full-beat bold and typing | When one copy bolds a whole beat and another concurrently appends plain text before exchange, standard Yjs ordering decides whether the suffix inherits bold (`<strong>Hello!</strong>`) or stays plain (`<strong>Hello</strong>!`) across the two client ID orders. Every copy converges, peer Undo removes bold while keeping the typed suffix plain, and buffered delivery after the bold arrives keeps the suffix plain. | [Native hook app tests](../../src/test/shared-native-hook-mapped-app.test.mjs), [native formatting tests](../../tests/adapters/collab/native/format-commands.test.ts) |
| Editing inside a Split cell | Enter and Shift+Enter can insert a line break, a selected range can receive inline formatting, and history shortcuts undo and redo the edits. During composition these gestures leave the draft in place. | [Native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs), [stale-target tests](../../src/test/shared-native-stale-target-app.test.mjs) |
| Production tags in Split Visual | Select words and choose a category from **Tag**, or type a category keyword and press Tab. A tag reuses the existing Production record for its category and name. Undo removes the inline mark and keeps the Production record and its fields. Undoing a typed tag also restores the keyword and the words as typed. When the last mark is gone, Production shows **Not in script** and offers **Delete from list**. Shared drafts show the keyword until Tab. | [Shared production tag tests](../../src/test/shared-native-production-tag-field-app.test.mjs) |
| Editing a tag while a co-writer types | **Edit tag** keeps the letters typed so far, and the caret in them, when a co-writer changes the rest of the same cell: the edit is moved to the tag's stored letters in the new text. It works in Split Visual, Split Audio and the Writer Visual box, and across the members of a joined row. The edit ends with “Tag edit wasn't applied because the text changed.” only when a co-writer types inside the tag, deletes any of its letters, removes the tag or changes its item. While you compose a character, the editor waits until composition ends to show the co-writer's text. After **Done** or Enter the caret is right after the tag. For an existing tag inside another tag, typing resumes after the outer tag. Undoing a tag, a change to one or its removal puts the caret after its words. | [Shared production tag tests](../../src/test/shared-native-production-tags-app.test.mjs), [shared tag field tests](../../src/test/shared-native-production-tag-field-app.test.mjs), [tag caret tests](../../src/test/tag-caret-app.test.mjs) |
| Find bulk tags in Split | **Tag all as…** applies eligible Visual labels and creates the Production entry in a single transaction. Undo removes the labels. The entry and any edits to it remain available in Production. A phrase split by an inline picture counts once, with the picture between the labelled text segments. A match that holds a link, a person or B-roll chip, or a tag hidden under a crossing one is skipped, and so is a match a co-writer typed into before the write. | [Native bulk tag tests](../../tests/adapters/collab/native/bulk-tags.test.ts), [browser suite 1212](../../.claude/skills/run-splitpage-app/tests/1212-shared-find-bulk-tags.txt) |
| Tag all mentions | **Tag all mentions** on a Production card labels every untagged Visual mention, across beats and joined rows, in one transaction with one Undo step, as standalone does. Words already inside another tag are skipped, as standalone skips them; tags are never nested. A mention a co-writer edited after the press is skipped and the notice counts only the labels written. | [Native tag range tests](../../tests/adapters/collab/native/tag-ranges.test.ts), [native record parity tests](../../src/test/shared-native-record-refusal-parity-app.test.mjs) |
| Tag field in Writer and Split Audio | The **Tag** field opens in the Writer Visual box, in Writer beats and in Split Audio, from the **Tag** button, from Ctrl+Shift+L and, in a beat or Audio cell, from a caret inside a word. It offers the same suggestions, **Apply**, **Shift+Enter** and **Also tag the other mentions** as standalone, and follows the same rules: Cast, Prop, Gear and Location words are rewritten to the item name, and a sound gets its cue as in standalone. The label and the Production entry are written in one transaction and one Undo step; Undo keeps the entry and Redo puts the label back. The Writer Visual box writes like Split Visual: a new entry is written just before the label, still one Undo step. In all of these places and in Split Visual, words selected across the members of a joined row are tagged as one, with the entry in the same transaction, as **Tagging the other mentions** writes a joined mention. If a co-writer unjoins that row at the same moment, every copy agrees and no letter is lost. A selection that holds a picture, a person chip or a link, or overlaps another tag, is still refused. If a co-writer types before or after the selected words, **Apply** follows those words and keeps both changes. If they type inside the selection, applying a single tag writes nothing and says “Could not find that text any more.” Their edit stays. | [Native tag range tests](../../tests/adapters/collab/native/tag-ranges.test.ts), [shared production tag tests](../../src/test/shared-native-production-tag-field-app.test.mjs), [browser suite 1441](../../.claude/skills/run-splitpage-app/tests/1441-shared-tag-field-writer-audio.txt) |
| Tagging the other mentions | In the Split Visual **Tag** field, **Shift+Enter** and **Also tag the other mentions** label the selected words and every other whole-word mention of them, in any letter case, in both columns of every beat, with the Production entry, in one transaction and one Undo step, as standalone does. A mention that runs across the beats of a joined row is labelled as one tag, pictures in it included: its letters are labelled where they are, and each separator it crosses is written as text at the end of the beat before it, the part the mention uses labelled, and cut. The count the Tag field, **Tag all mentions** and Find's **Tag all as…** offer is the number of mentions the write would take, so it equals the number labelled. A mention lying wholly inside a hand-edited separator, or sharing one with another mention being labelled, is not offered. When two people tag the same such mention at the same moment, its separator can appear twice; for a rename to a ruled item's name the words can appear twice, as with two simultaneous Find replaces. Words already inside another tag are skipped, and a selection around another tag offers no other mentions, as in standalone. A mention split by an inline picture counts once, with the picture between the labelled text segments. A mention a co-writer types into, or whose joined row they change, before the write is skipped; their edits stay. | [Native tag range tests](../../tests/adapters/collab/native/tag-ranges.test.ts), [shared production tag tests](../../src/test/shared-native-production-tag-field-app.test.mjs), [browser suite 1440](../../.claude/skills/run-splitpage-app/tests/1440-shared-tag-field-other-mentions.txt) |
| Removing a tag's labels | **Remove tag**, and deleting entries that still have labels, clear that tag's labels from both columns, and for a sound its `SFX:` and `Music:` cue marks in either column, including cue lines with no label, in one transaction with one Undo step. Deleting also removes the entries in the same step. Other tags on the same letters stay. If a co-writer types plain letters inside a label at the same moment, standard Yjs formatting can leave the tag on letters after them; every copy agrees and nothing is lost, as with removing one label. | [Native tag range tests](../../tests/adapters/collab/native/tag-ranges.test.ts), [native registry app tests](../../src/test/shared-native-registries-app.test.mjs) |
| Other tag and link tools | Formatting shortcuts work across a join in both views. A second press removes the formatting even when the join supplies a space or line break. A link can span a join in Split Audio, Split Visual and Writer narration. One edit links the words on each side. Generated spaces and line breaks remain separators. A peer edit inside the selection or a lost join invalidates the pending link. | [#1681](https://github.com/RetroGorilla/splitpage/pull/1681), [#1684](https://github.com/RetroGorilla/splitpage/pull/1684) |
| Text clipboard and drag | Split cells and Writer Visual preserve supported rich text on copy, cut and paste. Pasted prop, cast, location and gear labels follow the same naming rules as solo scripts. Music/SFX and VFX cues keep their wording. Pasted headings, lists and tables sit on their own lines. Split also accepts text drops. Writer narration keeps formatting, links and list markers from other programs as Split Audio does; the plain text on the clipboard decides where beats split, headings take plain words, and a pasted tag never nests. Pictures in the pasted page go to the Visual of the first beat that takes its words, in the same Undo step, and video links stay in the words. Writer narration also pastes copied whole beats with formatting and Visual content. Whole beats bring their comments, people, Production items and B-roll records into Writer under the same rules as Split. Moving a beat from Split into Writer keeps replies made after Cut. A conflict card or an unsupported record prevents the entire paste. | [Cell clipboard checks](../../.claude/skills/run-splitpage-app/tests/1210-shared-inline-text-drop.txt), [Writer clipboard checks](../../.claude/skills/run-splitpage-app/tests/1216-shared-writer-flow-clipboard.txt) |
| Split trailing spaces on copy and drag | Copying `Word` followed by a nonbreaking space yields a normal trailing space in plain text and keeps the nonbreaking space in HTML, during sharing and after Leave. The old shared copy and drag payloads both used a nonbreaking space in plain text. Native supplies no custom text drag payload. | [Native app tests](../../src/test/shared-native-measure-undo-mapped-app.test.mjs) |
| Split typing before publication | The active cell shows a typed character immediately. The native typing buffer publishes it to the app projection and the peer when it commits, such as on page hide. The old shared editor published by the end of the keystroke. | [Native app tests](../../src/test/shared-native-measure-undo-mapped-app.test.mjs) |
| Transfers during Split composition | Rich paste, cut and drop each warn on refusal. The first composition-blocked plain paste warns, and further plain paste or blocked transfer input during the same composition is canceled quietly. The preview, focus and selection stay in place. | [Native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs) |
| Whole beat paste in Split | Paste into a cell or after a beat selection inserts both columns in one Undo step. A blank destination is replaced. Shared pastes mint fresh beat IDs, including after Cut. Copied beats bring their comments and replies with new IDs. Pasting a beat cut from the same script moves its existing threads, including replies received after Cut. Pasting again creates independent copies while the moved beats remain in the script. A pasted B-roll shot gets its own key and record. Moving a cut shot keeps its key and filming details. New Production items and their assigned people come across with the beat. Existing items and people keep their details. Shots refer to the props in the destination script. As with applying a tag, Undo keeps the new Production entry so a collaborator can still use it. Undo removes the pasted details, people and shots. Conflict cards and unsupported fields still prevent the paste. | [Native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs) |
| Script beat paste with typing pending in Split | When the active cell is current, the editor finishes typing before pasting. Undo removes the pasted beats and restores the selection, then a second Undo removes the typing. During composition or when a peer edit is waiting to appear, the editor refuses the paste and keeps the draft and selection. | [Native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs) |
| Selected-beat Delete and Cut in Split | Delete and Cut on selected beats, from the keyboard or the selection menu, remove the beats in one native transaction after shared admission. Cut stages the clipboard from the live copy after admission and typing settle, in live order, before the removal is written; a failed clipboard write removes nothing. For a selected joined beat, Cut copies the full visible row and both Cut and Delete remove its members together. A change to membership during admission or an asynchronous clipboard write cancels removal. The individual row menu retains its separate Remove behavior. The success notice offers Undo as standalone does, and Cut's says “2 beats cut.” without the paste hint; the notice's Undo and Ctrl+Z press the author-local Undo and restore the beats, and once a later step of the author's own is made the notice's Undo says so and changes nothing, as standalone does. A co-writer's edit in between does not count as a later step. A refused removal keeps the selection, warns once, and a refused Cut writes nothing to the clipboard. Without synchronous clipboard access a shared Cut reads what an admitted removal would take out, writes that to the async clipboard, then removes the beats only if they still give the same copy; otherwise it keeps them, warns that they were copied but not cut, and writes nothing to the document. A selected beat a peer removes leaves the others selected and the range anchored on a surviving beat; a press whose live copy lacks one of them is refused as a whole. The beat selection shortcuts act only while focus is in the script view, never in a panel such as Version history. | [Native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs) |
| Control-only paste | In Split and Writer, pasting text that cleans to nothing leaves the selection intact. Writer still accepts paragraph breaks, whole beats and headings. | [#1684](https://github.com/RetroGorilla/splitpage/pull/1684) |
| Picture and media clipboard | Pasting a picture file into either Split column adds it to the beat without replacing selected words. Split Visual also accepts a file drop. In Split, pasting picture files with a plain or formatted caption into either cell adds the pictures and replaces the selected text in one Undo step. When the clipboard includes picture files, the editor uses the files and ignores image tags in the HTML caption. On a joined beat, the caption can span the join and new pictures follow the existing ones. The editor waits for durable picture storage. When storage finishes, the script revision must be unchanged, the same cell and directed selection must be active, and editing must be allowed. Returning to that selection or releasing a temporary hold before storage finishes is fine. If a check fails or any picture cannot fit or save, neither part is added. In Split, pasting a recognized video URL adds a gallery link without replacing the selected words. A caption and its video links paste together in one Undo step. This adds the links only. The drop route, embedded video elements and video files are outside this path. | [#1676](https://github.com/RetroGorilla/splitpage/pull/1676) |
| Joined galleries | Pasting pictures can add to the assembled gallery while keeping existing pictures and links with their contributors. An edit that depends on changing another member's picture, such as removing its picture from the assembled gallery, is refused. | [#1663](https://github.com/RetroGorilla/splitpage/pull/1663), [#1676](https://github.com/RetroGorilla/splitpage/pull/1676) |
| Concurrent gallery edits | Concurrent edits to one beat's gallery choose one whole gallery, even if each writer edited a different gallery field. A picture can appear with a success notice and disappear when the other edit arrives. | [#1660](https://github.com/RetroGorilla/splitpage/pull/1660), [#1676](https://github.com/RetroGorilla/splitpage/pull/1676) |
| Comment from a selection | The Split and Writer selection-comment buttons work, and a Writer selection across beats is refused as in a standalone script. In a joined beat, a selection can cover any part or span the join. One thread marks the selected words in each part. If a co-writer separates those parts before posting, the command refuses the whole comment. | [#1676](https://github.com/RetroGorilla/splitpage/pull/1676), [#1684](https://github.com/RetroGorilla/splitpage/pull/1684) |
| Comment and reply author | The name field is read-only and shows the session author. If Post is refused while edits are held, the typed body stays in the composer through redraw and release. The next Post submits it once under the session author. | [Native typed box tests](../../src/test/shared-native-typed-boxes-mapped-app.test.mjs) |
| Comment and reply publication | A new shared comment composer uses a temporary local handle while open and mints its permanent shared comment and anchor identity on Post (`mintNativeId`). Its modal lives outside `#comments-list`, so an unrelated delete-confirm redraw keeps the body element, focus, text and target quote in place. A reply composer lives inside `#comments-list`, stays open on its target thread with its typed body and unsaved marker across that redraw, adds no inline anchor mark and mints a permanent Post-time reply ID. After an accepted Post, the native write commits and closes the composer immediately, while the app projection publishes the new comment or reply on the next microtask. In the legacy shared editor, the draft kept a pre-Post ID and the projection updated synchronously inside Post. | [Native record draft tests](../../src/test/shared-native-record-drafts-mapped-app.test.mjs) |
| Comment assignment | The assignee control sets or clears the thread's assignee for everyone in one native write. The author's Undo restores the previous name and leaves a co-writer's edits. Concurrent assignments end on one name on every copy. The thread's `updatedAt` keeps its earlier value; standalone stamps it. | [Native assignee tests](../../tests/adapters/collab/native/comment-assignee.test.ts), [browser suite 1268](../../.claude/skills/run-splitpage-app/tests/1268-shared-comment-assignee.txt) |
| Imported conflicts | “Use my version” on a text or title card writes the person's version over the whole cell or title and removes the card in one native write, as standalone does. The author's Undo restores both as one step. A co-writer's letters typed into the cell at the same moment stay next to the new text. If the cell changed after it was shown, the write is refused with “This line changed. Try replacing again.” The refusal covers changes the page has not shown yet; letters a co-writer typed that the page already shows are replaced, as standalone replaces what the cell shows. On a joined row the write replaces the whole shown cell, each joined beat's part and the separators, as standalone does. On a Visual card it restores the text and removes the card only. Unlike standalone, it does not set or clear tag owners from an `@Name` pairing, add the people the text names, or give a B-roll line a shot record. These wait on the owner rule (`owner-from-name`, undetermined in [the commit-time writers record](stage-2-commit-time-writers.md)) and the B-roll decisions. A picture card cannot apply “Use my version”. Standalone also keeps a local version first; the shared write does not. | [Native conflict tests](../../tests/adapters/collab/native/conflict-restore.test.ts), [browser suite 1268b](../../.claude/skills/run-splitpage-app/tests/1268b-shared-conflict-restore.txt) |
| Find across joined members | Replace and Replace all accept matches that span a joined seam. They validate the original stored units and the observed separator before writing. | [Joined editor tests](../../src/test/shared-native-join-delete-app.test.mjs) |
| Find in Writer headings | Replace all can include both scene names and narration. Undo restores the entire batch. | [Mounted Writer Find checks](../../src/test/shared-native-undo-joins-app.test.mjs) |
| Find after a peer edit | Replacement requires the original matched characters. A peer's replacement with identical spelling still invalidates the match. Single Replace refuses it and Replace all skips it. | [#1684](https://github.com/RetroGorilla/splitpage/pull/1684) |
| Find after a peer prefix | If a peer types before a displayed Find match and its letters survive, Split replaces the shifted match on the first click without a warning. The Find and Replace fields remain usable, the focused field stays in place, and undo keeps the peer's prefix. The old shared editor warned and required a second click. | [Native app tests](../../src/test/shared-native-measure-undo-mapped-app.test.mjs), [native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs) |
| Find in a Split cell with inline media | Replace and Replace all use the first matched character's marks in both shared and standalone scripts. Pictures and video cards stay in place. | [Standalone Find tests](../../src/test/find-replace.test.mjs), [native Replace all tests](../../tests/adapters/collab/native/replace-all.test.ts) |
| Find beside a B-roll label | Find Replace and Replace all edit ordinary Visual or narration text beside a noneditable `broll-key` while keeping the label, its ID and its shot on both replicas. A mixed Replace all batch can edit both columns and undoes in one step. Single Replace is silent, and Replace all reports the number replaced. | [Native Find wiring](../../src/bootstrap/wiring/native-shared-find.ts), [native suite 989](../../.claude/skills/run-splitpage-app/tests/989-shared-native-find-broll.txt), [native suite 990](../../.claude/skills/run-splitpage-app/tests/990-shared-native-refusals.txt), [Slice 8 test mapping](slice-8-test-mapping.md#shared-refusals-suite-979) |
| Undo selection after a peer change | Undo and redo resolve each saved endpoint against the live members. After a peer split a surviving endpoint can land in the new beat. An empty member or a removed member with a confirmed join can fall back to its joined row. If replay loses a recorded narration endpoint and the script still has beats, the focused editor waits for an explicit caret placement before accepting text input. The wait ends when Writer places the caret, focus moves elsewhere, or Writer closes. | [#1671](https://github.com/RetroGorilla/splitpage/pull/1671), [#1677](https://github.com/RetroGorilla/splitpage/pull/1677), [#1748](https://github.com/RetroGorilla/splitpage/issues/1748) |
| Writer undo of a replacement beside peer text | Writer Undo of a deletion or replacement reselects the restored range rather than collapsing at its end: in T01 (`abcd` with peer `X`), Undo restores `abXcd` and selects offsets 1–4 (`bXc`); in T03 (`the the` with peer `n`), replacing the second `the` with `a` makes `the an`, Undo restores and selects the second `the` (offsets 4–7 in `the then`), and Redo leaves the caret after `n`. | [Native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs), [native suite 992](../../.claude/skills/run-splitpage-app/tests/992-shared-native-writer-t01.txt), [native suite 994](../../.claude/skills/run-splitpage-app/tests/994-shared-native-writer-t03.txt) |
| Split typing history across a peer update | Consecutive local keys in the same typing group can undo together even when a peer edit arrived between them. The peer letters stay in place. | [Native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs) |
| Split composing keys | With a composition open, Enter is canceled without inserting a break or issuing a warning. Synthetic IME-key tests check that Enter, Backspace, Escape and ArrowLeft do not trigger editor shortcuts or disturb the draft selection. | [Native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs) |
| Deletion undo | Consecutive same-direction deletions at one caret in one cell can share an undo step within a rolling second. In both Split modes, switching direction, moving the caret with an arrow key, or deleting a selection ends the run. Backspace, typing, then Delete takes three steps. A deletion, a Find replacement and another deletion also take three steps. In standalone Split, typing and immediately backspacing the same letter can still cancel the edit. | [#1685](https://github.com/RetroGorilla/splitpage/pull/1685) |
| Typing followed by deletion | Appending a character and then deleting an original character in the same beat takes two undos. The first restores the deleted character and the second removes the new one. The legacy shared editor took both back together. | [Native hook app tests](../../src/test/shared-native-hook-mapped-app.test.mjs) |
| Typing around a format attempt | At the native command boundary, a refused or unchanged format starts a new undo group for subsequent typing. The two typing steps can be undone separately. A format that changes the text adds its own step between them. | [Native hook app tests](../../src/test/shared-native-hook-mapped-app.test.mjs) |
| Spent undo and redo | If a peer deletes the last character someone typed, Undo passes the spent step, undoes the previous change and says "That step could not be undone because someone else changed it". An all-spent Undo leaves the script unchanged and shows the same notice. Redo cannot overwrite a later peer value on the same field and says the step could not be redone. The notice comes from the library's own results: the press took more steps off its stack than the one it applied. | [Native hook app tests](../../src/test/shared-native-hook-mapped-app.test.mjs) |
| Undo of a text replacement | Replacing selected `bc` in `abcd` with `Z` restores the original `bc` selection on undo, including with Ctrl+Z in the focused Split cell. The old shared editor collapsed the caret at the selection end. Redo places the caret after `Z`. | [Native app tests](../../src/test/shared-native-measure-undo-mapped-app.test.mjs) |
| Typing after a buffered deletion | Typing immediately after a buffered deletion starts its own undo step. | [#1685](https://github.com/RetroGorilla/splitpage/pull/1685) |
| Buffered typing at the previous beat's end | A co-writer removes the next beat while a character typed at the end of the previous beat is buffered, then undoes the removal after the character is sent. The character survives and stays editable, one beat down on the restored beat. Yjs inserts past deleted items at the resolved position. | [Native app test](../../src/test/shared-native-removed-beat-typing-app.test.mjs), [Y.Text insertion](https://github.com/yjs/yjs/blob/v13.6.33/src/types/YText.js#L195-L265) |
| Buffered typing in a removed beat | Pending narration appears in a nearby row under the reading rules. The remover's undo can return it at the end of the restored beat because deleting the text collapses its original offsets. If the following boundary is also gone, the editor can discard the pending typing with one warning. | [Native app test](../../src/test/shared-native-removed-beat-typing-app.test.mjs), [reading rules](#3-reading-rules) |
| Composition that ends in a removed beat | A word composed in narration is kept as buffered typing is, in the same place, also when it was composed over selected words. One Undo takes it back. When a phone keyboard took an existing word back into the composition, only letters added at the caret are kept. A word composed in Visual, a correction inside a removed word, and a word the script has no place for are discarded with the removed-beat warning. Editing goes on in every case. | [Native composition tests](../../src/test/shared-native-removed-beat-composition-app.test.mjs), [relay test](../../tests/adapters/collab/native/removed-beat-composition-relay.test.ts) |
| Buffered typing when a co-writer splits or joins the beat | Letters, Backspace and replacements still waiting when a co-writer's split, join or undone join arrives go to the beat that now holds the words beside them, and the caret goes with them. If the split runs through the words the typing replaces, that one replacement is dropped with a warning, the words stay and typing goes on. | [Native split typing tests](../../src/test/shared-native-peer-split-typing-app.test.mjs), [native join typing tests](../../src/test/shared-native-peer-join-typing-app.test.mjs) |
| Buffered Backspace or replacement in a beat that is gone | If a co-writer removes the beat, or moves it and then joins it, its words are deleted and any joined text is a copy. The stored document cannot tell the two apart. The waiting Backspace or replacement is dropped with a warning and typing goes on. A plain letter is handled as buffered typing in a removed beat. | [Native join typing tests](../../src/test/shared-native-peer-join-typing-app.test.mjs) |
| Caret at rest while a co-writer edits | In narration the caret or selection stays between the same letters, held as Yjs relative positions, also when a co-writer splits, joins or moves the beat. If the letters on both sides are gone, it is placed by comparing the old words with the new. A selection whose first or last letter a co-writer deleted becomes a caret. | [Native caret tests](../../src/test/shared-native-peer-caret-app.test.mjs) |
| Beat left without narration text | Joining a beat into the one above while a co-writer types in its Visual keeps the lower beat with that Visual and no stored narration. The first typing, Enter or Backspace there gives it an empty narration text again, outside Undo. The stored format does not change. | [Native tests](../../src/test/shared-native-spanless-beat-app.test.mjs) |
| Peer insertion during Delete | A peer insertion at offset zero during a forward Delete run can break the run. | [#1685](https://github.com/RetroGorilla/splitpage/pull/1685) |
| Composition after a buffered deletion | When a peer edits earlier narration, composition starts at the updated caret or selection after the pending deletion settles. If the original editor has been replaced, the user must start composition again. | [Writer composition checks](../../.claude/skills/run-splitpage-app/tests/1503-shared-writer-composition-after-deletion.txt) |
| Music/SFX and VFX tag renames | Renaming one that the script uses, or merging two, is refused. Cast, Prop, Gear and Location tags rename and merge as in a standalone script. | [Shared tag rename tests](../../tests/adapters/collab/native/tag-rename-shared.test.ts) |
| Waiting tag person editor | Expanding a second tag card leaves the first card open with its unsaved person name in the box. In the old shared editor the draft moved to the unsaved strip until the first card was reopened. | [Draft mapping](slice-8-test-mapping.md) |
| Waiting tag rename editor | Expanding a second tag card leaves the first card open with its unsaved new name in the rename box. In the old shared editor the draft moved to the unsaved strip until the first card was reopened. | [Draft mapping](slice-8-test-mapping.md) |
| Tag notes during a peer rename | If a peer renames a tag while its note is unsaved, the note box stays open on the renamed card. A new tag that reuses the old name has a blank note. In the old shared editor the moved draft first appeared in the unsaved strip. | [Draft mapping](slice-8-test-mapping.md) |
| B-roll script rewrites | Renaming a script shot in the B-roll panel changes the Visual line and the shot record in one Undo step. If the line changed while the name was being edited, the draft stays available. Edit overlong names in the script. | [Shared registry tests](../../src/test/shared-native-registries-app.test.mjs), [browser suite 987](../../.claude/skills/run-splitpage-app/tests/987-shared-native-registries.txt) |
| Closing a Split Visual B-roll edit | Leaving the Split Visual cell turns a typed `B-roll:` into a protected label followed by a space. An unnamed label keeps a claim that appears in the shot list, under the name on its line, as soon as the line has one; the next close stores that name. The first close writes the label, shot and shared-only marker ID in one transaction. Yjs's undo filter keeps the delimiter's marker formatting when restoring the literal. Another close uses that stored ID, including after reconnecting. Only labels and records from shared closes fold by marker ID. The reader prefers a surviving named claim and projects one generated separator. List shots and imported labels keep their identities. The B-roll panel compares stored claims for read-only **Unmerged edit** entries. Shared records keep those values, and a saved copy uses the ordinary shot fields. | [Native app tests](../../src/test/shared-native-measure-undo-mapped-app.test.mjs), [Split Visual browser suite](../../.claude/skills/run-splitpage-app/tests/1016-shared-native-split-broll.txt) |
| B-roll text on leaving Writer Visual | Leaving Writer Visual by Escape, Close, moving focus away or switching views uses the same shared command as leaving Split Visual. Undo first restores the literal marker and then undoes typing. Redo reuses the shot ID. While Redo is available, leaving the cell or switching views leaves the line plain. The next edit elsewhere keys the waiting line before it changes the script. A panel edit to the waiting line gives it a shot and applies the edit on the first try. The caret stays in narration when the box is closed and in Visual when it is open. | [Native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs), [native suite 1000](../../.claude/skills/run-splitpage-app/tests/1000-shared-native-writer-broll-exit.txt), [native suite 1001](../../.claude/skills/run-splitpage-app/tests/1001-shared-native-writer-visual-history-caret.txt) |
| Derived B-roll shots | A shot projected only from a surviving key has no live record to edit. Undo can reveal the kept fields. | [#1681](https://github.com/RetroGorilla/splitpage/pull/1681) |
| Unkeyed B-roll removal | Removing the shot behind an unkeyed line leaves it absent from the live projection. Core reload derives a shot with a new ID. | [#1670](https://github.com/RetroGorilla/splitpage/pull/1670) |
| Registry recovery | The native editor does not expose the old Recovery panel's deleted registry entries. Local undo can restore a removal. | [#1681](https://github.com/RetroGorilla/splitpage/pull/1681) |
| Recovery after a peer removes a beat | The Recovery action and its Restore and Discard buttons are absent. The peer who removed an unedited beat can undo the removal to restore it and its words on both copies. | [Native hook app tests](../../src/test/shared-native-hook-mapped-app.test.mjs), [Native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs) |
| Concurrent same-name tag creation | Both records survive. The shared reader shows one tag per category and normalized name and keeps conflicting fields in the tag's details. Removal covers every member the remover has seen. | [#1790](https://github.com/RetroGorilla/splitpage/issues/1790) |
| Concurrent registry writes | Undo of the winning write can leave a field absent. Unnamed stored entries are hidden, except a shot with a labelled line in the script, which takes its name from that line and keeps its details; deleting or archiving the line stores that name. A missing status can read at its default. An entry without a rank reads before ranked entries in ID order. See [appendix H](#h-outcomes-that-lose-nothing). | [#1670](https://github.com/RetroGorilla/splitpage/pull/1670) |
| Reuse of a retired tag name | Undo the lowest-ID creation, rename the survivor, then create the original name with a lower ID than the survivor. A shot referring to the retired ID follows the new tag with the original name. The live records keep their fields. | [#1790](https://github.com/RetroGorilla/splitpage/issues/1790) |
| Concurrent shot prop additions | Distinct prop keys survive, with at most 40 shown. Removing a visible entry can reveal an overflow entry. | [#1678](https://github.com/RetroGorilla/splitpage/pull/1678) |
| Concurrent shot prop moves | Two moves of one prop compete for its rank. Undo of the winning move can clear the rank and put the prop before ranked entries. Redo restores the winning order. See [section 5](#5-accepted-losses). | [#1678](https://github.com/RetroGorilla/splitpage/pull/1678) |
| Cleared beat status | A cleared status is absent in the shared snapshot. Core reload supplies `todo`. | [#1660](https://github.com/RetroGorilla/splitpage/pull/1660) |
| Edit size admission | Storage v9 allows local edits and sync at any encoded document size. Each incoming WebSocket payload is limited to one relay transfer, `RELAY_MAX_PAYLOAD_BYTES` in `shared/collaboration-transfer.ts`. | [Relay admission tests](../../tests/adapters/collab/native/server-admission.test.ts), [Session size tests](../../tests/adapters/collab/native/session-size.test.ts) |
| Solo Format 4 default | Standalone scripts now default to the local Format 4 backend (`engine: "projected"`, `kind: "standalone"` in `session-owner.ts`), saving plain JSON without Yjs state, keeping untouched-cell serialization parity, and sharing the editing engine with shared sessions. Temporarily opt out with `?solo-format4=0` or `localStorage.setItem("splitpage-solo-format4", "0")`. The query parameter takes precedence over local storage. | [Solo lifecycle tests](../../src/test/solo-format4-lifecycle-app.test.mjs), [Solo command parity tests](../../src/test/solo-format4-parity-app.test.mjs) |
| Whole-document absorb in solo Format 4 | Opening a file, reloading from disk, restoring a crash draft, or applying a merge replaces the local Format 4 backend with the absorbed script and clears the local Yjs Undo stack (version history still keeps a pre-merge checkpoint); legacy standalone keeps the pre-absorb undo step on merge. | [Solo absorb tests](../../src/test/solo-format4-absorb-app.test.mjs), [Solo whole-doc tests](../../src/test/solo-format4-whole-app.test.mjs) |

## Server-stop results and backup runbook

Two product copies received the edit before each stop. A fresh copy then joined a restarted server. Each row was run
twice, with both original copies returning and with every copy that held the edit closed before restart.

| Stop | Point | Edit on disk at restart | Fresh copy if original copies return | Fresh copy if all original copies are gone |
| --- | --- | --- | --- | --- |
| Clean | Before store starts | Yes | Has edit | Has edit |
| Clean | Store hook held before the SQLite write | Yes | Has edit | Has edit |
| Clean | After SQLite commits | Yes | Has edit | Has edit |
| Kill | Before store starts | No | Recovers edit | Edit lost |
| Kill | Store hook held before the SQLite write | No | Recovers edit | Edit lost |
| Kill | After SQLite commits | Yes | Has edit | Has edit |

The writer's pending count went from 0 to 1 on editing, back to 0 when the server applied the edit, and stayed at
0 through the stop and disconnection. It went from 1 back to 0 during the reconnect handshake. Clearing the offline
notice journal on that first zero would leave no entry for the later loss. A returning copy restored the missing
work to SQLite in 2 of 2 cases. With every copy gone, that work was lost in both cases.

With default settings, a kill can lose edits still waiting for SQLite to commit. A quiet edit waits about 2 seconds
before the store starts. With repeated edits, the 10-second threshold is checked when an edit arrives, so the last
timer can run up to 2 more seconds. Allow roughly the last 12 seconds of edits plus encoding and write time on a
healthy host. A stalled write or event loop can extend that window. The tests used the stock debounce with short
settings to reach the store, a longer debounce to stop before it, and a gate in the test process to hold the store
hook. They leave a mid-transaction kill and power loss unmeasured. On 2026-11-20 the owner reviewed these
results and kept stock snapshots for the first version.

The service lives in `collab-server/`. It uses the stock Hocuspocus Database extension and Node 24.22.1's SQLite
module (stability 1.2, release candidate). The Node module supplies the online backup API and avoids native add-on
installation. See the [Node SQLite API](https://nodejs.org/download/release/v24.22.1/docs/api/sqlite.html).

### Backup runbook

Setting up or upgrading a relay now follows [relay-setup.md](relay-setup.md). This runbook has the detail behind it,
written for the November 2026 Docker host. There, `splitpage-relay` is the retired single-token container and
`splitpage-relay-stage3` its replacement; relay-setup.md uses `splitpage-relay` as an example name for a new relay.

**Back up the Stage 3 relay.** Run `node backup-command.ts` from `collab-server/` with
`SPLITPAGE_DATA_DIR` set to the relay data volume. The relay can keep running. The command reports a
verified `relay-*.backup` directory under `backups/` after it compares the SQLite snapshot with the
source and checks the size and SHA-256 of every referenced picture. The database and pictures keep
their ordinary relay layout. Keep the entire reported directory together when copying it off-machine.
Copy it daily, alert on failures, and confirm the archive copy in an isolated restore drill. A daily
copy limits backup age to about 24 hours, plus edits still waiting to reach SQLite when the snapshot began.
On filesystems that support directory sync, the command syncs the database and pictures, the bundle
directories, and the publication directory and its parent before applying `SPLITPAGE_BACKUP_KEEP`.
A failed sync prevents pruning. The command holds an exclusive SQLite lock on the data volume
through verification, publication and retention. A competing command exits with a retry message.
Process exit releases the lock, and the next backup clears interrupted backup staging directories.
On Windows, the command syncs files and publishes by rename. Directory sync is unavailable through
Node there, so the command stops before staging when the retained archive count reaches
`SPLITPAGE_BACKUP_KEEP`. Verify an off-machine copy and move a retained bundle out of the local
backup directory before retrying. These guarantees depend on the filesystem and storage device
honoring sync operations.
Restrict access to both copies because they contain
readable scripts and pictures, invitation labels, token hashes and, since storage v18, the active
guest link token of each script. Keep the management secret in
separately recoverable secret storage.

**Schedule the off-machine copy.** On the Linux Docker host, save the following as
`stage3-relay-backup.sh`. Keep `container` aligned with the distinct Stage 3 container name
(`splitpage-relay-stage3`, never the historical `splitpage-relay` container) and replace the SSH destination and
archive root. Create the archive root with operator-only permissions on the archive machine. Run every scheduled and
manual backup through this wrapper under the same operator account and lock path. It requires `flock` on the Docker
host and GNU `mv` on the archive machine.

```sh
#!/bin/sh
set -eu
umask 077
container=splitpage-relay-stage3
archive_host=REPLACE_WITH_USER@REPLACE_WITH_ARCHIVE_HOST
archive_root=/REPLACE_WITH_ARCHIVE_ROOT
lock_dir="$HOME/.config/splitpage-relay"
mkdir -p "$lock_dir"
exec 9>"$lock_dir/stage3-backup.lock"
flock -x 9
staging=$(mktemp -d)
trap 'status=$?; rm -rf -- "$staging"; if [ "$status" -ne 0 ]; then echo "Stage 3 relay backup transfer failed." >&2; fi; exit "$status"' EXIT
output=$(docker exec "$container" node --disable-warning=ExperimentalWarning backup-command.ts)
name=$(printf '%s\n' "$output" | sed -nE 's/^Verified relay backup (relay-[0-9TZ.-]+-[a-f0-9-]{36}\.backup)\.$/\1/p')
test -n "$name"
docker cp "$container:/data/backups/$name" "$staging/$name"
ssh -o BatchMode=yes "$archive_host" "umask 077; mkdir -- '$archive_root/.incoming-$name'"
scp -B -r "$staging/$name" "$archive_host:$archive_root/.incoming-$name/"
ssh -o BatchMode=yes "$archive_host" "set -eu; cd '$archive_root'; mv -T --no-clobber -- '.incoming-$name/$name' '$name'; rmdir -- '.incoming-$name'"
archived_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
record_tmp=$(mktemp "$lock_dir/.last-archive-copy.XXXXXX")
printf '{"backup":"%s","archivedAt":"%s"}\n' "$name" "$archived_at" > "$record_tmp"
mv -f -- "$record_tmp" "$lock_dir/last-archive-copy.json"
printf 'Archived relay backup %s at %s.\n' "$name" "$archived_at"
```

Use cron with failure mail or a scheduler that alerts on nonzero exit. For example, add
`15 2 * * * /bin/sh /REPLACE_WITH_SCRIPT_PATH/stage3-relay-backup.sh`. The local lock covers the
backup and transfer. `GET /api/status`'s `lastBackupAt` is written by `backup-command.ts` inside `/data`
before transfer starts and confirms only local verified backup publication; archive publication is recorded
independently in `"$lock_dir/last-archive-copy.json"` only after the remote `mv -T --no-clobber` succeeds.
Monitor both exit status and `"$lock_dir/last-archive-copy.json"` alongside `lastBackupAt` so a failed
off-machine transfer is never masked by a fresh local backup. On the archive machine, a completed transfer
is renamed within the archive filesystem. Interrupted transfers may leave a hidden `.incoming-*` directory
for the operator to inspect and remove. If archive-host power-loss durability is required, configure and
verify it separately on that host.

**Restore the Stage 3 relay in isolation.** From `collab-server/`, run
`node restore-command.ts <backup> <new-data-directory>` with the archived directory and a destination
that does not exist. A versioned Stage 3 SQLite-only backup can also be used if it has no picture
references. Use a writable parent on a separate volume for a container restore. Start a relay pointed
at the restored directory only after the command succeeds. The command stages the restore in a sibling
directory and publishes it in one rename. Use an operator-controlled parent and reserve the target
name for the restore command. An interrupted restore can leave a hidden `.restore-*` sibling, with
the target name still available for a retry if publication had yet to occur.

For a container drill on Linux, first bring a completed archive copy to the drill machine and prepare
an operator-controlled writable parent on a separate volume. The parent must be writable by the
relay image's UID 1000. Replace the image tag with the Stage 3 build under test. Fetch or build that
image before running the commands.

```sh
set -eu
image=REPLACE_WITH_STAGE3_IMAGE_TAG
archive=/REPLACE_WITH_ABSOLUTE_PATH_TO_COMPLETED_BACKUP_DIRECTORY
restore_parent=/REPLACE_WITH_ABSOLUTE_PATH_TO_WRITABLE_RESTORE_PARENT
docker run --rm --read-only --network none \
  --mount "type=bind,source=$archive,target=/archive,readonly" \
  --mount "type=bind,source=$restore_parent,target=/recovery" \
  "$image" node --disable-warning=ExperimentalWarning restore-command.ts /archive /recovery/relay-data
docker run --rm --name splitpage-stage3-restore \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=16m \
  --cpus 2 \
  --memory 2g \
  --pids-limit 128 \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --stop-timeout 20 \
  --publish 127.0.0.1:8081:8080 \
  --env-file /REPLACE_WITH_OPERATOR_ONLY_RESTORE_ENV \
  --env SPLITPAGE_DATA_DIR=/data --env SPLITPAGE_PORT=8080 --env TMPDIR=/tmp \
  --mount "type=bind,source=$restore_parent/relay-data,target=/data" \
  "$image"
```

Keep the restore port out of the public proxy, use a separate management secret and a distinct
`SPLITPAGE_DEPLOYMENT_ID` in the restore env file (so drill clients do not collide with production retained
replicas), and list the verification proxy's exact origin (for example `https://127.0.0.1:8443`) in
`SPLITPAGE_ALLOWED_ORIGINS`. Because `owner-command.ts` requires an `https:` origin, issue fresh drill
invitations against `127.0.0.1:8081` either through the operator-only local HTTPS verification proxy below
(with the local CA trusted via `NODE_EXTRA_CA_CERTS` and `SPLITPAGE_MANAGEMENT_SECRET` injected from the
restore env file, never argv) or via `POST http://127.0.0.1:8081/api/scripts/<script-id>/invitations` with a
`Content-Type: application/json` body such as `{"role":"guest","label":"Restore drill"}`, passing
the `Authorization: Bearer` header via stdin or an operator-only `0600` config file (such as `curl -K -`),
never in command arguments, shell history or logs; keep returned tokens and join URLs out of terminal
transcripts and logs.

Because the container serves the release browser shell (which since Stage 4 Part 16 joins only over HTTPS and has
no `__sharedTest`) and the test-build invitation bootstrap reads `HEAD /index.html`
(`Splitpage-Deployment`) and opens its WebSocket against `location.origin`, verify the restored relay using
the **operator-only same-origin verification proxy** below pointed at `VERIFY_TARGET_ORIGIN=http://127.0.0.1:8081`
and `VERIFY_UPSTREAM_ORIGIN=https://127.0.0.1:8443`. Verify all four outcomes:
1. An invitation that was valid at backup time is refused (`invitation-revoked` on WebSocket and `403` on picture
   endpoints).
2. Deleted scripts remain deleted (`409` on invitation issue and `script-deleted` on WebSocket).
3. A fresh invitation opens the expected script content (`firstSyncDone`, matching text, post-backup edits absent) and
   downloads every referenced picture from `/api/scripts/<script-id>/pictures/<sha>` with matching bytes and SHA-256.
4. Revoking that drill invitation immediately closes the active connection (`access-removed`) and refuses subsequent
   WebSocket joins (`invitation-revoked`) and picture HTTP requests (`403`).

For production recovery from a rollback, recover the selected scripts under new identities before reopening access.
Keep old client copies available for deliberate recovery.

Stage 3 Part 1 introduces versioned SQLite storage for scripts and invitations. Local tests use a fresh
database because the relay rejects the earlier database version. The Part 2 relay upgrades Part 1
databases in place and backs up creation ids with their script records.
The planned deployment and smoke test are in [Stage 3 Part 8](stage-3-service-plan.md#8-evidence-and-redeploy).

For a current checkout with the bundled browser shell, build from the repository root with
`docker build -f collab-server/Dockerfile -t splitpage-relay .`. The image contains the release shell built from
that checkout. List the relay's public origin and `splitpage://app` in `SPLITPAGE_ALLOWED_ORIGINS`.
Set `SPLITPAGE_DEPLOYMENT_ID` to a stable public identifier of 1 to 64 ASCII letters, digits, underscores
or hyphens. Keep it across updates and use a different identifier for an independent deployment.
The shell exposes it in the `Splitpage-Deployment` response header.
The pinned command below reproduces the historical service image.

**Manage the Stage 3 relay.** Generate a random 32-byte secret encoded as base64url under `umask 077` and keep it in
the deployment's operator-only host secret storage (`0600`). Inject it as `SPLITPAGE_MANAGEMENT_SECRET` into the relay
container env file (`"$config_dir/relay-stage3.env"`) and the owner command's environment. Never pass the secret or
an invitation token in command-line arguments (such as `curl -H "Authorization: Bearer ..."`), shell history, process
listings or logs; when calling `/api/` HTTP endpoints directly, read credentials from an operator-only `0600` file or
stdin (such as `curl -K -`). Configure the HTTPS proxy to omit authorization headers and request bodies from logging.
The owner and status endpoints refuse requests (`401`) when the relay has no configured secret.

The CLI (`collab-server/owner-command.ts`) covers `status`, `scripts`, `issue`, `list`, `reset`, `revoke` and `delete`
over an `https:` origin only: from `collab-server/`, run `node owner-command.ts <https-origin> status` (the private
status JSON), `scripts` (each listed script with its `usage` bytes from the status report),
`issue <script-id> <owner|guest> <label>`, `list <script-id>`, `reset <script-id>`, `revoke <invitation-id>` or
`delete <script-id>`. `issue` with `guest` (and `reset`) prints the bearer join link
`https://<host>/?join=<script-id>#<token>` once to stdout; `issue` with `owner` prints JSON `{ id, role, token }`:
treat that output as a live capability, keep it out of terminal transcripts, log files and shared channels, and deliver
it directly to the intended recipient. Use the invitation id from `list` to revoke it. The HTTP API additionally
exposes `GET /api/status` (private status), `POST /api/scripts` (script creation, posting a full Yjs snapshot with
`Idempotency-Key` and `Splitpage-Content-SHA256` headers to create the script with initial owner and guest credentials;
a same-hash retry while untouched replaces only that creation's credentials, a retry once touched returns
`{ scriptId }`, and a different hash is refused with `409`), `DELETE /api/creations/<creation-id>` (abandon an
untouched creation), and `POST /api/scripts/<script-id>/reset` (revoke all guest invitations and issue one new guest
link; both `reset` and `DELETE /api/scripts/<script-id>` accept either the script's owner credential or the management
secret).

**Rotate or recover the management secret.** `docker restart` reuses a container's existing environment and does not
reload `--env-file`. Rotate by recreating the Stage 3 container against the **same** Stage 3 volume:

1. Generate a replacement 32-byte base64url secret into operator-only host secret storage (`umask 077`, never printed
   or placed in command arguments) and update `"$config_dir/relay-stage3.env"` while keeping `SPLITPAGE_DEPLOYMENT_ID`
   and `SPLITPAGE_ALLOWED_ORIGINS` unchanged.
2. Stop and remove `splitpage-relay-stage3`, then launch a replacement `splitpage-relay-stage3` container with the
   updated `--env-file "$config_dir/relay-stage3.env"` mounted against the **same** `splitpage-relay-stage3-data`
   volume (do not create a new empty volume).
3. Update the owner command environment and verify both directions: confirm the **old** secret is refused (`401` on
   `GET /api/status` or `owner-command.ts list`), and confirm the **new** secret succeeds (`200` on `GET /api/status`
   and `owner-command.ts list`) with existing scripts, pictures and invitations intact.

Follow the same recreate-against-same-volume steps if the old secret is lost. If someone else may have used the old
secret, review the invitation lists and revoke unfamiliar invitations.

#### Historical pinned relay instructions

These instructions apply to the earlier deployed relay that uses one environment access token. Build the relay
from revision `17a57c2e7` and use that image for both startup and restore.

**Start the relay.** From the repository root on the Docker host, replace the placeholder pool directory, editor
origin and token. Use a directory on the direct local pool. Keep the environment file in host secret storage,
with access limited to the operator. The example exposes the relay only on loopback for the intended tunnel or
proxy. Set CPU and memory limits for the host. One relay process can own the volume at a time.

```sh
set -eu
git archive --format=tar 17a57c2e7c873b32047f9fcfc4323744f79e4a41:collab-server | docker build -t splitpage-relay:17a57c2e7 -
sudo install -d -m 0700 -o 1000 -g 1000 /REPLACE_WITH_DIRECT_POOL_PATH/splitpage
docker volume create --driver local --opt type=none --opt o=bind --opt device=/REPLACE_WITH_DIRECT_POOL_PATH/splitpage splitpage-relay-data

umask 077
config_dir="$HOME/.config/splitpage-relay"
mkdir -p "$config_dir"
cat > "$config_dir/relay.env" <<'EOF'
SPLITPAGE_DATA_DIR=/data
SPLITPAGE_PORT=8080
SPLITPAGE_ALLOWED_ORIGINS=https://REPLACE_WITH_EDITOR_HOST,splitpage://app
SPLITPAGE_ACCESS_TOKEN=REPLACE_WITH_ACCESS_TOKEN
SPLITPAGE_STORE_DEBOUNCE_MS=2000
SPLITPAGE_STORE_MAX_DEBOUNCE_MS=10000
SPLITPAGE_BACKUP_KEEP=7
EOF

docker run -d --name splitpage-relay --read-only --tmpfs /tmp:rw,noexec,nosuid,size=16m --stop-timeout 20 --cpus 2 --memory 2g --publish 127.0.0.1:8080:8080 --env-file "$config_dir/relay.env" --mount type=volume,source=splitpage-relay-data,target=/data splitpage-relay:17a57c2e7
docker logs splitpage-relay
```

**Back up daily and copy off-machine.** Save this as `relay-backup.sh`, replace the remote account, host and
archive directory, and run `sh relay-backup.sh` once. Use an account with scheduled access to Docker and
non-interactive SSH access to the archive. The script copies the exact file reported after verification.

```sh
set -eu
output=$(docker exec splitpage-relay node backup-command.ts)
case "$output" in
  "Verified relay backup relay-"*.sqlite.) ;;
  *) printf '%s\n' "Backup did not report a verified file." >&2; exit 1 ;;
esac
name=${output#Verified relay backup }
name=${name%.}
staging=$(mktemp -d)
trap 'rm -f "$staging/$name"; rmdir "$staging"' EXIT
docker cp "splitpage-relay:/data/backups/$name" "$staging/$name"
scp -B "$staging/$name" REPLACE_WITH_ARCHIVE_USER@REPLACE_WITH_ARCHIVE_HOST:/REPLACE_WITH_ARCHIVE_DIRECTORY/
```

Run `crontab -e` and add the line below with the real script path. Set up an alert for failed jobs and check the
copied file after the first scheduled run. A successful copy every day limits backup age to about 24 hours,
plus edits still waiting to reach SQLite when the backup began.

```cron
15 2 * * * /bin/sh /REPLACE_WITH_SCRIPT_PATH/relay-backup.sh
```

**Restore in isolation before anyone else uses the relay.** With old clients disconnected, fetch one verified
backup from the archive. Use a fresh volume, a separate token in a copy of `relay.env` named
`relay-restore.env`, and keep the restore port out of the public proxy. The helper checks that the volume is
empty before creating `relay.sqlite`. If it exits with an error, choose a new volume before continuing.

```sh
set -eu
umask 077
config_dir="$HOME/.config/splitpage-relay"
cp "$config_dir/relay.env" "$config_dir/relay-restore.env"
"${EDITOR:-vi}" "$config_dir/relay-restore.env"
backup_name=REPLACE_WITH_VERIFIED_BACKUP_FILENAME
scp -B "REPLACE_WITH_ARCHIVE_USER@REPLACE_WITH_ARCHIVE_HOST:/REPLACE_WITH_ARCHIVE_DIRECTORY/$backup_name" "$backup_name"
restore_volume="splitpage-relay-restore-$(date -u +%Y%m%dT%H%M%SZ)"
if docker volume inspect "$restore_volume" >/dev/null 2>&1; then echo "Choose a new restore volume name." >&2; exit 1; fi
docker volume create "$restore_volume"
docker run --rm -i --read-only --mount "type=volume,source=$restore_volume,target=/data" --entrypoint sh splitpage-relay:17a57c2e7 -ec 'contents=$(ls -A /data); test -z "$contents" || { echo "Restore volume is not empty." >&2; exit 1; }; set -C; cat > /data/relay.sqlite' < "$backup_name"
docker run -d --name splitpage-relay-restore --read-only --tmpfs /tmp:rw,noexec,nosuid,size=16m --stop-timeout 20 --cpus 2 --memory 2g --publish 127.0.0.1:8081:8080 --env-file "$config_dir/relay-restore.env" --mount "type=volume,source=$restore_volume,target=/data" splitpage-relay:17a57c2e7
docker logs splitpage-relay-restore
```

Open the recovered scripts with fresh copies. Check that they match the backup and that changes made after it
are absent. Decide how to recover those changes before allowing old copies to reconnect.

#### Stage 3 bounded container, limits and status endpoint

The historical runbook above stays pinned to `17a57c2e7` for the legacy single-token deployment. The instructions
below apply only to the Stage 3 relay image built from the current tree.

- **Build context.** Build from the repository root with
  `docker build -f collab-server/Dockerfile -t splitpage-relay:current .` (the image runs from
  `/service/collab-server`, includes `shared/blob-policy.ts`, and builds and copies the **release** browser shell
  into `/app` with `SPLITPAGE_APP_DIR=/app`).
- **Stage 3 cutover, fail-closed volume verification and old-directory retention.** Use a distinct Stage 3 container
  name (`splitpage-relay-stage3`), env file (`"$config_dir/relay-stage3.env"`), direct-pool directory and Docker
  volume (`splitpage-relay-stage3-data`). Stop the historical `splitpage-relay` container and keep its data directory
  and `splitpage-relay-data` volume aside untouched; do not delete them and do not mount the legacy directory into
  Stage 3 (Stage 3 startup refuses the unversioned legacy database and preserves its file). Before launching, confirm
  the intended direct-pool mount is actually mounted (`mountpoint -q`) and holds the canonical parent directory,
  exclusively create the new data directory (rejecting any pre-existing path or symlink, including a dangling
  symlink), apply `chown`/`chmod` only to the directory just created, check privileged `stat` and `ls -A` exit
  statuses separately from their output, inspect the created Docker volume's actual driver, mount options and bind
  source, and exclusively create `"$config_dir/relay-stage3.env"` with standalone guards and `set -C` under
  `umask 077` (populate `SPLITPAGE_MANAGEMENT_SECRET` from host secret storage without echoing it or passing it in
  command arguments):

```sh
set -eu
umask 077
pool_mount=/REPLACE_WITH_DIRECT_POOL_MOUNT
pool_parent=/REPLACE_WITH_DIRECT_POOL_PATH
data_dir="$pool_parent/splitpage-stage3"
config_dir="$HOME/.config/splitpage-relay"
env_file="$config_dir/relay-stage3.env"
volume_name=splitpage-relay-stage3-data

test ! -L "$pool_mount"
test -d "$pool_mount"
canon_mount=$(readlink -f -- "$pool_mount")
test "$canon_mount" = "$pool_mount"
mountpoint -q -- "$pool_mount"
test ! -L "$pool_parent"
test -d "$pool_parent"
canon_parent=$(readlink -f -- "$pool_parent")
test "$canon_parent" = "$pool_parent"
case "$canon_parent" in
  "$pool_mount"|"$pool_mount"/*) ;;
  *) exit 1 ;;
esac
test ! -e "$data_dir"
test ! -L "$data_dir"
sudo mkdir -- "$data_dir"
sudo chown 1000:1000 -- "$data_dir"
sudo chmod 0700 -- "$data_dir"
test ! -L "$data_dir"
test -d "$data_dir"
stat_out=$(sudo stat -c '%u:%g %a' -- "$data_dir")
test "$stat_out" = "1000:1000 700"
listing=$(sudo ls -A -- "$data_dir")
test -z "$listing"

if docker volume inspect "$volume_name" >/dev/null 2>&1; then
  echo "Volume $volume_name already exists; verify or choose a fresh name." >&2
  exit 1
fi
docker volume create --driver local --opt type=none --opt o=bind --opt device="$data_dir" "$volume_name"
vol_spec=$(docker volume inspect --format '{{.Driver}}|{{index .Options "type"}}|{{index .Options "o"}}|{{index .Options "device"}}' "$volume_name")
test "$vol_spec" = "local|none|bind|$data_dir"

test ! -L "$config_dir"
mkdir -p "$config_dir"
test ! -L "$config_dir"
test -d "$config_dir"
test ! -e "$env_file"
test ! -L "$env_file"
(
  set -C
  umask 077
  cat > "$env_file" <<'EOF'
SPLITPAGE_DATA_DIR=/data
SPLITPAGE_PORT=8080
TMPDIR=/tmp
SPLITPAGE_ALLOWED_ORIGINS=https://REPLACE_WITH_RELAY_HOST,splitpage://app
SPLITPAGE_DEPLOYMENT_ID=REPLACE_WITH_STABLE_DEPLOYMENT_ID
SPLITPAGE_MANAGEMENT_SECRET=REPLACE_WITH_BASE64URL_32_BYTE_SECRET
SPLITPAGE_STORE_DEBOUNCE_MS=2000
SPLITPAGE_STORE_MAX_DEBOUNCE_MS=10000
SPLITPAGE_BACKUP_KEEP=7
EOF
)
```

- **Bounded container flags.** Run the Stage 3 image as its built-in non-root `node` user with a read-only root
  filesystem, bounded temporary storage, dropped capabilities, and CPU, memory and process limits:

```sh
docker run -d --name splitpage-relay-stage3 \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=16m \
  --cpus 2 \
  --memory 2g \
  --pids-limit 128 \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --stop-timeout 20 \
  --publish 127.0.0.1:8080:8080 \
  --env-file "$config_dir/relay-stage3.env" \
  --mount type=volume,source=splitpage-relay-stage3-data,target=/data \
  splitpage-relay:current
```

- **Operator-only verification proxy for deployed smoke and isolated restore drills.** The public relay container
  serves the release build (`node build.mjs`). Since Stage 4 Part 16 it handles `?join=` links over HTTPS, so a
  deployed second-device join can use the public link directly, but it has no `__sharedTest` and refuses a loopback
  HTTP relay. Never expose a test build through the public release endpoint. Because the test-build
  invitation bootstrap reads `HEAD /index.html` (`Splitpage-Deployment`) and connects its WebSocket and `/api/`
  picture traffic to `location.origin`, verify both a deployed second-device join and an isolated restore drill
  through one reproducible operator-only loopback HTTPS proxy bound strictly to `127.0.0.1`:
  1. On each operator device used for the drill, build the gated test shell from the same commit into a private
     scratch directory (`node build.mjs --test`, copying `index.html`, `sw.js`, `manifest.webmanifest`, `icon.svg`,
     `icon-maskable.svg`), and prepare an operator-local TLS certificate/key for `127.0.0.1` (`umask 077`).
  2. Start the loopback proxy below with `VERIFY_SHELL_DIR`, `VERIFY_TLS_KEY`, `VERIFY_TLS_CERT`, `VERIFY_PORT` (for
     example `8443`), `VERIFY_TARGET_ORIGIN` (`https://REPLACE_WITH_RELAY_HOST` for deployed smoke, or
     `http://127.0.0.1:8081` for an isolated restore drill), and `VERIFY_UPSTREAM_ORIGIN` (an exact origin listed in
     the selected target's `SPLITPAGE_ALLOWED_ORIGINS`: `https://REPLACE_WITH_RELAY_HOST` for deployed smoke without
     widening production origins, or `https://127.0.0.1:8443` for the isolated restore drill). The proxy enforces
     exact browser origin `https://127.0.0.1:<VERIFY_PORT>`, reads `Splitpage-Deployment` live from
     `HEAD <VERIFY_TARGET_ORIGIN>/index.html` (failing closed with `502` if missing or invalid), serves the local
     test shell with `Cache-Control: no-store`, forwards `/api/*` (including `/api/scripts/<id>/pictures/<sha>`) and
     WebSocket upgrades (`/`) over verified TLS (or loopback HTTP for the local restore target), and logs no headers,
     tokens, URL fragments or bodies.

```js
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer, request as httpsRequest } from "node:https";
import { connect as netConnect } from "node:net";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";

const shellDir = process.env.VERIFY_SHELL_DIR;
const target = new URL(process.env.VERIFY_TARGET_ORIGIN);
const upstreamOrigin = process.env.VERIFY_UPSTREAM_ORIGIN;
const port = Number(process.env.VERIFY_PORT || "8443");
const proxyOrigin = `https://127.0.0.1:${port}`;
const staticFiles = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/sw.js", ["sw.js", "text/javascript; charset=utf-8"]],
  ["/manifest.webmanifest", ["manifest.webmanifest", "application/manifest+json"]],
  ["/icon.svg", ["icon.svg", "image/svg+xml"]],
  ["/icon-maskable.svg", ["icon-maskable.svg", "image/svg+xml"]]
]);

async function targetDeployment() {
  try {
    const res = await fetch(new URL("/index.html", target), { method: "HEAD", cache: "no-store", redirect: "error" });
    const id = res.headers.get("splitpage-deployment");
    return res.ok && id && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

const server = createServer(
  { key: readFileSync(process.env.VERIFY_TLS_KEY), cert: readFileSync(process.env.VERIFY_TLS_CERT) },
  async (req, res) => {
    const pathname = (req.url || "/").split("?", 1)[0];
    const reqOrigin = req.headers.origin;
    if (reqOrigin && reqOrigin !== proxyOrigin) { res.writeHead(403).end(); return; }
    if (pathname.startsWith("/api/")) {
      const headers = { ...req.headers, host: target.host, ...(reqOrigin ? { origin: upstreamOrigin } : {}) };
      const forward = target.protocol === "https:" ? httpsRequest : httpRequest;
      const up = forward(new URL(req.url, target), { method: req.method, headers }, upRes => {
        res.writeHead(upRes.statusCode || 502, upRes.headers);
        upRes.pipe(res);
      });
      up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      req.pipe(up);
      return;
    }
    const asset = staticFiles.get(pathname);
    if (!asset || (req.method !== "GET" && req.method !== "HEAD")) { res.writeHead(404).end(); return; }
    const [file, contentType] = asset;
    const extra = file === "index.html" ? { "Splitpage-Deployment": await targetDeployment() } : {};
    if (file === "index.html" && !extra["Splitpage-Deployment"]) { res.writeHead(502).end(); return; }
    const body = await readFile(join(shellDir, file)).catch(() => null);
    if (!body) { res.writeHead(503).end(); return; }
    res.writeHead(200, { "Content-Type": contentType, "Content-Length": body.byteLength, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra });
    res.end(req.method === "HEAD" ? undefined : body);
  }
);

server.on("upgrade", (req, client, head) => {
  if (req.headers.origin !== proxyOrigin) { client.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
  const portNum = Number(target.port || (target.protocol === "https:" ? 443 : 80));
  const up = target.protocol === "https:"
    ? tlsConnect({ host: target.hostname, port: portNum, servername: target.hostname })
    : netConnect({ host: target.hostname, port: portNum });
  const lines = [`${req.method} ${req.url} HTTP/1.1`];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const k = req.rawHeaders[i], lower = k.toLowerCase();
    if (lower === "host") lines.push(`Host: ${target.host}`);
    else if (lower === "origin") lines.push(`Origin: ${upstreamOrigin}`);
    else lines.push(`${k}: ${req.rawHeaders[i + 1]}`);
  }
  up.once(target.protocol === "https:" ? "secureConnect" : "connect", () => {
    up.write(lines.join("\r\n") + "\r\n\r\n");
    if (head.length) up.write(head);
    up.pipe(client).pipe(up);
  });
  up.on("error", () => client.destroy());
  up.on("close", () => client.destroy());
  client.on("error", () => up.destroy());
  client.on("close", () => up.destroy());
});

server.listen(port, "127.0.0.1");
```

  3. For the **deployed smoke check**, create a script via `POST /api/scripts` (with `Authorization: Bearer` passed via
     `0600` config/stdin, an `Idempotency-Key`, and `Splitpage-Content-SHA256`), issue an invitation with
     `owner-command.ts issue <script-id> guest <label>`, open
     `https://127.0.0.1:8443/?join=<script-id>#<token>` on a second operator device running the same loopback proxy
     (keeping the join URL out of logs and transcripts), confirm synchronized script content and verified picture
     `PUT`/`GET` bytes (exact SHA-256), revoke the invitation with `owner-command.ts revoke` and confirm live close
     (`access-removed`) plus post-revocation refusal (`invitation-revoked` on WebSocket, `403` on picture endpoints).
     Then run `stage3-relay-backup.sh` and confirm both `GET /api/status` (`lastBackupAt` for the local verified
     backup) and `"$lock_dir/last-archive-copy.json"` plus the archive host directory (confirming off-machine archive
     publication independently of `lastBackupAt`). Stop the local proxy and delete the temporary test shell directory
     as soon as the drill finishes.

- **Runtime limits.** Defaults bound traffic for both unauthenticated and admitted clients:
  `SPLITPAGE_MAX_CONNECTIONS` (default `64`), `SPLITPAGE_MAX_CONNECTIONS_PER_INVITATION` (default `8`),
  `SPLITPAGE_MAX_CONNECTIONS_PER_GUEST_INVITATION` (default `24`),
  `SPLITPAGE_MAX_MESSAGES_PER_SECOND` (default `60`) and `SPLITPAGE_MAX_UPLOADS_IN_FLIGHT` (default `4`, range `1`–`4`
  to preserve the 64 MiB staging maximum), alongside the WebSocket and Hocuspocus pre-auth bounds (`maxPayload` one
  relay transfer, `maxFragments` 4,096, `maxBufferedChunks` 32,768 so large reconnects over small TCP chunks succeed,
  `perMessageDeflate: false`, `maxUnauthenticatedQueueSize` 256 KiB, `maxUnauthenticatedQueueMessages` 32,
  `maxPendingDocuments` 4) and Node HTTP header/request timeouts. Per maintainer-approved transport decisions,
  authenticated rate limiting uses stock `@hocuspocus/server` 4.8.0's processing-time `beforeHandleMessage` hook
  (queued messages may accumulate during processing stalls), and total connection capacity is refused before upgrade
  (`503` with `Retry-After`, which browsers observe as an opaque temporary failure and retry with backoff without a
  relay-full reason). Temporary refusals (`503` with `Retry-After`, `too-many-connections`, `rate-limited`) stay
  distinct from permanent refusals (`permission-denied`, `invitation-revoked`, `script-deleted`, `script-unknown`,
  `unsupported-version`, `access-removed`, `merge-too-large`), and permanent refusals stop reconnecting without
  closing unrelated documents on a multiplexed WebSocket.
- **Private status endpoint.** `GET /api/status` shares the constant-time `Authorization: Bearer <SPLITPAGE_MANAGEMENT_SECRET>`
  check with the owner endpoints (returning `401` when unset, missing or wrong, with `Cache-Control: no-store`). It
  returns JSON with `connections` (`total`, `authenticated`, `documents`), `uploadsInFlight`, `storedBytes`,
  `pictureBytes`, sanitized `lastStorageFailure` and `lastBackupAt` (recorded atomically in `/data/last-backup.json`
  only after a verified backup is fsynced and published; POSIX hosts fsync both `backups/` and `/data`, whereas
  Windows cannot open directory descriptors for fsync), and omits script names, script content, tokens and paths.
  `capacity` adds per-script `liveBytes`, `historyBytes`, `historyCuts`, `historyGaps`, `beforeRestoreBytes`,
  `legacyBytes` and `growthBytesSinceStart` (live, history and legacy bytes added since the relay started), keyed by
  the first 16 hex digits of the SHA-256 of the script id rather than the id itself. It also
  reports SQLite, WAL, backup and picture totals, disk use, growth per day and runway once the relay has run an hour,
  RSS and heap, the largest framed payload received and sent, oversized-frame refusals, store and load latency, and
  `warnings`: `volume` at 70% of the volume, `runway` under 30 days, `transfer` at 75% of the payload limit. Guest
  routes never expose it.
- **Read-only container smoke.** On any Docker host, run `node tests/adapters/collab/native/server-container-smoke.ts`
  to build the current image, start it with the bounded flags above, verify non-root execution, `EROFS` on the
  container root and `ENOSPC` past the 16 MiB `/tmp` tmpfs bound, exercise owner commands, admission, revocation,
  restart persistence, limits, status and in-container backup, and confirm log privacy.

## Decisions made

Decided by the owner: rows 1 to 13 on 2026-11-18; row 4's new form and rows 14 to 19 on 2026-11-19.

| # | Decision | What a person will notice | Source |
| --- | --- | --- | --- |
| 1 | Standard Yjs. Beats share a segment's text, cut by boundary markers; each beat has a record and a visual cell | Nothing directly | Spike, E2 |
| 2 | A shared script stays on the server between sessions. The first version includes server storage and uses 15 MB for admission (section 8). Decision 19 records the storage choice and the backup runbook follows it | Reopen any time; an offline copy can return days later | Owner |
| 3 | A plain formatting key per kind; a key per application for production tags only; standard writes; explicit attributes on every insert | Two people formatting touching words at once can lose some bold. Tags: section 5 | E4, E6, E11 |
| 4 | Removing a row deletes its narration and boundary; its record and visual cell stay, hidden (replacing deletion of them) | If the remover undoes, others' unseen changes come back with the row, except a narration tag (section 4) | Owner, E14 |
| 5 | A heading's name has its own text cell; the heading keeps its boundary, record, rank and `removed` mark | A removed heading restores with its name; narration never ends up in a title | E5, E11 |
| 6 | Reading rules (a) to (g) show stray narration, writing nothing | Letters typed into a removed beat appear in a nearby row, editable | E9, E11, E17 |
| 7 | No command copies narration | A split inside recovered text breaks at the nearest point needing no copy | E11 |
| 8 | Undo is `Y.UndoManager` with core Yjs's default delete filter | Undo takes back only your own changes; snapshots and autosave go further back | E3, E11, E15 |
| 9 | Moves with flat ranks: one sortable position per block | A beat split while you move it leaves its second half behind | E10, E11 |
| 10 | Comment and reply bodies are whole values only their author edits; anyone may resolve or remove | Two choices at once: one wins everywhere | Appendix B |
| 11 | The size limit is 15 MB | A full-size script opened in about 1.6 s | E8 |
| 12 | Offline merges get a notice listing clashed beats with "put it back", reusing the file-merge banner and review list. When unsure whether the remover had seen your edit, it shows the possible clash: "a beat you changed was removed", with what you had | One banner after reconnecting; sometimes a card the remover had seen | Owner, E12 |
| 13 | The relay runs on the owner's own server (plan of record); presence is late and optional | — | Plan |
| 14 | Reconnect goes through a 38-line wrapper around the stock provider that holds document sends until the client's own state reply has gone out | Formatting changed across a dropped connection is kept in the measured pairs; first edits after a reconnect arrive about 29 ms later | Owner, E13 |
| 15 | Two same-moment moves of one row, then the winner's undo: placed as built, with plain undo (E15's option A). Every command checks each part it will touch before writing, or refuses | The row follows its narration neighbour, later perhaps into another scene (section 10) | Owner, E15 |
| 16 | A first load keeps the stock 30 s wait, with the script sizes that fit at each speed, a limit on restarts, and a clear message when a script is too large for the line | Worked out from E13: about 3.5 MB loads at 1 Mbit/s, 7 MB at 2, 14 MB at 4. A larger script gets the message instead of restarting forever | Owner, E13 |
| 17 | The offline notice flags a production tag lost through someone's unseen delete and undo | The person returning is told; one who stayed online is not | Owner, E12, E16 |
| 18 | A marker whose record or visual cell is missing is not a row: its narration reads into the row above, and nothing is written (rule (g), E17's option R) | Section 10 | Owner, E17 |
| 19 | On 2026-11-20 the owner reviewed the [six-row stop table](#server-stop-results-and-backup-runbook) and kept stock snapshot storage for the first version. The update journal and durability receipts are deferred. With default settings about 12 seconds of edits can be waiting on a healthy host, plus encoding and commit time | Clean stops kept the edit in 6 of 6 runs. Returning copies restored uncommitted edits in 2 of 2 kill cases. The edits were lost in both cases where every copy was gone. The first version makes no "saved to server" claim | Owner, E13, slice 7d |
| 19 superseded | On 2026-11-29 the owner approved a relay write-ahead journal, request-id barrier and **Saved to server** only with positive evidence for every required picture. The provider sends updates without a flush delay. Quarantined scripts remain editable, report the preserved bad row and uncovered suffix in `/api/status`, and withhold receipts until recovery is verified. | The label covers this device's edits through the confirmed barrier. Older relays keep the device wording. | Owner, durability decisions 1, 2, 2b and 3 |

**The guide for same-spot, same-moment conflicts** (owner): it is enough if they merge without losing data about
nine times in ten; a guide, not a hard rule, and stricter where a defect must never happen (section 6).

**E11's verdict:** with the reader and writer corrections and name cells the combination holds, except a beat with
no rank (rule (e)). Kept records close one route to it (E14); decision 15 accepts the other, a move race.

### Slice 8 editor decisions

Accepted by the maintainer on 2026-11-21 during slice 8 test mapping. Each row separates the approved product contract
from its current implementation and verification status.

| # | Area | Approved contract | Verification status |
| --- | --- | --- | --- |
| 1 | Writer T01/T03 Undo selection | Writer Undo of a deletion or replacement reselects the restored range (`1–4` in `abXcd` for T01; `4–7` in `the then` for T03) rather than collapsing the caret at the end of the restored text. | Implemented and verified in [native caller tests](../../src/test/shared-native-callers-mapped-app.test.mjs) and native browser suites [992](../../.claude/skills/run-splitpage-app/tests/992-shared-native-writer-t01.txt) and [994](../../.claude/skills/run-splitpage-app/tests/994-shared-native-writer-t03.txt). Legacy browser suites 972 and 974 are retired. |
| 2 | Writer Visual history visibility and caret | Writer Visual history keeps the Visual box's current visibility (Undo does not auto-reopen a closed box; Redo does not auto-close an open box) while leaving an actionable visible caret in visible narration or in the open Visual editor. | Implemented ([#1734](https://github.com/RetroGorilla/splitpage/pull/1734)) and verified in native browser suites [1000](../../.claude/skills/run-splitpage-app/tests/1000-shared-native-writer-broll-exit.txt) and [1001](../../.claude/skills/run-splitpage-app/tests/1001-shared-native-writer-visual-history-caret.txt) across hidden/open Undo and Redo visibility and actionable caret checks. Legacy browser suite 982 is retired. |
| 3 | Split Visual person suggestions and picker Tab | Restore `@` person suggestions from ordinary shared Split Visual typing and verify selected and composing Tab through a normally opened picker. | Implemented in [`native-shared-input.ts`](../../src/bootstrap/wiring/native-shared-input.ts) and verified through normally opened pickers in [`shared-native-split-visual-person-picker-app.test.mjs`](../../src/test/shared-native-split-visual-person-picker-app.test.mjs), [`shared-native-split-visual-refusals-app.test.mjs`](../../src/test/shared-native-split-visual-refusals-app.test.mjs) (all 108 cases per delivery order with no skipped assertions) and native browser suite [1004](../../.claude/skills/run-splitpage-app/tests/1004-shared-native-split-visual-person-picker.txt) (real browser key dispatch and CDP preedit; physical OS IME remains unverified). Both superseded legacy Split Visual refusal suites are retired. |
| 4 | First-beat Alt+Up in Split Audio | `Alt+ArrowUp` on the first beat stays quiet (zero warnings) at the top boundary and settles buffered typing without moving the beat. | Implemented and verified across caret, range, buffered `X` and composing `X` in both delivery orders in [`shared-native-split-audio-refusals-app.test.mjs`](../../src/test/shared-native-split-audio-refusals-app.test.mjs) (all 104 cases per delivery order, zero skipped) and native browser suite [1005](../../.claude/skills/run-splitpage-app/tests/1005-shared-native-split-audio-refusals.txt) (real browser key dispatch for caret, range and CDP preedit plus synchronous pending-typing settlement). Both legacy Split Audio refusal suites (`shared-split-refusals-audio-reverse-app.test.mjs` and `shared-split-refusals-audio-forward-app.test.mjs`) are retired. |
| 5 | Collapsed-caret formatting settlement | Formatting at a collapsed caret warns once and settles the buffered unformatted text across shortcut (`Ctrl+B/I/U`) and input (`formatBold`/`formatItalic`/`formatUnderline`) forms. | Implemented and verified across all six shortcut and input forms with genuine pending typing in both delivery orders in [`shared-native-split-audio-refusals-app.test.mjs`](../../src/test/shared-native-split-audio-refusals-app.test.mjs) (synchronous unformatted `X` publication, one warning, one captured packet, no duplicate settlement, peer Undo isolation and local Undo/Redo) and native browser suite [1005](../../.claude/skills/run-splitpage-app/tests/1005-shared-native-split-audio-refusals.txt). Both legacy Split Audio refusal suites (`shared-split-refusals-audio-reverse-app.test.mjs` and `shared-split-refusals-audio-forward-app.test.mjs`) are retired. |
| 6 | Concurrent full-beat bold and typing | Accept standard Yjs mark inheritance for concurrent full-beat bold and end-of-beat typing across both client ID orders (`<strong>Hello!</strong>` when the typing client ID sorts before the formatting client ID; `<strong>Hello</strong>!` when the formatting client ID sorts before the typing client ID), with full replica convergence, peer Undo clearing bold while keeping `!` plain, and plain `!` in buffered (D3) delivery. | Implemented and verified across both deterministic client ID orders in `forward`, `reverse` and `duplicate` schedules plus buffered delivery in [`shared-native-hook-mapped-app.test.mjs`](../../src/test/shared-native-hook-mapped-app.test.mjs) (including Writer bold DOM paint, late joiners, peer Undo, explicit Leave and listener inventory) and in [`format-commands.test.ts`](../../tests/adapters/collab/native/format-commands.test.ts). Legacy `shared-hook-peer-app.test.mjs` (including the former UTF-16 fixture guard) is retired. |
| 7 | Find replacement beside a B-roll label | Find Replace and Replace all edit ordinary text beside a noneditable `broll-key` in either column and keep its ID and shot. In solo Format 4, replacing Visual text also updates the existing shot name and description in the same Undo step. In shared scripts, the shot details follow the existing shared editing rules. | [Suite 989](../../.claude/skills/run-splitpage-app/tests/989-shared-native-find-broll.txt) covers keyed Visual Replace, mixed Visual and narration Replace all, independent Undo steps, replica equality and fresh-ID Leave. [Suite 990](../../.claude/skills/run-splitpage-app/tests/990-shared-native-refusals.txt) covers keyed Visual Replace and Replace all (`Replaced 1 match`) with Undo, stale and shifted matches after peer edits, and narration replacement beside an imported label with paint, Undo/Redo and fresh-ID Leave. Legacy browser suite 979 is retired. |
| 8 | Shared comment identity timing | Mint permanent shared comment and anchor identity on Post (`mintNativeId`) rather than carrying a temporary pre-Post composer handle onto the posted record. | Implemented (`mountNativeRecordEvents` and `createNativeComment`) and verified in [`shared-native-record-drafts-mapped-app.test.mjs`](../../src/test/shared-native-record-drafts-mapped-app.test.mjs) across both delivery orders (`local-first`, `peer-first`), Undo and explicit fresh-ID Leave. A refused new comment retains its author, focused editor, text and target quote across redraw. Post commits a permanent ID distinct from the draft handle and uses it to anchor the selected range. A refused reply retains its text and intended thread across redraw. A successful retry posts one reply, whose ID and body agree across replicas after delivery. Legacy `shared-split-records-drafts-app.test.mjs` (`manual draft b`, zero mutation manifest registrations) is retired. |
| 9 | Resolve and reopen history | Resolve and reopen each create one author-local document Undo step. This supersedes the zero-step rule U35. | [Comment admission and history tests](../../src/test/shared-native-record-refusal-parity-app.test.mjs) exercise both directions with keyboard Undo, concurrent peer text, and agreement on both copies and a late reader. |
| 10 | Writer boundary Backspace and replay | Plain Backspace at the start of a beat joins it with the preceding beat. Alt+Backspace and the beat menu's Join Back and Join Next join as in standalone (see Known differences, Joining beats in Writer). Undo after switching from Writer to Split focuses the edited narration. | [Writer boundary and cross-view cases](../../src/test/shared-native-undo-caret-mapped-app.test.mjs) cover both shortcuts, including after an Enter split, and assert exact narration focus and caret. |
| 11 | Imported B-roll labels | Selected and collapsed Backspace delete a whole B-roll label in Split and Writer, as in a solo script. This supersedes the earlier refusal. Adjacent ordinary text remains editable. | [B-roll atom cases](../../src/test/shared-native-undo-caret-mapped-app.test.mjs) assert that only the targeted label goes, that both copies agree, that Undo and Redo restore the text and caret, and that ordinary typing still works. |

The owner approved decisions 9 through 11 on 2026-11-22. Issues [#1748](https://github.com/RetroGorilla/splitpage/issues/1748) and [#1749](https://github.com/RetroGorilla/splitpage/issues/1749) were separate defects and are closed. All eleven approved Slice 8 editor decisions are implemented and verified. Slice 8 cleanup is complete on `main` at `0b7102f6a` ([#1745](https://github.com/RetroGorilla/splitpage/pull/1745), [#1746](https://github.com/RetroGorilla/splitpage/pull/1746), [#1747](https://github.com/RetroGorilla/splitpage/pull/1747), [#1750](https://github.com/RetroGorilla/splitpage/pull/1750)): `src/adapters/collab/native/` is preserved and the legacy adapter code, legacy fixture in `tests/collab/legacy-app/`, generated `_legacy-shared-tests.html` page, old editor wiring, legacy-only mutation guards/manifests and old CI job are removed. See [Slice 8 closure](slice-8-test-mapping.md#slice-8-closure).

## Open for the owner

The round 8 decisions are recorded above. The smaller points in
[appendix I](#i-smaller-open-points) proceed on their defaults unless the owner objects.
The owner approved the build. The [choices that were open before slice 7](#where-the-older-plan-and-this-note-disagree)
are all decided. Nothing in this section is waiting.

## 1. Stored shape

> Sections 1 to 12 describe Formats 1 to 3. New shares use [Format 4](#format-4-and-the-f1-hybrid-schema).

One `Y.Doc` per script. Segment text (`Y.Text`) holds narration and one-unit boundary embeds, `{b}` for beats and
`{h}` for headings; a segment's first block is named by its `head` key. Visual cells and heading names are separate
`Y.Text`s. Records are `Y.Map`s: each beat and heading has a `rank`. A newly joined beat has `joined = {into, glue, occurrence}`. Every
other field is a plain value at its own key, with the beat's gallery fields together in one value. Simultaneous
writes to different keys both survive. Of two writes to one key Yjs keeps one. A removed beat's record and visual cell stay
with no boundary; the outline ignores them. Roots are listed in [appendix G](#g-roots).

Each Visual sequence starts with the section for its original beat. A one-unit `{v: beatId}` embed
starts another section in that sequence. Its text ends at the next marker or the end of the sequence.
The new beat has an empty Visual field of its own. The reader indexes the sections before projecting
rows, including sections in the retained field of a removed beat. Moving a row changes its display rank
and leaves the sequence in place. Cuts at a tied rank follow the order of the markers. A joined suffix
can continue in other sequences. These markers carry a part number, the source row and its cut offset
so simultaneous cuts can assign a shared tail once. Generated separators become editable text with
the joined member's identity so replicas can fold duplicate breaks. Undo removes the local markers
and rejoins surviving characters. See the [concurrency and restore cases](../../tests/adapters/collab/native/visual-boundaries.test.ts).

The relay and clients require WebSocket schema 3, including invitation snapshots. Upgrade them together.
Schema 1 clients would read across a Visual boundary. Schema 2 clients lack the upgraded join reader.
Mixed versions refuse before synchronization. Older saved scripts still open without automatic conversion.
The [joined narration upgrade](join-upgrade.md) describes the separate saved format and device recovery.
Keep the updated reader on devices with local edits. Rolling back to an older editor or relay after
writing a boundary would expose the document to readers that cannot interpret those sections.

Joined Narration starts with the edge's `glue` and joined Visual starts with a line break between nonempty members.
An edit of either separator writes an override for its field and occurrence in the same transaction as its text
changes. The joined edge determines visibility. An unjoin hides both overrides, undoing that unjoin reveals the
same occurrence, and a new join starts with fresh separators. Older edges without an occurrence use the stored
target and original glue as their identity. The maintainer confirmed that collaborators will use the current client
for this format.

When a deletion, Cut, Find replacement with empty text or Edit tag clears a member, the joined edge
retains the unselected part of each visible separator. A partial deletion touching a separator also
retains it because a peer can delete the remaining words offline. The two sides record separate flags
under the existing separator key prefix for that join occurrence. Both writers still see a single
separator, and undoing a clear on one side leaves the other side's flag intact.
Editing the separator itself still sets its text, including the empty string.
Older readers ignore the flags and may hide a separator next to an empty member.

**Formatting.** Plain keys `b`, `i`, `u`, `s`, `hl`, `dir`, `cue`, `c:<commentId>`, `l:<url>`. A production tag is
`t:<tagId>`, U+001F, then the writer's client id and clock, fresh per application (E3b). Keys build up where a tag
is reapplied, 301 on one letter after 300 rounds (E6); that growth is accepted.

### Gallery items in format 2

Unconverted older scripts use format 1, with the single `gallery` value above.
The editor selects the [item codec](../../src/adapters/collab/native/gallery-items.ts) for a converted
script. Opening a script never converts it. Standalone files keep their existing fields.

#### Returning writers and old versions

The app no longer connects a format 1, 2 or 3 copy or restores a version into one, and the code that did is
removed. So are the converter and its rehearsal tool. The conversion, the upgrade of a returning writer and the
restore across conversion below are history. The relay still names the upgrade to an older app.

The converter saves the original snapshot in `meta.galleryBaseline` alongside the upgraded head.
Conversion removes the old gallery keys, so comparing a returning copy only with the new head can
mistake a local deletion for one that has already synced. The client reconstructs the original snapshot
and checks the complete local update, including its delete set, before applying any remote changes.

On converted scripts the relay rejects clients without gallery support. A format 1 writer first
downloads a separate snapshot. If the original state covers the local copy, the editor applies the
new state as a peer update and clears the old Undo history before reconnecting. If the proof fails,
the local script stays offline. Export a copy before rejoining and reconcile its changes manually.
A fresh empty client downloads the converted state before it starts writing. A format 2 writer cannot
sync back into an unconverted script.

Historical cuts retain their original formats. The history worker opens and compares either format.
A restore across conversion upgrades the restored galleries in the temporary document, retaining the
original baseline and the records of later hidden beats. The published update stays in format 2.

#### Gallery records

An empty gallery needs no keys. Each initial component has a flat `g:<id>` key on the beat where it
was created. The ID starts with its kind, followed by the client ID, starting clock and an ordinal
in base 36 separated by hyphens. Use one encoder for every beat prepared together before a write.
The value is a JSON tuple of rank, parent ID (or null) and payload. Rank ties sort by ID.

| Kind | Payload and relationship |
| --- | --- |
| `p` | Original picture reference and name as a pair. A thumbnail names its video as parent. |
| `v` | Poster link. Its rank orders the tile and preserves the poster's position among its links. |
| `l` | One ordinary link to a picture or video. A links-only head needs no parent. |
| `f` | One attachment. Its initial cover anchors link order. It follows the cover independently of the picture. |

The initial annotation has key `g:a:<picture-id>:0` and stores the flattened reference and marks as a pair.
Locations stay local. The reader returns component sources separately from file fields. The core fold
keeps all picture and link contributors and identifies which source supplied the name and annotation.
A repeated poster can contribute a link to the video and a thumbnail to a different visible picture.

The editor used single-beat commands, since removed,
to apply a gallery edit to item keys only when the resulting projection matches the requested edit.
A joined beat uses the visible head as the edit target. Changes follow the contributing records.
The returned view carries opaque targets for append, each tile and each link. A move takes the destination
from the same view. The target retains the sources as displayed. A command checks the beat record,
membership, gallery revision and exact gallery keys and values again inside the transaction. An observer
advances the revision even for identical rewrites and Undo. Any intervening gallery change
requires a new view, even when it shows the same pixels. A prose edit alone leaves the target valid.
The command plans one explicit edit and checks its projection against the standalone operation before writing.

| Independent key | Meaning |
| --- | --- |
| `g:r:<id>` | Display rank. New insertions and moves include the client ID in the rank so simultaneous placements leave an editable gap. |
| `g:d:<id>` | True hides a component. Posters removed together share a deletion ID instead so their extra pictures retain their positions independently of later additions of the same video. |
| `g:v:<picture-id>` | Replacement revision ID and new picture payload. An absent override exposes the initial value. |
| `g:a:<picture-id>:<revision>` | Flat reference and marks for that revision only. Clearing deletes this key. |
| `g:t:<video-id>` | Picture ID and payload for a formerly empty thumbnail. Concurrent fills share one slot. |
| `g:u:<video-id>` | Updated duration when a repeated video drop supplies new metadata. |
| `g:p:<link-id>` | Parent ID when filling a links-only head. When Join appends the link to a tile, store the parent ID and the link's position after the existing links together. |

Mixed drops run the standalone paste helper once, including its starting count for files.
New files have independent ranks and follow the visible cover. A repeated video may update
the duration and thumbnail. Paths and bundled names stay in the command session by link ID.
Only local reads and paste reports use them. A location change alone writes no shared key
and creates no shared Undo step. Undo and Redo of an addition hide and restore the same IDs.

Each picture in a batch returns its standalone index, including repeats and -1 for a full gallery.
Accepted pictures stay in the batch. Each successful action uses one tracked transaction with capture boundaries.
For a move, sort every live root by effective rank, including contributors hidden inside folded tiles.
Reserve the positions of attached pictures and links too. Use the raw gap immediately before the
next visible tile, or after the final occupied position for an append.
Assign distinct ranks inside that gap. For a tied run, keep the first rank and space the remaining
roots before the next distinct rank in the same transaction, preserving display order and one Undo step.
When a poster is unlinked, its surviving picture keeps the poster's tie-break ID for display.
Editing still targets the picture ID. Gallery changes space tied roots in the captured order
before checking the result. If a folded video's picture came from a later contributor, unlink
keeps the visible video's position and binds surviving ordinary links to the picture as needed.
If the picture folds into an earlier plain tile, place its sources after that tile's contributors.
The first nonempty name or annotation can come from a contributor beyond the video in storage.
Filling a links-only cover uses the gap before the next tile. Each ordinary link source records
its local picture or poster anchor in the captured view. A parent on another beat cannot anchor
it here. When moving the cover or unlinking a poster would leave a link behind, bind the
ordinary links together in their displayed order around the poster. Files still follow the cover.
Clearing a folded annotation restores the displayed original. Contributors with a different original
get a new picture revision, leaving the earlier annotations available for Undo. When concurrent video
additions have different thumbnails, the extra picture is treated as a plain tile from its initial value.
Undo keeps independent peer keys. The existing spent-step behavior applies to overwritten keys. If Undo
removes an initial component, its peer overrides stay inactive until that component returns.

### Gallery ownership in format 2

Converted sessions kept gallery ownership as described here. The code that wrote it has been removed.
The format 2 gallery reader looks across
retained beat records when opening a gallery. The text reader does no new work on each keystroke.

Join folds the two visible lists in order and checks the standalone limits before writing anything.
In the edge transaction it assigns every contributor it saw to the visible upper head. Each component
stays on its birth record. A transferred component gets `g:o:<id>` with the head, previous owner and
transfer rank. A separate rank override takes precedence. Undo of competing joins can remove a rank
override while the earlier transfer survives, so its rank remains available. Different thumbnails of
the same video become plain pictures via a null `g:p:<picture-id>` override. Their links stay with the
video. A link and its hidden video parent can have different birth records. Look up both by ID.
When a links-only tile folds onto a picture, its ordinary links follow that picture on later moves.

Split and Unjoin leave ownership unchanged. Undo of Join reverses the transfer, ranks, detachment
and edge together, subject to ordinary peer conflicts. An unseen addition belongs to its original
beat and appears once while that beat is a member. Reads keep concurrent overflow intact.

The complete-record decoder requires every parent. A projected row contains only the components
resolved to its beats. Skip hidden pictures and links before grouping. An unlinked poster can
still anchor surviving children. Place videos, then pictures, then links so each child can use
its parent's local tile or stand alone when the parent is elsewhere. Neither case is an error.

Undo Join can restore a video's original picture after a peer fills the vacant thumbnail.
Keep the original on the video so Undo restores its association. Process picture seeds in
key order before fills (`g:p…` before `g:t:…`). The first live picture takes the thumbnail
slot. Each additional picture becomes a plain picture with its own ID, links and edit target.
The usual rank and ID order and duplicate folding apply. No stored relationship changes on read.
Removing a video pins surviving extras at their displayed ranks without severing ownership.
Separate contributors when either their initial or their current pictures differ, so a plain
picture's name cannot migrate to a sibling video. Making the thumbnail match an extra can detach it so
both remain visible. When the extra inherits its owner through that parent and would fall back
elsewhere, detachment records the resolved owner in the same transaction. Join uses the same rule.
Changing an extra's picture, marks or position detaches it from its visible video at the displayed
rank. Matching that video's pixels later cannot undo the detachment. The clicked target keeps the
row fields and revision checks. Every edit rebuilds its source and ownership information inside
the transaction because a peer can change an exit route without changing any displayed field.
When a fill key already holds an earlier picture, a refill writes a new
picture seed with the video as parent. This preserves the earlier ID even after a transfer.

Two writes to one annotation revision, parent override, owner override or thumbnail fill use
the single value exposed by the shared map. Other annotation revisions stay inactive.
Multiple live ownership candidates follow the resolver below. Missing parents, stale overrides
after Undo, equal ranks and multiple distinct picture IDs for one video are valid.

The projected reader reports at most one content-free `malformed-gallery` diagnostic per read.
It skips bad components or ignores invalid overrides, keeps unrelated tiles and writes no repairs.
These are the storage errors it checks.

- Unknown keys, malformed IDs, reuse of one picture ID for separate seeds or fills, invalid
  ranks and undecodable or wrongly shaped tuples. Writers mint distinct IDs from the client,
  clock and ordinal, allocate ranks and encode whole tuples.
- Impossible parent kinds. Videos have no parent, pictures can belong to videos, and ordinary
  links and files can belong to pictures or videos. The encoder and parent commands only write these edges.
- Invalid or noncanonical picture references, names or links, a link with a location or the wrong
  component kind, or an invalid active annotation (bad reference, identical initial original and flat
  image, empty or noncanonical marks). Writers normalize the payload and bind marks to one picture
  revision. A replacement can restore the original pixels and retain the marks on a repeated video drop.
- Unknown or incorrectly typed overrides for deletion, rank, duration, parent, picture replacement,
  annotation revision or thumbnail fill. The commands write each override on its designated kind
  with its own encoded value. An override alone cannot create a missing seed.

The complete-record decoder still rejects duplicate keys, dangling parents or annotations and
multiple initial pictures on a single video. Initial encoding emits at most one per slot.
Mixed formats still fail the format gate.

Removal writes `g:exit` on the retained beat when needed. Each entry pairs an ID with null if the
beat took that item with it, or with its outbound destination and rank if already transferred.
Only missing beats contribute active exits. An intentional removal or deletion hides just the named
component. Gather all records before resolving any owners. First try the explicit owner and follow
its exits. If that fails, resolve the parent's owner recursively, then try the previous owner and
birth beat with their exits. Cache completed answers and stop cycles on both paths. A missing parent
does not remove a child. A surviving link appears loose and a surviving thumbnail appears as a picture
when its parent is absent. This keeps the lower picture when the head disappears before
seeing Join, and keeps it on the head when Undo of Join would return it to a deleted lower beat.
Undo of removal restores the boundary and deactivates its exit. An unseen picture added concurrently
to an empty beat that a peer deletes stays stored. With no surviving destination it remains invisible
until Undo restores that beat. No resolver writes to the document.

## 2. What each command writes

Each command is one transaction, with one accepted exception. A command that creates a Production tag entry
(applying a new label, adding a new shot prop, editing or quick-adding a tag the list lacks) writes the entry in its
own untracked transaction first, then the rest in the command's tracked transaction. Peers can briefly see the entry
before the label or edit. Keeping the entry inside the tracked transaction would need `Y.UndoManager`'s
`deleteFilter`, which protects items by ID; Yjs gives a field a new item when Undo restores it, so undoing a rename or
move and then the creating command deleted the restored name or rank on every copy.

| Command | Writes |
| --- | --- |
| Type, paste | `insert` with an explicit attributes object, before any delete |
| Replace all | Resolve and validate all narration and visual ranges together. In each Yjs text, replace from the highest stored offset down. Like single Replace, each insertion uses the first matched character's marks, normalizes audio cues through core, and writes explicit Yjs attributes before deleting the matched units |
| Close Split Visual B-roll | Assign the marker ID if needed, replace the typed prefix with its label and space, and write the shot claim. The reader checks the materialized delta for changes to the embed sequence |
| Bold and other plain kinds | `format` with the plain key, `true` or `null` |
| Tag, untag | A fresh application key; untag sets `null` on the keys seen. No re-keying |
| Split | Boundary, record copying the parent's rank, visual cell. Never narration |
| Delete and split | Delete a narration selection in one beat, then split at the resulting caret. Resolve the selection and validate the split before either write. A peer-erased selection changes nothing |
| Create first beat | Reuse put-back to write a fresh segment, beat record, rank and cells if no beat is shown. Rule (b) letters stay in their original segments and the reader assigns them to the new beat |
| Join, unjoin | Set or delete `joined` on the lower beat |
| Edit text across a joined seam | Edit the addressed `Y.Text` ranges in place and update any selected separator on its join occurrence |
| Remove beats | The observed text with its boundary (or `head`); the records, visual cells and segment stay |
| Create, rename, remove heading | Boundary or segment, record, rank, name cell; a tie above the row re-ranks the right side, as an insert does; rename edits the name cell; remove sets `removed` |
| Move | A new rank per moved block, and the shown rank of a rankless neighbour (rule (e)); a tie at the drop re-ranks the right side. A scene move reads the heading and its beats from the live outline inside the same transaction |
| Fields, status, resolve, body | `Y.Map.set`, only if the value differs (appendix B) |
| Create person, production tag or shot | One record map keyed by minted ID, its field keys and its rank. Tag IDs encode the writer and clock in the core's tag ID form |
| Edit registry fields, quick-add gear | Changed field keys only. A new owner or tag gets a new record. Quick add marks only omitted orphaned gear removed |
| Remove registry entries | Remove sets `removed` and Undo clears it. The reader keeps comment assignee names, clears missing owners and derives tags and shots from surviving labels and keyed lines as on reload |
| Packaging: add, edit, remove or reorder a thumbnail, title or pair; mark a layer | One record per item in `packaging` (appendix G) with a rank after the last of its kind. An edit writes only the changed keys, so two people's layers and different fields never collide; a stored `cleared` value is still read, so a mark with a higher `rev` shows. Remove sets `removed`; a concurrent edit stays in the hidden record and shows again if the removal is undone, unlike the file merge, where the edit keeps the item. Removing a pair sets `removed` on every live record with the same thumbnail and title, so a copy added concurrently does not reappear. Reorder writes a rank and re-ranks a tie at the drop ([packaging.test.ts](../../tests/adapters/collab/native/packaging.test.ts)) |
| Add, remove or reorder shot props | Targeted commands require a stored prop map. Add writes the prop's entry and may create its tag in the same transaction. A name already shown is a no-op. Remove sets `removed` on a valid entry. Reorder writes its rank. A whole-list set keeps retained props on the keys they were read from and removes omitted entries, including overflow. It can replace a damaged prop map |

**Check before writing** (decision 15). Every command finds each part it will touch by id: its rows' records,
cells and boundaries, and the ranks of neighbours a move will write. If one is missing, it refuses without writing.
A command aimed at a removed or hidden row returns that refusal; it never reports success, or nothing, through a
stale target (E1). On section 10's four-step row 5 of 16 commands wrote and then threw as built, none under rule
(g); the prototype skips some silently and its join throws (E16, E17). Commands on the row above work on the
narration it shows. Targeted prop commands reject argument accessors before reading values.

A buffered narration insertion anchored while its beat was live can still write into that segment after removal
when its captured position identifies the gap. The reader then shows the surviving text under decision 6.

Composition folds in remote changes made meanwhile (E1). The reader writes nothing back. The file is converted
once, and every copy adopts that conversion (appendix B). Conversion writes each heading's name into its name cell,
not the segment text: the prototype import does the latter, so its headings read blank (E15).

**Stale selections.** A selection holds Yjs relative positions and, when it is not collapsed, the state its copy had seen; a caret holds no state vector ([format-commands.test.ts](../../tests/adapters/collab/native/format-commands.test.ts), "closing round, item 2"). A selection that still holds a letter of its own covers what a peer typed into it ([format-commands.test.ts](../../tests/adapters/collab/native/format-commands.test.ts), "closing round, item 1, as built"). A selection with no letter of its own left has collapsed, and the command changes nothing, even where a peer typed into it ([text-commands.test.ts](../../tests/adapters/collab/native/text-commands.test.ts), "round 3, item 8"). Owner.

**Concurrent Find formatting.** In the tested Yjs races, replacing `cup` with `mug` while a peer bolds `cup` leaves
`mug` plain. If the original `cup` was bold and the peer concurrently unbolds it, `mug` also ends up plain.
Both delivery orders preserve the replacement text and converge ([replace-all.test.ts](../../tests/adapters/collab/native/replace-all.test.ts)).

**Marks on part of a tag.** A link, comment or text direction set or cleared on part of a tag is stored on those letters only. Every copy reads it across the whole tag, the same as core `setMark` reads it in an unshared script ([format-commands.test.ts](../../tests/adapters/collab/native/format-commands.test.ts), "review round 1, pin 6, as built"). Owner.

**Marks a unit cannot carry.** A link over a video goes on the letters only, and the video is not written ([format-commands.test.ts](../../tests/adapters/collab/native/format-commands.test.ts), "review round 1, fix 2"). A stored mark the reader cannot show is reported as an `unshown-marks` problem, and its unit stays visible. The same test stores a link on a video by a direct Yjs write to show this. Owner.

**A tag repeated inside itself.** Conversion gives the repeated letters one application of their own, which differs from the application on the letters that follow, in the narration and in the visual cell ([convert.test.ts](../../tests/adapters/collab/native/convert.test.ts), "closing round, item 1"). Owner.

## 3. Reading rules

Blocks show in rank order; ties follow stored order (E10). A joined beat shares the row above (E2). Seven rules make
every surviving letter reachable without writing anything.

| Rule | What a person sees | Known limit |
| --- | --- | --- |
| (a) Text before a segment's first boundary belongs to that segment's first beat, or to the row above if the segment has no beat | Letters typed in a removed beat that headed its segment show at the start of the next beat | — |
| (b) An empty script holding stray letters shows them as a narration-only row | Stray letters stay on screen | — |
| (c) A boundary repeating a beat id is ignored | Two people remove a row and both undo: it returns once, narration twice (`xx`) | — |
| (d) A join counts only if its target is the beat directly above | A beat whose target was removed or moved shows as its own row | A later move can make an old join count again (11 in 600 generated histories, E11) |
| (e) A beat whose record has no rank is read after the block before it in the narration | After two people move the same row at once and the winner undoes, the row shows after its narration neighbour | No fixed place: when that neighbour moves or goes, the row follows the next one, possibly into another scene (E14, E15) |
| (f) Text between a heading's boundary and the next boundary is narration without a beat, shown in the first of: the beat directly after the heading, the nearest beat above, the next beat further down, the narration-only row | Letters typed in a deleted scene's beat show in a neighbouring beat, editable | The third step can show it under a different scene, and it moves with that beat (E11) |
| (g) A beat marker whose record or visual cell is missing is not a row; its narration reads as if the marker were absent, in a neighbouring row ([appendix N](#n-a-row-without-its-record)) | After section 10's four steps, N's narration shows in B, editable, as before the split | The restoring undo brings back the narration, not the row. Text typed inside or after the hidden text moves into N on a redo; a split inside it lands right after the beat's own marker (E17) |

A beat loses its rank through a same-moment move race (section 10): 3 of 600 generated histories (E14).

**Tags on the same letters.** A writer who untags, then retags a tag on exactly another tag's letters: which of the two reads as the outer tag follows the writers' client ids. With writer client 5 the retagged tag reads outer; with writer client 20 the other tag does. Every copy agrees and both tags stay ([format-commands.test.ts](../../tests/adapters/collab/native/format-commands.test.ts), "carried item 1, as built: across writers"). Accepted as built (Owner).

**Same-name registry tags.** The shared registry reader groups live records by category and normalized name. The
lowest live ID identifies the projected tag and its shot props. The tag cache holds the grouping while row changes
refresh derived shots or tags. Editing notes, owner or status writes the new value and one more than the highest counter seen for
that field onto each observed member in one transaction. The highest counter wins and equal counters prefer the
lowest ID. At counter zero, the first non-default value in ID order wins. A reset to the default carries its own
counter. Undo can bring back the earlier values and counters. The reader never rewrites stored records.
Concurrent writes to one field of an already-folded tag follow the same Yjs outcome as concurrent writes to a single tag.

The card's read-only **Unmerged edit** entries show other distinct values. Each field keeps its own stored
alternatives so resolving notes and status on different copies clears both. The saved tag records that it was
folded even if every field agrees. The file merge retains displaced primary values alongside the alternatives.
For two saved versions of the same ID it retains displaced edits that differ from the common ancestor.
Script exports with a comments section show these entries there.

Tag creations record their category and normalized name in `tagKeys` outside Undo. Shared tag creation, including
Gear Quick Add, creates the list entry outside the tracked origin; inline marks and later field edits are tracked.
Editing a card whose record a peer removed creates a record with default fields outside the tracked origin and sets
the edited values on it as tracked writes, so Undo reverts the edit and keeps the entry. A field a record never
stored reads as its default, so submitting that default changes nothing.
Find bulk tagging writes a new entry and its labels in one transaction. The Undo filter keeps the entry's original
Yjs items so Undo removes the labels and leaves the entry and any peer edits. Applications of an existing label
reuse its record, and concurrent creations still fold by category and normalized name.
If older Undo history removed a creating record, its ID still resolves to a live member of that group. That member
can be renamed while the old reference continues to resolve through the recorded key. Explicit removal keeps the
record tombstoned.

A label can stand in the script without a list entry: a pasted one, or one a co-writer added under the old name while
the entry was renamed. The app lists such an item under an ID made from its category and name. Its first edit, a rename
included, creates the entry, and `tagKeys` ties the shown ID to its original name, so an open card or a waiting draft
stays on the item. If the shown ID belongs to a removed record, `rekeyedTo` links that record to the new entry.
The Production panel follows a draft to a replacement ID only when the item's category and name match its previous draw.
The entry stays after Undo, like any other. An item that shares its original name with a renamed entry is an item of its
own and does not join that entry.
An ID whose record is gone leads to the item that now stands under its original name, and only when there is none to the
renamed or merged entry. When several items came from that name and none stands under it, the ID leads to none of them:
an open draft is offered for copying and a command is refused. The reader works this out once; the panels, shot props and
commands all use its answer. An explicit merge uses `mergedInto` for the removed record's own ID. The Inspector follows
that link, while the Production panel closes the rename and keeps its draft for copying. The merge updates shot props
it has seen. A prop added concurrently under the removed ID keeps its fallback name, as on 0.9.1.
A rename writes the new name on the shot props it has seen, and moves a prop whose item was deleted to the item of that name.
A rename, a merge and "Put this beat back" store only the id of an item that has a record, and otherwise the prop's name:
an item that stands only in the text is shown with an id that a later
item of its old name takes over. A co-writer who removes a prop while a rename moves it removes the old entry, so the moved one stays.
[Shared rename tests](../../tests/adapters/collab/native/tag-rename-shared.test.ts) and the
[open box tests](../../src/test/open-boxes-co-writer-app.test.mjs) cover both.

Removal marks every observed member of the folded tag in one undoable transaction. An unseen concurrent addition
survives and the tag can appear again with that record's fields. Labelled tag removal and surviving-label healing
keep their existing rules. [Registry races](../../tests/adapters/collab/native/registry-races.test.ts) cover both
delivery orders, three writers and reload.

## 4. Undo

One `Y.UndoManager` per person over command roots including headings and names, with `births`, `edited` and
`tagKeys` outside its scope. Only the local command origin is tracked. Grouping follows the app's word rule with `stopCapturing()`
(E3). No depth cap. The delete filter keeps the B-roll marker formatting on a closed delimiter and the initial
Production tag items written atomically with Find bulk labels. Other Production tag entries are written outside
the tracked origin (section 2).

- Undo takes back only the presser's changes. A press can pass over spent steps (E11) or change only a removed
  row's hidden record (E14).
- Undo and Redo only bring back the presser's own changes, and never override someone else's (Owner, 2026-12-30). A
  single value (a length, a note, an owner, a shot's prop, a file path) comes back unless someone else has written or
  cleared it since. Then it stays as it is, the rest of the step is still undone, and nothing is stored. When nothing is
  left to undo, the press ends there with the notice for a used-up step, as it does for a kept shot.
  - Exception (Owner, 2026-11-09): the same value set by two people at the same time is one change that either of them
    can undo; the other's later Undo changes nothing and is used up. "At the same time" means that both replaced the same
    stored value. An equal value set after seeing the other's, or a different one, belongs to its writer and stays. A
    step that also wrote something nobody else has, such as putting back a beat, is not an identical change: each of the
    two beats needs the shots and items it brought back.
  - How: `ignoreRemoteMapChanges` lets Yjs bring back every value a step replaced. Before a press, `others-values.ts`
    reads the values written after each one and takes it out of the step's `deletions` when someone else's change shows.
    A cleared key does not name who cleared it, so the module remembers, in memory, which values one's own presses
    removed; any other missing value was cleared by someone else. The memory lasts as long as the Undo history.
    This departs from the documented Yjs API (AGENTS.md, rule 12), with the owner's decision of 2026-12-30.
  - Limits. When someone else's Undo brings one's own value back, it is stored as theirs and one's own Undo may leave it.
    When a step set a value where none stood and someone else has replaced or cleared it since, the press goes on to the
    next older step. When one person undoes before the two copies have met, the other's identical change can still
    arrive and stay.
  - [Random histories](../../tests/adapters/collab/native/own-undo-histories.test.ts),
    [identical changes](../../tests/adapters/collab/native/identical-changes-undo.test.ts).
- An older redo that would replace someone else's later change returns false: the press is used up and nothing
  changes (E15 histories 9 and 10).
- Undoing a removal brings back others' unseen visual text, status, fields, visual tags (40 of 40 generated
  histories each) and a single unseen move (80 of 80), but not an unseen narration tag (0 of 80). An unseen join or
  unjoin takes effect (E14).
- After two different writes at once to one field, the winner's undo leaves it empty: rank, status, join (E15) and beat extra fields.
- Undoing a creation removes everything written into it, seen or unseen (E11, E14); see section 10 for a row cut
  and restored meanwhile. A person, a packaging title and a packaging thumbnail stay instead when the undoer has
  received a change someone else made to them, or a pair someone else put the title or thumbnail in (Owner, 2026-12-30).
  A pair, a comment, a picture, a scene heading and a beat still go: a pair or comment that stayed would outlive the
  title, thumbnail or beat that the next Undo takes away. [Tests](../../tests/adapters/collab/native/edited-record-undo.test.ts).
  B-roll shots follow the same rule (Owner, 2026-12-29): when the undoer has received a detail
  someone else put on the shot, the shot stays with all its details, and Redo links the line to it again. A detail
  the undoer changed and brought back with Undo still counts as the other person's; one its writer took back does
  not. A detail still on its way is lost with the shot. If two people closed the same line, the other's shot carries
  on instead, unless it has no name and this one has. When keeping the shot leaves nothing else to undo, the press ends there with the notice for a used-up
  step, and no older edit is undone. The undo manager's `deleteFilter` decides this while Undo runs and stores
  nothing (`shot-undo.ts`).
- Undoing a new owner clears the owner it set. The person it created stays while someone else has an item or shot in
  the script assigned to them, and goes otherwise (2026-12-29). An owner the undoer stored together with a new item
  does not count, because no Undo step holds it; the item stays and has no owner, as before. A deleted item or shot
  does not count, nor does a comment, which stores its assignee as a name. An owner someone else cleared and brought
  back with Undo is still the undoer's, and setting the same owner on that item again by hand looks the same. An
  assignment still on its way when the person goes reads as nobody until Redo brings the person back. The same
  `deleteFilter` decides this, and a kept person ends the press as a kept shot does.

## 5. Accepted losses

E16 recounted E11's 600 generated histories with kept records ([appendix M](#m-accepted-losses-counted)). Unseen
record changes lost with a removed beat fall from 131 (in 110 of 600 histories) to 1 (1 of 600); unseen visual
changes from 106 (94 of 600) to 0, stored with the hidden row and shown if the removal is undone. The rest are
unchanged and small: typing in a creation its creator undoes unseen (4 of 600), a split beside a move, a deletion
missing a restored row, doubled narration (also after E17's histories), tags, and decision 15's rankless row.

**5a. Tags.** Of 845 requested tags, 800 were kept, 40 undone by their author and 5 lost (E11); the same 5 with
kept records (E16). Plain Yjs causes both: an undo the tagger had not seen restored deleted letters as new ones
(4), and a doubled letter kept the tag on one copy (1). Decision 17 flags such a loss. Outcomes that lose nothing:
[appendix H](#h-outcomes-that-lose-nothing).

If one writer applies a tag while a peer deletes its words, undoing and redoing the tag before the peer undoes
the deletion can leave the Production entry without its inline mark. Both copies restore the original words
when the peer undoes. Their restored text has no tag mark because the tag redo ran while the original text was
absent. The shared production tag app test pins this sequence.
If a peer renames the orphaned entry before Redo, the restored mark shows its original name and the entry keeps the peer's new name.

**5b. A mark lost with a deleted letter.** A marks `pqr` and types a plain `X` inside it. B deletes `X`, and at the same time C removes the mark from `p`. Every copy then reads `opqr`, with the mark gone from `q` and `r` too. The test runs this with three copies, for a tag and for bold ([format-generated.test.ts](../../tests/adapters/collab/native/format-generated.test.ts), "found by the generated histories"). On raw Yjs with no observer, every copy reads `opqr` when it opened the text before the first updates arrived, and `op[qr|b]` when it opened the text after them (same test). Accepted with no repair writes (Owner). Generated counts: [appendix M](#m-accepted-losses-counted).

**5b2. Formatting lost when a replace is undone.** A replaces a word while B bolds letters in it at the same time. When A undoes the replace, both copies end with those letters plain: on receiving the undo, B's own formatting clean-up deletes B's bold marker, and that deletion reaches A. Plain `Y.Text` with `Y.UndoManager` does the same on yjs 13.6.33 ([#2174](https://github.com/RetroGorilla/splitpage/issues/2174)). Accepted with no repair writes (Owner, 2026-12-21).

**5b3. A mark lost when its word is undone and redone.** Ann types a word, Ben puts a comment or tag on just that word, and Ann undoes and redoes it. The word comes back without the mark, on every copy. Receiving the undo, Ben's formatting clean-up deletes the start of his own mark, and Redo inserts the word as new text. A mark that also covers a neighbouring word survives. Plain `Y.Text` with `Y.UndoManager` does the same on yjs 13.6.33 ([late-marks.test.ts](../../tests/adapters/collab/format4/late-marks.test.ts)). Accepted with no repair writes ([#2908](https://github.com/RetroGorilla/splitpage/issues/2908)).

**5b4. A mark lost when its beat is joined at the same moment.** Ben marks a word in the lower beat, and Ann joins that beat to the one above before the mark reaches her. No words are lost and all copies agree. The same tests pin which marks survive, for a comment and a tag:

| Where the word is | The mark |
| --- | --- |
| Narration stored right after the upper beat's | Kept, also when the join is undone |
| Narration of a beat that was moved or added on its own, or at the edge of a 60-beat block | Lost |
| Visual | Always lost |

In the last two rows the join copies the words and deletes the originals, so the mark lands on deleted letters. Undoing the join does not bring it back. The comment's card keeps its quoted words, the tag keeps its Production entry, and tagging the word again reuses that entry.

Accepted, because no small repair was found (#2908). The first way was judged from the code, the other two were tried on 2026-12-30 with two and three local copies:

- **Joining without a copy.** Each Visual is its own `Y.Text`, and Yjs cannot move letters between two of them. One beat would have to be read from several texts in a stored order, which older versions cannot read.
- **Writing the mark onto the copied words when it arrives.** A trial put it back for 36 bytes. Ben's Undo then no longer removed his mark, because he did not write the copy. Ann's Undo of her join was skipped, because the copied words had changed. When two people both wrote the repair, a mark one of them had already taken off came back. By its design it would also not be written when every copy that had the join first is closed.
- **Reading the mark from the deleted letters, with no write.** The stored traces do not say enough. After a third copy received both changes, the clean-up had deleted one of the mark's two ends, which looks the same as a mark someone took off.

**5c. Shot props.** The earlier candidate exposed 41 props in two of 144 histories and core reload kept 40. The keyed
reader now caps the projection before reload. All 144 command histories keep the projected document through reload.
Stock Yjs still picks one writer when both add the same existing tag ID or move the same entry. Undo of the winning
add clears that entry. Undo of the winning move can clear the rank so the prop reads before ranked entries. Redo
restores the winning rank. The losing writer's undo and redo leave the winning rank in place after both updates arrive.
If undo clears the fallback name of a prop with an orphaned tag ID, that prop is hidden. A targeted drop that would
require rewriting a peer's tied rank is refused. [Shape and undo tests](../../tests/adapters/collab/native/prop-shape.test.ts),
[command races](../../tests/adapters/collab/native/registry-races.test.ts).

## 6. Never acceptable

Evidence: E11, and E14 and E16 with kept records, names in cells, five deliveries each: E9's 2,257 runs, E10's
histories, 600 mixed and 200 double-split generated histories.

| Defect | Evidence |
| --- | --- |
| Narration stored but in no row, or shown but not editable | 0 in every set. With names inline it was 27 letters in 19 of 600 |
| A beat shown twice, or its surviving narration nowhere | 0 in every set. Narration shown twice by a command of ours: 0 |
| Copies disagreeing after everything is delivered | 0 in every set, and in E1 to E11, E14 and E15 |
| A thrown error in a reader or writer | 0 in every set. Writers threw under controls (39) and on section 10's four-step row; section 2 makes these refusals |
| A shown row without its record or visual cell | 0 of 4,000 generated runs, which seldom make the sequence (E16). Section 10's four steps do it as built in 5 of 5 deliveries; across E17's named histories, 30 of 90 runs as built and 0 of 90 under rule (g) |
| An existing beat changing scene with one person working | 0 in every set, **except rule (e)'s case**: after two same-moment moves and the winner's undo, deleting the neighbour moves the rankless row out of its scene in every delivery (E14, E15). Decision 15 accepts it |

## 7. Requirements on the product code

- **No copying** (E11): a split that copied text doubled it when two people split at once.
- **Explicit attributes** on every insert, standard tag writes (E6); crossing tags need a read-side fix (appendix I).
- **Check before writing** and **name cells on conversion** (E15): section 2.
- **Recovery skips removed rows** (E14): the inherited recovery list shows removed beats with visual text as
  unplaced.
- **One reading everywhere** (E16, E17): rules (a) to (g) apply the same way in the outline, command lookup, the
  offline notice and its put-back, the recovery list, and export, autosave and snapshots. As built, the outline
  showed E16's row and the notice did not.
- **Incremental reading** (E8, E11): a full rebuild is 84 to 99% of a 900-beat command. Keep the parsed narration
  of unchanged segments and recompute which rows own the affected text (rule (g); appendix N). Relay order, memory,
  storage and signals: appendix J.

## 8. Relay and size

The relay is stock Hocuspocus 4.8.0. It kept order in every condition E13 tried, a restart included. Its one
break, an undo sent into a dead socket overtaken by a redo queued for the reconnect, lost formatting only; decision
14's wrapper prevented it in every measured pair.

At 15 MB a keystroke took 0.201 ms (E8); a first download at 1 to 4 Mbit/s never finished in 30 s (decision 16).
Kept records add about 100 bytes per removed row, 160 to 174 for edited ones (E14). Detail:
[appendix J](#j-relay-size-and-the-reconnect-wrapper).

With storage v9, live editing and sync have no encoded document size ceiling. This lets retained history grow
without making a script read-only or refusing a merge.

### Transfer envelope

There is no fixed script-size limit. Each single transfer, whether an incoming WebSocket message, a share creation
or a restore upload, is limited to `RELAY_MAX_PAYLOAD_BYTES` (32 MiB) in `shared/collaboration-transfer.ts`. A
download from the relay is one message but has no size limit; only time bounds it. An incoming message over the
limit closes the socket with code 1009. The copy then shows that its changes are too large to send in one transfer,
keeps its local work and stops reconnecting. Private status counts the refusal. A share or creation over the
limit is refused before upload. HTTP waits scale with size: 30 s plus the bytes at 4 Mbit/s.

Stock `@hocuspocus/server` runs its WebSocket through crossws, which pings every 30 s and drops a socket that has
not answered by the next sweep. On a slow link the ping, or on an upload the pong, waits behind the large message.
Going by the sweep timing alone, and not by any guarantee, a message that takes under 30 s should arrive, one under
60 s may, and none past 60 s will. Copies therefore wait 60 s for a frame (`RELAY_FRAME_WINDOW_MS`) rather than the
provider's stock 30 s. A first download cut off this way is retried once, then stops with a connection message and
keeps local work. Hocuspocus exposes no setting for the sweep. Removing it means serving connections from our own
listener through `handleConnection`, which needs a maintainer decision. Until then, the link speed decides the largest
transfer that works: 32 MiB needs about 9 Mbit/s, and 4 Mbit/s carries about 15 MB. History downloads over HTTP wait
30 s for headers and then 30 s between body chunks, so a slow download that keeps arriving is not cut off.

These numbers come from a local throttling proxy. Under the approved transfer decision, scripts above the old
envelope are not rolled out until the real reverse proxy, devices and slow links have been rehearsed.

`tests/adapters/collab/native/measure-transfer.ts` measures one relay with a throttling proxy. At 32 MiB, local
creation, fresh download, offline return and a dense restore of about 33 MB each took 0.1 to 0.5 s, with relay RSS
peaking at 533 MiB. At 4 Mbit/s, 12 MB passed both ways; a 20 MB download passed on its second attempt and a 20 MB
upload never completed in 110 s. At 10 Mbit/s, 33 MB passed both ways. The 64 MiB stretch passed locally and at
25 Mbit/s, but peaked at 851 MiB RSS, so the relay ships 32 MiB.

### Picture availability (Stage 3 Part 3b)

Store and verify inserted bytes in the existing IndexedDB or desktop picture store, then synchronize the
reference immediately. Upload in the background using the [picture PUT and GET endpoints](stage-3-service-plan.md#part-3a-picture-http-api)
and the current script invitation. Deduplicate uploads by script and hash. Retry transient failures with
backoff and resume when the script reconnects. On reopen, rebuild pending upload work from retained references
with verified local bytes. An idempotent PUT can confirm a previously completed upload. Stop retrying access
and validation refusals until the relevant input changes.

The relay refuses a picture with 413 at either of two limits per script (`collab-server/pictures.ts`):

- 200 MiB for the pictures the script uses now, plus the one being uploaded. The relay reads them from the open
  document, or from the stored one when nobody has the script open (`collab-server/used-pictures.ts`). It looks only
  when everything stored passes 200 MiB, and keeps the answer until the document changes. This refusal carries
  `pictures-in-use-full`.
- 1 GiB for everything stored for the script. Removed pictures stay stored for Undo, version history and writers who
  come back from offline.

Scripts in Formats 1 to 3, and scripts with no document yet, count everything stored against 200 MiB. The app tries a
`pictures-in-use-full` picture again after a picture leaves the script: the smallest first, at most three refusals for
each removal. Any other 413, including an older relay's, waits for a reconnect.

When a reference arrives, check the local picture store first. If bytes are missing, show “Picture not uploaded
yet” and try an authenticated GET. An uncached GET returning 404 leaves the reference pending. Retry pending
hashes with capped backoff and bounded concurrency while the script is open, with an immediate retry on
reconnect. A verified GET response is the availability signal, including when the uploader closed after the
relay committed the bytes. Check the hash and picture policy before storing and displaying the bytes. Discard
damaged bytes and retry the fetch. If no copy ever uploads the bytes, the placeholder stays until someone
replaces or removes the reference. Track retained references needed for recovery and undo as well as live ones.

On join, hydrate from the synchronized references using the same local lookup and fetch. Placeholders may
render during hydration. Complete the join and enable edits only once the initial replica and its required
pictures are stored locally. For export, capture one document revision and its picture references, use verified
local bytes and attempt to fetch missing ones when authorized. List the pictures still missing from that
capture before presenting the standalone export as complete. Export can finish with that warning even if
background retries are still pending.

Browser invitation entry hydrates a temporary view of the authenticated snapshot first. A fresh retained copy
awaits the durable snapshot receipt before staging membership or enabling edits. Once entry commits, the
live provider and picture transfers are owned by the retained session. The invitation deadline applies to
preparation. Reopening online resumes pending uploads from the existing local picture store.

Shared exports list the unavailable pictures supported by the chosen output. This includes the script PDF,
Word, both Markdown layouts, SplitShare and the Splitpage copy.

### Relay version history (Stage 4 Part 11a)

Relay storage v9 uses Yjs snapshots. The relay, native sessions, invitation downloads and local reopen paths
construct documents with garbage collection off. Each changed integrated state yields one snapshot in the same
SQLite transaction as the live head. A snapshot uses Yjs v2 encoding and its own Zstandard frame. The relay
compares the state vector and delete set, so a delete-only store adds a step and an unchanged store adds none.
The first changed store also records the preceding durable head, preserving the start of a new share or the final v8 head.
An offline catch-up is one step when stored together. Editor names reflect changes during that store.
History keeps every step without thinning, compaction or a storage budget. The marker table holds owner names
and the expiry of protected **Before restore** markers.

The relay takes and verifies a v8 backup under the writer lock immediately before upgrading. Backups and isolated
restores verify both v9 tables, including their references, alongside the earlier tables. Restore revokes every
invitation. Private status reports `headBytes` for live document states, `snapshotBytes` for compressed snapshots,
and `backupGrowthBytes` for the difference in database file size between the two newest retained backups, or zero
until there are two. Store failures use `lastStorageFailure`.

Relay storage v10 adds one per-script switch, `editors_can_name`, off by default and off for every upgraded script.
An owner credential or the management secret reads and sets it on `GET` and `PUT /api/scripts/<id>/permissions`.
The history list reports `canName` from that switch for guests and always for owners, and the naming route rechecks
it after reading the body. The list also reports `canRestore`, which stays owner-only. A v9 relay sends no
`restoreProtocol`, so clients offer no restore there. Backups and isolated restores keep the switch.

Relay storage v18 adds a nullable `link_token` to `invitations`, so Editors can copy the guest link. Every other
credential stays a hash. A check constraint allows the token only on an active guest link. Creating a script and
resetting the link store it. Revoking the link, stopping sharing, abandoning a creation and an isolated restore clear
it. The v17 upgrade adds the column in place and leaves it empty, because a hash cannot give the token back.

Relay storage v19 adds `removed_members`, one row for each account an owner removed from a script. Joining by link does
not make such an account a member. Only the owner adding it by name does. The row then has no effect until the member
leaves, which deletes it. Backups and isolated restores keep it, and a purge deletes it.

- `GET /api/scripts/<id>/link` returns `{ token }` to the owner and to Editors: link guests, password device
  credentials and account Editors. Viewers, unknown bearers and the management secret get `403`. A script with no
  stored token gets `404`.
- `PUT /api/scripts/<id>/link` takes `{ token }` from the owner or the management secret and stores it only when it is
  the script's active guest link (`204`, otherwise `409`). The owner's app sends it whenever it checks its own link,
  which fills the empty column for scripts shared before the upgrade. The app ignores a failure.

Responses carry `Cache-Control: no-store`. The token appears in no invitation list, people list, status report or log.
An Editor's app reads the link on each **Copy link** and stores nothing, so a reset takes effect at once. When the
relay is older or has no token, the app asks the Editor to have the owner open the **Shared** menu.

An older local cache may have the relay's clocks and lack the deleted content needed to reconstruct a cut.
The editing session keeps that cache's unsent edits and syncs them through the usual connection. A history
consumer starts with a fresh, authenticated relay download into a GC-off document. It can then open a stored
snapshot with `Y.createDocFromSnapshot`. Content discarded by an earlier relay is available only where preserved
in another copy, such as a published v8 version. Deleting content and reopening retains those bytes in the live state.

The relay keeps published v8 copies and serves their UUIDs, metadata and exact bytes on the existing authenticated
list and GET routes. Owner and guest invitations authorize both routes for active scripts and clear the untouched flag.
A legacy read streams the stored copy twice: once to check its SHA-256 and length, then to send it with that length.
A copy whose hash differs returns `500`. Four reads run at once. Origins, shutdown refusals,
and full-copy downloads retain their existing behavior. Collaborators update together for new history.

**Compatibility rehearsal.** Export `src` and `shared` from each of `v0.5.0` and `v0.5.1` with `git archive`.
Run each tag's native session, state-first provider and version HTTP adapter against a local v9 relay with a two-beat
script and one published v8 fixture. Insert and delete text online. Store another insertion, go offline and delete it,
then insert and delete temporary text before reconnecting. Edit the second beat with an updated client while the old
client is away. Repeat offline after reopening the old cache, with one surviving offline edit.
Unload and reload the room, then open all seven cuts from the final durable head. Both tags matched the complete native
document at every cut and read the same legacy list and fixture bytes. Each reconnect wrote one cut. The old reopened
cache had already discarded temporary text created and deleted wholly offline, and the surviving edit synced.

## 9. Offline notice

On reconnecting, a copy compares its own state with the merged result, per beat, and lists beats it changed that
someone else changed or removed. "Put it back" makes a fresh beat from what the person had, as one undo step (E12).
The same journal keeps the text a person last wrote in a heading name, comment, reply, item, shot, thumbnail, title or
person's name. If that record is gone after reconnecting, the notice lists the words to copy, and nothing is written
back to the script ([#2653](https://github.com/RetroGorilla/splitpage/issues/2653)).

- **Counts** (E16, kept records, 85 named and 240 generated histories), with the person's own journal of pending
  edits: 46 false banners of 325, 26 misses of 238 losses (appendix I).
- **Product counts** ([7e replay](../../tests/adapters/collab/native/offline-notice-e16.test.ts), with issuing-copy checks and a muted-write control per generated command kind) found 47 false banners of 325 and 26 misses of 238 losses. The tag sweep lost 6 of 28 unseen tags and flagged all 6.
- **Seen and unseen** edits to visual text, visual tags, status and fields still leave identical evidence (4 of 4
  pairs, E16), hence decision 12's possible clash.
- **Tags** (decision 17): E16's sweep lost 6 of 28 unseen tags and flagged all 6.
- **Journal clearing:** the offline notice still uses the provider's "applied" status for online entries and checks
  pending entries for clashes on reconnect before clearing them. The status can arrive even if an apply fails or an
  update waits on a dependency. **Saved to server** requires separate evidence from the durability barrier and the
  relay's picture confirmations ([Shared scripts](../architecture/saving.md#shared-scripts)).
- **Who is told:** only the returning person. Someone online sees a removed row they edited go with no message;
  their edits return if the remover undoes, and a tag lost that way goes untold (E16; appendix I).
- **A restore is the exception:** it clears Undo, so someone online is offered the words they added to a beat the
  restore removed, if the relay had not acknowledged them. That offer keeps its own card. Once dismissed or put back,
  it is not made again until those words have been saved or another restore arrives. Words still in the input box get
  only the discarded-typing warning. Words they added to a heading, comment, item or other record the restore removed
  are listed the same way, to copy.

## 10. Races on one row under undo

The experiments, all merged, found four histories where an undo meets someone else's change to one row.

- **An undone creation after a cut and its undo** (E16). Alice splits B, making N; Bob cuts N; Alice undoes; Bob
  undoes. No race is needed: Alice's undo deletes N's record and visual cell, which the cut had kept, and Bob's
  brings back only N's marker and narration. As built every copy shows N with neither (5 of 5 deliveries). Under
  rule (g) (decision 18), after Alice's undo B is empty; Bob's undo brings the narration back, shown in B, but not
  N as a row. Bob's status and visual text on N return only if Alice redoes her split
  ([appendix N](#n-a-row-without-its-record)).
- **Rank** (E15). Two same-moment moves and the winner's undo leave a row without a rank; rule (e) places it
  (decision 15; [appendix L](#l-a-rows-place-after-competing-moves-and-undo)).
- **Record** (E15). Two people remove a row offline, both undo, one redoes: kept records keep its record and cell.
- **A segment's first row** (E15, E16). The same race loses the `head` key: the row's narration shows, editable, at
  the start of the next beat (appendix I).

The last three follow from one Yjs rule: of two writes to one key the higher client's stays, and plain undo never
overwrites another person's write.

## 11. Build order

The native adapter lives in `src/adapters/collab/native/`. The dependency gate also admits Yjs in
`src/adapters/collab/format4/` and `collab-server/` ([dependencies.md](../architecture/dependencies.md)).
Where each experiment's histories enter as tests is this note's reading of the slices; the cases in appendix O are
requirements from the outside review.

| # | Slice | Gate | Status |
| --- | --- | --- | --- |
| 1 | Shape, conversion with name cells, typing, deleting text, incremental reader | The spike's tape on three copies and a late joiner; headings named in cells; a 900-beat structural change within 8 ms | Done ([#1649](https://github.com/RetroGorilla/splitpage/pull/1649)) |
| 2 | Formatting and tags | E4, E6 and E11's two tag-loss causes in a cell; crossing display | Done ([#1651](https://github.com/RetroGorilla/splitpage/pull/1651)) |
| 3 | Split, join, removal with kept records, headings, reading rules (a) to (g) | E9, E10, E11 and E14 sets; rule (g) on a marker without its record; E17's command table and the split timing with a parse counter (appendix O); section 6 at zero but decision 15's case; recovery lists no removed row | Done ([#1654](https://github.com/RetroGorilla/splitpage/pull/1654), [#1653](https://github.com/RetroGorilla/splitpage/pull/1653)) |
| 4 | Moves | E10's collision table; a move including a row without its record refused unwritten | Done ([#1656](https://github.com/RetroGorilla/splitpage/pull/1656)) |
| 5 | Records, status, comments | Exact row changes; author-only bodies | Done ([#1658](https://github.com/RetroGorilla/splitpage/pull/1658)) |
| 6 | Undo | E3, E11, E14 and E16 tests; E15's histories under option A; E17's histories under rule (g); creation undo and redo timing (appendix O); one change per press; E11's full tag recount (845 requested, 800 kept, 40 undone, 5 lost) | Done ([#1659](https://github.com/RetroGorilla/splitpage/pull/1659)) |
| 7 | Session, editor, relay with the wrapper, server storage, offline notice | E13's pair table; E16's notice counts; every reader agrees on E17's histories; first loads per decision 16; a large offline return under stock timers; two writers past the size limit; server stops per decision 19; stale-target editor cases (appendix O); store and reload | Built on `main` at `2a1cebba1`. Open acceptance cases are in [appendix O](#o-acceptance-cases-from-the-outside-review). |
| 8 | Delete the old adapter | Every deleted test mapped ([app tests](slice-8-test-mapping.md)); `npm run verify` | Done ([#1745](https://github.com/RetroGorilla/splitpage/pull/1745), [#1746](https://github.com/RetroGorilla/splitpage/pull/1746), [#1747](https://github.com/RetroGorilla/splitpage/pull/1747), [#1750](https://github.com/RetroGorilla/splitpage/pull/1750), merged at `0b7102f6a`). Zero retained legacy rows remain in [the mapping](slice-8-test-mapping.md); standalone performance recorded in [performance-record.md](../architecture/performance-record.md#collaboration-legacy-adapter-removal-slice-8-5fceae0c2-to-0b7102f6a) and CI timings in [ci.md](../architecture/ci.md#githubworkflowsciyml). |

Slice 3 was built as two pull requests: 3a, split, join and removal with
kept records; 3b, headings and reading rules (a) to (g). The E11 full tag recount moved from slice 2 to slice 6, because
it needs the structural commands and undo. Slice 2 reproduced both E11 tag-loss causes in a cell ([format-e11.test.ts](../../tests/adapters/collab/native/format-e11.test.ts)). Owner.

## 12. What changed in round 8

An outside review found the design sound to build. Its corrections are in sections 2, 3, 7, 9 and 10 and
appendices I and N; its acceptance cases are appendix O. Decisions 16 and 19 are the owner's answers to its two
questions. Earlier rounds: [appendix K](#k-earlier-rounds).

## Rules the session keeps (slice 7)

**(a) Apply peer updates only between local commands.** The provider or local store applies bytes directly to the exposed `Y.Doc` with a peer origin. Applying an update inside a transaction listener is unsupported. Applying one in `beforeTransaction` folds it into the local origin, so undo can take back the peer’s edit and a command can read stale layout. [Session tests](../../tests/adapters/collab/native/session.test.ts) pin direct peer delivery after typing, undo, redo, refusal and a throw. [Undo tests](../../tests/adapters/collab/native/undo-commands.test.ts).

**(b) Keep transaction listeners from throwing.** The session registers no listener that can throw in `beforeTransaction`, `afterTransactionCleanup`, `update`, a late-registered `beforeAllTransactions` or an early-registered `afterAllTransactions`. A throw at any of these points can leave every later command refused as `busy`, as pinned in [undo tests](../../tests/adapters/collab/native/undo-commands.test.ts). The session owns one `Y.Doc` throughout its life. If the script stays busy, the session closes as failed and hands back its encoded bytes in `closed`. There may be no final `changed` if Yjs emitted no update. The bytes on `closed` are then the caller's source of truth. In the relay part the caller destroys its provider and opens a new session from those bytes with a new provider and fresh undo. With a local store attached, the store commits the recovery checkpoint and installs the replacement under the same writer lock. [Session tests](../../tests/adapters/collab/native/session.test.ts) pin the byte handoff and provider exchange.

**(c) Close a script only between commands.** A close from `beforeTransaction` after a press has checked availability still lets the press write. [Undo tests](../../tests/adapters/collab/native/undo-commands.test.ts). A requested close delivers the final `changed` while `document()` can read the committed edit, then delivers `closed` exactly once to each subscriber. A failed close can omit the final `changed` if Yjs emitted no update. The bytes on `closed` are then the caller's source of truth. [Session tests](../../tests/adapters/collab/native/session.test.ts) pin both paths, including throws from subscribers and a destroy listener.

**(d) Deliver each person's undo and redo in order.** A redo that overtakes its undo lets formatting cleanup drop a restored tag on every copy. A closing socket can still report connected, so hold document sends whenever the socket is not open for sending. See [section 8](#8-relay-and-size). Pinned in the [native relay tests](../../tests/adapters/collab/native/relay-order.test.ts). E13 has a library reproduction in [raw tag relay tests](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/test/native-undo/raw-tag-relay.test.ts).

**(e) Supply the real comment body sanitiser.** `NativeCommentBodyPorts.sanitize` runs inside the write transaction before any write. It must leave the document and script lifecycle alone. The command catches a throw and refuses the body. The body check refuses text that would change on reload. [Record command tests](../../tests/adapters/collab/native/record-commands.test.ts) pin refusal of bodies the core changes. [Session tests](../../tests/adapters/collab/native/session.test.ts) pin callback timing and refusal on a throw from the sanitiser itself. Its document and lifecycle restrictions are not pinned. [Slice 5 PR](https://github.com/RetroGorilla/splitpage/pull/1658).

**(f) Own word grouping and the undo binding's lifetime in the session.** `openNativeUndo` exposes `undo()`, `redo()`, `stopCapturing()`, frozen `undoStack` and `redoStack` summaries of opaque entry numbers, and `destroy()`. Call `stopCapturing()` at a word-group boundary and `destroy()` when retiring the binding. Elapsed time alone leaves typing in the same group. Even an empty redo ends the group. Presses on a destroyed binding refuse as `closed`. [Undo tests](../../tests/adapters/collab/native/undo-commands.test.ts) pin the binding behaviour. [Session tests](../../tests/adapters/collab/native/session.test.ts) pin instant and elapsed word grouping by beat and cell, unchanged and empty replacements, capture stops on presses, fresh word state after a press or a new session open, and undo retirement. [Slice 6 PR](https://github.com/RetroGorilla/splitpage/pull/1659). `endTypingGroup()` stops capture and clears typing state at a focus or caret boundary. A bound write's `withSelection()` and its `recordAfter()` keep the group's first before-anchor and last after-anchor in the local Yjs stack item. Typing can call `recordAfter()` with no argument to use the relative caret the write produced. A selection keeps two Yjs relative positions, each in its member beat or heading. Undo and redo resolve both ends independently and return member coordinates, which also address the edit commands. Two ends can land in different members or rows. A coincident pair is a caret. A missing end can collapse to a caret in the same joined narration row when its member is empty or its removal leaves a previously effective join verifiable against the current order. If replay cannot place its recorded narration endpoint in a script with other beats, the editor blocks text input, including after a spent press leaves no caret. The wait ends on a click or navigation key in Writer, a completed placement by Writer, focus leaving narration, or Writer closing. [Selection tests](../../tests/adapters/collab/native/undo-selection.test.ts) pin focus boundaries, grouping, peer edits, spent steps, surface changes and byte-identical shared state. [Selection measurement](../../tests/adapters/collab/native/measure-undo-selection.ts).

**(g) A taken minted ID stays taken until that copy's clock advances.** Retrying before then keeps returning `taken`. Another write that advances the clock, such as setting a field to a new value, gives the retry a new ID. The refusal for comments and replies, including IDs held by removed records, is pinned in [record command tests](../../tests/adapters/collab/native/record-commands.test.ts). [Session tests](../../tests/adapters/collab/native/session.test.ts) pin retry before and after a clock advance. [Slice 5 PR](https://github.com/RetroGorilla/splitpage/pull/1658).

**(h) Session acceptance notes.**

- Pinned. Refused carets and selections, including root-named relative positions, leave `doc.share` and the encoded state unchanged. [Text command tests](../../tests/adapters/collab/native/text-commands.test.ts). [Slice 3a PR, Deferred](https://github.com/RetroGorilla/splitpage/pull/1654).
- Live editing has no size limit or warning with storage v9. Deleting content retains the deleted payload for history through reopen. [Session size tests](../../tests/adapters/collab/native/session-size.test.ts).
- Pinned. Removing a comment keeps its stored inline mark and hides it in `document()`. [Record command tests](../../tests/adapters/collab/native/record-commands.test.ts).
- Undo of a new comment deletes its record and the marks its author made. Words a co-writer cut and pasted meanwhile keep their copy of the mark in `document()`, because an imported script may hold such marks too and must open unchanged. Split and Write do not draw a mark without a comment, and Redo shows it again. [App test](../../src/test/undone-comment-mark-app.test.mjs).
- Author-only editing compares names. The session supplies the actor. [Record command tests](../../tests/adapters/collab/native/record-commands.test.ts) pin the equal-name edit. [Session tests](../../tests/adapters/collab/native/session.test.ts) pin actor selection for comment and reply bodies. [Slice 5 PR](https://github.com/RetroGorilla/splitpage/pull/1658).
- Pinned. `document()` returns a snapshot frozen at every depth, and with several headings stacked above one row only the heading directly above it appears in `sections` while `problems()` reports each omitted heading. [Reader tests](../../tests/adapters/collab/native/reader.test.ts), [record command tests](../../tests/adapters/collab/native/record-commands.test.ts). [Slice 3b PR](https://github.com/RetroGorilla/splitpage/pull/1653), [native reader](../../src/adapters/collab/native/reader.ts).
- Text command selection anchors retain a state vector. A caret does not carry one. [Formatting tests](../../tests/adapters/collab/native/format-commands.test.ts) pin the caret and selection behaviour. The cost of that text-command state vector is not pinned. [Section 2](#2-what-each-command-writes), [slice 2 PR](https://github.com/RetroGorilla/splitpage/pull/1651).
- Pinned. A picture change on a joined row is checked against the assembled gallery before the core's form is applied, so it can be refused for a link the reader hides. [Record race tests](../../tests/adapters/collab/native/record-races.test.ts).

**(i) Accepted as built.** After two competing moves and an undo, E15 history 16 ends `A B N X C D` in the product. The experiment's option A gave `A B X N C D`. Slice 4 moves pin followers that have no rank. Undo removes that pin and the split-off follows its narration neighbour. [slice 6 PR](https://github.com/RetroGorilla/splitpage/pull/1659).

**(j) Open cold-read measurement.** The cold read has exceeded its limit on a busy machine and passed when measured alone. The script that enforced the 7.5 ms limit was removed with the commands it measured. [Slice 3a PR](https://github.com/RetroGorilla/splitpage/pull/1654), [slice 4 PR](https://github.com/RetroGorilla/splitpage/pull/1656), [slice 5 PR](https://github.com/RetroGorilla/splitpage/pull/1658).

## Where the older plan and this note disagree

### Crossing tags

The older plan's [Schema requirements](../COLLABORATION-PLAN.md#schema-requirements) call for deterministic nesting. Its [Mandatory feasibility traces](../COLLABORATION-PLAN.md#mandatory-feasibility-traces) also say nothing is dropped silently. This note's [appendix I](#i-smaller-open-points) shows the second tag only on its letters outside the first. Both require consistent nesting. The open difference is whether to disclose the hidden part.

On `main`, the native writer stores both applications. The reader clips the displayed overlap. [Formatting tests](../../tests/adapters/collab/native/format-commands.test.ts).

- **A.** Keep the current display. A person sees part of the second tag disappear in the overlap.
- **B.** Keep the same nesting and disclose the hidden part. A person can see why the tag looks shorter.

The owner chose option A on 2026-11-20.

### Client-side storage

The older plan's [Local replica storage](../COLLABORATION-PLAN.md#local-replica-storage) calls for a store that reports when a write completes. It uses IndexedDB in the browser and a main-process store on desktop. Its [Offline guarantees](../COLLABORATION-PLAN.md#offline-guarantees) describe reopening retained work. This note's [section 9](#9-offline-notice) describes a pending-edit journal for the notice. It specifies no local store or restart guarantee. The two passages cover different parts of offline work and do not disagree.

On `main`, the native store can persist and reopen a session through browser IndexedDB or desktop test IPC.
The editor entry through `__sharedTest` does not attach either store.

- **A.** Include the plan's local store in the session work. A person can recover confirmed local edits on restart subject to the plan's storage conditions.
- **B.** Stage the local store separately. Until it is available, a person can keep editing in a loaded offline session and cannot rely on reopening unsynced work after a restart.

The owner chose option A on 2026-11-20.

On 2026-11-20 the owner chose an appending store owned by Splitpage, using standard Yjs updates and checkpoints.

Peer updates waiting for a missing dependency emit no applied update and are not appended, since the server still holds the script and resends them on the next sync.
Measurements use Node with simulated IndexedDB. Real-browser write latency, disk durability and tab-kill lock release remain untested.
The two-second open deadline also reports an ordinary slow open as `blocked`.

### Undo across a restart

The older plan's [Undo and rendering](../COLLABORATION-PLAN.md#undo-and-rendering) says undo may reset on restart in v1. This note's [section 4](#4-undo) describes a local undo manager and word grouping. It makes no restart promise. The passages are compatible with starting a fresh history.

On `main`, `openNativeUndo` creates an in-memory history binding. No session restores that binding across restart. [Slice 6 PR](https://github.com/RetroGorilla/splitpage/pull/1659).

- **A.** Start a fresh undo history on reopening. A person can undo edits from the new session.
- **B.** Preserve undo history across restart. A person can also undo edits from before they closed the app.

The owner chose option A on 2026-11-20.

### Validation limits

The older plan's [Validation and resource limits](../COLLABORATION-PLAN.md#validation-and-resource-limits) call for separate bounds and checks before rejected updates affect other copies. The plan requires an explicit outcome for two valid edits that exceed a limit together. This note's [appendix B](#b-checks) and [appendix I](#i-smaller-open-points) specify a 15 MB encoded limit and local edit refusal. [Appendix O](#o-acceptance-cases-from-the-outside-review) records the gap for server checks and merged edits.

On `main`, the session checks the last measured encoded size before a local command. The relay checks encoded size
when admitting a connection and caps individual WebSocket payloads. Already admitted writers keep access when
their updates cross the limit. See [section 8](#8-relay-and-size).

- **A.** Use the local size check and define what happens when a merge goes over the limit. A person can hit a warning or refusal while editing. They need a clear outcome when offline edits combine.
- **B.** Add the plan's server-side limits to the local check. A person whose valid local work would push the shared copy over its limit can be stopped from publishing it and keep it for export.

The owner chose option A on 2026-11-20.

### Backup timing

The older plan's [Backups and restore](../COLLABORATION-PLAN.md#backups-and-restore) calls for daily backups and a restore drill before limited release. The native relay's [backup runbook](#backup-runbook) gives the schedule and the isolated restore procedure for SQLite snapshots.

On `main`, the relay stores SQLite snapshots and has commands to verify backups and restore into an empty volume.

- **A.** Require daily backups and a restore drill before limited release. A person can expect recovery from the last backup if the server store is lost.
- **B.** Set the schedule and release gate when slice 7 designs backups. A person has no promised backup interval until that decision is made.

The owner chose option A on 2026-11-20.

### Server storage and saved status

The older plan's [Server storage](../COLLABORATION-PLAN.md#server-storage) and [Durability receipts](../COLLABORATION-PLAN.md#durability-receipts) require a committed update journal before a durable receipt. Its update supersedes that first-version choice. After reviewing the [server-stop results](#server-stop-results-and-backup-runbook), the owner confirmed [decision 19](#decisions-made) on 2026-11-20. The first version uses stock snapshots and makes no "saved to server" claim.

At that decision, the relay stored SQLite snapshots. The provider's applied acknowledgement carried no durability
receipt. The superseding decision is recorded in the [decision table](#decisions-made).

- **A.** Keep snapshots if the server-stop results are acceptable to the owner. Recent edits can be missing from the server after a stop, and a person gets no receipt that they were saved there.
- **B.** Require the journal and durable receipts before others use the layer. A person can tell which edits were committed to server storage before a server process stop.

The owner chose option A on 2026-11-20.

## Appendix

### A. Sources

Result files, under [`prototypes/collab/src/`](https://github.com/RetroGorilla/splitpage/tree/5b9b2b141/prototypes/collab/src):

| Name | File |
| --- | --- |
| Spike | [`native/REPORT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native/REPORT.md) |
| E1, composition | [`native-e1/RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native-e1/RESULT.md) |
| E2, split and join races | [`native/E2-RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native/E2-RESULT.md) |
| E3 and E3b (its follow-up with the chosen keys), undo | [`native-undo/RESULTS.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native-undo/RESULTS.md) |
| E4, formatting keys | [`format-keys/RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/format-keys/RESULT.md) |
| E5, headings | [`native/E5-RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native/E5-RESULT.md) |
| E6, production tags | [`format-keys/E6-RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/format-keys/E6-RESULT.md) |
| E7, moves by placement | [`native-moves/RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native-moves/RESULT.md) |
| E8, size | [`native-size/RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native-size/RESULT.md) |
| E9, real deletion | [`native-delete/RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native-delete/RESULT.md) |
| E10, move ranks | [`native-moves/E10-RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native-moves/E10-RESULT.md) |
| E11, the chosen combination, with its 2026-11-19 correction | [`native-chosen/RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native-chosen/RESULT.md) |
| E12, the offline notice | [`native-notice/RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native-notice/RESULT.md) |
| E13, the stock relay | [`native-relay/RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native-relay/RESULT.md) |
| E14, kept record and visual cell | [`native-kept/RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native-kept/RESULT.md) |
| E15, a row's place after competing moves and undo | [`native-rank-undo/RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native-rank-undo/RESULT.md) |
| E16, the recount with kept records | [`native-kept-recount/RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native-kept-recount/RESULT.md) |
| E17, a shown row always has its record | [`native-row-record/RESULT.md`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/src/native-row-record/RESULT.md) |

Library sources read: Yjs 13.6.33 `src/utils/UndoManager.js`, `src/types/YText.js`; y-prosemirror 1.3.7
`sync-plugin.js`, `undo-plugin.js`; y-codemirror.next 0.3.5 `y-sync.js`, `y-undomanager.js`; y-protocols 1.0.6
`sync.js`; Hocuspocus 4.8.0 server and provider; the Yjs documentation on `Y.UndoManager`, `Y.Text`, `Y.Doc`,
document updates and relative positions. Rule ids such as U14 are from
[`native-rule-inventory.md`](native-rule-inventory.md).

### B. Checks

[`prototypes/collab/test/native-design/native-design.test.mjs`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/test/native-design/native-design.test.mjs), Yjs 13.6.33, Node 24.22.1; all 19 pass. Run
`npm ci --prefix prototypes/collab`, then `node --test test/native-design/native-design.test.mjs` in
`prototypes/collab`. The prototype code lives at commit `5b9b2b141`.

| Check | Result |
| --- | --- |
| Two independent conversions of one file, merged | The beat listed twice; one copy's typing gone |
| Two conversions under one fixed client id, different text | The copies disagree |
| A retried conversion under one creation id, both copies typing | One `births` entry, the segment listed twice, one copy's typing gone |
| Join by copying the second visual cell while another copy types in it / join as a flag | That typing gone / kept |
| A throw after the first write in `doc.transact` | The first write committed and sent |
| A map key set to its current value | One update sent; the remote observer called |
| A visual cell replaced after a position was taken in it | The position resolves to `null`; a write through the old cell is not shown |
| Plain undo of a group that deleted all it typed | Passed over; the same press undoes the step before |
| Plain undo of a record's creation after another copy set a field, seen by the undoer | Record and field gone on both copies |
| `undo()` inside `doc.transact(..., undoManager)` | 1 undo entry, 0 redo entries |
| Two identical statuses, the winner undoes / a fallback written after | Absent on both, redo restores / the next redo does nothing |
| Both copies delete the same `b` of `abc` and undo before seeing each other's undo | `abbc` on both |
| 10,000 letters inserted and deleted under undo, then `clear()` | Over 10,000 bytes encoded; under 100 in a fresh copy |
| 100 growing prefixes, each formatted under its own application key | 100 live keys on the first letter; 3,610 bytes; 1,739 in a fresh copy after removing them all; 113 plain |
| A 1,000-letter paste | 1,014 bytes plain; 37,809 with one key per letter; 145,593 with four |
| A new history built from the visible text, synced with the old | The text doubled |
| A comment body as a whole string, two people adding at once | One addition kept, the same on both copies |

**Accepted Split Visual B-roll outcomes.** After two concurrent closes and one creator's undo, a literal `B-roll:` can
reappear beside the surviving label. Both creators undoing can restore two copies of the literal marker, as in the
double-delete result above. The visual embed and shot record use the existing shared format.

**Undoing a line whose shot someone else wrote on** (Owner, 2026-12-29; until then the shot and the other person's
details went). The shot stays when any client id other than the undoer's wrote a live value on it that differs from the
undoer's own value it replaced. A value the undoer changed and brought back with Undo is still its first writer's: Yjs
stores it under the undoer's id, and the old item's `redone` link names the writer. A prop someone else added counts
until it is removed. If the kept shot was all the step held, the press ends with "That step could not be undone because
someone else changed it" and leaves older edits alone. If the undone line's words then change, a file saved before the
line is closed again holds the kept shot beside a new one for the new words. After several crossed changes and undos, a
field the other person's Undo left empty can keep a shot that holds no detail of theirs; nothing is lost. Undo history
lasts as long as the open document, which keeps its client id through a reconnect; after reopening there is nothing
left to undo. The same person writing from another device or an earlier session counts as someone else, so the details
stay. Once the line's text is undone too, the shot is left over in the B-roll list with the line's last name and
description. A later close of the same text gives the line a record that sorts before the kept one, so the two fold
under the label's own ID and the card shows the kept details.
If another person's close of the same line survives, the undone shot goes as before when the other record is one that
edits are written to. Those are the line's records with a stored name, or all of them when none has one
(`nativeBrollMembers`), so edits made after sync are on that record too. A record closed without a name beside a named
one never got them, and the named shot stays. Two losses stay accepted: two people close offline, a third sees only the
first shot and adds a note, and the first creator then undoes after sync, so the surviving shot does not carry that
note; and when both people who closed the line undo at the same moment, both records go with their details.
[Shot undo tests](../../tests/adapters/collab/native/shot-undo.test.ts).

**Redo after another person closed the line.** Both formats keep the `brollMarker` mark on the `:` through Undo, so a
second close of the same text claims the same line. The two labels and records fold into one. Where the first record
in ID order still has a field's default, the card shows the first non-default value, as for tags, and the default is
listed under **Unmerged edit**. Lines closed in Format 4 before this mark was written do not have it.

**Deleting a line two people closed** ([#2917](https://github.com/RetroGorilla/splitpage/issues/2917)). Deleting a
line's label together with its words sets `brollLineRemoved` on the shot record of the deleted label, in the same undo
step. The reader then hides every other label with the same `brollSource` in that cell, whichever arrived first, and
reads the shot's name and description from the marked record. It hides none while the line's marker is still on words in
that cell: a co-writer's Undo, or a split of the Visual, can leave a copy of the line that the deletion did not reach.
For a line with no space after its marker, the name's whole first character carries it. A line that an older version
linked without that space has no marker on its words, so when both people delete it, undo, and one presses Redo, its words
can stay without a label. A rule that never hides such a label would show the empty second label again whenever a line is
deleted letter by letter, because the marker then goes before the label does. A named label is not hidden by the deletion
of an unnamed one. Words a co-writer typed on the line meanwhile stay as plain text. Undo sets the mark back to `false`, also on a
record a co-writer marked, so the line returns with one label. Versions without this rule ignore the mark and show the
second label. Deleting only the label and keeping its words sets no mark: the other label carries on.
[Tests](../../tests/adapters/collab/native/removed-line-two-labels.test.ts).

When only the second label is left, the document read from the shared script lists the joined shot under that label's
ID, so the panel, a saved file, version history and a new share all find it. Nothing is written to do this. A label
whose own record was removed does not take the joined shot. When two lines carry IDs of one shot, a note, status, prop
or delete on either applies to both, and after saving and reopening they are two separate shots.

The throw-in-transaction check is why every command checks before its first write (section 2). The cleared-undo
check backs the rebuild in appendix C. The rebuilt-history check is why a stored room is never rebuilt from its
visible text. The paste check measured the pre-v9 admission guard in encoded bytes. Storage v9 removes that
15 MB guard from live editing and sync.

### C. Costs and rebuild

| Cost kept for the document's life | Bytes | Source |
| --- | --- | --- |
| Split | 54.51 | E2 |
| Live join | about 40 | E2 |
| Heading name in its own cell, per heading | 13 to 15 | E11 |
| Flat-rank row move, kept / sent | 9.19 / about 38 | E10 |
| Kept record and visual cell per removed row, plain / edited | 97.8 to 101.4 / 159.7 to 174.2 | E14 |
| Production tag history per application, plain key / per-application key | 50.2 / 70.9 to 72.2 | E6 |
| Tag keys over a script's life | about 9 to 10% more | E6 |

E14's kept-record bytes come from a fixture that cuts every beat in one transaction; they are a low estimate for
cells edited over many sessions. With 9,000 removed rows a full read took 13.23 to 14.15 ms against 12.26 to 12.73
with records deleted, and a keystroke 0.274 to 0.291 ms against 0.271 to 0.276; neither reads the record or visual
maps in full (E14).

Rule (g) stores nothing. Its read and keystroke times stayed within the spread between passes, and a split with
its undo took about 0.6 ms more than as built (E17). The prototype clears every cached segment view whenever a
record or visual cell is added or removed; that re-reading cost during editing, including when many records change
at once, was not measured.

An editing copy keeps every letter its own undo history deleted, and `clear()` frees none (appendix B): pasting and
deleting a 10,000-letter block 100 times gave 1,003,678 encoded bytes against 3,678 in a fresh copy (E3). A copy
loads fresh on entry and rebuilds from its stored state at an idle moment once its own deleted letters pass a
threshold (E3 proposes 1,000,000), telling the person undo history was cleared.

The notice's comparison took 1.65 to 1.68 ms median at 900 beats, and capturing a reading 10.2 to 11.6 ms (E12).

### D. Rules decided or dropped

Decided 2026-11-18: R01 (removal is a real deletion; unseen changes go with the beat), changed on 2026-11-19 to
deleting narration and boundary while keeping the record and visual cell (decision 4); F40 (whole bodies, author
only), U14 (moot), and, as in round 3, F01, M01, U02, U13, F13, F32. Dropped with no reproduced defect: M02 to M04,
M15; S11 to S15, S22; F03 to F05, F35 to F39; U03, U04, U15, U16, U18, U21, U25 to U33, U39; R02, R03, R05, R06, R08
to R10, R13, R17; Q02, Q04, Q06, Q07. Dropped after E3: U10.

### E. What stays, changes and goes

| Code | Fate |
| --- | --- |
| Adapter: document state, ingress gate, trial replica, read caches, identities, anchors, text units, birth, creation and mark records, undo executors | Go: Yjs items, relative positions and `Y.UndoManager` replace them |
| Adapter: executors and preparation | Rewritten as four writers: text, formatting, structure, records |
| Adapter: projection, indexes, hydration, text import | Rewritten: the incremental reader and one conversion |
| Adapter: buffer, painted base, recorded selection | Replaced by the composition fold |
| Adapter: move refusal | Goes: moves are in |
| Core: `operations.ts`, `read-operation.ts` | Gone. The operations the text and structure commands still emit are in `src/core/flow/operation-types.ts` |
| Core: `base-reference.ts` | Stays |
| Core: `undo-record.ts` | Gone. Native undo uses `Y.UndoManager`. |
| Core: `recovery.ts`, `removal-state.ts` | Gone: the shared session's wiring passes an empty recovery list, whose types are in `shared-session.ts` |
| Core: `merge/review.ts`; feature: `merge/banner.ts` | Reused by the offline notice, with new wording |
| Application: `shared-session.ts` | Stays |
| Application: `shared-undo.ts`, `replayed-steps.ts` | Shrink to admission and the grouping rule |
| Tests: `tests/collab/` delivery, agreement, checker, fixtures | Carry over; dropped rules marked |
| Tests: `tests/adapters/collab/` outside `native/` (183 files at `867353bd9`; earlier note listed 173), `tests/collab/*-mutants.json` (41 lists, 1,286 entries) | Done in slice 8 ([#1746](https://github.com/RetroGorilla/splitpage/pull/1746), [#1747](https://github.com/RetroGorilla/splitpage/pull/1747), [#1750](https://github.com/RetroGorilla/splitpage/pull/1750)): all 183 non-native adapter test files removed (89 native files remain under `tests/adapters/collab/native/`); 16 legacy-only mutation manifests removed and 1 (`scene-name-mutants.json`) added, leaving 26 manifests with 449 entries in `tests/collab/*-mutants.json` (plus 16 outside the nightly glob). See [stage 3 removal evidence](stage-3-removal-evidence.md). |
| Tests: `src/test/shared-*-app.test.mjs` | Done in slice 8: 29 legacy shared app suites removed; 30 native and standalone suites remain. The [app test mapping](slice-8-test-mapping.md) is closed with zero retained legacy rows. |

### F. Evidence rule for generated tests

The model imports neither Yjs nor the code under test. A clean baseline passes, then each effective write is muted
once; each mute must be caught at the command that made it, before a later command fails for a missing target. A
throw or lost coverage fails the control. Every value read from the implementation is listed with what it limits.
E5's checks are the template.

### G. Roots

| Root | Holds |
| --- | --- |
| `meta` | Format version, `docId`, timing settings, the file's schema, unknown file fields as one JSON string; `title` as `Y.Text` |
| `births` | Creation id to `{at, by}`: the one conversion of the file |
| `order` | Segment keys in stored order |
| `segments` | Per segment: `head` (`{b: beatId}` or `{h: headingId}`) and `text` (narration and boundaries) |
| `beats` | Per beat: `rank`, `status`, `lengthSeconds`, `paragraphStart`; `joined = {into, glue, occurrence}` when set. Edits write the separator under `narrationSeparator:<occurrence>` or `visualSeparator:<occurrence>` so a concurrent edit of an earlier join cannot overwrite it. `gallery` holds the primary image, name, annotation, links and secondary pictures together. Each other extra field has its own `f:` key followed by its JSON-encoded name. Kept after the beat is removed |
| `visuals` | One retained `Y.Text` per beat. Visual boundaries can assign sections to other beats |
| `headings` | Per heading: `rank`, other fields; `removed` when set |
| `names` | One name cell (`Y.Text`) per heading, written at conversion |
| `comments`, `replies`, `people`, `tags` | The file's fields; bodies are whole strings. Tags keep field counters and per-field alternatives |
| `tagKeys` | Original registry key of each created tag. The map gains one entry per tag creation and has no cleanup. |
| `shots` | The shot's file fields and a nested `props` map. Each key is the tag ID, or `n:` followed by the JSON-encoded normalized name. Its record holds the encoded name, rank and optional `removed` mark. A shot made by closing a line also holds `brollSource`, and `brollLineRemoved` once its line was deleted (appendix B) |
| `packaging` | One record per thumbnail (`thumb:<id>`: `imageRef`, `name`, `note`, `favourite`, and `layer:` or `cleared:` followed by the JSON-encoded person key for each layer and cleared value), title (`title:<id>`: `text`) and pair (`pair:<id>`: `thumb`, `title`, and `ready` when it is marked ready for approval), and one per field of the video description (`publish:<key>`: `value`; the keys are in `src/core/document/publish.ts`, clearing a field deletes `value` and keeps the record, and a row added by hand has a ref that starts with `own-` and shows while any of its fields has a value). Each thumbnail, title and pair has a `rank` and an optional `removed` mark; values are JSON strings. The reader orders each kind by rank, then key, and passes the result through the core normaliser. Packaging lives only in this root: conversion never puts it in `meta.extra`, and the reader ignores a `packaging` key there. Only scripts shared between #2138 and the root could carry one; none was released and no UI could create packaging, so none is migrated. Added without a format version change; Undo covers it and restore treats it as a registry |
| `edited` | Per beat, `{by, at}` of the last typing |

Conversion and creation store the prop map in the same transaction as the shot, even when it has no props.
Props read in rank order, with equal ranks ordered by key. The core normalizer defines the projection, including
the 40-prop cap. Other active entries stay stored and count toward the add limit. A missing or invalid map reads
as empty and produces one problem for the shot's props. The old array form was never released. An explicit whole-list
set can replace it with a map containing the requested props. Within a valid map, the reader reports damaged entries
individually and keeps readable entries. A whole-list set replaces damaged requested keys and deletes omitted ones.
A targeted removal of a damaged entry deletes its key.

### H. Outcomes that lose nothing

E11, 600 generated histories, names in cells, unless marked:

| Outcome | Count |
| --- | ---: |
| A split inside rule-read text placed at the nearest point | 8 |
| An undo press passed over items that no longer changed anything | 16 |
| A move made an old join count again (rule (d)) | 11 |
| An undo of a move did nothing visible | 8 |
| Letters whose fate Yjs decides, all absent at the end | 10 |
| Formatting differing by delivery order, marks only | 8 histories |
| An undo press changed only formatting on letters someone else had erased | 2 |
| A restored row without a rank read at its stored place (rule (e)) | 5 histories; 3 with kept records (E14, E17) |
| Two people edit the gallery of the same beat at once | One writer's whole gallery survives and stays intact on core reload, even when the writers edited different gallery fields |
| Two people change one registry value at the same moment and the winner undoes | The stored value can become absent. An entry without a name is hidden, except a shot named by its labelled line. A missing tag status reads as `needed`. Rankless entries appear first in ID order. [#1670](https://github.com/RetroGorilla/splitpage/pull/1670) |
| Two people add different props or reorder different props on one shot | Both entries survive. Equal ranks sort by key and undo on one copy leaves the other copy's edit |
| Two people add the same normalized prop name under different tag IDs | Both keys survive. If the tags fold together, the shot shows one prop with the canonical ID. Undo removes the acting copy's addition and redo brings it back |
| One person removes a prop while another edits it | The removed prop stays hidden. Undo of the removal restores it with the concurrent edit |
| One person removes a prop while another keeps it in a whole-list set | The removal still applies, even when the prop's displayed tag ID differs from its stored name key |
| Two people reorder the same prop and the losing writer undoes after both updates arrive | Undo and redo leave the winning order in place |
| Two people add different props to a shot with 39 props | Both stay stored and 40 show. Removing a visible prop reveals the overflow entry. Core reload preserves the projection |
| Two people create the first beat at the same moment | Both beats and their text stay. The tied ranks follow stored order, and any rule (b) letters are assigned by the reader |
| A peer types inside a selection being deleted and split, or splits inside it | The peer's inserted letters or boundary survive. A surviving boundary can leave an empty beat |
| A peer types inside a range being replaced by a batch | The new letters survive alongside the replacement |
| A peer removes a beat while a batch replaces text in it | The new narration reads in a surviving beat under the reading rules. Undo of the batch can restore the matched letters there while the beat stays removed |

Also, with no text lost: plain bold in E4's 60 two-copy trials, 72 letters missing bold at merge and 34 left bold
after an undo; text composed beside a deleted letter landing across a same-moment insertion, 25 of 20,000 (E1); two
people deleting the same `b` of `abc` and both undoing give `abbc` (appendix B); a letter at a tag's edge takes the
tag by client order (E6).

**Concurrent untagging.** A tags `abc`, B tags `bcd`, and both have both applications. A clears `ab` while B clears `bc`; both applications survive on `c` and `d`, so `c` stays tagged on every copy. Plain `Y.Text.format` gives the same result in each client order and delivery order the test tries ([format-commands.test.ts](../../tests/adapters/collab/native/format-commands.test.ts), "review round 1, pin 8", including its raw Yjs part). Accepted with no repair writes (Owner).

### I. Smaller open points

Each is the design's default unless the owner objects.

| Point | Default | What a person notices |
| --- | --- | --- |
| A split whose caret is inside recovered text | Nearest point that needs no copy, as built (E11) | With recovered `X` before the beat's own `b`, asking for a break before `X` gives `B: X` / `N: b`; with `X` after `b`, a break at the end gives `B: b` / `N: X`. The break moves by the whole recovered text |
| Where rule (f) places narration with no beat in its scene | As built (E11) | Rarely, a few letters from a deleted scene start a row in the next scene and move with it |
| Undoing a heading's creation after an unseen rename | Plain undo; the rename is lost (1 in 600, E11) | The heading and the rename disappear |
| An old join counting again after a move | As built (11 in 600, E11) | Rarely, a moved row merges with the row it was once joined to |
| An unseen join or unjoin on a removed row | As built: it takes effect when the row returns (E14) | An undone removal brings the row back joined to the row above, or separate |
| An undo press spent on a removed row's hidden record | Library behaviour (E14) | A press changes nothing visible. The caret may return to where that step was made. |
| What a removed row leaves in the stored script | Kept for the script's life; no clean-up in the first version (E14 lists what one would need) | Its visual text, fields, rank and tags stay readable to anyone holding the script, in every later copy; its narration does not |
| A segment's first row lost in a remove, undo and redo race | As built (E15, E16); rule (g) does not change it, since the record is not what is missing (E17) | The row's narration joins the start of the next row (5 of 5 deliveries); its visual text and fields stay stored, not shown. The inherited recovery list showed a non-empty visual as unplaced (E16); the product reader leaves kept records out (section 7) |
| Formatting that differs by delivery order | Accept: library behaviour (E11) | A mark's exact edge can differ; copies agree once everything is delivered |
| What happens at 15 MB | The pre-v9 editing guard measured and refused writes at 15 MB with a 105% ceiling. Storage v9 removes both limits for live editing and sync. | Deleted content stays in the encoded live state so historical snapshots can recover it. |
| Two crossing tags | The second shows on its letters outside the first (E6) | Part of the second tag looks absent |
| What counts as pending work for the notice | The person's own journal (E12); no client can observe a "last state both had" moment (E13). Under decision 19 an entry is cleared by the server's built-in "applied" status, which means applied in memory only, and not reliably: it is also sent when applying threw or the update waits on missing dependencies (plan, "Durability receipts"). An edit lost by a server stop after that status leaves no entry, so the notice cannot list it. Only a journal commit in `beforeSync`, as the plan requires, would make the status mean stored | Fewer false cards for someone who was idle. With kept records: journal 46 false banners of 325 and 26 misses of 238; ideal base 64 and 25 of 238; both miss 16 of 30 generated split-and-move losses; counting an edit stored on a hidden row as kept, false banners rise to 87 and 103 (E16) |
| Words already shown in the row above when a beat is put back | As built: both show (E12) | The words appear twice; the person deletes one. After a double delete and double undo, a third copy |
| Two people putting the same beat back | Two rows (E12) | Both rows show; someone deletes one |
| "Undo merge" | Hidden; ordinary undo takes back a put-back (E12) | No "Undo merge" button in shared mode |
| The first upload of a large script | Accept the built-in server's ceiling. Measured with both Hocuspocus timers raised to 180 s, not decision 16's stock settings: largest single uploads about 7.15 MB at 1 Mbit/s and 14 MB at 2; the full 15 MB script passed at 4 (E13). Under stock timers, a 5 MB offline return at 1 Mbit/s reached the server at 41.8 s; the provider then forced a disconnect at 66.1 s, and on the next connection the pending count reached zero at 67.2 s, the re-sent reply being 2 bytes because the server already had the work (E13). The documented `handleConnection` route on a host-owned listener has no such sweep, but the host then owns connection lifetime and heartbeat | Sharing a large script over a slow upload fails, and the host retries on a faster link |
| Backups of scripts stored on the server | Verified daily SQLite snapshots copied off-machine. Restore drill before anyone else uses the relay | If the server's store is lost, scripts return as of the last verified backup. Changes since then are absent from the restored store |
| Undo passing over spent steps | Library behaviour (16 in 600, E11) | A press occasionally undoes something older, and says that a step could not be undone because someone else changed it |
| A person who stays online while a beat they edited is removed | Not told; no online signal is used. With kept records the beat-map signal fell from 131 to 12 banners of 325, all from undone creations, and the row-reading observer misses 92 of 192 losses (E16) | The row disappears with no message; their edits return only if the remover undoes. A tag lost that way is not flagged for them (decision 17) |
| Hidden edits on a removed row | No route to them other than the remover's undo (E16 did not measure one) | Status, fields and visual text on a row that stays removed are stored but not reachable |
| Rank between two blocks | Owner, as built: the same neighbours give the same rank, and so does the rank with both neighbours null ([rank.test.ts](../../tests/adapters/collab/native/rank.test.ts), "ranks between adjacent and distant initial ranks"; "ranks before the first, after the last, with both null, and at tight prefixes") | Nothing visible |
| Rank length at the open ends | Owner, as built: 10,000 appends from the initial rank keep the rank at 7 characters at step 900 and at step 10,000, 70,000 characters in all ([rank.test.ts](../../tests/adapters/collab/native/rank.test.ts), "10,000 appends and 10,000 prepends keep strict order and compact sizes") | Nothing visible |

### J. Relay, size and the reconnect wrapper

| At 15 MB | Result |
| --- | --- |
| Keystroke median (E8) | 0.201 ms |
| First join, cold server / late join, warm (E13) | 4.99 s / 1.98 s |
| First download at 1, 2, 4 Mbit/s: stock / 180 s timeout (E13) | Restarted at 35 to 39 s, never finished / 129.3, 80.0, 35.9 s |
| Years that fill it, one writer (E8) | About 37 realistic or 6.8 heavy |
| Memory per open script (E8, E13) | 344 MiB in a Node copy; 306.9 MiB on the server |

**First upload.** The built-in server's 30 s heartbeat sweep ends a connection still receiving one large message,
with no setting for it; 15 MB passed at 4 Mbit/s (E13). **Storage** (E13): each store rewrites the whole snapshot
(438 ms encode at 15 MB), 2 to 10 s after an edit; a positive status does not mean saved. **Reading** (E8, E11):
the Yjs write is 0.02 to 0.07 ms; walk a cell once per key.

What the stock provider's signals promise (E13). No stock event means "caught up both ways": `synced` and a zero
pending count both held while a download was still held back.

| Signal | Promises | Does not promise |
| --- | --- | --- |
| `status` connected, `connect` | The socket is open | That the document has arrived; a silently dead link stays "connected" 36 to 39 s, or 216 to 234 s with a 180 s timeout |
| `synced` | After the server's state reply is applied, the copy has what the server had when it answered | Caught up both ways: it fired once before the reply on a reconnect, and stayed true through a forced disconnect |
| Pending count at zero | On an unbroken connection, every update this copy sent was applied by the relay | Saved to storage; after a reconnect an offline queue reset to 1 and reached zero early |

The wrapper (decision 14) is a 38-line subclass of the stock provider. It holds document sends while disconnected
and from open until its own state reply is sent; authentication, awareness and the handshake stay stock. Measured:
the tag kept in 5 of 5 runs where stock lost it; the first edit after reconnect reached a peer about 29 ms later; a
1 MB offline return sent 1,000,485 bytes against 2,001,048. A large combined reply is subject to the upload ceiling
in appendix I (E13).

### K. Earlier rounds

**Round 7.** Decisions 16 to 18 (owner); rule (g) answered E16's row without its record. Losses and the notice moved
to E16's recount with kept records, and the online case was stated. Every reader applies the same reading. E16's
history replaced E15's 17 and 18 as the check-first evidence.

**Round 6.** Decisions 4, 12, 14 and 15 (owner): kept records, the possible-clash card, the reconnect wrapper, and
the move race accepted with plain undo plus check-before-writing. Rule (e)'s cause became a move race, not a removal
(E11's correction, E14, E15). Undo stated what an undone removal brings back, its side effects and the blocked redo.
Section 10 listed the three races; E15's options went to appendix L. Conversion fills name cells (E15).

**Round 5.** Rooms stay on the server (owner); the session-only proposal was dropped and the relay host settled.
Heading names moved into their own cells: inline, narration typed in a deleted scene ended up inside a removed
title, in no row (E11). Rules (e) and (f) were added with their limits, and no command copies narration, after a
copying split doubled text (E11). What undo does not bring back was stated (E11, E12). E11's tag counts and E12's
flag rule replaced the lost-tag question. Relay, loads and the notice came to rest on E13 and E12.

**Round 4.** The removed mark on beats, the keep-always undo setting, the refusal of moves, the 2 MiB budget and the
U14 row were dropped; plain keys replaced per-action keys except for production tags; the join target is stored
again for rule (d).

### L. A row's place after competing moves and undo

E15 compared five options. The structural cause it names: a beat's place is one rank, one plain value under one key
of its record. Of two same-moment writes Yjs keeps the higher client's, and plain undo never overwrites another
person's write, so the winner's undo leaves the key empty. A second cause runs through every option: a move also
writes ranks of rows it did not select, and undoing the move takes those back (histories 15 and 16).

In the named histories (five deliveries each) and the generated sets (600 mixed, 200 double-split, E10's 229), no
option lost narration, showed a beat twice or left copies disagreeing. With records deleted, every option lost a
row's record in history 12 and a segment's first row in the same race.

| Option | After the race and the winner's undo | Presses against a later change someone else made and had seen | Cost over A (bytes kept per move; read, move at 900 beats) | Against it |
| --- | --- | --- | --- | --- |
| **A, as built (chosen)** | The row follows its narration neighbour, and can later change scene (histories 1 and 5) | Never; a conflicting older redo returns false and is used up (histories 9 and 10) | Baseline: 9.42 bytes; 3.80 to 3.98 ms; 4.15 to 4.30 ms | The open case in section 6 |
| B, `ignoreRemoteMapChanges` | Back where it was before the race | Any undo or redo can replace one: histories 2, 6, 9, 10, 21; 6 of 1,104 generated presses changed 8 values | Same bytes; read about 9%, move about 4% slower | Applies to every map key, status included; Yjs marks it experimental |
| C, one map key per rank write | Where the other person put it | A redo can (histories 9 and 10) | 22.89 bytes; read about 46%, move about 70% slower; about 42 lines | Slowest, and a reader order to keep |
| D, a list of ranks per record | Where the other person put it | A redo did in one three-person history (10) | 10.53 bytes; read about 9%, move about 7% slower; about 39 lines | Stored entries double with each round of racing moves and undos: 256 after 8 rounds |
| E, a fixed place written with each boundary | Where the row was created: 0 to 4 rows from where it stood, in another scene for 3 of 5 rows (mixed) and 2 of 3 (double split) | Never, as A | About 15 more bytes per row; read about 8%, move about 18% slower; about 62 lines plus hooks | Undoing a move can relocate a row it did not select (histories 15 and 16); one boundary without its fixed place turns the whole reading back to A's, and the import writes none |

B, C and D, like E, can also relocate a row an undone move did not select (histories 15 and 16); A left it in place
there, by where the narration happened to put it.

### M. Accepted losses, counted

E16's recount of E11's 600 generated histories, names in cells, forward delivery: occurrences, and the histories
they fall in. Tags use E11's five-delivery rule.

| Loss | Records deleted | Kept records |
| --- | ---: | ---: |
| Unseen record change discarded with a removed beat | 131 in 110 of 600 | 1 in 1 of 600 |
| Unseen visual change discarded with a removed beat (kept: stored, not necessarily shown) | 106 in 94 of 600 | 0 in 0 of 600 |
| Typing lost when an unseen creation undo removes a new beat | 3 in 3 of 600 | 3 in 3 of 600 |
| Typing lost when an unseen creation undo removes a new heading | 1 in 1 of 600 | 1 in 1 of 600 |
| A split half stays behind after an offline move | 1 in 1 of 600 | 1 in 1 of 600 |
| A deletion misses a row restored by an unseen undo | 3 in 3 of 600 | 3 in 3 of 600 |
| A double delete and double undo doubles the narration | 3 in 1 of 600 | 3 in 1 of 600. The same shape after E17's histories 4c and 5c: both people cut N unseen and each undoes; four N markers and `bb` are stored and one row `N: bb` shows, in every option and delivery. Histories 4c and 5c themselves end with two N markers stored and one N and one `b` shown; no continuation showed N twice (E17) |
| Production tag lost | 5 of 845 | 5 of 845 |

The one kept record loss is a field on a beat whose creating split was undone; it is absent with or without the cut
(E16). Following each latest value through every cut, a different denominator:

| Latest value | Records deleted | Kept records |
| --- | ---: | ---: |
| Field still stored on a row that stays removed | 0 of 123 | 120 of 121 |
| Visual character still stored on a row that stays removed | 0 of 103 | 103 of 103 |
| Field shown on a row that returns | 2 of 6 | 6 of 6 |
| Visual character shown on a row that returns | 1 of 8 | 8 of 8 |

Also accepted, not in E16's ledger: two people dropping into each other's spot meet neither request (E10, all 8
histories); a rankless row placed by rule (e), 3 of 600 histories with kept records (E14), decision 15.

Also not in E16's ledger: the generated tag histories ([format-generated.test.ts](../../tests/adapters/collab/native/format-generated.test.ts), "generated tag histories on three copies") lose a stored application on two letters, `q` and `r` of one rope application (seed 6, 30 seeds in all). In each case another application of the same tag still covers the letter, as the test asserts for every shortfall. The test's own comment attributes the shortfall to the library, reproduced on raw Yjs by the next test (section 5b).

### N. A row without its record

E17 compared what to do when a beat's marker comes back without its record and visual cell (section 10's four
steps and their variants, on kept records). Each option ran 18 named histories in five deliveries, 90 runs, plus
E15's 21 histories, the segment-head race, 16 commands on the four-step state, and E14's and E16's generated sets.
In all of them, no option lost narration, showed a row twice, left copies disagreeing or failed a reader.

| Option | What happens | Cost | Against it |
| --- | --- | --- | --- |
| K, as built | The row shows without its record or cell in 30 of 90 runs (480 of 3,000 copy-steps). 5 of 16 commands throw after writing: a heading above N or above B, and three moves that leave `B, N, A` stored. The row list shows N; the notice reader leaves it out. Restoring a cut neighbour from the notice throws before writing | — | The defect |
| **R, rule (g) (chosen)** | 0 of 90. Alice's undo wins: the document reads as before the split, and Bob's undo brings back the narration, not the row; Alice's redo brings N back with its record, cell, rank and Bob's status. No command throws after writing; joining the hidden row throws before writing. Outline and notice agree, and restoring from the notice works | Stores nothing. Read and keystroke times within the spread between passes; a split and its undo about 0.6 ms slower; the re-reading cost during editing not measured. About 20 lines and a 4-line hook | The hidden marker stays in the text: later typing after it moves into N on Alice's redo, and cutting B takes it. A split inside that text lands right after the beat's own marker. It moves no generated figure |
| U, an undo filter that keeps created records and cells | 0 of 90. Bob's undo wins: N comes back whole with his status and visual text, and all 16 commands work. It also removes E16's one remaining record loss | About 31 bytes kept per undone creation (30.6 per split, 30.8 per insert), for good. About 7 lines | N has no rank and follows rule (e): an unrelated move gives it one, cutting B can carry it across a scene line, and restoring from the notice throws until it has one. The filter refuses to delete any record or visual cell in the root maps, on undo and redo, whichever command made it, so a redo no longer deletes containers a command deleted directly. A remote creation undo no longer reaches the beat-map observer |

**Where rule (g) shows the narration.** As if the marker were absent: into the row above; at a segment's start,
into that segment's first beat, else the beat before, else the next; after a heading, into the beat after it, the
name unchanged; with no beat, the narration-only row. **The seam:** B shows its own text, then the hidden text.
Typing at the seam (the offset where B's own text ends; 0 when B has none) lands before the hidden marker and stays in B on a redo;
typing inside or after the hidden text moves into N on a redo, and cutting B takes it (E17, pinned by the test "where the seam sits" in [`prototypes/collab/test/native-row-record/review.test.ts`](https://github.com/RetroGorilla/splitpage/blob/5b9b2b141/prototypes/collab/test/native-row-record/review.test.ts)). **Refreshing** keeps the parsed narration of unchanged segments and recomputes which rows
own the affected text. The marker's own segment alone is too narrow: a hidden marker at a segment's start moves its
narration to a beat in another segment.

**Other routes.** Creating the record and cell in an untracked transaction nested inside the command does not work:
Yjs keeps the outer origin. A separate, outer, untracked transaction run before the tracked one does work (E17's
review): undo removes the marker and rank and keeps the record. Its cost is a second transaction, with its own
moment when other copies can see it and its own way to fail half-done. It was not wired into the commands, and R
and U together were not tried.

None of the options changes the segment-head race, the doubled narration of a double delete and double undo, or
rule (e)'s placement. The owner chose R. Per E17, it writes and stores nothing, it is the one option under which
outline, notice and restore-from-notice all work on the four-step state. Its cost: Bob's undo brings back N's
narration, shown in B, but not N as a row.

The outside review of this note measured remote apply through the prototype's reader on the 900-beat fixture: a
split 4.6 to 5.2 ms as built against 5.0 to 5.35 ms with the rule; a creation undo or redo 4.6 to 5.0 against 4.9 to
5.3; a keystroke about 0.75 ms in both. These are the reviewer's own uncommitted measurements, not an experiment
result, and they include a full reparse: the prototype's hook clears every segment's parsed text. The design keeps
parsed narration for unchanged segments instead (section 7). Open: whether the older `views` cache in
`src/native/variant.ts` reads records and needs the same split.

### O. Acceptance cases from the outside review

Requirements from the outside review of this note, added to the build order (section 11).

**Slice 3.**
- E17's 16-command table on the four-step state: every command aimed at the hidden row returns a refusal and leaves
  the document snapshot unchanged. Commands on the row above succeed on the shown narration: typing at the seam and at
  the end, cut, move, join and unjoin, a heading above. "Move the run B through N" refuses or moves B alone.
- A split's timing through the reader on the 900-beat script with warm caches, including one case at a segment's
  start, with a parse counter showing no unrelated segment was reparsed, so a full rebuild that happens to meet the
  time does not pass.

**Slice 6.** The same timing for a creation's undo and redo, and the outline before and after Bob's undo in section
10's four-step history.

**Slice 7.**
- **First loads** (decision 16): the [relay tests](../../tests/adapters/collab/native/relay.test.ts) pin one restart
  after the stock receive wait and the message after the second timed-out attempt. The speed figures and large
  offline return under stock timers in appendix I are from E13.
- **Two writers with a combined head larger than a frame:** the [offline return test](../../src/test/shared-native-oversize-relay-app.test.mjs)
  starts two copies from the same script, each with an 8 MB offline upload. Both uploads fit on the wire.
  The relay applies them and stores the combined head. A witnessing peer and both writers read the same edits.
- For compatibility with a pre-v9 relay, the returning client holds the incoming copy until the upload is acknowledged. On refusal it stops sending
  and reconnecting, keeps its local script open, and recommends exporting a fresh `.splitpage` project.
  The test reopens that export and shares it under the new project ID. The new peer receives the full local
  narration, with fresh Yjs history and an empty Undo stack. The export contains the script as held locally
  at refusal, so edits the returning copy never received are absent.
- **Server stops** (decision 19): the [six-row stop table](#server-stop-results-and-backup-runbook) covers clean
  and killed stops before, during and after the store. The plan's receipt checker and kill-before-and-after-receipt
  tests are deferred with the update journal.
- **Stale targets in the editor.** The [stale-target tests](../../src/test/shared-native-stale-target-app.test.mjs)
  cover buffered narration and narration and Visual composition in Split and Writer after a peer removes, replaces,
  restores, or hides the target. They start composition in a visible N and commit after the four-step history hides
  N under rule (g). A restored beat accepts the text in its live cell. A missing target never stops
  input: narration is kept under the reading rules, and text with no place left is discarded with one
  warning. The screen then shows the current script, later peer changes appear, and Writer close and Leave
  work. Plain Visual typing settles in the input event, and the tests cover stale paint across
  the same four peer changes. The target-state matrix is covered for the input routes that can remain pending.
  Restoring the beat does not bring back discarded Visual text. A word kept from a removed beat is written
  once, when the composition ends. If landing then fails, a later Leave lands that write without repeating it.
