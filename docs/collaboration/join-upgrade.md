# Offline upgrade for joined narration

This is an implementation and test path for native saved format 3. The shipping creation path still writes the existing format. Opening an older script does not upgrade it. The relay adapter refuses format 3 before connecting. The stored version is independent of the network schema. Deployment and live conversion are outside this change.

## Rehearsal on disposable files

Use Node 24.22.1 and a complete Yjs state update from a test script. A history marker is a V2 encoded snapshot from that script. The output directory must be new.

```sh
node tools/upgrade-joined-script.mjs upgrade sample.yjs trial --history earlier.snapshot --device offline.yjs
node tools/upgrade-joined-script.mjs recover trial/upgraded.yjs second-return --device second-device.yjs
```

Both options on the first command are optional. Repeat `--history` for more cuts. Run the second command with a fresh directory for each later device. Use the same upgraded state for all copies. Independently upgrading each device would introduce unrelated copies of the join units.

The tool reads only the files supplied. It preserves the input in `original.yjs` and writes each supplied history marker verbatim to a numbered file. It writes `upgraded.yjs` last. Discard an incomplete output directory after a failed run and start in a new directory. Keep the original and picture store. Pictures are referenced by hash and their external bytes are outside these state updates.

## Returning devices

The tool saves `device.yjs` whenever a matching device is supplied. It checks the document ID and shared birth record before considering its contents. Foreign scripts and unreadable inputs fail without replacing a file.

- **covered** means the pre-upgrade snapshot contains the device update including deletions. Reconstructing the device version from that snapshot must reproduce both its projected content and its encoded state.
- **recover** means the check could not prove coverage. The tool also writes `recovery.splitpage` with the device's visible document and no shared document ID. Opening this file creates a separate editable script. Keep the raw device state for history and data outside the standalone projection. No device update is applied to the upgraded script.
- **absent** means no device was supplied.

## Storage and history

The converter builds a temporary replica with garbage collection off. It retains the source gallery layout in `joinSourceFormat` and records the original snapshot in `joinBaseline`. Each beat has an invisible starting position. Each visible narration separator is stored as UTF-16 units in the existing narration sequence, identified by beat and join occurrence. Old joins without an occurrence get one during the single conversion. Visual separator overrides remain independent.

Only the active occurrence displays its separator units. Unjoin hides them and leaves ordinary text in place, including text typed by a peer between units. This retains inactive units in the saved sequence. A repeated join creates a new occurrence. Undo uses the existing Yjs history and roots.

Conversion checks the document, history outline, rows, picture references and reader diagnostics before and after writing, then again after reopening. It reconstructs the original snapshot and each supplied cut from both states. A restore across the format boundary converts the restored temporary state before returning its update. Conversion itself creates no user Undo entry.

## Writer Visuals on upgraded copies

Assigning a Visual to the first words places a new boundary in the narration sequence. The original beat keeps its identity. When two writers select overlapping prefixes, both Visuals survive. One can be empty. The reader uses the original member order and the positions of the cuts to show each word once. Undoing one assignment puts the surviving Visual on the words its writer selected. A peer's insertion at the beginning stays with those words.

A selection can span joined members or end inside a separator. Before accepting the Visual, Writer checks the captured range and the displayed narration and Visual again. Splitting a joined beat keeps its Visual on the first half and reads the remaining words from their existing text. The extra boundaries and ordering metadata belong to the upgraded copy only.

Run `node --test tests/adapters/collab/native/join-upgrade.test.ts tests/adapters/collab/native/visual-prefix.test.ts src/test/shared-native-undo-app.test.mjs` for conversion, recovery, concurrent assignments, reopen and mounted Writer checks. Keyboard navigation between empty Visuals, other editing actions, returning-device UI and an upgraded relay admission path remain separate release work.
