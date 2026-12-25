# Tests that caught a real mistake

These 38 test files each failed on a mistake in the app, a tool or the relay, and
the code was then corrected. Treat them as proven: do not delete one or make it
weaker to save time.

The list was made on 24 December 2026 from failed CI runs and local test runs
of the 30 days before it. A file is listed only when a second reading of the
failure and of the commit that ended it agreed that the code was wrong, not the
test. GitHub had kept CI runs only from 21 December, so the earlier weeks rest on
local runs alone. A commit marked "branch"
is not on `main`: the work reached it in another form. A test that is missing here has not been shown to be useless.

| Test | What it caught | Commit |
| --- | --- | --- |
| [`102-rundown-lens.txt`](../../.claude/skills/run-splitpage-app/tests/102-rundown-lens.txt) | Moving the filmed count broke the rundown's layout | `8a46a28f7` |
| [`1201-audio-editor.txt`](../../.claude/skills/run-splitpage-app/tests/1201-audio-editor.txt) | New top bar styles broke the audio editor's layout | `58b61ca98` |
| [`134-settings.txt`](../../.claude/skills/run-splitpage-app/tests/134-settings.txt) | The settings panel shifted while sliding and lost a click on the colour swatch | `787bf4e04` |
| [`359-writer-flow-shared-bar.txt`](../../.claude/skills/run-splitpage-app/tests/359-writer-flow-shared-bar.txt) | Work on the header's save symbol broke the shared Writer bar | `8a46a28f7` |
| [`src/test/beat-clipboard-app.test.mjs`](../../src/test/beat-clipboard-app.test.mjs) | A recovered draft was not restored onto its project file | `be0531c24`, run 51526930126 |
| [`src/test/css-colour-tokens.test.mjs`](../../src/test/css-colour-tokens.test.mjs) | New styles used an undefined shadow variable and a raw colour | `eab252ef8` |
| [`src/test/gallery.test.mjs`](../../src/test/gallery.test.mjs) | The Markdown import rewrite stopped reading old scene-numbered picture references | `189fc8b84` (branch) |
| [`src/test/m4-lifecycle.test.mjs`](../../src/test/m4-lifecycle.test.mjs) | The Edit tag button left window listeners behind for the life of the app | `983de5d86` |
| [`src/test/merge-duplicate-shots.test.mjs`](../../src/test/merge-duplicate-shots.test.mjs) | A merge lost a duplicated B-roll shot's owner and props | `1d21d2b14`, run 51617558639 |
| [`src/test/open-boxes-app.test.mjs`](../../src/test/open-boxes-app.test.mjs) | Save left an emptied B-roll shot name blank | `b3ba00129`, run 51461036377 |
| [`src/test/panel-escape-app.test.mjs`](../../src/test/panel-escape-app.test.mjs) | Escape could submit a tag-notes draft instead of dropping it | `cc244de85` |
| [`src/test/render-mount-app.test.mjs`](../../src/test/render-mount-app.test.mjs) | The Writer stayed stale after the render was replaced | `25568557d` |
| [`src/test/reserved-ids.test.mjs`](../../src/test/reserved-ids.test.mjs) | Renaming repeated ids on load changed what merges produced | `1d21d2b14`, run 51617558639 |
| [`src/test/rows-drag-dispose-app.test.mjs`](../../src/test/rows-drag-dispose-app.test.mjs) | The closed Beat sidekick kept scheduling redraws | `58b61ca98` |
| [`src/test/session-bridge-app.test.mjs`](../../src/test/session-bridge-app.test.mjs) | An early return for unsaved changes skipped the merge of a recovered file draft onto a changed file | `be0531c24` |
| [`src/test/shared-native-handoff-app.test.mjs`](../../src/test/shared-native-handoff-app.test.mjs) | Joining a shared script waited on a slow save, so leaving was refused | `3a4fd4507` |
| [`src/test/shared-native-production-tags-app.test.mjs`](../../src/test/shared-native-production-tags-app.test.mjs) | Turning on tag renames in shared scripts let a refused in-text rename through | `f971d1b41` |
| [`src/test/state-assignments.test.mjs`](../../src/test/state-assignments.test.mjs) | Restoring a desktop file draft stopped early, so the draft was never restored | `be0531c24` |
| [`src/test/state-fields.test.mjs`](../../src/test/state-fields.test.mjs) | Renaming repeated ids while reading a file made a merge lose B-roll text | `1d21d2b14` |
| [`src/test/typing-keeps-cursor-app.test.mjs`](../../src/test/typing-keeps-cursor-app.test.mjs) | A person typed for items no longer selected left a stray unsaved strip | `4e3fb23f1`, run 51456324170 |
| [`tests/adapters/collab/native/account-access-recovery.test.ts`](../../tests/adapters/collab/native/account-access-recovery.test.ts) | Changes the relay never received were reported as saved | `1f49890c1` |
| [`tests/adapters/collab/native/bulk-tags.test.ts`](../../tests/adapters/collab/native/bulk-tags.test.ts) | Bulk labelling did nothing for a phrase with a picture in the middle | `f971d1b41` |
| [`tests/adapters/collab/native/server-history-snapshots.test.ts`](../../tests/adapters/collab/native/server-history-snapshots.test.ts) | The relay status report exposed a private detail | `b7d104cd5` |
| [`tests/adapters/collab/native/server-limits-status.test.ts`](../../tests/adapters/collab/native/server-limits-status.test.ts) | The relay's private status output exposed script identifiers | `b7d104cd5` |
| [`tests/adapters/collab/native/session-size.test.ts`](../../tests/adapters/collab/native/session-size.test.ts) | Sessions with no size limit threw a `RangeError` on opening | `b7d104cd5` |
| [`tests/adapters/desktop/desktop-contract-types.test.mjs`](../../tests/adapters/desktop/desktop-contract-types.test.mjs) | `migrate.ts` had a type error after a merge | `6675393ce` (branch) |
| [`tests/adapters/formats/printed-layout.test.mjs`](../../tests/adapters/formats/printed-layout.test.mjs) | The packing list's Back heading wrapped onto two lines in the PDF | `879b48e4e` |
| [`tests/application/owners-construct-nothing.test.ts`](../../tests/application/owners-construct-nothing.test.ts) | Application modules did work while loading | `6295a4d76` |
| [`tests/application/recovery/drafts.test.ts`](../../tests/application/recovery/drafts.test.ts) | File drafts skipped the merge entirely, so nothing was merged and no undo point was kept | `be0531c24`, run 51526930126 |
| [`tests/application/save-completion-races.test.ts`](../../tests/application/save-completion-races.test.ts) | A late save wrote into the document after a recovery or a stop | `30ef8c130` |
| [`tests/application/save-completion-types.test.mjs`](../../tests/application/save-completion-types.test.mjs) | `migrate.ts` had a type error after a merge | `6675393ce` (branch), run 51533392022 |
| [`tests/application/writable-read-callers.test.ts`](../../tests/application/writable-read-callers.test.ts) | New wiring took a writable read of the open script where only a view is allowed | `d21599ebb` |
| [`tests/bootstrap/wiring.test.ts`](../../tests/bootstrap/wiring.test.ts) | Comments listeners outlived the app being stopped | `a06d50e10` |
| [`tests/core/document/gallery.test.ts`](../../tests/core/document/gallery.test.ts) | A rewrite of the gallery merge dropped pictures, sizes and links | `72348283c` (branch) |
| [`tests/core/document/video-location-merge-differential.test.ts`](../../tests/core/document/video-location-merge-differential.test.ts) | A bundled video copy and a file path stopped merging correctly | `72348283c` (branch) |
| [`tests/features/packaging/mount.test.ts`](../../tests/features/packaging/mount.test.ts) | A co-writer's note already joined into a box was added a second time | `715417e96` |
| [`tests/features/rows/row-menu.test.ts`](../../tests/features/rows/row-menu.test.ts) | Closing every row menu missed one that was open but empty | `b8a2b8da5` |
| [`tools/test-brand-casts.mjs`](../../tools/test-brand-casts.mjs) | `migrate.ts` had a type error after a merge | `6675393ce` (branch), run 51533392022 |
