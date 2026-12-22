# Native name-box input evidence

> **Historical record (Stage 2, November 2026).** This describes the design while it was being built, and code it names may since have been replaced or deleted. Its rules do not bind new work. For the current design, read [native-adapter-design.md](native-adapter-design.md).

Recorded on 2026-11-13 in Edge 157 on Windows, using the repository browser
driver with an isolated headless profile and a plain `input[type=text]` in a
form. Keyboard actions used CDP `Input.dispatchKeyEvent`; clipboard setup used
`navigator.clipboard.writeText` with a user gesture. Listeners recorded event
type, key or input type, cancellation, data, value and selection. The helpers
in `tests/features/edge-input.ts` reproduce the native default between the
recorded events; they dispatch no synthetic events from production handlers.

| Action | Sequence after keydown, before keyup |
| --- | --- |
| Ctrl+V | paste; beforeinput(insertFromPaste); input(insertFromPaste) |
| Empty Ctrl+V at a caret | paste; beforeinput(insertFromPaste); input(insertFromPaste) |
| Empty Ctrl+V over a selection | paste; beforeinput(insertFromPaste); input(insertFromPaste) |
| Ctrl+X with a selection | cut; beforeinput(deleteByCut); input(deleteByCut) |
| Ctrl+X without a selection | cut |
| Ctrl+Z with native history | beforeinput(historyUndo); input(historyUndo) |
| Ctrl+Y with native history | beforeinput(historyRedo); input(historyRedo) |
| Escape | no intervening event |

Keyboard, clipboard and beforeinput events were cancelable; input was not.
There was no keypress for these actions and an input supplied no target ranges.
Undo after cutting `XY` from `aXYef` restored `aXYef` with selection `[1,3]`;
redo restored `aef` with caret `[1,1]`. The existing no-history recording sends
only keydown and keyup. Escape sent only keydown and keyup.

Pasting `XY` over `[1,4]` of `abcdef` gave `aXYef`, caret `[3,3]`, with `XY`
as the input data. Cutting `[1,3]` gave `aef`, caret `[1,1]`, with null data;
the clipboard update precedes deleteByCut. The shared binding accepts that
deletion only at beforeinput, retaining the native clipboard default.

Pasting `A\r\nB\nC\rD\tE\u0001F\u000bG\u007fH` gave clipboard and
beforeinput data with CRLF for every line break. The input data and value were
`A B C D\tE\u0001F\u000bG\u007fH`, caret `[15,15]`. Tabs and the sampled
control characters stayed; line breaks became spaces. The shared plain-input
path preserves that native text instead of passing it through cell run cleanup.
The shared stored scene-name rule still keeps edge spaces, as rule 59 requires.

With maxlength 10, the same paste kept `A B C D\tE\u0001`, caret `[10,10]`.
With `aaaaaaaZ`, caret 7, maxlength 10 and clipboard `X😀Q`, the result was
`aaaaaaaXZ`, caret 8: truncation keeps a prefix and never half a surrogate pair.
These observations passed three browser assertions. No native OS IME was used.

The empty-clipboard follow-up used the same isolated Edge 157 harness and
`navigator.clipboard.writeText("")`. At caret `[2,2]` in `Draft`, empty paste
sent paste, beforeinput and input before keyup, with null data on both input
events, leaving `Draft` and caret `[2,2]`. Over `[1,4]` it sent the same events
with null data, leaving `Dt` and caret `[1,1]`. Cutting with nothing selected
sent cut between keydown and keyup, with no beforeinput or input, leaving
`Draft` and caret `[2,2]`. The helpers reproduce these events, including the
trailing input for an empty paste at a caret.

The binding does not rely on that trailing input. A collapsed empty paste or
empty cut beforeinput opens no edit. Other clipboard beforeinputs remember that
they await input. At the next observed native or lifecycle event, paint, finish
or disposal, an unchanged native value discards only that waiting target and
settles its no-op, releasing queued updates. It does not turn a missing input
into an identical-text replacement. A pre-existing empty-name hold stays under
its existing rules. Regression tests cancel a native beforeinput after the
binding sees it, so the default mutation and its input do not happen; keyup or
paint then releases the hold, and another writer's `!` reaches `!Draft` on each
copy. These are cancellation tests, not an alternative claimed Edge sequence.
The follow-up passed three literal event, value and caret assertions.

