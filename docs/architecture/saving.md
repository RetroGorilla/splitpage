# Saving

## Current file and bundle workflows

For user steps, see [Saving your script](../help.md#saving-your-script) and
[Desktop vs browser](../help.md#desktop-vs-browser). This section records the media workflows
merged since 0.4.1; the milestone account below records their earlier foundation.

- `src/features/gallery/video-bundles.ts` owns the desktop Attach Copy / Move /
  Leave offer, progress, Save As file choices and export-with-files UI.
  `create-bundle.ts` in the same folder inspects outside paths when opening a
  saved script, offers to gather them after first save, and implements the
  File menu's Create bundle action. Missing paths stay linked where they were.
- `desktop/bundle-jobs.ts` carries the bundled files named by captured project
  bytes during a save to another file. The renderer's save choice is Copy files,
  Don't copy the files (absolute links back to the old folder), or Cancel.
  Network-share paths cannot use the link choice. File grants and checks remain
  in main; the renderer does not choose arbitrary source or destination paths.
- `src/application/save/file-saving.ts` captures the document before asking
  about files. The picked file stays with the save until it lands, so cancel
  or failure leaves the home as it was. On successful, still-owned Save As
  completion, `save-completion.ts` resets Undo/Redo after applying naming and
  relinking. Ordinary saves keep history. Download-only browsers have no picked
  destination.
- Main binds the clips a save carries when its dialog opens:
  `splitpage:save-file-dialog` notes the tab's source as it was then, so a
  script opened in the tab while the dialog is up does not lend its sidecar
  folder to the earlier save (`desktop/test/bundle-ipc.test.mjs`).
- Move renames on the same drive where possible; copy-based moves check bytes
  before removing the original. A changed or undeletable original is kept with
  a warning. Undo removes the attachment from
  the document, not files already copied or moved. Export with files is a
  separate ZIP operation, with confirmed replacement and cancellable progress;
  it does not change the script's save destination.

Coverage includes `desktop/test/bundle-copy.test.mjs`, `bundle-move.test.mjs`,
`bundle-export.test.mjs` and `bundle-ipc.test.mjs` in that folder, plus
`tests/features/gallery/` and the save completion tests. Browser sessions cannot
reopen stored local paths; project pictures remain embedded.

## Shared scripts

A shared script keeps a local replica and sends updates to the relay. The relay commits
each admitted writable update to a SQLite write-ahead journal before applying it. The
relay folds journal rows into the head on load. When storing or restoring a head, it
trims only rows covered by that head in the same transaction. It keeps an unreplayable
row and the uncovered suffix in quarantine, reports them in `/api/status`, and keeps
the script open for editing while withholding durability receipts until recovery is verified.

The relay announces durable receipts on writable connections that can provide them.
The client uses a request-id barrier on that ordered connection to confirm that the
updates it sent are covered by a committed journal or head. It also needs a successful
upload or authenticated presence check for every required picture. It rechecks that
evidence after reconnect. A refused upload, including a quota refusal, gives no evidence
even after the transfer leaves the upload queue.

The header save control, File menu and Writer bar use the same label. **Saved to server**
means the local replica is written and this device's edits through the confirmed barrier,
with their required pictures, survive a killed relay process or an operating-system
crash on storage that honours sync. Other people's edits in flight, off-machine backups
and power cuts are outside that guarantee. Older relays and sessions without a receipt
keep the device save wording. The Leave dialog warns when the server has not confirmed
the work and offers **Save a copy first…** alongside **Leave shared script**.

While **Saved to server** is on screen, an edit's healthy local write and relay sync
(**Saving on this device…**, **Saved on this device · syncing** or **Saved on this
device**) repaint the header save control, the status line and the Writer bar only if
they last longer than 350 ms (`SHARED_CALM_HOLD_MS` in `src/features/title/save-status.ts`),
so typing does not strobe the label. The button's `data-dirty` changes at once. Errors,
offline, picture uploads and every actionable state paint at once, and the File menu card
reads the live state. On a desktop width the save control sits after the document's facts
and your name, in a box that takes the room left over (at least 106px, 210px in a shared
script) and cuts longer words short, so its changing words move nothing else in the header.

See [INV-63](invariants.md#inv-63--server-save-status-requires-durable-evidence).

## Milestone foundation and subsequent updates

The as-built description of the operation context, the document transitions, the save coordinator, the writers behind it and the restore policy, first written at `511dce0` (the merge of PR #569, the last code step of milestone 4). It covers milestone 4's PRs 4.6 (capture contract, #557), 4.8 (operation context and transition API, #555), 4.9 (save coordinator, #562), 4.11 (file writer, #568), 4.12 (import writeback and file-open adoption, #567), 4.13 (desktop handle, #570), 4.14 (hosted writer and transport, #564), 4.15 (server open, resume, pull and publish, #565), 4.16 (collaboration and authority, #566) and 4.18 (restore and adoption policy, #569), and says where 4.17 (draft stores), 4.19 (blob store) and 4.20 (continuations) touch saving. [Milestone 4](https://github.com/RetroGorilla/splitpage/blob/d84f28bd/docs/architecture/milestone-4.md) is the plan; this file says what the code does today. Where the two differ, a sentence says so, and "Known gaps and exceptions" collects what is left. Step 4.22 revised this file for the later lanes; the sections below that changed most are 3 (who calls the transitions), 5 (the writers), 7 (restore) and 8 (gaps). During the 4.1 work the server and collaboration features were removed: the hosted writer, the transport, server open, resume, pull and publish, the authority model and the restore policy are gone, and saving has two destinations, a file and an import. Import save-back was switched off on 2026-10-30: the import destination is still registered, but nothing in the app asks for it ([Deprecated: import save-back](#deprecated-import-save-back)).

The code lives in `src/application/session/operation.ts`, `src/application/transitions/` (`transitions.ts`, `ports.ts`), `src/application/save/` (`coordinator.ts`, `status.ts`, `autosave.ts`, `capture.ts`, `session-effects.ts`, the session's dirty, draft and save effects, and `file-saving.ts`, the file writer and the save ports, with its ports in `file-saving-ports.ts`), `src/application/recovery/` (`pristine.ts`, `capture-schedule.ts`, `drafts.ts`, which holds the draft restores, and `draft-restore.ts`, which decides where a taken draft goes and words its notices, and `draft-origin.ts`, which records where a captured draft came from and builds what a draft write sends), `src/adapters/files/file-target.ts`, `src/adapters/files/save-dialogs.ts`, `src/bootstrap/wiring/transition-owners.ts`, `src/bootstrap/wiring/save-owners.ts` and `src/bootstrap/wiring/recovery-owners.ts`. The file-saving owner is wired by `src/bootstrap/wiring/file-saving.ts`, which fills its ports from the owner modules beside it (`location-owner.ts`, `save-owners.ts`, `session-owner.ts`, `preferences-owner.ts`) and the adapters; `copyDocHistorySafe` and `syncDocIdentity` come from the identity owner, and `setBaseState` (the session merge owner, `application/session/session-merge.ts`, through `src/bootstrap/wiring/session-merge.ts`) arrives as `setBaseline` from `wireLegacyApp` in `src/bootstrap/wiring.ts`. File open is `application/transitions/local-files.ts`, import writeback is `application/save/import-saving.ts`, and the destination port and `setBaseState` are the session merge owner's. The status line and the shared save control are `src/features/title/save-status.ts`, wired by `src/bootstrap/wiring/save-status.ts`. It names functions and types, not lines.

## 1. Purpose

Three small owners, each created once and started once by the wiring step (`wireApp` in `src/bootstrap/wiring.ts`, called by the composition root `src/bootstrap/main.ts`):

| Owner | Question it answers | Created by |
| --- | --- | --- |
| Operation context | Is this async work still about the document and destination it started with? | `createOperations(ports)` |
| Transitions | How does a different document, or a different place for the same one, become the live one? | `createTransitions(ports)` |
| Save coordinator | In what order do saves to one destination run, and which completions count? | `createSaveCoordinator(ports)` |

`wireApp` calls `startSaves(savePorts(...))` (the file-saving owner's save ports, which `wireLegacyApp` builds), then `startTransitions(...)`, then `startRecovery(draftRecoveryPorts())`, all before any feature mounts (milestone 7.1). The three live in `src/bootstrap/wiring/save-owners.ts`, `transition-owners.ts` and `recovery-owners.ts`. Before its start function has run, every accessor in the matching module throws ("not started yet"). `startRecovery` (4.17) follows the same pattern and builds its draft writer on the same operation context. The wiring's `dispose()` calls the three stop functions in reverse order.

Each start function returns a stop function that clears the module's state; tests use it. Starting twice throws.

## 2. The operation context

`captureOperation()` returns a frozen `OperationContext`:

| Field | Meaning | Source in the app |
| --- | --- | --- |
| `epoch` | The session's epoch: a new one opens when a document is adopted or recovered, even with the same document id | `liveSession().epoch()` |
| `docId` | The live document's id, or `null` | `currentDocument().docId` |
| `destination` | The destination's identity | The current `home` record (`src/application/location/document-location.ts`) |
| `destinationGeneration` | The generation the current destination has confirmed | `confirmedGeneration()` in `save-owners.ts` |
| `generation` | The session's count of accepted edits | `liveSession().generation()` |

`stillOwns(ctx)` is true while the epoch, the document id and the destination identity all equal what the context captured. It does not compare the two generations: those are for the code that holds the context to read. The connection and revision fields went with the server features.

The comparison is strict on purpose: a destination is the `home` record itself. `setHome` builds a new record every time, so any retarget, even to the same file, changes the identity.

Callers outside saving use it for work that waits: the pasted-picture and dropped-picture continuations in `features/rows/beat-media.ts` and `src/bootstrap/wiring/editor.ts`, the gallery in `features/gallery/overlay.ts`, the video record in `features/gallery/video.ts` and the annotator's save in `features/gallery/annotate.ts` (4.20). The import modal (`features/imports/imports.ts`, M5 5.3) captures when it opens for an append or replace; a file decoded for it and its confirm are dropped once `stillOwns` fails, the confirm with its own toast. Each captures before its first `await` and refuses on `!stillOwns(ctx)` with the toast the plan's D11 names. The ownership check is the broad one (Adam kept it in 4.20): a Save As while a picture loads also drops it, with the toast. The draft writer (4.17) captures at the start of each draft write and calls the result obsolete when ownership moved. The draft restores (4.18) use `captureRestore` and `stillRestoring` from `recovery-owners.ts`, which are `captureOperation` and `stillOwns` (section 7).

## 3. The transitions

`documentTransitions()` returns `createTransitions(ports)` bound to the legacy ports. A transition moves the live document and, where it applies, its destination and identity, in one synchronous call.

| Method | What it does | Fork rule |
| --- | --- | --- |
| `open(opening)` | Makes the document live, adopts it in the session, sets the destination if one is given, confirms the document as the destination's baseline, and sets `docIdWrittenOut` if the opening says | None |
| `startNew(arrival)` | As `open`, with the baseline the new document and `docIdWrittenOut` false | None: the caller supplies a fresh id |
| `restore(restoration)` | Makes a document live that keeps the live document's id, and adopts it. No destination or baseline change | Keeps the live id |
| `recover(recovery)` | As `open` with a given baseline. A `detached` recovery mints a new id (the old one is returned as `forkedFrom`) and sets `docIdWrittenOut` false | Forks when detached |
| `copyId()` | The id a copy should carry: the live id until it has been written out, then a fresh one | INV-36 |

An arrival (`open`, `startNew`, `recover`) may carry `keep`, a label: the history snapshot taken before a replacement (L3h PR 3). If the live document has rows, the transition hands the label to the history port before the new document is assigned, and `Arrived.kept` says whether a snapshot was taken. `restore` never keeps one.

`startNew` and `recover` may add `carry: true`: the snapshot is also stored under the arriving script's id, because an open script with no file has an id nothing opens again. The File menu's new script, demo and starters and every unsaved copy use it; the start page does not. `open` has no such option, so an opened file's Version history never receives another script's text (#2055).

After those snapshots, and before the new document is assigned, `open`, `startNew` and `recover` hand the document being replaced to the `leaving` port, with the tickets of both snapshots. It answers nothing and cannot stop the replacement: `transition-owners.ts` reports what it throws. It is skipped for `restore` and for the same id, unless the arriving file is another copy (`anotherFile`): then it is called with `sameId`, which starts the write but makes no offer. A reload that replaces the id sets `reloaded` on the tickets, including when the file has become plain Markdown. That suppresses an outgoing autosave and identifies the file that no longer holds the old id. Section 5, "A script with no file stays within reach", says what it does. Before `open`, `startNew` and `recover`, `entered` in `transition-owners.ts` settles the text still being typed, so the snapshots hold the last word; a shared session settles in its own leave.

A paste on the start page confirms no baseline (`baseline: null`): nobody else holds a pasted text, so it counts as written.

The input is `{ document }` (already a `ValidatedDocument`) or `{ raw }` (migrated through the entry port, `migrateRows`). Every method that makes a document live does the same three things in order: hand it to `liveDocumentPort.assign`, which is `adoptReplacement` in `session-owner.ts` (it disposes the old session and starts one at the same epoch and generation, on Format 4 when it can: [session.md, What runs today](session.md#what-runs-today)), and then settle the destination. A transition returns `Arrived` (`document`, `forkedFrom`).

The ports, all supplied by the legacy modules:

| Port | In the app | Does |
| --- | --- | --- |
| `entry` | `migrateRows` (`bootstrap/document-ports.ts`) | Brands raw input as a `ValidatedDocument` |
| `live` | `liveDocumentPort` (`src/bootstrap/wiring/session-owner.ts`) | Reads the session's document and replaces it |
| `session` | `adoptReplacement` (`bootstrap/wiring/session-owner.ts`) | Adopts a document in the session now |
| `destination` | `documentDestinationPort` (`application/session/session-merge.ts`) | `set` calls `setHome`; `confirm` calls `setBaseState` with a clone of the baseline |
| `identity` | `documentIdentityPort` (`application/identity/document-identity.ts`) | Mints ids and reads and writes whether the id was written out, through the document location owner (`documentLocation()`) |
| `history` | `documentHistoryPort` (`application/session/session-merge.ts`) | `keep(label, doc?)` takes a history snapshot of `doc`, or of the live document when none is given |
| `leaving` | `keepLeavingScript` (`src/bootstrap/wiring/not-saved-copies.ts`) | Hears which document is being replaced and the snapshots taken of it (`KeptOnLeaving`) |

Destinations are `LegacyDestination` values (`kind` and `fields`), and `NO_DESTINATION` is `{ kind: "none" }`.

When `adoptReplacement` has started the new session it calls the listeners registered with `onDocumentReplaced` (`bootstrap/wiring/session-owner.ts`), and so does the undo adapter's adoption hook. A listener made with `liveSession().subscribe` would die with the session it was made on; `onDocumentReplaced` is the app-lifetime way to react to a replacement. Gallery video URL release is one consumer; Create bundle and feature lifetimes also subscribe. These are replacement notifications, not an edit stream. Entering, restoring or leaving a shared session of the same script notifies them too, as a `"session"` replacement; `fileDocumentReader` (`bootstrap/wiring/ports/document.ts`) passes on only a real replacement, and every workspace sheet and the B-roll panel take their reader from it, so their reset of typed notes, inspectors and selections runs when another script opens, never on a shared-session switch.

`keepSnapshot(label, doc?)` (`src/bootstrap/wiring/transition-owners.ts`, the `history` port) takes the same snapshot outside a transition, for changes that are not replacements: taking your version of a title or field (`features/comments/comments.ts`), replacing rows on import (`features/imports/imports.ts`), and reloading an import from disk (`application/transitions/local-files.ts`).

### Document sources (L3h PR 3)

A document source is `{ id, takes(opening), open(opening) }` (`src/application/transitions/sources.ts`). `createDocumentSources()` holds the registered ones and asks the newest first, like the save destinations. `transition-owners.ts` creates the registry when the transitions start, and `openDocument(opening)` opens through the source that takes the opening, answering what it answered (a promise), or `false` when none does. An opening is `{ kind, ...fields }`. The wiring's `document sources` step, right after `transitions`, registers the list the `sources` dependency returns and drops them at dispose; a duplicate id fails the step.

| Source | Opening | Does |
| --- | --- | --- |
| `project-file` (`projectFileSource` in `bootstrap/wiring/local-files.ts`) | `{ kind: "file", file, handle, options?, parsed? }` | Without `parsed`, reads the file (`openProjectFile`, which falls back to an import for other formats); with `parsed` (an answer of `parseProjectFileState` in `src/adapters/formats/project-file.ts`), adopts it as read (`adoptProjectState`) |
| `import` (`importDocumentSource` in `bootstrap/wiring/imports.ts`) | `{ kind: "import", file }` | `handleImportFile`: the import dialog's file |

The source runs inside the `openDocument` call, so an opening that adopts at once (a `parsed` file) has replaced the document when the call returns, as before.

### Who calls them today

| Caller | Method |
| --- | --- |
| `replaceWithNewDocument` (`features/file-menu/file-menu.ts`): the demo, a starter, a blank script from the file menu | `startNew` with `NO_DESTINATION` |
| `adoptNewDocument` (`features/newtab/newtab.js`): a new document in this tab, including a script pasted or imported as a new document (the import scans run on the document before it is handed over, M5 5.3) | `startNew`, with `NO_DESTINATION` only if the tab was on a file or an import |
| The boot load (`openInitialDocument`, `src/bootstrap/startup/initial-document.ts`), when stashed work changed the loaded document | `open` |
| `adoptProjectState` (`application/transitions/local-files.ts`): a file opened from disk, with the file destination and `diskBase` cloned from the incoming document (4.12) | `open`, written out |
| `loadFileIntoEditor`'s import branch (`application/transitions/local-files.ts`): an import, entered with `{ raw }` and `NO_DESTINATION` (until 2026-10-30 the import destination, 4.12) | `open`, not written out |
| `adoptUntitledDraft` and `recoverDraftAsUnsavedCopy` (`application/recovery/drafts.ts`): an unsaved copy of a draft (4.18), including a leftover desktop draft whose origin was a server document, which restores as untitled | `recover`, detached |
| `restoreFileDraft`'s applied branch (`application/recovery/drafts.ts`), after `adoptProjectState` has opened the file (4.18) | `restore` |
| `adoptRestoredState` (`bootstrap/startup/document-entry.ts`): a history version (4.18) | `restore`, with `{ raw }` |

Every caller now hands the transition a document it owns (`draftMigrate` output, or `{ raw: cloneState(...) }`), so `restore` and `recover` setting `docId` on the incoming document touches nothing a caller keeps (the note on PR #555, closed in 4.18).

What does not go through the transitions, on purpose: the reload branch of `loadFileIntoEditor` (an absorb through `noteReload` at the same epoch: in place on the old engine, into a new Format 4 document with the same id on the native editor), the merge paths (`applyMerge` hands a merged `ValidatedDocument` to `session.absorbMerged`; section 8).

## 4. The save coordinator

`createSaveCoordinator(ports)` owns a queue per destination, a confirmed generation and baseline per destination, and the rules for which completions count. It holds no document and calls no legacy code except through its ports.

### Requests, queues and joining

`request(r)` returns a promise of a `SaveOutcome`. It puts the request on the queue of the destination current *now*, keyed by `DestinationKey` (`owner` and `name`, from the destination port's `keyOf`). A queue runs one writer call at a time, in order. A request that arrives while an earlier one is *waiting* (not running) may be joined into it: the `join` port decides, and a joined request returns the same promise as the waiting one. Nothing joins into the running call.

`joinSaves` in `save-owners.ts` is the legacy rule. The plain kinds are `save`, `auto` and `autosave`. Two of the same kind join as that kind. Two automatic kinds (`auto`, `autosave`) join as `auto`. Any other pair of different plain kinds joins as `save`. `saveAs`, `force` and the two import-writeback kinds (`writeback`, `writebackForce`; 4.12) never join: two clicks of Save back to the import queue two writes.

### One run

When a queue starts a request it fixes three things before calling the writer:

1. The change count now (`job.generation`), which is the generation this save will confirm.
2. An `OperationContext`, from the ownership port's `capture`.
3. A `SaveJob`: `request`, `generation`, `operation()` (the captured context), `owns()` (4.14: `ownership.stillOwns` on that context), `sameDocument()`, `alive()` (false once the coordinator that ran the job is stopped), `writesTo(identity)`, `moved()` and `landed(steps)`.

`writesTo(identity)` tells the coordinator which file a picker save is writing before that file becomes the home, and lists that write in `writing` until it settles. `writesInPlace(identity, last)` lists a save in place the same way; `last` takes the last words when the script is left and drops them when it stayed after all. The running queue also answers to that file's key until the run ends, so a Save of the picked file asked for meanwhile, such as one from the same file opened again, waits behind the write instead of opening a second writer on it (F5-saveas, PR #572). A landing decided current acknowledges the generation under the picked file's key. The alias goes when the run ends; if the save did not land, the queue follows the destination current then, so a Save of the original file still waits behind the one that is running (F5-saveas-failed).

`moved()` recaptures the context. A writer calls it when it deliberately changes the destination mid-run. The file writer's current step calls it after it publishes the picked file as the home, so the run does not see its own retarget as a loss of ownership, and after a fork gives the copy a new document id, so that change is not reported as a reopen (F9-warn). It also re-keys the running queue to the destination current now, unless another queue already has that key.

`sameDocument()` checks the document lifetime captured when the job starts. Opening a script, including reopening the very same file, changes the lifetime. A history restore changes it too. A reload of the open file keeps it even when project reload advances the session epoch for other continuations. Typing and autosave also keep the lifetime. Returning from a refused shared-session swap restores the previous lifetime. After a wait before commit, a picker save cancels silently if the lifetime changed, except when a manual Save or Save As captured unsaved edits from a script with no file home. That save can finish writing the captured script to the chosen file, and the coordinator reports it obsolete. The replacement keeps its own home, baseline, dirty state and save queue.

A picker save never sets the home before it lands, so a history restore, an open or a draft taken in between sees the home the script had before the pick: none for an untitled script, the original record and disk stamp for a titled one. Nothing needs rolling back when the save is cancelled, fails or is replaced.

If the writable's close already started, the write can still land and the obsolete completion handles it. A save of that file waits behind that write and then reports that the file changed on disk (F5-saveas-reopened-late).

### The completion decision (AQ-38)

The coordinator alone decides whether a landed save is complete, once per run. A writer reports a landed write with `job.landed(steps)`, synchronously, as soon as it knows the bytes landed, where `steps` is a `SaveLanding`: `current()` and `obsolete()`. At that call the coordinator decides: the save is **current** when the coordinator is not stopped and `stillOwns` holds on the run's context. Then it advances the confirmed generation of the place the context names to `job.generation`, and runs `steps.current()`. Otherwise the save is **obsolete** and it runs `steps.obsolete()`. A second `landed` call runs nothing. A writer that answers `saved` without having reported a landing is decided when it answers, with no steps. That decision is the only one that acknowledges a generation or runs completion steps, and nothing undoes it. The outcome is judged when the writer answers, as before: a save decided obsolete is `obsolete`, and so is one decided current whose document or destination moved before the writer answered, which is also reported. So a reopen of the same file that adopts bytes it read before the save landed still shows the late-save warning. A `failed`, `cancelled` or `refused` answer is still its own outcome. The steps belong to the save completion owner (section 5); the writer decides nothing about completion.

Each queue entry records the session epoch it was asked in. A request joins only a waiting entry of the same epoch, and when a queue reaches an entry from an earlier epoch it settles `obsolete` (`here: false`) without calling the writer, so a save queued before a document was replaced never runs against the replacement (F5-replaced, PR #572, b47fe86).

The writer port returns a `WriterResult`, which the coordinator judges:

| Writer result | Outcome | Rule |
| --- | --- | --- |
| `failed` (or a throw, a rejection, or an answer that is not a result) | `failed` | Never judged by ownership: a failure proves a failure |
| `cancelled` | `cancelled` | Its own outcome. A cancelled dialog is not a failure and changes nothing |
| `refused` with a reason | `refused` | The writer declined to write (a file that changed on disk; autosave that may not run) |
| `saved`, decided obsolete, or decided current but `!stillOwns(operation)` when the writer answers | `obsolete`, with `here` | The bytes landed but the document or destination moved on. `here` is true when the write landed on the destination that is current when the writer answers. A save decided current keeps its acknowledgement and steps |
| `saved`, decided current and still owned | `saved` with `acknowledged: true` | The destination's confirmed generation advanced to `job.generation` when the coordinator decided |
| `saved` after the coordinator stopped | `obsolete`, `here: false` | Not reported |

An `obsolete` outcome calls the report port's `obsolete(request, here)`. A run that settles starts the next queued request before it resolves its own promise.

### Dirty, baseline and counts

- `noteChange()` bumps a global change count. The session's dirty effect calls it for every accepted edit; `saveChanges()` in `save-owners.ts` reads the count.
- A destination is dirty while `changes()` is past its confirmed generation: `dirty(identity)`. The first time a destination is asked about, it has confirmed nothing (`NEVER_CONFIRMED`, 0).
- `confirmClean()` marks the current destination confirmed at the current count and confirms the document clean. `confirmSavedNow` in `src/bootstrap/wiring/save-owners.ts` calls it (from the save completion owner, the file menu's new document and the New Tab page).
- `markUnsaved()` makes `unsaved()` true without raising the change count. A failed entry into a shared script uses it to put the script's unsaved state back (`reattachDraft` in `src/bootstrap/wiring/shared-entry.ts`), because nothing was typed.
- `unsaved()` is true while a change was noted since the last `confirmClean()`, or after `markUnsaved()`, wherever the document saves to. `unsavedEdits()` in `src/bootstrap/wiring/save-owners.ts` reads it. `unsavedChanges()` there, and `saves.unsaved()` in `bootstrap/wiring/ports/saving.ts`, is the app's "unsaved changes" flag: `unsavedEdits()`, or words in an open box (below). It is not `dirty()` of the current destination: the two differ when the home changes without `confirmSavedNow`.
- `confirmBaseline(b)` stores the current destination's baseline. `setBaseState` in `application/session/session-merge.ts` calls it. `confirmed(identity)` reads a destination's generation and baseline.
- `running()` is true while any queue has a call in flight, and `waiting()` counts waiting requests. The report port's `running(boolean)` fires when that flips, and the app refreshes the Save controls from it. Everything that asks whether a save is in progress reads `saveBusy()` in `save-owners.ts`, which is `running()` of the live coordinator (false when none is started).

The shared save control is a projection. The coordinator is the owner; the projection is written by `confirmSavedNow`, `setBaseState` and the dirty effect. The unsaved flag, the change count and the busy state have no copy (L3b PR 1).

### Open boxes (#2379)

Some boxes hold what is typed in them until the writer leaves them, or presses Enter. `openBoxes` (`createOpenBoxes` in `application/editing/open-boxes.ts`, built in `save-owners.ts`) is the one place that knows them. A feature hands it a group with `open()` (some box holds words the script does not), `commit()` and, for notes, `pause()`; the wiring adds it. The helpers the features share are in `src/features/common/open-boxes.ts`.

| Kind of box | At a pause in the typing | At a Save, or when the script is left |
| --- | --- | --- |
| Notes: a B-roll shot's note and the line it cuts against, a thumbnail's note | Written, as one undo step | Written |
| The name or value of something that exists: a scene, shot, item, packaging title or thumbnail, a shot's location, a beat's length | Held | Written. A name that was emptied goes back to the stored one; an emptied location or thumbnail name is stored empty |
| The box that adds something: a person, item, shot, prop or packaging title, the Gear list | Held | Added, as Enter does, and the box stays open and empty |

- **The box stays.** It keeps the focus and the cursor stays between the same two letters. A box counts as untouched while its text is what it was drawn with (`defaultValue`), and storing its words sets that text. So a box nobody has typed in follows a co-writer's change and writes nothing when it is left (#2378). If a co-writer's text arrived while the writer was typing, taking the typed letters back shows it (`showStoredAgain`).
- **Out of sight.** A shot's or item's name, and a box that adds something, counts and is written only while it is on screen (`onScreen`). Once its panel or view closes, Save leaves it alone. An add form in a workspace view shows its words again when the writer comes back, and then it counts again. Notes and a shot's location count wherever they are, and so does a draft that a shared script refused (`refused` in `typed-drafts.ts`). A name refused in the item side panel is no such draft: closing its box gives it up.
- **A name another item already has.** Save does not merge two items. The name stays in its box, still unsaved, and a notice says so. Enter or the Save button beside the box merges them.
- **What counts as unsaved.** `unsavedChanges()` is true while a box is open, so the header, the question before the page closes and the desktop's close and quit see it. Autosave, the draft writer and the file writer read `unsavedEdits()`, because a box's words are not in the document they would write. `document-chrome.ts` listens to the page for typing and leaving; `check()` announces only a change of the answer.
- **A pause** is the autosave timing (2 seconds, at most 15 while typing goes on). `pause()` writes the notes and then `flushAutoSave()` runs, so the file is written once.
- **Who commits.** `requestSave` for every request that is not automatic, the document entry check and `entered` before another script opens, the switch into and out of a shared script, Save a copy in a shared script, `pagehide`, and the desktop's draft flush before a close. In a shared script Save writes the open boxes and nothing else.
- **A refused write** leaves the words in the box, still counted as unsaved. They belong to the script they were typed in: a panel answers for its boxes only while it is drawn for the script now open.
- **Held words in a shared script.** Production, Gear and the B-roll list and page hold what is typed per item or shot (`createTypedDrafts` in `src/features/common/typed-drafts.ts`), because one item can have a box in two panels, or in two cards of By scene. Typing, writing and giving up (Escape, Cancel, Dismiss) end held words. A redraw ends them only when the script itself already has exactly those words (`letGo`): held any longer, a later Save would write them over a co-writer's newer ones. A box nobody typed in never ends them, because it may still show an older text. The box in a hidden panel follows them (`followHidden` in `src/features/common/open-boxes.ts`), or its old letters would come back over newer words. An open name box belongs to its item: a co-writer's rename leaves it open, and while its writer has typed nothing of their own, Enter starts from the new name (`renamingFollows` in tags, `renameFollows` in B-roll). The Gear list remembers which lines its writer typed (`gearTyped`), so typing on in a line that a co-writer added as well adds an item and never removes theirs.
- **Not in it:** a comment or reply that is not posted has its own draft and is never posted by a Save. A dialog or popover with its own Set or Save button still gives up its text when it is closed. Item notes in Production and Gear are written on each letter.

Tests: `src/test/open-boxes-app.test.mjs` (every box, on both solo engines and in a shared script), `tests/application/editing/open-boxes.test.ts`, `tests/features/common/open-boxes.test.ts`; browser `2379-save-writes-open-boxes.txt`, `2379b-save-writes-open-boxes-fallback.txt` and `2378-co-writer-text-reaches-open-boxes.txt`.

### Saving across a replacement (#2386)

After settling edits, a replacement starts an armed file autosave synchronously while the writer can still capture the departing script. The normal permission, preference, pause and conflict checks apply. A pending microtask belongs to the home that queued it. A reload never flushes over the file being loaded.

Ctrl+S can queue new edits during an in-place write. If the script changes before the queue advances, the running writer takes a final capture on departure for a waiting Save or eligible autosave. The original queue entry still expires with its epoch. The writer keeps the file held through both writes. The second requires the first write's stamp and text to match, including a check just before close. Neither write can mark the replacement clean or pause its autosave. The browser asks before unloading while any save is running. The desktop still handles that wait itself.

For an unsaved file script, the existing history ticket can back an **Open as a new script** offer. A changed id on reload is sufficient evidence. On other browser replacements, the recovery owner checks for a missing file or a changed file containing a different script. This check runs after any in-place write settles and never delays the replacement. A recovery record requires a stored snapshot in persistent history. Only a successful file write counts as saving the file.

The browser stores a key in session storage for the last project chosen by this tab. Every choice gets a fresh key so a duplicated tab can move on independently. IndexedDB keeps the latest 64 choices and the browser-wide last handle for a fresh tab or an expired key. A vanished file can only remove the global handle if its revision still matches.

#### Who owns the last words, and which write goes first (#2447)

**The last words belong to the file the script had.** They are taken once, in the synchronous swap that puts another script on screen, and never earlier. New, open, a copy with the same id and a join all take them there, through `saveBeforeLeaving`. They go through the write already running for that file, or start the armed autosave when none is running. The replacement never waits for the file.

- A join prepares first, which can take long and can be refused. It takes the last words in `keepOutgoing`, right before the shared script opens, so an earlier write that lands during the preparation cannot leave them out. If the entry fails after that, `stayedAfterAll` drops what was taken: the script is still on screen and its next save writes it. Sharing the script on screen does not write first, because its file copy has its own writer.
- Preparing a join also stores the draft. A save that lands meanwhile makes that draft out of date, so it is stored again, at most three times. After that the join is refused and the script stays open.
- A restored version is still the same script in the same file, so the last words taken when it is left include the restored text, although a restore starts a new session epoch.
- A file with the current script's id but another handle is another copy (`copyBeside`, then `anotherFile`). The open script is left like any other, except that no **Open as a new script** offer is made. An arriving file without a handle cannot be told apart from the same file, so nothing is written for it.
- With autosave off and no Save waiting, nothing is written on leaving. The words are in Version history.

**Every write to a file is known by its destination while it runs.** The coordinator lists the active writes of every queue (`writing`): a save in place by its home, and a first Save or Save As by its picked file, from the moment the picker answers. `earlierWritesTo` in `file-saving.ts` compares them through `sameFile`, so another handle for the same file counts as the same file.

- A save into a picked file waits for every earlier write to that file, of any kind, whether that write lands, fails or is cancelled.
- A save in place waits for earlier saves in place. It waits for a picked write only once that write has started to close, which nothing can stop. Before that the picked write gives way: it stops before it commits when the file is open, when a save in place to it is running, or when its fingerprint changed (section 5, "A displaced write never lands on the open file").
- A script with no file gets its own queue when the save running for the replaced one has picked a file, so its Ctrl+S is not ignored.

**A write that lands after its script was left** changes nothing in the script now open. Its stamp is kept beside the home it wrote (`setAside`) and is applied when that home saves again, as it does after a join that failed. Without that the next Save would report the app's own write as a change on disk.

A Save that was waiting when a shared script opened can still be refused because the file changed on disk. No conflict view fits the shared script, so a notice names the file that did not get the words, which are in Version history.

What this does not cover:

- A file opened while another script's first save to it is already closing is read as it was. Its next Save waits, then reports the change on disk.
- Words typed during a Save As, followed by New script, are in Version history and in neither file.
- Writes from another tab or window are not listed. A browser download has no destination to compare.

Tests: `src/test/saving-leftovers-app.test.mjs` on both editor engines.

By scene can show one item in two cards over one stored note. Typing in either card sets the text of the other, so a refused write holds one text with both additions, and a later Save cannot put a stale card over it.

### The save ports (`savePorts` in `application/save/file-saving.ts`)

| Port | In the app |
| --- | --- |
| `writer.write` | Not a legacy port since L3h PR 1: `save-owners.ts` builds it from the destination registry (section 5, "Destinations") |
| `destination.current` | `home` |
| `destination.keyOf` | `destinationKeyOf`: no destination is one shared key; a desktop file is keyed by its desktop id; a browser file by its handle object |
| `report.obsolete` | `reportObsoleteSave`: a toast, only when `here` is true and a document is open: "An earlier save of “{title}” finished after you reopened it. Your open copy is unchanged." (D10) |
| `ownership` | The operation context's `capture` and `stillOwns` (`ownership` in `bootstrap/wiring/ports/saving.ts`) |
| `join` | `joinSaves` |

## 5. The front door and the writers

`saveDoc(opts)` in `src/bootstrap/wiring/save-owners.ts` is the entry for the Save action, the desktop menu's Save, Save As, force overwrite and every direct caller. It resumes autosave (unless the call is automatic) and returns `requestSave({ kind })`, with the kind from `saveKind(opts)`: `saveAs`, `force`, `auto` or `save`. `queueAutoSave` requests `autosave`, or puts the autosave back on its timer when another save is already running. The save-error retry, the conflict overwrite and copy and `openPrompterElsewhere`'s save reach the same queue through `saveDoc`. Import writeback (`saveBackToFile`) requests `writeback` or `writebackForce` (4.12); since 2026-10-30 nothing in the app calls it ([Deprecated: import save-back](#deprecated-import-save-back)).

The coordinator orders the writers and judges their results; each writer decides what it writes.

### Destinations (L3h PR 1 and 2)

A destination is `{ id, takes(request, place), autoSaveTarget(place), write(job) }` (`src/application/save/destinations.ts`). `createSaveDestinations()` holds the registered ones; `taking(request, place)` asks the newest first and answers the first that takes the request at the document's current place (`home`), or null. `save-owners.ts` creates the registry with the coordinator, and its writer port sends each job to the destination that takes it, at the place the document has when the job starts. A request no destination takes is refused ("No save destination takes this save") without a write. The wiring's `save destinations` step, right after `saves`, registers the list the `destinations` dependency returns (`wireLegacyApp` puts the file-saving owner's `destination()` first, then `importSaveDestination()` from `bootstrap/wiring/local-files.ts`) and drops them at dispose; a duplicate id fails the step and releases what was built.

| Destination | Takes | Autosave target |
| --- | --- | --- |
| `file` (`destination()` of the file-saving owner, `application/save/file-saving.ts`) | `saveAs`, `save`, `auto`, `autosave` and `force` | `autoSaveWhere` with the file home |
| `import` (`importSaveDestination` in `bootstrap/wiring/local-files.ts`; deprecated, nothing requests these kinds since 2026-10-30) | `writeback` and `writebackForce` | none: an import never autosaves |

The built-ins never take the same request, so their order does not matter. A destination registered later (in a test, or a future cloud drive) is asked before them. `src/test/save-destinations-app.test.mjs` registers a throwaway destination in the booted app and saves through Save As, then Save and autosave to the place it chose, with no other change.

### File conflicts (L3h PR 2)

A writer that finds its file changed on disk does not open a dialog. It answers `{ kind: "refused", reason, conflict }`, where `conflict` is a `FileConflict` (`src/application/save/file-conflict.ts`): `{ fileName, current, kind }`, `kind` being `project` (the file writer) or `import` (import writeback), and `current` the file's state now. The coordinator passes the conflict through to the outcome. `requestSave` in `src/bootstrap/wiring/save-owners.ts` hands it to `fileConflicts()`, the conflict owner it creates at start, only if the save owners it started on are still the running ones. The owner holds the one conflict being shown: `show`, `close` (which always announces, so a stale view closes), `current` and `onChange`. The conflicts view in `src/bootstrap/wiring/views.ts` follows `onChange` and draws `showFileConflictView` (`features/file-menu/local-files.ts`); its buttons and the reloads in `application/transitions/local-files.ts` and `features/merge/local-merge.ts` close it through `fileConflicts().close()`. The mount also closes it when the document location gets another home record (a file opened, the same one again included, a new script, or a completed Save As), because the conflict belonged to the record before, and the merge review opened from it closes too. Replacing a script that still has unsaved changes while a conflict is held says that the previous script was not saved (`tellingNotSaved` in `src/bootstrap/wiring/transition-owners.ts`, for a file opened, a new script and a recovered draft). The replacement would otherwise close a dialog that has only just come up, or that still waits up to 1.5 seconds for its look at the file. Joining a shared script says the same; sharing the script on screen says nothing, because that script stays. An entry into a shared script that fails puts the conflict back with the file (`shared-entry.ts`). A save that lands closes the conflict an earlier save found. A save, manual or automatic, that finds the conflict only after another standalone script opened answers `refused` without a `conflict`, says the same, and leaves autosave of the new script running. Any other automatic save that finds a conflict halts autosave and opens no dialog.

The file check is `checkFileConflict(handle, lastModified)` in `src/adapters/files/file-target.ts`. A file it cannot read is a conflict with nothing to compare (`current: null`), except when the read is refused with `NotAllowedError` or `SecurityError`: that answers `denied` (browser handles only; a desktop handle always answers granted). The file writer then fails the save with "Could not save — permission to change {name} was withdrawn, so use Save a copy or open the file again." (an automatic save halts autosave) instead of opening the conflict view. The check runs only on a save that is not forced and whose home has a recorded `lastModified`; any other save reaches the writer and fails with the browser's own message. An import writeback treats `denied` like a refused `createWritable`: it stops writing in place and saves a copy through the delivery port. Delivering bytes outside a save (exports, downloads, an import writeback's fallback) is `deliverBytes` in `src/adapters/files/deliver.ts` (desktop dialog, else a browser download), wrapped by `fileDelivery.deliver` in `src/bootstrap/wiring/ports/files.ts`, which shows the saved or failed toast through the effects port and answers whether the bytes went out.

### The file writer (4.11, 4.13)

`writeDoc` (`application/save/file-saving.ts`) writes files, Save As and downloads, over `src/adapters/files/file-target.ts` and the save dialogs in `src/adapters/files/save-dialogs.ts`, reached through the owner's `files` port.

- **The port.** A `FileHandle` is `{ name, createWritable() → { write, close }, getFile() → { lastModified } }`. `pickTarget(dialogs)` asks the desktop dialog, else the browser picker, else answers a download; an abort or an empty dialog is `cancelled`. `existingTarget(handle)` is Save's own file. `writeToHandle(handle, body, stillSaving, settle, closing)` writes, closes and returns the file's `lastModified`, and calls `closing` right before the close; before the write and before the close it awaits `settle` and then asks `stillSaving`, and stops without committing when that answers false. `sameFile(a, b)` answers whether two handles name the same file, through the handle's `isSameEntry`; a check that throws counts as the same file. `fileVersion(handle)` answers `<lastModified>:<size>` from the handle's `stat()` when it has one (the desktop handle) or from `getFile()`, `none` for a missing file and `unknown` for any other failure; on the desktop, `splitpage:stat-file` answers nothing only for `ENOENT` and rejects any other failure. When settling throws after the writable is acquired, `writeToHandle` aborts the writable before it rethrows. If `close()` resolves `{ lastModified }` the writer uses that and does not call `getFile()`; otherwise it reads `getFile()` once.
- **The desktop shim.** `makeDesktopHandle` (`src/adapters/desktop/desktop-handle.ts`, through the desktop port) resolves `close()` with the `lastModified` that `splitpage:write-file` answered (main stats the file right after `atomicWrite`, which writes a temp file, fsyncs and closes it, then renames it over the document), so on the desktop the baseline timestamp is the write's own and the second read is gone (F8). A missing or non-finite stamp falls back to `getFile()`. If that stat fails after the rename, `splitpage:write-file` still resolves, with `size` and no `lastModified` (`writeFileEntry` in `desktop/file-service.ts`), so the save counts as written and the shim reads the stamp back with `getFile()`; only a failure up to and including the rename rejects. Main still has a short window between the atomic write and its stat in which another writer's change would be stamped as ours (in the `getFile()` fallback the window runs until that read).
- **Stamps on the capture.** `writeDoc` sets the Save controls busy (since 6.5 it repairs no records first; save preparation is read-only), and captures with `captureExportDocument({ docId: fork, stamp: { rev + 1, lastEditedBy, lastEditedAt } })`. The new `rev` and the last-edited stamps go on the captured copy, so the bytes carry them without any change to the live document. Then it picks or reuses a target, checks the file's conflict marker against the home captured at the start (unless forced), builds the bytes, and writes.
- **Confirming.** Right after the write lands (the handle's `close()`, or a delivered download), `writeDoc` reports it with `job.landed(landedSave(...))`, and the coordinator decides (section 4, "The completion decision"). `confirmWrite` is the current step, so it runs only for a landed write the coordinator decided current, right after the coordinator advanced the confirmed generation. The steps are the save completion owner's (`createSaveCompletion` in `application/save/save-completion.ts`, built by `mountFileSaving` from the same ports), which also holds `adoptSavedCopyDocId`. It gives the live document its `rev` and stamps, sets the baseline, the home's `diskBase` and `lastModified` (cleared when the write's stamp is unknown, because `close()` answered none and the read-back failed, so the next Save skips the disk check instead of comparing against the old time; that one Save cannot see a change made on disk in between, or that the file was moved or deleted, and the next stamped write restores the check), the forked id and `docIdWrittenOut`, and clears the dirty flag. No failure, cancel, conflict or build-error path writes to the live document, so a save whose document was replaced mid-write changes nothing in the replacement (F1, F1-abort, F1-dialog, F2-other). A picker save keeps the picked file to itself until it lands. The current step first publishes it as the home (`setHome`, then `job.moved()`), then runs `confirmWrite`; the recent-files entry is remembered after that, only while the published home is still current. Until then every reader of the home sees the old one: the header and the Saved indicator, autosave (which also waits while any save runs), the conflict check of a later Save, drafts, and the desktop file id sent to main. Title naming reads the picked name from the capture.
- **A write that landed but is no longer owned.** A dirty untitled capture that lands after replacement shows “Saved the previous script to …”. Its result names the actual file for the coordinator's late-save report. The coordinator decides the save obsolete, with no acknowledgement. The obsolete step copies a forked copy's history after any landed write (suite 22). The id and `docIdWrittenOut` change only in the current step.
- **A displaced write never lands on the open file, or on one changed since it was chosen.** A dirty untitled capture reads the picked file's fingerprint (`files.fingerprint`, `fileFingerprint` in `adapters/files/file-target.ts`: the time and size of `fileVersion` plus a SHA-256 of the file's content, or none when it does not exist yet; time and size by path through `splitpage:stat-file` on the desktop) as soon as the picker answers. Only this provisional first-Save path reads a fingerprint; ordinary saves keep the time-only conflict check. Before each commit step of a displaced capture (after the pick, after the assets, after the files question, after `createWritable` and after `write`, and before a write error is reported), the writer reads the fingerprint again and compares the picked handle with the current home's handle through `files.same`, then checks synchronously right before committing. A read that answers `unknown` is tried once more, and two failed reads never count as unchanged. These checks stop as soon as the save's coordinator is stopped. When the picked file is the one open now, or its fingerprint changed (or cannot be read twice running), the write stops before it commits, and the captured text goes to the owner of refused texts (next point). A file that existed with older content when it was picked is still replaced, as choosing it in the picker asks; only a change after the pick refuses. A close already under way cannot be stopped: it lands, and the reopened file's next Save waits for it and then reports the change on disk. On the desktop, `isSameEntry` asks main (`splitpage:same-file`) whether two file ids were registered for the same path, because main mints a new id each time a file is opened. Main compares the two paths and then their real paths, so the same file reached through a directory junction or a link counts as the same; a path whose real path cannot be read is compared as given.
- **A refused first Save's text stays within reach.** `application/recovery/not-saved-copies.ts` keeps the text the point above refused. The writer hands it the capture from before the file named it, under the id the script had when the Save started, also when a Save As had already minted a new one, so the text never carries the title of the file it was not saved to and stays with its script's earlier versions.
  - **A displaced first Save that fails (#2335)** hands its text over the same way: when the write throws, when the file cannot be prepared, and when there is no picker and the script was replaced before the download. The notice says what went wrong and replaces the “Could not save” toast, which would read as if it were about the script on screen. While a shared script is open the Save ends without a word: joining it already offered the text (below), and a script you shared yourself is still on screen, with nothing to offer. A text that was already opened, discarded or saved is not offered a second time when its own Save then fails: a short notice names the text and says what went wrong, and nothing more is stored (`dealtWith` in `not-saved-copies.ts`, until that script is replaced again).
  - **Keeping.** Version history stores it under that id, as “Not saved to <file>” (“Not saved to a file” for a download), never under the open script. Once the version is stored in a history that outlasts the window, a small record goes to `localStorage`: one key per text (`splitpage-not-saved-copy:<docId>/<versionId>`) with the ids, the file name and the time. Browser tabs, desktop tabs and windows share that storage. Only then does the sticky warning say the text is kept. If the version or the record could not be stored, the warning says so and opens the text from memory only.
  - **The notice.** It names the file and the reason and offers **Open as a new script** and **Discard**. Dismissing it keeps the record and stays quiet while that window is open. A later start of a tab or window offers each recorded text that no open window holds again, oldest first, until it is opened or discarded (Several windows, below). Those offers name each script by title or first words as well as the file, so several texts for one file can be told apart. From three notices on, the list takes at most the height of the window and scrolls (`#toast-host` in `src/styles/components.css`). It follows the newest notice until you scroll it back up, and follows again once you scroll to its end (`refresh` in `features/notices/toasts.ts`). It shows no scroll bar, because presses beside the notices go through to the script.
  - **Discard** removes the record and nothing else: the stored version stays.
  - **Opening** goes through the document entry check (a shared session is left first), then the drafts owner's unsaved-copy path (`openUnsavedCopy` in `application/recovery/drafts.ts`, the same detached `transitions.recover` a recovered draft uses). The script that was open is kept as “Before opening the script not saved to <file>” in its own Version history and, through `carry` (section 3), in the arriving copy's. The text arrives as a new unsaved script with a new id and no file, the history of its old id is copied to it, and no autosave is armed, so on the desktop its crash draft starts like any other unsaved script's. Then the record is removed. An open that is refused or throws keeps the record and shows the offer again.
  - **Several windows.** One window offers a text at a time. The window that writes a record, or that offers it after a start, holds a Web Lock named by the record's key, and a start skips every record whose lock another window holds. The lock ends with its page, also after a crash, so the next start takes the offer over. On the desktop, closing a window therefore also closes its tabs' pages (`closeTabPage` in `desktop/main.ts`). A window lets the lock go when the text is opened or discarded, and when it could not read the text. Without Web Locks a start offers every record. Opening or discarding in one window takes the offer down in the others through the `storage` event, and an offer whose record is gone opens nothing and says the text was already opened or discarded.
  - **A version that is gone** (no longer listed, or read but broken) is reported once and its record dropped. When Version history cannot be listed, still lists the version but cannot read it, or reports damaged entries, the record waits for a later start.
- **A script with no file stays within reach (#2336, #2340).** The same owner hears every replacement through the `leaving` port, or through `joining` when a shared script takes the place, because a never-saved script's id is opened by nothing else. However many replacements follow, its text is in the open script's Version history, on offer in a notice, or both.
  - **What counts.** The outgoing script has never been written to a file, holds something (`hasWriting` in `application/recovery/kept-writing.ts`: words, a picture, a comment, a heading, a Production or B-roll entry, a packaging title or thumbnail), and differs from what the writer got (`mergeBase()`, compared by `sameWriting`). An imported document, a starter and the demo have themselves as the base; so does the copy a shared script leaves behind after Leave. A pasted script has none, and neither has the copy that Stop sharing leaves when no file copy was written, because the shared script is gone. Marks the app sets on opening the Writer or on undo do not count.
  - **Quiet, then due.** When the arriving script carries the text in its own Version history (`carry`) and both snapshots and the record are stored, nothing is shown. The offer appears at the next replacement, whatever that is, also of a blank script. Without a carried copy (an open, an import, the start page) it appears at once. It always names its script by title or first words, cut to 40 characters, because several can be on screen together.
  - **Joining or reopening a shared script (#2353)** replaces the script without the document transitions, so it has its own step, `joining`. The version is stored before the swap (`keepOutgoing` in `src/bootstrap/wiring/shared-session.ts`, called while the standalone session still runs), because Version history is refused once the shared session does. The record is written and the notice shown only once the script is really gone from the screen (`tellReplaced` in `shared-entry.ts`), together with any text that was still quiet. That is when the entry succeeded, and also when it failed but left a copy of the shared script on screen, because the session closed during the entry and already held words of its own. That copy has no file and is unsaved, like one left by Leave. An entry that fails and puts the script back writes no record and shows no offer; at most a version stays under the script's own id. A script that comes back unsaved is marked so without counting a change (`markUnsaved()`, section 4), so a first Save still under way confirms it. Nothing is offered when you share the script on screen, or when the shared script holds the same writing, because the text is still there. The unsaved changes of a script that has a file are stored as a version under its own id, without an offer.
  - **The record** is the one a refused Save uses, without a file name. A script id has one record, pointing at its newest text. A refused Save of a script already kept this way takes over its record and notice and names the file; the text on offer is the later one.
  - **Not stored.** When the version or the record could not be stored, or history lasts only as long as the window, the notice appears at once, says the text could not be kept, and opens it from memory. When only the carried copy failed, the ordinary offer appears at once.
  - **Settled by a Save.** `landedSave` tells the owner which script and change count landed, for a current and for an obsolete landing. That drops the offer of exactly that text. It also drops the offer of a text that was carried into the saved script when it replaced it, but only in the window where that happened, only under the id the script had then, and only once the carried copy is known to be stored in a history that outlasts the window; a Save that lands earlier is remembered and decided then. A carrying script that was itself opened again from its notice (it has a new id), or that came back from its draft at a later start, is not recognised: its Save leaves the offer, and the text stays reachable both ways until it is opened or discarded. Words typed after the capture change the count, so their offer stays. With nothing kept the call looks at an empty map.
  - **Other windows.** The lock above is taken as the record is written, so a second tab leaves alone a text the first has not offered yet. A start drops the record of the script it has open.
  - Nothing here runs on a keystroke, and no replacement waits for it. Tests: `src/test/m4-matrix-never-saved.test.mjs` (both engines), `tests/application/recovery/not-saved-copies.test.ts`, `tests/application/recovery/kept-writing.test.ts`.
- **An obsolete in-place save.** When an ordinary save wrote the same home record that a history restore kept, the obsolete step can record the write's `lastModified` and `diskBase` on that home. This requires the coordinator to be running and the session to permit save destinations. Before reporting the landing, `writeCaptured` calls `holdsWrite` in `adapters/files/file-target.ts` through the `files.holds` port. It reads the file again and requires a known, matching timestamp and an exact match between the decoded `File.text()` and the text written. A UTF-8 byte order mark makes no difference to the decoded text. A missing timestamp, even zero, or different text leaves the home as it was. The next Save still checks the disk for an outside change (matrix F2-restore-outside, F2-restore-unstamped, F2-restore-zero-stamp). A current save skips this extra read. An obsolete in-place save confirms no baseline, rev, id or clean state (F2-restore).
- **One tab per picked file (desktop).** Main keeps the files that a script save dialog chose and whose save has not settled yet (`createSavePicks` in `desktop/save-picks.ts`, used by `splitpage:save-file-dialog` in `desktop/ipc-files.ts`), for every tab of every window. A pick from any other tab of a file held there, by a script's Save or Save As dialog or by an export's, is refused with a warning that names the file (“<file> is being saved from another tab.”), and the dialog answers nothing, so the renderer sees a cancelled picker: the script stays open and unsaved with its text, and Save can pick another file. The tab that holds the pick may pick the file again. The dialog where a shared script chooses its file copy (`fileCopies.write` in `desktop/main.ts`) does not check the held picks. The writer lets the pick go once its save settles, whatever the outcome: `writeCaptured` calls `files.release` with the picked handle in its `finally`, which sends `splitpage:release-save-pick` with the file id (the browser has no such registry, and its handles ignore it). That call comes before the text of a refused save is kept, so an error there cannot leave the file held. A landed save releases after its current step published the home, and that publication has already sent the tab's new file id to main, which handles one page's messages in order, so another tab that picks the file next is refused because the file is open. A displaced first Save lands without opening its file anywhere, so a pick whose path was still being checked when that save let go is refused too: `claim` compares with the picks held before its check as well as after it. Main also lets go of every pick of a tab when the tab or its window closes, when its page crashes or exits, and when it navigates or reloads; a pick whose dialog answers after its page went is never kept. If main is still running a `splitpage:write-file` for the pick at that moment, the file stays held, for every tab, until that write settles, whether it lands, fails or is refused (`whileWriting`). Only the tab that holds a pick can release it.
  - **A save in place** is held the same way for as long as it runs, because its tab can open another script meanwhile and no longer has the file open. `writeCaptured` calls `files.hold` before it reads anything, which sends `splitpage:hold-save-file`; main handles one page's messages in order, so the hold is there before the tab can report another script. The same `finally` releases it.
  - **Opening a held file** from another tab is refused with a notice (`routeOpenPath` in `desktop/main.ts`): “<file> is being saved from another tab.”, with the advice to open it again once that save is done. No tab changes and nothing is read. The tab that runs the save may open the file in itself, where the writer's own check covers it; when the file would open in a new tab instead, the notice says “this tab”.
  - **Which paths are one file.** `createFileKeys` in `desktop/file-service.ts` is the one comparison, used by the held files, by the lookup of the tab that has a file open (`tabOnFile` in `desktop/tab-registry.ts`), by `splitpage:same-file` and by a new shared file copy. Two paths are the same file when their path keys match, or when either key matches the other's real path. A file that does not exist yet compares by its folder's real path. The real path is read when a file is opened, restored or taken with a draft, right after the `stat` that reached it, when it is picked or has just been written, and before a shared script's file copy is written. It is then remembered, so finding a tab reads nothing more. A pick waits at most one second for it. A path whose real path cannot be read compares as written. A link that is pointed somewhere else while its file is open is known by its old target until the file is opened, picked or saved again.
  - **Letter case.** Windows ignores case in every path. On macOS two names that do not exist yet and differ only by case count as one file, because a usual macOS disk would keep one file for both. A file that exists is compared by the name the disk gives it, so two files that really exist side by side on a case-sensitive disk stay two.
  - Tests: `desktop/test/save-picks.test.mjs`, `desktop/test/file-service.test.mjs`, `desktop/test/tab-registry.test.mjs`, `desktop/test/ipc-files.test.mjs`, `desktop/test/draft-take.test.mjs`, `desktop/test/lifecycle-order.test.mjs`, `tests/application/file-saving.test.ts` and the desktop cases in `src/test/m4-matrix-files.test.mjs` about main's held files.
- **Results.** The writer returns `saved`, `cancelled`, `failed` or a conflict refusal. A picked write that lands after replacement reports the file's identity for the obsolete notice.
- **Pictures left out.** When some pictures were not available, the writer shows `warnImagesLeftOut` through the notices port (`src/bootstrap/wiring/effects-owner.ts`, wording in `src/application/export/diagnostics.ts`); exports build the same text from their diagnostics. `buildFileData` returns its warnings instead of showing them, and each caller shows them after its own save has succeeded, because a notice shown earlier times out behind the save dialog. A cancelled or failed save shows none of them.

### First-save title and version (I-32)

`core/document/file-title.ts` derives naming only for a picked handle. An
unwritten document with an empty, Untitled or Untitled Script title and no
`user` provenance can take the filename stem as its title. A terminal
case-insensitive `v` plus digits becomes `titleVersion` only after a space,
underscore or hyphen, which is removed from the title. Glued endings such as
`Rev2` and `Headsetv3` stay in the title without a tag. A filename consisting
only of a version supplies no title and makes no naming change.

`writeDoc` still captures the document before its first await. After a
desktop dialog or browser picker answers, it replaces only that capture's
naming fields; assets and content remain the initial snapshot. The same
capture feeds the serialized bytes and saved baseline. Download-only
browsers make no naming change: the app never sees the final name.

The accepted landing in `createSaveCompletion` records the baseline, landed
file metadata and saved-copy identity before running `fileTitleCommand`, so
a throwing naming listener cannot leave a stale disk timestamp. It runs the command to
apply title, tag and provenance as one undoable edit, provided those fields
still match the initial capture. An intervening title edit wins. Failed,
cancelled and obsolete saves run no naming command. Completion confirms only
the captured change count plus its one naming edit, and only when naming
succeeded. Earlier edits and edits made by completion listeners stay dirty.
Undo restores the prior naming fields and dirties the document without
retargeting its file.

`titleCommand` records `titleOrigin: "user"` on an explicit title change.
Save As keeps the title and updates or removes the version only while the
origin is `file`; user titles and their tags remain unchanged. Ordinary
saves do not re-read the filename to change the tag. Old files have neither
optional field, and opening them does not derive naming from their path.

Coverage: `src/test/file-title-app.test.mjs`, the file-saving and title
application tests, core filename and merge tests, browser
`405-first-save-title.txt`, and desktop smoke's `first-save title and version`.

### Deprecated: import save-back

Switched off on 2026-10-30 (Adam); the code is kept, and whether to remove it is a later decision. An import (`loadFileIntoEditor`) now opens with `NO_DESTINATION`, like a new untitled script: Save asks where to keep it with the usual choices, autosave has nowhere to write, and Splitpage never writes to the imported file. A `.docx`, `.txt` or `.csv` is made with Export. What was removed is only the way in: the `save-back` action (`features/file-menu/actions.ts`, registered by `bootstrap/actions.ts`), its File menu item and paint (`page.html`, `features/file-menu/local-files.ts`), the command menu's place for it, the desktop menu's Save to file (`desktop/main.ts`) and the conflict dialog's import overwrite (`features/file-menu/mount.ts`). What stays, unused: `saveBackToFile`, `writeBackToFile` and `importSaveDestination` (`application/save/import-saving.ts`, wired in `bootstrap/wiring/local-files.ts`), the `writeback` and `writebackForce` kinds, the import completion (`save-completion.ts`), the `import` home kind and its fields (`application/location/document-location.ts`), the reload-from-disk branch for an import home, and a draft's `import` origin. Home records are not stored. Old data that names an imported file loads as before without one: a recent-file entry for it opens it as a new import, and a desktop draft whose origin is an import restores as an untitled copy. The owner tests (`tests/application/import-saving.test.ts`, the I-cases in `src/test/m4-matrix-files.test.mjs`) set an import home directly and keep testing the owner. `src/test/import-no-write-back-app.test.mjs` pins the switched-off behaviour.

### Import writeback (4.12)

An imported file (`.md`, `.txt` and the like) saves back to its source through the coordinator, on the import destination's own queue.

- `saveBackToFile(opts)` requests `writeback` (or `writebackForce`). The request carries the import home it was made for (`target`, an optional field of `LegacySaveRequest`). The kinds never join.
- `writeBackToFile(job)` is the writer: it builds the bytes with `buildFileData` (captured at its start), checks the conflict marker, writes in place or falls back to a download through `deliverFile`, and answers saved, failed, cancelled or refused; a file changed on disk is a refusal carrying an `import` conflict ("File conflicts" above). It refuses (`IMPORT_REPLACED`) unless the import named by `target` is still the open one and `job.owns()` still holds, checked before the build, after it and after the conflict check. Without that, a writeback queued behind another would write the new document into a different file once another import had replaced the first while it waited.
- After an acknowledged outcome the import home reads saved from `unsavedFor(imported)`, not from a blanket clear. That step, and recording the file's new `lastModified` and `size` once the write lands (or, when the file can't be read back, the stamp `close()` answered, else no stamp, so the next writeback isn't refused for the app's own write), are the import completion's (`createImportCompletion` in `application/save/save-completion.ts`); opening a project file (confirm clean) and opening an import (clear its dirty flag) are the adoption completion's (`createAdoptionCompletion`, same file), called from `application/transitions/local-files.ts` at the same points as before. The download fallback still counts as the import's save. The Save button shows its busy state while a writeback runs, because the coordinator reports it running.
- The bytes are the document as it stood when the writeback began, for every import format, including while the pictures are being loaded (5.1's capture; I3, M5 5.3, reads the stored `.txt`, `.md`, `.csv` and `.docx`).
- The deprecated path still reads the file a second time after writing (`close()` then `getFile()`). AQ-29's proposed optimization no longer applies: #982 switched off import save-back. Removing the kept code needs a separate owner decision.

### Merges

- **`applyMerge`.** The merge step is TypeScript: theirs, mine and base enter through `mergeIncoming` (`merge-incoming.ts`) and the merged `ValidatedDocument` goes to `session.absorbMerged`, which does not run entry a second time (#415; the skipped second migration measured 18.3 ms median on the long demo against 23.6 ms in #384). Since L3h PR 5 the merge is one owner, `createDocumentMerge` (`src/application/session/document-merge.ts`): `states` (core's `mergeStates` with the legacy ports), `apply` (`applyIncomingMerge`) and `report` (the banner, the absorbed-dirty mark and the autosave nudge or pause, which `reportMerge` in `bootstrap/wiring/document-merge.ts` did). `src/bootstrap/wiring/document-merge.ts` holds it, built by the wiring's `merge` step from `sessionMergePorts()` (`src/bootstrap/wiring/session-merge.ts`, over the session merge owner `application/session/session-merge.ts`: snapshots, adoption, undo arming and `setBaseState`), and callers use `applyMerge`, `mergeStates` and `reportMerge` from that module. The banner installs itself there (`installMergeBanner`).

### Autosave

The autosave entry points are in `save-owners.ts`: `autoSaveTarget()` asks the destination that would take an `autosave` request at the current place, `scheduleAutoSave`, `queueAutoSave`, `flushAutoSave`, `haltAutoSave`, `resumeAutoSave`, `setAutoSaveEnabled` and `toggleAutoSave` work the policy with that target. An `autosave` request is refused unless the policy allows that destination's target and there are unsaved changes; otherwise the destination writes it as an automatic save.

## 6. Capture (4.6)

Browser PDF actions use the same capture and held-asset contract through
`features/file-menu/browser-pdf.ts` and the registry's `printPage` providers.
They open a print dialog, whose result is never a file-save acknowledgement.
Desktop PDF actions print the same pages through
`features/file-menu/desktop-pdf.ts` and deliver the PDF file; all non-PDF
exports retain byte building and file delivery. The PDF exporters have no byte
builder (P5). See [print-layout.md](print-layout.md#browser-print-workflow-p4)
for capture, cleanup and browser PDF metadata limits.

`captureExportDocument(opts)` (`application/save/export-kit.ts`, over `application/save/capture.ts`) reads the session once, synchronously, and returns a frozen `ExportDocument`: the document, the capture time, and core's production index, comment numbers and b-roll entries. It carries no handle or path, and no picture bytes: pictures are content hashes. `opts.docId` stamps a different id on the capture, which is how Save As writes a forked id without changing the live document yet. It throws when there is no document. The wiring supplies its typed ports (`src/bootstrap/wiring/export-capture.ts`), and callers reach the owner through it.

The exporters take it: `buildSplitpageFile` and `buildMarkdownProject` (`src/adapters/formats/project-file.ts`, over the project file services the wiring installs; L3h PR 4), `standaloneHtmlFor`, the CSV, DOCX and XLSX builders, the PDF print pages and the export dialog, and `exportFacts`. `exportDocumentOf(state)` builds the same shape from a given state; the project file services (`application/save/project-files.ts`) use it when asked to build a file from a state they are given.

`writeDoc` captures before its first `await`, so the file's bytes are the document as it stood when the save started. `opts.stamp` (4.11) lays the next `rev` and the last-edited stamps on the capture, like `opts.docId`, so the bytes carry them while the live document keeps its own until `confirmWrite`. `buildFileData` (used by import writeback and the export dialog) builds one export request before its first `await` (5.1, `exportRequest` in `features/file-menu/local-files.ts`): the capture, the resolved options (stage directions, the b-roll view, the image-bundle choice) and the asset request; the capture itself carries the clock setting (`clockMode`). Providers come from the format registry (registered by `src/bootstrap/wiring/exporters.ts`, milestone-5.md step 4) and are called with the document, the options, the held assets and the ports they need. The writers decode cells through the export services (`src/application/export/services.ts`): the cached cell reader, the inert-body parser, the decoder, the Markdown and plain-text projections, the production readers and the cache seal, which the wiring's `export services` step builds from the legacy rich-text objects and starts before the registry. The writers read nothing else: no stored preference, panel state or live row.

**Assets (5.1).** The asset request (`src/application/export/assets.ts`) is the capture's picture hashes. `loadExportAssets` resolves the request once (`ensureBytes`) into a frozen asset map, `picture(sha)` and `missing`; every writer takes its pictures from the map, and a picture missing from it is left out as before (the HTML export's warning counts `missing`). The PDF print pages embed the map's raster bytes (`printPicture`, `src/adapters/formats/print-page.ts`).

**Dates (5.1).** An export's date is the local calendar day of the capture time, at midnight (`exportDay`). A desktop PDF's `/CreationDate` and `/ModDate` (`pinPdfDay`), the `.docx` and `.xlsx` `docProps` dates, the printed dates of the packing and shot lists, and every ZIP entry (DOS time 0, the captured day's date) come from it, so an export captured before midnight and written after keeps its day (INV-60). `zipWrite` with no day writes 1980-01-01, never the clock.

## 7. Restore and adoption (4.17, 4.18)

Shared scripts use the relay's [version history](../collaboration/native-adapter-design.md#relay-version-history-stage-4-part-11a).
Each successful relay store commits the full live state and its changed Yjs snapshot in one transaction.
Local recovery keeps pending edits in the existing replica and syncs them through the normal connection.
History uses a fresh relay download because a retained local copy may already have discarded deleted content.
The live editing and sync paths accept retained history without applying an encoded document size ceiling.

Restoring recovered work never saves it (INV-40, INV-41, INV-51), and a restore that finishes late changes nothing.

- **Entry points.** A file draft's applied branch goes through `transitions.restore` after `adoptProjectState` has opened the file, so the baseline stays the file's and is written once, by the open. An unsaved copy of a file, import or untitled draft is a detached `transitions.recover`: it mints the new id and the history copy uses `forkedFrom`. A leftover desktop draft whose origin was a server document is restored the same way, as an untitled unsaved copy with all its content. A history version is `transitions.restore({ raw })`. A restored draft schedules no save: the session's save effect (`application/save/session-effects.ts`) arms no autosave for a `recovery` settle, and the merges decide their own (they queue an autosave or halt it). So a restored draft reaches the file with the user's next edit or Save (T5, T6).
- **One exception to "restoring never saves".** It is deliberate. Restoring a history version is a version the user chose, not recovered work: `restoreSnapshot` (`application/session/session-merge.ts`) calls `queueAutoSave()` after a restore unless the caller passed `opts.local`. INV-41 is about drafts. A restore itself leaves the destination's confirmed generation as it was.
- **Ownership.** `captureRestore` and `stillRestoring`, exported by `recovery-owners.ts`, are the operation context's `captureOperation` and `stillOwns`. `restoreFileDraft` captures before its first `await` and checks after the read and the parse; `restoreSnapshot` (history) checks after each `await`, in place of the old id comparison (K1, H1).
- **A late restore.** When a file-draft restore no longer owns the document, it changes nothing, shows "Another script was opened while the changes from the last session were being restored — they have been kept for the next launch." and returns the outcome `kept`. A late history restore answers "changed". On the desktop, main's `splitpage:draft-restore-done` handler maps the outcome through `restoreDoneAction` (`desktop/drafts.ts`): `failed` keeps the draft and opens the tab's file (the draft is unreadable); `kept` keeps the draft and drops the tab's pending file open (it would otherwise be opened over the script the user just opened); anything else releases the draft. There is no preload or IPC change.
- **The kept draft's lifetime.** It stays held for the rest of the session, so the new script's own draft writes are refused (`HELD`) and crash recovery shows as paused. It survives a normal close. If the user closes the tab or quits and answers "Don't save" for the new script, `discardForUserDecision` deletes the tab's folder, the kept draft included (the same as the unreadable-draft path), so "kept for the next launch" holds unless the user then discards the new script.
- **The pristine check (#483, T3).** `neverWrittenOut(doc)` (`pristine.ts`) is true when there is no revision and the editor name is empty once trimmed. `loadInitialState` applies it to the raw state data and then to the migrated document, and the resume check in `openInitialDocument` (`src/bootstrap/startup/initial-document.ts`) applies it to the loaded document, so a whitespace-only name no longer makes the two disagree.
- **Capture scheduling (B4b).** `capture-schedule.ts` owns the quiet timers (1.5 s idle, 5 s maximum, 15 s for large documents), the pending flag and the retry backoff (5 s doubling to 60 s). A refused write cancels the quiet timers a change armed while it was in flight, and a quiet timer never captures while a retry is armed. The drafts owner (`application/recovery/drafts.ts`) keeps the capture and the write and calls the schedule.
- **Draft writes.** The drafts owner numbers each write and each discard from one sequence. Main (`desktop/drafts.ts`) refuses a write or discard older than the last one it took (`STALE_SEQ`), so a late write never replaces a newer draft and a discard removes only what came before it.
- **No browser drafts.** Drafts are desktop-only. The browser keeps none: its draft store, writer and Web Lock were removed with the server-document leftovers.
- **The merge branch.** The merge branch of `restoreFileDraft` (`applyStashedWork` in `src/bootstrap/wiring/recovery-owners.ts`, built by `createStashedWork` in `src/application/recovery/stashed-work.ts` over the conflict stash and the merge port that `src/bootstrap/main.ts` passes with the recovery ports) stores its undo point ("Before merging your unsaved changes", the file as read) and the "Your unsaved changes, recovered" snapshot through the history port, and awaits the undo point before it opens the file. Only then does it open the file and merge, in the same task, passing the stored ticket as `undoPointKept`, so nothing can be typed into the file before the merge lands (matrix cases K1c to K1f). If the document was replaced during the wait, or anything was typed into it, the file is not opened and the draft is kept for the next launch (K1b, K1g). When typing interrupted the restore, the desktop gives the active tab a fresh draft slot. The original slot remains available to session restore alongside the active tab's own draft (K1h).

## 8. Known gaps and exceptions

Things the code does today that the plan says will change, or that a reader would not guess. Each is either a deliberate scope limit of milestone 4 or a note carried to milestone 6.

- **Save completion: the coordinator decides, the completion owner holds the steps.** The completion steps for file saves, import writeback and adoption are in `application/save/save-completion.ts` (#899, #901), and the recovery extraction is done (`application/recovery/`). Since AQ-38 the decision to run a file save's steps is the coordinator's alone: one ownership check per run, when the writer reports the landed write (`job.landed`), which either advances the confirmed generation and runs `confirmWrite` or runs the obsolete step (section 4, "The completion decision"). The obsolete step copies the history of a forked save and can record the verified stamp and disk base on the kept home (section 5). The writer no longer checks `job.owns()` to complete. When the writer answers, the coordinator still checks ownership to word the outcome and the late-save report, but that check acknowledges nothing and runs no step. The shared save control stays a projection. Milestone 5 preserves the boundary: format providers build bytes and report diagnostics and never acknowledge a save, adopt a document or retarget a destination.
- **Deprecated import writeback keeps its own timing.** It is unreachable since 2026-10-30, and it was left as it was so its owner tests keep pinning it. It reports no landing: the coordinator decides it when the writer answers. Its landed stamp (`landed`, `landedUnread`) runs inside the writer under its own `stillWritingBack` check, and `saveBackToFile` applies `acknowledged` after an acknowledged outcome. Reviving it would mean moving those steps into a `SaveLanding` first.
- **Completion steps that throw.** The coordinator advances the generation before it runs the current steps, so a step that throws (none is known to) leaves the generation acknowledged; the throw reaches the writer, which reports the save failed as before.
- **The session merge owner is TypeScript.** Snapshots, recovery adoption, undo arming and baseline confirmation are in `application/session/session-merge.ts`; the feature ports carry rendering, chips and toasts. Moved UI routes keep the save, restore and export invariants above: no feature owner writes or acknowledges an export itself, restore keeps its transaction kind and autosave suppression with only the exception of section 7, and an export request keeps one capture before asynchronous preparation.
- **Reopening a file waits for an in-place save still writing to it.** `afterWritesTo` in `application/transitions/local-files.ts` asks `fileWrites.inFlight` (`bootstrap/wiring/ports/saving.ts`) for the in-place saves now running (the file-saving owner marks its job with `writesInPlace`, and the save coordinator lists such jobs in `writingInPlace`) and compares each one's file with the one being opened through `sameFile`. While one is writing there it waits, again if another follows, and then the file is read again (F2, F2-desktop, and `src/test/m4-matrix-reopen.test.mjs` for the cases below, on both engines). Opening any other file does not wait (F2-other).
  - **What is on screen comes first.** The session epoch and the edit count are noted before the wait and compared after it, after the second read and after parsing. If another script took the place of the one on screen, or anything was typed, the open is dropped and a warning says the file was not opened again. `stillOwns` is not used here, because it also compares the home record. When what took its place is this file, opened by another opening that waited for the same save, the open ends without a word. Whether a resumed file needs an undo point is decided right before it is adopted.
  - **The wait shows and ends.** The busy bar says “Waiting for the save to finish…” after its usual short delay. After 15 seconds in all, the open is given up: the live script stays, the pending opening is released (joining a shared script is refused while one is pending), and a warning says to try again. A save that finishes later opens nothing.
  - **A failed save or a failed read opens nothing.** If the save of the script on screen fails during the wait, that script stays with its unsaved text. If the save landed and the file cannot be read again, “Could not read …” is shown and the script stays. A save refused as a conflict during the wait does not stop the open.
  - **What it does not see.** A save running in another tab or window: `writingInPlace` lists this window's saves only, so the file is opened as it is on disk at that moment. A picked first Save or Save As, which keeps its own checks and refuses the write if its file was reopened (section 5). File > Open, the resume banner and a reload also look for a running save before their first read; a recent file, a dropped file or a file the desktop hands over is read first, so a save that finishes during that one read is missed.
- **Web file destinations are keyed by handle identity.** The same file picked a second time gives a different handle object, hence a different queue and a separate confirmed generation. Desktop files are keyed by their desktop id.
- **What a displaced first Save cannot see.** Its file's fingerprint is first read when the picker answers, so a change made while the picker was open, or between its answer and that read, is not seen. A change that keeps the time and size is seen through the content hash, but one landing between the last check and the commit is not: closing that window would need an operating-system lock on the file, which neither the browser's file handles nor the desktop's atomic write take. Each check of a displaced save reads the whole file again, which for a 50 MB file is about 40 ms of hashing on top of the read (500 ms where the page has no Web Crypto). File ids are not tied to a window: `splitpage:same-file`, like the read, write and stat channels, resolves any id main has registered. Desktop queues are still keyed by file id, so a reopened desktop file's Save does not wait behind a displaced write of the same path; the write refuses instead.
- **The autosave policy owns its state; the file destination's autosave decisions are in the file-saving owner.** `autoSaveWhere` and `autoSaveMay` (`autosave.ts`) are pure: where autosave writes (only a picked file; never a downloaded copy or an `.html` project) and whether it may run. `createAutoSavePolicy` (`autosave.ts`) holds the on/off switch, the halt reason, the idle and maximum timers (through a timer port) and the timing; `save-owners.ts` builds it with the coordinator in the `saves` wiring step and stops it with it, and `autoSavePolicy()` reads it. It announces `enabled` and `halt` changes through its `changed` port. `autoSaveTarget`, `scheduleAutoSave`, `flushAutoSave`, `haltAutoSave` and `toggleAutoSave` are in `src/bootstrap/wiring/save-owners.ts` and ask the policy. The file destination's autosave target and the File menu's autosave item (`updateAutoSaveMenu`, which reads the policy and the menu item through the owner's ports) are in `file-saving.ts`; the flush on a window blur or a hidden page is installed by `mountFileSavingFeature`.
- **Shared status.** `saveStatus(input)` (`status.ts`) supplies destination details and saved-time information. `flowSaveStatus(input)` supplies the shared header control in both modes: quiet status, actionable for a new script, Autosave off or a save problem. `features/title/save-status.ts` retains a failed retry problem until a clean confirmation clears it. `dirty`, `busy`, `halted` and `autoSaveOn` come from the coordinator and the autosave policy; `target` is read through the feature's ports (`autoSave.target()`) when the view is built.
- **A landed write with no timestamp skips the next disk check.** When `close()` answers no stamp and the read-back fails, the home's `lastModified` is `null` and `checkFileConflict` returns ok without reading the file (the same choice as import writeback's `landedUnread`). That one Save (and an autosave, which goes through the same check) can overwrite an outside change or recreate a moved file without asking; keeping an existence check while the time is unknown would need a marker other than `null`, and is not done. `src/test/save-unstamped-write-app.test.mjs` pins it. This is the current save only; an out-of-date save that lands on a kept home leaves the old stamp there (section 5).
- **A current save trusts its read-back stamp.** When `close()` answers no stamp, the current step records whatever `getFile()` reads back, so a change another program makes between the close and that read is taken for the app's own write and the next Save writes over it without asking. The out-of-date step verifies the stamp against the decoded file text (section 5).
- **Obsolete saves settle when they finish.** A landed file save names the written file in its notice. The obsolete step copies the history of a forked save and can record the write's stamp and disk base on a kept home after verifying the stamp and decoded text (section 5). Once the check passes, the next Save trusts that timestamp as it would after an ordinary save, so it cannot detect an outside edit that leaves the file's modification timestamp unchanged.
- **Blobs.** `adapters/storage/02c-blobs.ts` delegates to `adapters/storage/blob-store.ts` (4.19). The writers call `ensureBytes` before they write; it does not run under the operation context.
- **App-lifetime subscriptions.** No app module subscribes to the live session; the replacement listener of section 3 is the one app-lifetime hook, and the listeners and observers that live for the whole session are named in `src/test/m4-lifecycle.test.mjs`.

## Local file owner lifetimes

Opening, resume and reload continuations belong to the owner that began them. Stopping that owner retires pending reads and decoding, ends its busy indicators and prevents later adoption, confirmation or handle persistence. Import write-back checks both its owner lifetime and save job ownership after asynchronous work. A retired write aborts an acquired writable when supported; a buffered desktop writable is left unclosed so it cannot commit. A close already in progress cannot be undone, but its retired continuation does not update metadata or report completion. File menu controls, conflict timers and pending exports belong to their originating mount and cannot use a replacement mount's ports. Disposing an old mount again cannot stop its replacement.
