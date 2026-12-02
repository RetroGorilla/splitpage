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