## Rule 84

The shared inputs keep native typing unrestricted by maxlength so the existing
200-character scene and 300-character title verdicts still see an over-limit
keystroke. Paste alone fits its native replacement into 200 or 300 UTF-16 units:
space available is the limit minus the unselected prefix and suffix. It writes
the longest prefix that fits, excluding a trailing half-pair, keeps the suffix,
and places the caret after that prefix. Truncation is silent, like native
maxlength. If no pasted text fits, a collapsed selection writes nothing; a
nonempty selection becomes a deletion, subject to the existing heading hold
and length verdicts. Concurrent writers can still produce an
over-limit stored name under the pre-existing rules.

The operations retain the buffer's insertion-before-deletion order at the
painted gap: one insertion for the kept text and one deletion naming only the
selected identities. An empty replacement has no insertion. Cutting the entire
scene name leaves the empty hold, with no shared deletion yet; pasting its next
name commits one replacement and releases held remote changes. Drop and native
history remain refused in this cut. No standalone listener is changed.

The seeded input histories exercise three native writers with replacement,
cut and insertion, rotating writers and normal, reversed and duplicated update
delivery, plus a fresh encoded-state joiner. Four literal histories from `abcdef`
cover separated and overlapping deletions, prefix removal, and insertion inside
the text or at its end, with results `aXfY`, `bPQefZ`, `XcYd` and `aXefY`.
Their declared-limits table is empty.

## Creating a scene from its name (rules 87 and 99)

Split's `add-section` opens a blank input directly above the selected beat;
`name-automatic` opens it on the automatic scene's first beat. Opening selects
the empty input, with caret zero and no default stored name. In standalone,
submit or blur saves a nonblank name. That path is unchanged.

In shared mode, the first nonblank `input` creates the heading; during IME it
waits for `compositionend`. Blank input, blank submit, blank blur and a cancelled
first composition store nothing. One `add-section` command contains ordinary
`heading-create` followed by its first `text-insert`, using a list-local heading
alias. The returned canonical writer/operation identity binds the same input to
the existing name-box buffer. The native input's first paste fits its prefix in
200 UTF-16 units without splitting a surrogate pair. After creation the existing
typing verdict, paste limit, stored whitespace, empty hold and caret mapping
apply. Enter closes over the stored name and focuses the scene-name button.
Drop and native history remain refused before and after creation.

Before creation, the same ingress hold defers remote delivery during the first
native edit or composition. It ends after creation has bound the heading, or
after a cancelled or blank edit. A no-op clipboard event takes no hold. Command
admission refuses a first composition, and repaint re-homes its form and keeps
its selection. Cancelling that composition stores nothing and releases the hold.

Assumed rule 99 retains ordinary heading-create concurrency: when two people
name the same automatic scene, both names survive. The higher writer's heading
owns the beat; the lower writer's name becomes `scene-with-no-beats` in recovery.
The same rule applies to two add-sections above the same beat only while neither
copy has seen the other's creation. Once a heading starts at that beat locally,
the unbound form closes on repaint or at its first input; it writes nothing and
does not switch to renaming the observed heading. Repaint closes
the losing form through the existing detached-heading lifecycle. A key already
in progress stays with its own heading in recovery. Before repaint, another key
on that stale form is prevented and reported as `buffer-unavailable`; the
existing ownership checks can report it more than once. It never targets the
winning heading. No new reconciliation or operation intent is introduced.

`scene-create.test.ts` compares complete projected documents and recovery on two
copies and an encoded late joiner under normal, reversed and duplicate delivery.
It pins both forms, typing in the first beat, removal of that beat, removal of
the last beat, exact emitted operations, limits and a first composition. Its
seeded three-writer histories also interleave naming, later typing, cut/paste
and neighbouring beat typing. Concatenating the two complete creation command
lists equals executing them separately. The undo-owner test records creation
once and pins `undo-unsupported:heading-create`, leaving its one entry intact.

