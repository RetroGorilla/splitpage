# Offline upgrade for joined narration

> **Historical record.** This describes the upgrade tool as it was built for saved format 3. New shares now use [Format 4](native-adapter-design.md#format-4-and-the-f1-hybrid-schema). The app no longer connects a format 3 copy, checks a returning device against an upgraded script or restores a version into one. That code, the converter and the tool in the commands below are removed; what remains reads a copy or a version saved in format 3.

This was an implementation and test path for native saved format 3. Opening an older script did not upgrade it. Deployment and live conversion were outside that change.

## Rehearsal on disposable files

Use Node 24.22.1 and a complete Yjs state update from a test script. A history marker is a V2 encoded snapshot from that script. The output directory must be new.

```sh
node tools/upgrade-joined-script.mjs upgrade sample.yjs trial --history earlier.snapshot --device offline.yjs
node tools/upgrade-joined-script.mjs recover trial/upgraded.yjs second-return --device second-device.yjs
```

Both options on the first command are optional. Repeat `--history` for more cuts. Run the second command with a fresh directory for each later device. Use the same upgraded state for all copies. Independently upgrading each device would introduce unrelated copies of the join units.

The tool reads only the files supplied. It preserves the input in `original.yjs` and writes each supplied history marker verbatim to a numbered file. It writes `upgraded.yjs` last. Discard an incomplete output directory after a failed run and start in a new directory. Keep the original and picture store. Pictures are referenced by hash and their external bytes are outside these state updates.

Before any live conversion, rehearse on a complete offline copy with its history. A concurrent edit can leave a boundary without a beat record or Visual. The old reader can display the nearby text, but the converter refuses that source or history cut. Preserve the original and investigate the missing records before retrying. Do not drop the cut or manufacture a replacement record.

## Returning devices

The tool saves `device.yjs` whenever a matching device is supplied. It checks the document ID and shared birth record before considering its contents. Foreign scripts and unreadable inputs fail without replacing a file.

- **covered** means the pre-upgrade snapshot contains the device update including deletions. Reconstructing the device version from that snapshot must reproduce both its projected content and its encoded state.
- **recover** means the check could not prove coverage. The tool also writes `recovery.splitpage` with the device's visible document and no shared document ID. Opening this file creates a separate editable script. Keep the raw device state for history and data outside the standalone projection. No device update is applied to the upgraded script.
- **absent** means no device was supplied.

## Relay rehearsal and return

Stop the disposable relay before seeding it with the converted state. Start a fresh process afterward. The relay caches each script's format and generation for the lifetime of the process, so replacing stored state while it is running is unsupported. Each conversion records a random ID in `joinGeneration`. Restore preserves it, even across the original upgrade. A format 3 client must present the same ID to synchronize. The relay rejects a different conversion, a missing ID, an older client or a converted client trying to sync with an unconverted script. A read-only invitation snapshot can be fetched before a device knows the ID.

An updated app with an earlier device copy first obtains a read-only snapshot. The app checks coverage before applying any converted state. A covered copy receives the new state, clears its old Undo stack and reconnects. A fresh device can also start from this snapshot. Picture uploads wait for live admission, including when the invitation was fetched before conversion. While waiting, missing pictures display a pending message.

A lost connection during this check retries the read-only snapshot with increasing delays up to 30 seconds. Closing the session or replacing the credential cancels the retry. Access and password changes use the ordinary sign-in flow. A stalled transfer prompts the user to reopen on a better connection.

For unverified edits the app offers `Recovered script.splitpage` through normal file delivery and keeps the original local state offline. The user can export again, including after cancellation, storage failure or edits made while the save prompt was open. A browser can request the download but cannot verify that the user saved it. The app embeds pictures available on the device and preserves references for missing pictures. The offline conversion tool only has the references. Keep the device copy and its picture store until the recovered file and its pictures have been checked.

For rollback keep the format 3 reader and schema 3 admission checks. Disable new writes if necessary. Do not install an earlier reader over upgraded data or reconnect converted devices to the original script. The original and upgraded states are independent after conversion.

## Storage and history

The converter builds a temporary replica with garbage collection off. It retains the source gallery layout in `joinSourceFormat` and records the original snapshot in `joinBaseline`. Each beat has an invisible starting position. Each visible narration separator is stored as UTF-16 units in the existing narration sequence, identified by beat and join occurrence. Old joins without an occurrence get one during the single conversion. Visual separator overrides remain independent.

A displayed separator can be selected, formatted, linked, pasted over or replaced through Find. A join suppressed by an empty member has no units to insert later. If another beat temporarily interrupts the chain above an empty member, the converter keeps the separator hidden until that chain reconnects or a preceding member in the same row gains narration. For example, typing into an originally empty lower beat does not introduce a space before the new text. When a multiline paste splits the upper beat, concurrent typing in the empty lower beat stays with the suffix.

A separator hidden by two interruptions stays hidden until the text on both sides reconnects. A separator already visible at conversion stays with its own join. For example, join `cd`, an empty beat and `ef` as `cd / ef`. Unjoining the empty beat leaves `cd` and ` / ef` because the join before `ef` remains active. The older reader hid that separator. Keeping the editable characters also preserves edits made inside them.

Only the active occurrence displays its separator units. Unjoin hides them and leaves ordinary text in place, including text typed by a peer between units. This retains inactive units in the saved sequence. A repeated join creates a new occurrence. Each start has its own ID registered against the beat in the segment. Undo restores that ID with the marker even when the underlying Yjs item changes. Concurrent splits can each preserve a valid start without overwriting one another. A marker without a matching registration cannot authorize a join. When a split takes separator units into a new beat, its boundary records the displayed occurrences so deleting the source beat leaves those units visible. When a peer independently unjoins and rejoins with a new separator while a split carries the original, both separators survive in text order after the upper words. Hidden occurrences stay hidden. Undo uses the existing Yjs history and roots.

Conversion checks the document, history outline, rows, picture references and reader diagnostics before and after writing, then again after reopening. It reconstructs the original snapshot and each supplied cut from both states. A restore across the format boundary converts the restored temporary state before returning its update. Conversion itself creates no user Undo entry. Restoring within format 3 keeps a boundary without a beat record inactive, even if the later version added the record. A pre-upgrade version missing a required record fails the same validation as direct conversion. Restore refuses that version before replay.

## Writer Visuals on upgraded copies

Assigning a Visual to the first words places a new boundary in the narration sequence. The original beat keeps its identity. When two writers select overlapping prefixes, both Visuals survive. One can be empty. Each new boundary inherits the rank of the member whose text it divides. Ties follow their order in the shared text. The reader keeps the original Visual with its suffix, including when the writer rejoins that suffix to the new Visual and replaces the separator. Explicit beat moves still change rank. Move and heading previews use the same order as the reader. Undoing one assignment puts the surviving Visual on the words its writer selected. A peer's insertion at the beginning stays with those words. Joining the new Visual to the beat above places the separator before those letters, even when they arrived before the Visual boundary in storage. When two writers remove the same beat, Undo of a removal restores its start with the boundary so a surviving remainder can join again.

A selection can span joined members or end inside a separator. Before accepting the Visual, Writer checks the captured range and the displayed narration and Visual again. Splitting a joined beat keeps its Visual on the first half and reads the remaining words from their existing text. The first beat of the new half records which original members kept their Visuals. Later splits inherit that information. Unjoining, moving or removing a later part leaves those Visuals in place. Each part has its own start for rejoining. When all remaining words are deleted, typing resumes after the end of the assigned words. The extra boundaries and ordering metadata belong to the upgraded copy only.

A later join has its own separator. A split that carried an earlier separator keeps only that earlier separator when a writer rejoins the original beat after seeing the split. Replacing the later separator leaves the new words on the same beat, even after Unjoin. When a writer presses Enter inside letters that arrived from a peer ahead of the Visual's boundary, the split marks the start of those letters without copying them. Undoing the Visual deactivates that extra marker. Both Writer and Split preserve a start for the original beat so it can be joined again after Undo. Removing the second half deletes its words while preserving the boundary needed to display the first half's Visual. A second split of an empty member keeps the original source even if the first half is then removed.

After rejoining a Visual to its remainder, Split and Writer Enter can divide the narration again, including when the split deletes selected words. A partial Visual can cover the beginning, middle or end. The reader uses the registered end of the later join to keep its separator or replacement words with the suffix, even when those words precede the Visual in storage. Unjoin hides the separator and leaves replacement words editable. If a writer removes one of the resulting rows, the surviving parts keep their reading order. A displaced join without a matching Visual and cut still refuses a new boundary before any write or Undo entry.

The narration before a rejoined Visual can include the remainder of an earlier Visual assignment when its cut still sits beside the original beat at the same rank. Writer can divide the later Visual or its remainder if the Visual, original beat and cut still form a single ordered chain at the end of the row. If a later assignment empties a chain of joined members between its two cuts, those members stay with their predecessor so they do not appear as an extra blank row.

In `e f g hi`, with a rejoined Visual on `g`, Enter after `g` leaves the complete separator on the lower row with `hi`. A Visual on the whole suffix ` hi` uses the same split. Writer still refuses a new Visual on `e f g` or a cut inside a longer separator. Those edits can expose an old cut or put words on the wrong row after a peer move. If a peer redoes a move of the empty original beat after Enter, its markers stay with the split only while the registered join end and the split's source identify the same cut.

When a Visual covers parts of several beats and the remainder is joined back, a move can give each member a distinct rank. Writer can then split the Visual with Enter if each member still joins directly to its predecessor and the ranks increase from the Visual through the final cut. Tied ranks within that longer chain still block the split. Otherwise a later Visual assignment can leave a blank row between the selected words and the remaining narration.

Moving one of these rows carries its joined words and Visuals together. The reader follows the existing join links when a move exposes the storage order of the other rows. It leaves ambiguous chains alone. When a move into a tied position would disturb the original members of a Visual remainder, the move can leave their ranks alone and advance just the matching cut for that row. The move still checks the complete proposed order before writing ranks. A peer can move a different part of the same divided row and undo that move independently.

Regenerate earlier format 3 rehearsal copies from the preserved original before testing. Earlier trials lack the registered beat starts and cannot reliably rejoin beats.

What still reads format 3 is held by `tests/adapters/collab/native/stored-old-formats.test.ts` (stored scripts), `tests/adapters/collab/native/older-format-copy-app.test.ts` (a device copy in the app), `tests/adapters/collab/native/join-relay.test.ts` (which clients the relay admits to a script it still stores in an older format) and `tests/adapters/collab/format4/upgrade.test.ts` (the upgrade to format 4).
