# Document format and merge rules

What a script stores, how each field merges, and where files, history and settings are kept. The rules numbered INV-N are in [invariants.md](invariants.md).

Section headers (I-31) are an optional `sections` list of
`{ id, name, firstSceneId }` records. They are boundaries anchored to real
beat IDs, never beat rows. Beats before the first boundary belong to automatic Scene A.
The list is absent when empty, so sectionless files retain their old bytes.
Both `.splitpage` and the authoritative Markdown data block carry the list;
the legacy Markdown project table remains unchanged. Migration orders valid
boundaries by beat order and removes invalid, duplicate or orphaned entries.
Names are plain text, limited to 200 code points. See
[sections.md](sections.md) for editing, undo and merge rules.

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
    // a shared script is given no "location": sharing, a pasted beat and a beat put back leave it out.
    // One stored by an older version stays in the shared data and is never shown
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

**A VFX or Music/SFX effect is done once for each place it is tagged, so each repeat has its own item from the start
([#2932](https://github.com/RetroGorilla/splitpage/issues/2932)).** The first mention in the script uses the item with
the plain name. Every later one, whether tagged, typed, labelled with "Tag all" or pasted, gets an item named
`<words> ~<16 characters>` (`tagRepeatName` in `src/core/document/tags.ts`), with the first item's owner, notes and path
and the status `needed`. A mention that is cut and pasted, or moved with its beat, keeps its item. In a shared script the
16 characters come from the first tagged letter's own id, so two people tagging the same words name one item. Two people
who tag a new effect for the first time at the same moment in different places still share its item. A mention in an
archived beat still counts as one, because the beat can come back.

Scripts from before this rule can hold mentions that share one item. Opening them writes nothing. The first change to
one of those places gives it an item of its own, as before. So does a change after a beat was split through a tag.

In a shared script, Undo of a tagging takes the label and leaves the item, because a co-writer may have changed it, or
changed it in an update that has not arrived yet. Tagging the same words again returns to that item, as it does after
its label is removed. In a script with one writer, Undo removes both.

So an item can be left over after Undo, when its words are deleted or its label is removed. The lists hide it
(`withoutSpentPlaces` in `src/core/production/places.ts`) while it is `needed`, holds no unmerged edit, and says nothing
in owner, notes or path that another item of the same words does not say too. Only a repeat's item is ever hidden. An
item with a plain name stays under "Not in the script", since a person may have added it by hand. A repeat's name keeps
60 characters of the words, so an item whose words may have been cut is never hidden either.

Deleting an item from a list deletes only that item, because a co-writer may be working on one hidden behind it. So after
"Tag all" and removing every label, one row shows, and deleting it shows the next leftover: Delete may be needed once for
each.

A leftover keeps the details it had. After the other item's file or note changes it no longer says the same, so it shows
under "Not in the script", and tagging its words again returns to the old details. Tests:
`tests/adapters/collab/format4/repeat-own-item.test.ts`, `tests/core/production/places.test.ts`,
`src/test/post-places-app.test.mjs`.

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
[saving.md](saving.md#first-save-title-and-version-i-32) for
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
changed one of its texts, or a packaging title, thumbnail name, thumbnail
note or description text (`packaging.publish`), theirs is live and mine is an "Unmerged edit" comment, as for a beat's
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

**An archived beat in Format 4** has `b:<id>/archived` set to `true`; `false` and a missing key both mean that it is
not archived. A restore writes `false` instead of deleting the key: if a deleted key is set again, that second set is
undone and a new edit then clears the redo list, Yjs can no longer undo the deletion.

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
  not name an unstored blob persists `refsIn` first (INV-52).
- The crash stash (`splitpage-conflict-stash`) names pictures by
  ref too, and carries `blobs: {sha: data URI}` for any the durable store
  does not hold yet; `acceptStash()` interns them on the way back in.

**`docId`** (`src/core/document/ids.ts`, frozen `sha256Hex`/`deriveDocId`) is
minted by `migrateRows()`, carried through `mergeStates()` via
`mergedDocId()`, derived deterministically for legacy files with none.
Never in the seed, `#state-data`, or Standalone HTML export. Join key for
per-document history, drafts, duplicate-tab detection. See INV-35 to INV-37.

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
backend (`desktop/history-fs-backend.ts`), with `src/adapters/storage/history-backends.ts`'s `desktopHistoryBackend` a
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
See [testing.md](testing.md) for the release-name scan and test setup.

**Crash-safe drafts** (`desktop/drafts.ts`): a `stateJson` full `state`
object plus a separate `DraftHeader` (never document fields) — not document
schema. Desktop only, one per tab, for every kind of document; the browser
keeps none. **`desktop-state.json` v2**: no document content and no docId, just
windows/bounds/tabs/each tab's *source*/`lastKnownTitle` — a launch recipe,
not a backup. See [desktop-build.md](desktop-build.md).

**The two file formats**, both through the format codecs in `src/adapters/formats/`, entering state
only via `migrateRows()`: **`.splitpage`** is
`JSON.stringify(inlineStateImages(migrateRows(cloneState(state))), null, 2)`,
no envelope (INV-31). Files carry their pictures inline, as they always have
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
lossy import (INV-32). The table's cells are `htmlToMarkdown()` of the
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