Composition must give `mountSceneHeaders` both `sharedBufferedInputPorts` and
`sharedSceneCreation(handle, session, author)` from the shared wiring ports.
The author uses the existing clean operation-id source. The command runs once
through the shared session. C2 passes its default `add-section` description with
`typing: null` to the same `executeSharedCommand`/`SharedUndo.perform` path as
other commands; no after-the-fact recording or second undo stack is used here.

Composition must settle any beat buffer before the naming form gets keys:
`holdSharedBuffer` throws if another buffer hold is already open, and setup's
`beforeinput` does not catch it. The `shown` function must be the same guard as
`wiring/buffered-input.ts`, deferring the sections paint until creation has bound
the form. Teardown must account for a first composition: as for the bound
binding, a refused dispose retains the hold and admission listener, and a later
`compositionend` can still create the heading on disposed controls.

## Rule 85 connection

C2 now carries `SharedPlan.description` through replica execution and produces
the identity record around the actual `executeSharedCommand` call. Composition
uses one `sharedUndoOwner(handle, author, now, report)` with its replica, so each
record enters the same per-writer `SharedUndo.perform` stack. Creation uses the
session's default `add-section` description with `typing: null`; buffered typing
supplies its own description. Recovery's `undo: false` still bypasses recording.

The boxes' Ctrl+Z, Ctrl+Y and redo shortcuts prevent native history and call the
same admitted shared actions. Composition gives
`sharedBufferedInputPorts(shared, sharedBufferedInputHistory(handle, session, owner))` to the name
and title routes, using the owner already passed to the replica. The Writer and
global routes use that owner's same actions and arrange their normal repaint and
selection restoration. Input history uses `resolveSharedBufferedSelection`, as
the existing binding does, to restore the recorded caret even if it was moved
before undo. Until the composed shared app connects them, the tests
exercise the owner and replay entry directly. Nothing records a change after the
fact or executes it twice. A missing history port retains the explicit refusal.

The recorded native sequences above already include Ctrl+Z, Ctrl+Y, their
no-history forms and Escape. The helper's explicit `escape` sends the same
keydown/keyup pair; the browser sent no Escape beforeinput or input. Preventing
the shortcut keydown means its native history events do not follow. Paste and cut
now carry their own command descriptions with `typing: null`; Escape's whole-name
replacement is `rename-cancel` with `typing: null`. They cannot coalesce into
typing. Ordinary keys keep C2's typing description and grouping.

An existing scene's form remembers its stored opening name. Its own commits
retain the painted identity snapshot taken before the buffer releases ingress.
Before subsequent events and repaint, the form compares that snapshot with the
current field, including the units' identities. Observing another change is
remembered even if the person then types again. A remote replacement with the
same letters is a change; an unrelated field or revision is not. Escape settles
any hold, then either writes the opening name as one ordinary replacement, or
closes without writing and reports `buffer-heading-changed`. An unchanged name
needs no command. The stored opening name can be restored even if it already
exceeded the typing stop: this is a reversal, not another lengthening keystroke.
Undo of that replacement restores the name Escape took back.

Rules 59 and 64 still consume undo/redo that end an empty-name hold: restore the
stored name, report once and do not act on text the person had not seen. Escape
also ends the hold before closing. Composition still refuses settlement while
an IME composition is open. A new-scene form had no stored opening name; Escape
keeps its existing close behaviour after creation, and heading-create remains
an explicitly unsupported shared undo step.

The existing six-surface table in `tests/features/shared-undo-surfaces.test.ts`
holds the name boxes' own shortcut cases, Writer/box/global stack ordering,
Escape races and 48 seeded three-writer histories. Each history checks input
values, selection, reports, stored text and an encoded late joiner. There is no
parallel box history or record reconstruction.
