# Shared text-editing parity

## Acceptance

Standalone Split and standalone Writer are the references for their respective shared views. For each gesture, give both modes the same document and selection. Compare the resulting text, markup, beat and scene structure, caret direction and undo/redo behavior. Apply the shared update to a second replica and compare both documents. Cover keyboard shortcuts and the browser events used by the context menu.

## Work packages

1. **Clipboard and text drop.** Exercise cut, copy, paste and supported text drops in Split narration, Split visual, Writer narration and Writer visual. Cover external plain text and formatted HTML, multiline content, and round trips between views. Use each view's existing clipboard rules for marks, links, annotations and structured payloads. Check collapsed and backward selections, refused writes, cancellation, and a clipboard exception before deletion.
2. **Writer structure and headings.** Use the standalone flow operations for typing over a range, cut, delete, paste, formatting, Enter and paragraph commands spanning beats and scene headings. Support headings at the start of a script, partial endpoints, paragraphs pasted into narration and selections in either direction. Preserve attached visual content and comments according to the standalone command. Preflight the shared transaction so a failed command cannot leave half an edit. Check undo/redo as one gesture and peer edits before, inside and after the range.
3. **Single-cell editing.** Compare typing, replacement, word/line deletion, formatting at a caret and over a selection, links, shortcuts, markdown, and composition in both views. Include empty scripts, heading names and Find replacements. Preserve pending typing over focus changes, cancellation, stale selections and concurrent edits. Use the normal public editor entry points and native shared undo.
4. **Integration and release checks.** Inventory remaining intentional refusals against the standalone gesture. Record an observed behavior and regression test for every claimed parity item. Run the focused app, native-adapter and browser suites, exercise two connected editors, then run the full verification gate and the shared typing performance comparison against the branch base. Report remaining differences explicitly.

## Joined beats and rollout

The rollout assumes all collaborating clients run the updated editor. Edits may remove the displayed narration space or Visual line break between two joined beats. Store that edit against the particular join so a peer can unjoin and rejoin the same beats without inheriting an earlier deletion. Existing shared documents use their stored join and its original separators until a person edits them.

## Clipboard and selection checks

The mounted comparisons in [shared-native-undo-app.test.mjs](../../src/test/shared-native-undo-app.test.mjs) use the same gestures on standalone and shared documents.

- Drop a formatted link into Split narration or a Visual. Keep its full address, including the query and fragment. Pasting into a Writer Visual also keeps the address. Pasting into Split applies the existing tracking parameter cleanup. Undo and Redo should replay the same markup on both copies.
- Cut all the linked words of a comment in a Visual, switch views and paste twice. The first paste moves the comment. The second keeps the link and formatting without another anchor. Replay each paste separately. A clipboard write failure must leave the words and selection intact.
- Delete or replace a range in a Writer heading. Shared Undo should restore the selected letters in the original direction. Redo should put the caret after the replacement.

## Joined editing checks on upgraded copies

- After assigning a Visual to the first words, rejoin the remainder and replace the separator. Split and Writer Enter should leave the Visuals above the cut. Assigning another Visual to the first words should leave the existing Visuals below it. The mounted checks in `src/test/shared-native-undo-app.test.mjs` use the Visual editor, Alt+Backspace, paste and both split shortcuts. They check both copies and the selection after Undo and Redo.
- When two people assign overlapping prefixes, one Visual can have no words. Splitting or assigning a Visual on the remaining narration should keep both Visuals without creating a blank beat. `tests/adapters/collab/native/visual-prefix.test.ts` checks both client orders, peer typing, history replay, restore and reopening.
- Move either side of a divided rejoin with Alt+Arrow. Check that the caret follows the moved row through Undo and Redo, then split again or assign a Visual. Move a different beat between the two rows and check both the words and Visuals. When peers move different rows, undoing one move should preserve the other.
- Join `abc` and `def` with ` / ` and assign a Visual to `a`. Move that Visual down or move the next beat between it and `bc / def`. The remainder keeps both original Visuals. Split after `b` or assign another Visual there, both after receiving the move and concurrently with it. Undoing either writer's edit must keep the other edit. The [native Visual tests](../../tests/adapters/collab/native/visual-prefix.test.ts) also unjoin the cut and the last member separately and reopen both results.
- Assign a Visual to `bc` in `abc / def`. Both original Visuals stay with `a`. The suffix starts with the separator and there is no empty row before it. Repeat with three members, a peer typing in the suffix, and adjacent cuts made by two writers.
- Assign a Visual to `abc / de`, leaving `f`. While one writer rejoins the remainder, have another assign a Visual to `/ d` in the prefix. Split the upper row again. Its new tail belongs above the peer's Visual. Reverse the operation order and check that a later edit still leaves an earlier suffix below it.
- Assign a Visual to `a` and then another to `bc` in `abcdefghij`. Rejoin the remaining words to `bc`. Assign Visuals to `b` and `c` in succession. Both assignments should keep their reading order through Undo and Redo, even when different people make them.
- Join `abc`, `def` and `ghi` in Writer. Press Enter after the `d` and then after the `e`. Assign Visuals to `ab` and then `a`. Join `c d` to `b`. The result should read `a`, `b c d`, `e`, `f ghi` in both modes. The caret belongs at offset 2 of the joined beat.
- Paste several paragraphs across the replaced separator in Writer. The first paragraph keeps the Visuals and the last takes the unselected suffix. Undo should restore a backward selection in one step and keep a peer's typing in the suffix. A detached suffix still prevents the edit.
- In an upgraded Writer copy, select words across beats and apply Bold, Italic or Underline. The keyboard, toolbar and browser formatting commands should mark the same narration as standalone. Check both selection directions and a selection ending inside a scene heading. Heading names stay plain. Undo and Redo should restore both endpoints, including after a peer inserts text in the selection. Earlier shared formats still refuse cross-beat formatting.
- [Joined narration on upgraded copies](join-upgrade.md#writer-visuals-on-upgraded-copies) lists the cases where an edit is still refused. Replica agreement alone cannot establish that the words and Visuals stayed in the intended order.

## Differences still under review

- Shared Undo restores a replaced selection where standalone can collapse it. For example, after deleting offsets 3 to 1 of the heading `Title`, shared Undo restores 3 to 1. Standalone Undo puts the caret at 1. Keep the directed shared history entry.
- At the beginning of a line in a Split Visual, Undo after a text drop returns to the drop position in shared editing. Standalone can land before the line break. For `Desk<br>VA<br>VB`, the observed shared offsets were 5 and 8, versus 4 and 7 in standalone.
- Writer refuses Enter or multiline paste that would transfer an existing heading suffix into narration. The heading and narration have separate text objects. Copying the suffix could reintroduce letters deleted concurrently. Enter at either end and multiline paste without a surviving suffix have separate tests.
- A detached suffix can still prevent a split or assignment. A move that cannot reproduce the complete requested order is refused before writing. Random histories include commands addressed directly to hidden members, so the number of refusals does not measure how often a user gesture fails.
- Concurrent whole-Visual replacements follow native Yjs history. Both writers' words can survive the merge, and Undo can restore parts of the original text. Compare the same updates with the standard UndoManager before classifying a difference as a defect.
- Mixed histories still need comparison after each structural command. In particular, removing an empty row can reconnect an earlier join. A later Visual on an already divided rejoin can also change the order of words outside the selection. Check against the standalone command on the same visible rows before classifying each result.
- Synthetic clipboard events exercise the application handlers. The operating system clipboard and input from a physical IME still need separate checks.
