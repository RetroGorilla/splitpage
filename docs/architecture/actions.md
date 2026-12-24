# Actions

An action is one thing a person can ask the app to do, with one definition
that every surface uses: the File menu, the command menu, a keyboard shortcut,
a button (the header's, the Writer's, the Settings dialog's, the setup
wizard's, the New Tab page's), and the desktop app's
native menu.

Numbered file names such as `18d-command-menu.js` are from before the code moved
to `src/features/`. They say where an action's code used to be, not where it is.
`node tools/code-map.mjs` lists the current files and actions.

## The registry

`src/application/actions.ts` holds the registry. A definition has a stable
`id`, a `label`, a `group` (the command menu's heading), an optional `icon`,
`keys` (chords such as `mod+alt+h`; `mod` is Control or Command), search
`words`, an `availability(source)` and a `run(source)`.

`invoke(id, source)` checks availability and returns one of:

| Outcome | Meaning |
| --- | --- |
| `ran` | The handler ran |
| `unavailable` | Not allowed now; carries the reason a person is shown |
| `unknown` | No action has that id |
| `failed` | The handler threw; the registry's `report` function received the error |

A handler may return a promise (`run` returns `void | Promise<void>`). The
outcome is then `ran` as soon as it starts, and a rejection reaches `report`
with the action's id, so an asynchronous failure is reported the same way as
a synchronous one rather than disappearing into a discarded promise.

`availability` is told which surface asks. `view(id, source)` and
`list(source)` default to `"command-menu"`, the command menu being the one
reader of a view. An action is meant to be allowed and refused alike on every
surface, and almost every definition ignores the source. The exceptions keep
differences the surfaces had in 3.1, which 4.0 does not change:

| Action | Difference kept from 3.1 |
| --- | --- |
| `toggle-rundown-min` | The rundown's own button does not wait for the document to load; the native menu does |
| `find` | With the bar already open, Ctrl+F only puts the focus back in it and selects its query; the File menu, the command menu and the native Edit menu open the bar again, taking the selected words as the query (`run` looks at its source; `286-find-from-every-surface.txt`) |
| `command-menu` | Ctrl+K closes an open command menu; the native menu's Search commands leaves it open (`run` looks at its source). The header's Search button is refused without a reason, so nothing is shown, as `openCommandMenu()` returned quietly in 3.1 |

One other differs by action rather than by surface, as in 3.1: the B-roll
button does not wait for the document at all. Every other refusal while the
document loads reads "Still loading…", the same wording everywhere: the
`loading` blocker in `screen.ts` gives it to the registry's actions, and
`still-loading-wording.test.ts` fails if a literal elsewhere in `src` differs.
`save` refuses from every surface (Ctrl+S silently, as every shortcut refusal
is), where in 3.1 its buttons and the native menu ran and threw on the
missing document (#276). `tests/legacy/while-loading.test.ts` checks
the loading cases against the real definitions (the browser suites cannot
reach a page that is still loading); `278-commands-as-before.txt` checks the
rest, and passes against the code before the registry (4.0-development
47c0309) too.

Showing a refusal is a port of the registry. `presentRefusals(presenter)`
installs the one presenter and returns its disposer; `invoke` hands every
refusal to it with the surface that asked, and `view`/`list` never do. The
bootstrap installs `presentRefusal` (`src/bootstrap/actions.ts`), which shows
a refusal as a toast through `showRefusal()` (`features/title/refusal.ts`), ending
the reason with a full stop (a reason is written as a menu line, "Close the
open dialog first", and a toast is a sentence), for every surface but a
shortcut, which leaves the key to the browser. A refusal without a reason
shows nothing. So every caller in the former numbered modules just calls `appActions.invoke()`
and none of them imports the toast module for it, and no refusal is dropped:
the File menu, the shared header controls, the rundown's button, the
Settings and wizard buttons, the native menu and a command run from the command menu all show theirs. The
command menu also shows a refusal greyed out with the reason before anything
runs. A key that a focused control already handled (`defaultPrevented`)
never reaches a global action.

Two definition options shape the shortcut binding. `claimKeys` keeps the key
from the browser even when the action is refused, so Ctrl+S and Ctrl+O never
open the browser's own Save page or Open file dialogs. `bindKeys` says, at the
moment of the key press, whether the page binds the keys at all: in the desktop
app the native menu's accelerators own Ctrl+S, Ctrl+Shift+S and Ctrl+O, so the
page leaves them alone and nothing runs twice. The command menu shows the keys
either way. `keys` may be a function, read each time: Help shows F1 only in
the desktop app, whose menu binds it.

An availability never reads what the page last rendered. The File menu
repaints its items only when it opens, so a shortcut, the command menu's own
reading or the desktop app's native menu would otherwise act on a stale
rendering. Where the File menu shows an item hidden, greyed out with a reason
or relabelled, one function in the module that owns that state decides it,
and both the menu's painting and the action's availability call it:

| State | Function |
| --- | --- |
| Export again, and its label | `exportAgainItemState()`, `src/features/file-menu/export-dialog.ts` |
| Present in browser, Import app data | `canOpenPrompterInBrowser()`, `src/adapters/desktop/desktop-port.ts`, controls the Present dropdown and command-menu entry; `importShown`, `src/bootstrap/wiring/settings.ts`, controls Import in Settings ▸ Data |
| Autosave's switch | `autoSavePolicy().enabled()`, `src/bootstrap/wiring/save-owners.ts` |
| Save while a save is running | `saves.busyHere()`, `src/bootstrap/wiring/ports/saving.ts` |

The action (`src/features/file-menu/actions.ts`) turns such a state into an
availability. `label` may be a function: Export again names what it repeats.
The File menu's Save to file was removed on 2026-10-30 with import save-back
([saving.md](saving.md#deprecated-import-save-back)). `276-availability-follows-state.txt` changes the state
with the File menu closed and checks that the command menu and the native
menu follow it.

`visible: false` only keeps an action out of the command menu. It still runs
from a surface that has it: the desktop app's native menu reaches items the
browser app hides (Present in browser), and their handlers explain
the refusal themselves. Export again is never listed (its availability always
says `visible: false`), because the 3.1 command menu did not offer it.

## The command menu

`src/features/command-menu/command-menu.ts` lists `appActions.list()` each time it renders, with
nothing cached between openings, plus the export formats from the separate
export registry (`src/application/export/registry.ts`). `LIST_BEFORE_EXPORTS` and
`LIST_AFTER_EXPORTS` there keep the 3.1 order. An action it does not name is listed after the named ones, in the
order it was registered, under its own `group`; a group the command menu does
not know is listed after the known groups. So an action registered anywhere
shows up in the command menu with no edit to it. The command menu never lists
its own action, `command-menu`. `tests/features/command-menu/results.test.ts` checks
this against the real registry instance; `279-command-menu-listing.txt` pins
the whole listing, key chips, switch states and icons in the browser and the
desktop app, and passes against the code before the
registry (4.0-development 19c66f7 and 47c0309) too.

`src/application/shortcuts.ts` parses chords, names them canonically
(`chordKey()`) and finds the action a key event names; a key event with no
`key` (Chrome's autofill sends one) matches nothing. `register()` refuses a
chord another action already declares, so no first match can win silently.
A chord holds `mod` or `alt` unless its key is a function key (F1 to F24);
`parseChord()` refuses one like `k` or `shift+k`.
`src/features/shortcuts/bind-shortcuts.ts` binds that to a keydown target and
returns a function that removes the listener; `mount.ts` is the feature's
mount, which the bootstrap calls. The binder passes over a keydown with no
Control, Command or Alt held that is not a function key (`canBeShortcut()`)
before it asks the registry for its shortcuts, so typing never reaches the
lookup, and asks once for any other keydown. A key whose action ran, or
threw, is kept from the browser, as 3.1's handlers did by calling
`preventDefault` first; a refused one only when the action claims its keys.

## The registry facade

The wiring modules that register or run actions share one registry through
the facade `appActions` in `src/bootstrap/wiring/ports/actions.ts`. The wiring step (`wireApp` in `src/bootstrap/wiring.ts`, called
by the composition root `src/bootstrap/main.ts`) builds the registry with
`createAppActions()` and installs it into the facade; before that, and after
the wiring's `dispose()`, every facade call throws "The action registry is not
started yet". Its `report` rethrows the error on a microtask, so a failing
action still reaches the browser as an uncaught error, as it did before. The export registry behind
`exportFormats` (`src/bootstrap/wiring/export-registry.ts`) is filled by
`registerBuiltInExporters(registry)` in `src/bootstrap/wiring/exporters.ts`
from the wiring, not at module evaluation. The load-order check (`tests/bootstrap/module-load.test.ts`, with its spies
checked by `configuration-spies.test.ts`) finds no module that configures
anything while it loads.

Each feature defines its actions in `src/features/<name>/actions.ts`, and
`src/bootstrap/actions.ts` registers them in one ordered list.
`src/application/screen.ts` names what can refuse an action
(still loading, a dialog, the open command menu, the tour, the New Tab page,
Present, the Writer, the B-roll shot-list page) with the reason a person is shown.

The screen state owner (`src/application/screen-state.ts`) answers
`screenNow()` from ports built in `src/bootstrap/wiring/screen-state.ts`:
the document reader, the view flags, the prompter state, the page's dialog
and launcher backdrops and the New Tab page (`src/adapters/page/overlays.ts`). The composition root
starts it first and the wiring stops it last; the screen port refuses before
start and after stop.

### What is in front

`screenNow()` is the one read model of what is open, and every availability
reads it. It reads state, not what the page last painted:

| Blocker | Reason | Read from |
| --- | --- | --- |
| `loading` | Still loading… | `S.state` |
| `dialog` | Close the open dialog first | any `.modal-backdrop` not `hidden` (`page.dialogShown()`, `src/adapters/page/overlays.ts`, read in `screen-state.ts`) |
| `launcher` | Close the open dialog first | the command menu not `hidden`, unless it is the one asking (`launcherOpen()`, `screen-state.ts`) |
| `tour` | Finish or skip the tour first | `ports.flags().tourOpen()`, `screen-state.ts`, `screenFlags` in `wiring/ports/preferences.ts` (a tour suspended for Help is not showing) |
| `newtab` | Close the New Tab page first | `#newtab-page` not `hidden` (`page.newTabShown()`, `src/adapters/page/overlays.ts`, read in `screen-state.ts`) |
| `prompter` | Close Present first | `prompterState.isOpen()` (the prompter state owner, through `wiring/ports/preferences.ts`) |
| `writer` | Close the writer first | `ports.flags().writerOpen()`, `screen-state.ts`, `screenFlags` in `wiring/ports/preferences.ts` |
| `shotlist` | Close the shot list first | `ports.flags().brollPageOpen()`, `screen-state.ts`, `screenFlags` in `wiring/ports/preferences.ts` |

An action names the blockers it is refused under, and `inFront()` picks the
one in front, in the order of this table: still loading first, then a dialog,
the command menu, the tour (which sits above dialogs on screen; a dialog is
still named first, as everywhere), the New Tab page, Present, the writer, the
shot list. So a
dialog over the writer is named rather than the writer, whichever order the
action lists them in. `EVERY_OVERLAY` is the seven overlays, and
`everyOverlayBut(...o)` leaves out an action's own, or the ones it works over (Present is not refused in
Present). Before #274 each action's list was its order, and Search commands
named the writer or Present before the tour; that differs only with the tour
started over one of them.

| Action | Refused under |
| --- | --- |
| `save`, `save-as` | still loading, a dialog, the command menu, the New Tab page |
| `prompter-open-in-browser` | still loading, a dialog, the command menu, the New Tab page (then its own state) |
| `open` | still loading, every overlay but the New Tab page |
| `export` | still loading, every overlay |
| `export-again` | still loading, the New Tab page (then its own state) |
| `command-menu` | still loading, every overlay but itself and the New Tab page |
| `find` | still loading, every overlay but the command menu |
| `history` | every overlay (it opens while loading, as in 3.1) |
| `panel-production`, `panel-gear`, `panel-broll`, `panel-comments` | their loading rule (above), then every overlay |
| `present` | still loading, every overlay but Present and the writer (it closes the writer first) |
| `write` | still loading, every overlay but the writer |
| `split`, `workspace-production`, `workspace-post` | still loading, every overlay but the writer (they close the writer first) |
| `panel-beat` | still loading, then every overlay but the writer |
| `toggle-hide-shot` | still loading, a dialog, the New Tab page |
| `toggle-compact-beats` | still loading, a dialog, the New Tab page |
| `toggle-rundown-min`, `set-target` | still loading, the New Tab page (the rundown's own button: nothing) |
| `about`, `settings`, `setup`, `tagging-help` | a dialog, the tour (`OPENS_A_DIALOG`) |
| `paste`, `create-bundle` | still loading, a dialog, the tour, the New Tab page |
| `gdoc-import` | still loading, a dialog, the tour |
| `share-script`, `sharing-and-people`, `leave-shared-script` | still loading, a dialog, the tour, the New Tab page (`join-script`: not the New Tab page) |
| `help` | a dialog; during the tour it opens and puts the tour aside until it closes |
| `tour` | a dialog (#368); it starts over the New Tab page (closing it), Present, the writer and the shot list as before; the wizard's tour button closes the wizard and then asks this action (#400) |
| Export formats (export registry, not action registry) | a dialog, the command menu, the New Tab page, from the native menu (`nativeMenuRunner`); in the command menu they follow `export` |

Save, Save a copy and Hide filmed beats still act in the writer, Present, the
shot list and the tour, and Find, Hide filmed beats and Search commands behind
the command menu (no toast: the command menu closes as they run).

The New Tab page (#1895) covers the script, so what acts on that hidden script
is refused under it: its shortcuts do nothing, and the command menu, which
opens over the page, lists those commands greyed with the reason. Open, New
script, the long demo, the tour, Help, Settings and the other commands that
open a dialog still work over it, and the page's own Esc leaves it out.
Script zoom reads it from the screen model too.

A command that opens a dialog (#307) is refused over another dialog, so two
are never open at once, and during the tour, which sits above dialogs and
would hide one under its dimming. It opens over the writer, Present and the
shot list, which sit below dialogs. Every button that runs one of these from
inside a dialog closes its own dialog first (the Settings dialog's Tagging
reference, the wizard's Help), and a File menu item chosen over the setup
wizard closes the wizard first (below), so neither is refused. The open
command menu is not in the list, as in #307's proposal: it closes itself when
it runs a command or loses the focus.

A dialog (`dialog`, any open `.modal-backdrop`) and the open command menu
(`launcher`) are separate blockers, because the shortcuts never treated them
alike: Save, Save a copy, Open and Export are refused behind the command menu,
while Find and Hide filmed beats act behind it (Find then takes the focus, and
the command menu closes). While the command menu reads what to list, it asks
through `askingFromLauncher()`, so each action is judged as it will be once
the menu has closed to run it.

## Starting and stopping

`src/bootstrap/actions.ts` owns the lifetime and the composition.
`startActions(registry, keyTarget)` installs the refusal presenter, registers
every group of actions, hands the desktop app's native menu its runner
(`runMenuCommandsWith(nativeMenuRunner(registry, presentRefusal))`) and mounts the shortcuts
feature (`mountShortcuts()` in `src/features/shortcuts/mount.ts`, one
`keydown` listener on the target). It keeps every disposer and returns the
function that undoes them all in reverse; `stopActions()` calls it. Starting
again while started is refused, so neither a listener nor an action can be
doubled. If a step throws (a group declaring an id or a chord already taken),
the steps already done are undone in reverse and the error is rethrown, so
the actions are left unstarted and can be started again. Each group
registers through `registerAll()` (`src/application/actions.ts`), whole or
not at all.

These are supplied here, rather than imported where they are used, so that no
numbered module gains an import inside their 60-module cycle: the toast module
reaches the registry as its presenter, and the native menu's routing (which
needs the File menu's close and `handleFileMenuAction`) reaches `20f-desktop.js`
as a runner. Two more rules follow the same principle. The setup wizard closes
when a File menu item is chosen by registering with `onFileMenuChoice()` in
`src/features/file-menu/local-files.ts`, which it already imported. The Settings dialog shows
Import app data when the `import-app-data` action is visible, asking the
registry rather than `20f-desktop.js`.
`startApp(wiring)` in `src/bootstrap/app.ts` calls
`startActions(wiring.actions, wiring.keyTarget)` first, before `beginStartup`
and the first feature mount, and the app's one stop stops the actions last,
after the mounts (milestone 7.1). Before 7.1 the legacy shim called it after
every module's `__init`, while the script evaluated; now it runs on DOM ready.
A boot that holds DOM ready open (`bootApp` with `beforeStart`) records no
action registry call between the wiring and DOM ready; the export registry is
read in that gap (`18c`'s `__init`), and the wiring has filled it by then. A
click handled by an initializer's listener in that gap would find no action
registered; the shim is the last script in the body, so that gap holds no user
input (inferred, not measured). `tests/bootstrap/start-actions.test.ts`
starts, stops and starts again on the real definitions and finds one listener
and no leftover action each time; `tests/features/shortcuts/mount-shortcuts.test.ts`
does the same for the feature alone.

No listener left in the former numbered modules handles a chord the shortcuts feature binds:
the old Ctrl+S, Ctrl+Shift+S, Ctrl+O (`18b`), Ctrl+E (`18c`), Ctrl+K (`18d`),
Ctrl+F and Ctrl+Alt+H (`21-events.js`) listeners are gone, and a search of
every `keydown` listener finds no other one for those keys. In Present, the
prompter's own listener takes its bare keys M, F and Space (Shift allowed, as
it takes the upper-case letter) only with Ctrl, Meta and Alt up, and ignores
any key typed into an input, textarea, select or editable element, so Ctrl+F
there leaves the text as it was (#309; `309-present-modifier-keys.txt`). Find
is refused in Present since #274, silently as for any shortcut, so Ctrl+F in
Present does nothing. In 3.1 it flipped the text and opened Find. The arrow
keys still ignore modifiers. In the desktop app, Ctrl+S, Ctrl+Shift+S
and Ctrl+O belong to the native menu's accelerators (the page does not bind
them), Ctrl+E, Ctrl+F and Ctrl+K to the page (their accelerators are not
registered), and Ctrl+Alt+H to both: the page runs it and keeps the key, and
only when the page refuses does the accelerator's command run, and refuse
again with a toast.

## Refusals are the same on every surface

Decided 30 September 2026: an action is refused under the same conditions
whichever surface asks (but for the setup wizard, below), and those
conditions are the ones the keyboard shortcuts already used. Before this, the
desktop app's native menu and its accelerators went through the File menu
path, which checked only that a document had loaded, so they acted over an
open dialog, the Writer or Present where the browser shortcut refused. They
now refuse too, and the File menu path shows the reason as a toast. 3.1.x gets the same change from
#273 (`275-menu-refused-under-overlay.txt`), which passes on this code; it is
the only change of behavior the move to the registry keeps. As in #273, an
open dialog is checked first, so with a dialog over the writer or Present the
toast names the dialog ("Close the open dialog first."); the writer's reason
is "Close the writer first.".

#274 extends the same rule, in the same suite, to what the native menu still
ran behind an overlay: Present, Write, the panels and Version history behind
the writer, Present, the shot-list page or the tour; Open, Export, Search
commands and Find behind the shot-list page and the tour, and Find behind
Present; Save to file (removed since, 2026-10-30), the two Present in the
browser items and the export formats behind a dialog or the command menu. The
shot-list page and the tour are overlays like the others ("What is in front",
above). This is a change of behavior on every surface, not only the native
menu, but the others could not reach it: the header buttons are covered by
these overlays, and the command menu cannot open over them.

One order from 3.1 is kept against the rule, for the setup wizard. Choosing
a File menu item, from the File menu or from the desktop app's native menu,
runs the `onFileMenuChoice()` listeners (`src/features/file-menu/local-files.ts`) before the
action is asked whether it can run, and the wizard's listener closes the
wizard. So with the wizard open, the native menu's Open (or any other File
menu item, Save a copy and Export among them) closes the wizard and runs,
while Ctrl+O is refused with the wizard as the open dialog. The wizard is the
only dialog that listens there. A native command that is not a File menu
item (the six header commands, the script zoom commands) does not take that
path. `280-other-surfaces.txt` pins the native Open against Ctrl+O, and
passes against 47c0309 too.

## The desktop app's native menu

`runDesktopMenuCommand` (`features/desktop/desktop.ts`) receives a command name from
`desktop/main.ts` and hands it to the runner the bootstrap supplied,
`nativeMenuRunner()` in `src/bootstrap/native-menu.ts`, which runs the action of
that id with the source `"native-menu"`, reading no rendered state; a command
the runner does not know (an export format) clicks its File menu item as
before. Its six header commands
(`save`, `toggle-production`, `toggle-gear`, `toggle-comments`, `write`,
`present`) name the header buttons' actions and close an open File menu, as
the click on the button they used to send did. A command that is a File menu
item goes through `handleFileMenuAction(id, "native-menu")`, what choosing
that item does: it closes the setup wizard and the File menu, remembers an
export, and invokes the action. Any other registered command (the script
zoom commands) runs as itself. Refusals are shown as toasts, except where
the File menu would show the item greyed out (Export again, Save while a save runs): the
native menu cannot grey an item out, and in 3.1 it did nothing there, so
the action (`src/features/file-menu/actions.ts`) gives such a refusal no reason for that source, and the native path does
nothing at all for a refusal without one; a dialog or other overlay in front
of a greyed-out item is still named, as it is checked first. The export
formats use the export registry and the local-file controller's dispatch,
but the runner refuses one under a dialog or the command menu
first, through the presenter the bootstrap gives it, so a refused format is
neither run nor remembered for Export again. Before that check it runs the
`onFileMenuChoice()` listeners (`noteFileMenuChoice()`, `src/features/file-menu/local-files.ts`),
as choosing any File menu item does, so a format chosen over the setup
wizard closes the wizard and exports (`275-menu-refused-under-overlay.txt`).

`280-other-surfaces.txt` checks the Settings buttons, the wizard's links and
these native menu rules, against the code before the registry
(4.0-development 47c0309) too.

One side effect of 3.1's synthetic clicks is not kept. Ctrl+S, Ctrl+Shift+S,
Ctrl+O, a native menu command and a command run from the command menu used to
reach their handler by clicking a button or menu item, and that click also
reached the page's document-level click listeners: the File menu's (kept
explicitly: Save, Save a copy, Open, Export and the native header commands
close an open File menu) and the Production panel's tag menu's, which closed
an open tag menu. That last one is not reproduced; an open tag menu now stays
open when a command runs from the keyboard or a menu.

## Migrated so far

| Action id | Surfaces | Old owner |
| --- | --- | --- |
| `toggle-hide-shot` | The header's Hide filmed beats switch, command menu, `mod+alt+h` (Shift held too, as before) | `mountHideShotSwitch` in `src/features/rows/hide-shot.ts`, `18d-command-menu.js` menu mirror, a `21-events.js` keydown listener |
| `toggle-rundown-min` | The rundown's own Minimise rundown / Show rundown button, command menu, desktop menu | `05f-rundown.js` click listener, `18d-command-menu.js` |
| `toggle-compact-beats` | Command menu, desktop View menu; Settings has its own switch | New in #2131 |
| `history` | File menu, command menu | `18-local-files.js`, `18d-command-menu.js` |
| `find` | File menu, command menu, `mod+f` (Shift or Alt held too, as before) | `18-local-files.js`, `18d-command-menu.js`, a `21-events.js` keydown listener |
| `export` | File menu, command menu, `mod+e` | `18-local-files.js`, `18d-command-menu.js`, an `18c-export-dialog.js` keydown listener |
| `command-menu` | File menu, header button, `mod+k` (opens and closes) | `18-local-files.js`, `18d-command-menu.js` click and keydown listeners |
| `save` | Shared header save status, command menu, `mod+s`, desktop menu | `21-events.js` button listeners, `18d-command-menu.js` button mirror, an `18b-file-menu.js` keydown listener |
| `save-as` | File menu, command menu, `mod+shift+s`, desktop menu | `18-local-files.js`, `18d-command-menu.js`, `18b-file-menu.js` keydown |
| `open` | File menu, command menu, `mod+o`, desktop menu | `18-local-files.js`, `18d-command-menu.js`, `18b-file-menu.js` keydown |
| `panel-gear`, `panel-broll`, `panel-comments` | Header buttons, command menu, desktop menu | `21-events.js` and `08d-broll-panel.js` click listeners, `18d-command-menu.js` button mirror |
| `panel-production` | Unlisted: the legacy Production side panel, run by id only (`runMenuCommand("panel-production")`) | `21-events.js` click listener; the header button, command menu and desktop menu moved to `workspace-production` |
| `write` | Header button, command menu, desktop menu | `21-events.js` click listener, `18d-command-menu.js` |
| `split`, `workspace-post` | The header's production flow segment, command menu | New with the segment (`features/title/flow-seg.ts`) |
| `workspace-production` | The header's Production step, command menu, desktop menu (`toggle-production`) | Moved from the tags feature's `#btn-production` listener to the segment |
| `panel-beat` | The header's Beat button, command menu | New with the sidekick (`features/sidekick/`) |
| `present` | Command menu, desktop menu, the phone header's button (the desktop header has none) | `21-events.js` click listener, `18d-command-menu.js` |
| `settings`, `help`, `tour`, `setup` | File menu (Settings, and Help ▸ User guide, Take the tour, Getting started…), command menu, desktop menu (F1 for the user guide); Help and Tour also from the Settings dialog's and the setup wizard's buttons; Tour also from the New Tab page | Capture-phase File menu listeners in `20s-settings.js`, `20c-help.js` and `20b-onboarding.js`; `18d-command-menu.js`; direct calls in `20s-settings.js`, `20b-onboarding.js` and `20j-newtab.js` |
| `about`, `tagging-help` | File menu (Help ▸), command menu, desktop menu; Tagging reference also from the Settings dialog | `18-local-files.js` dispatch, `18d-command-menu.js`, `20s-settings.js` direct calls and File menu clicks |
| `export-app-data`, `import-app-data` | Settings ▸ Data, command menu (since #1163 no longer the File menu) | `20s-settings.js` direct calls, `18d-command-menu.js` |
| `long-demo` | Command menu (the New Tab page's link stays its own) | `18d-command-menu.js` |
| `new`, `paste`, `gdoc-import`, `autosave`, `export-again` | File menu, command menu, desktop menu | `18-local-files.js` dispatch, `18d-command-menu.js` |
| `set-target` | Command menu | `18d-command-menu.js` |
| `prompter-open-in-browser` | The dropdown beside Present, command menu, desktop menu (Ctrl+Shift+P) | `mountPrompterOpen` in `src/features/prompter/mount.ts`, `18d-command-menu.js` |
| `script-zoom-in`, `script-zoom-out`, `script-zoom-reset` | Desktop View menu, Ctrl + "+" / "-" / "0" (not listed in the command menu) | `20f-desktop.js` via `runScriptZoomCommand`, the `05s-script-zoom.js` keydown listener |

The export formats (`export-pdf` and the rest) dispatch through
`src/features/file-menu/local-files.ts` to the export registry wired in
`src/bootstrap/wiring/export-registry.ts`. The New
Tab page's Tour runs the `tour` action (source `button`; it cannot be
refused, so nothing changed for it). Its other buttons are different actions (a blank new script, a
starter, paste as a new script, open into this tab) and stay its own.

Browser suites `268-actions-every-surface.txt`,
`269-file-actions-every-surface.txt`, `270-save-open-every-surface.txt`,
`272-view-actions-every-surface.txt`, `273-help-actions-every-surface.txt`,
`274-more-actions-every-surface.txt` and `286-find-from-every-surface.txt`
check each surface, and the shortcut refused under a dialog.
`276-availability-follows-state.txt`,
`278-commands-as-before.txt`, `279-command-menu-listing.txt`,
`280-other-surfaces.txt` and `281-script-zoom-commands.txt` check the rules
above; all but 276 pass against the code before the registry
(4.0-development 47c0309) too, as do 270 and 286. The characterisation
suites milestone 1 adds for the next slices, `282-editor-operations.txt`,
`283-save-status-by-destination.txt`, `284-exports-from-a-fixture.txt` and
`285-save-buttons-one-state.txt`, pass against it as well. The File menu's
markup (label, `data-keys`) is still in `src/page.html`; the command menu
reads the definition.

## Adding an action

1. Define it in the `actions.ts` of the feature that owns it, and add it to the
   one ordered list in `src/bootstrap/actions.ts`, which registers every action.
   See [feature-ports.md, Rule 6](feature-ports.md#rule-6-features-own-their-action-definitions-bootstrap-owns-their-order).
2. Make every surface invoke it by id. Do not add a second listener for its
   shortcut.
3. Extend `268-actions-every-surface.txt`, or a suite of the feature, to run
   it from each surface.

The command menu lists a new action by itself, under its `group`, unless its
availability says `visible: false`; the desktop app's native menu runs any
registered id it is sent; the shortcut feature binds any `keys` it declares.

### Worked example: the script zoom commands

The three script zoom commands were the first existing commands moved onto
the registry after the File menu and header ones, as a check that adding an
action needs only its own files. Before, the desktop app's View menu reached
them through a special case at the top of `runDesktopMenuCommand`
(`runScriptZoomCommand`), and Ctrl + "+" / "-" / "0" through
`05s-script-zoom.js`'s own keydown listener, each calling
`stepScriptScale()` / `resetScriptScale()` directly.

Files the move touched:

| File | Change |
| --- | --- |
| `src/features/script-zoom/actions.ts` | The three definitions. Availability: every source acts only while Split is shown; the keys also only in the editor view (`scriptViewActive()`, as their listener checked). `visible: false`, as 3.1's command menu did not list them |
| `src/bootstrap/actions.ts` | One line: `registerAll(registry, scriptZoomActions())` |
| `src/features/script-zoom/script-zoom.ts` (the former `05s-script-zoom.js`) | Its keydown listener stays where it is (a document capture listener that matches `+`, `=`, `-`, `0` and their key codes, which a chord cannot express) but invokes the action by id and keeps the key only when it ran; `scriptViewActive()` is exported for the definitions; `runScriptZoomCommand()` is gone |
| The former `20f-desktop.js` (removed) | The special case and its import are gone; the generic path runs the id |

No other surface, feature or the command menu changed. The one change made
for it outside those files, in its own commit before the move, taught the
native menu that a registered command which is not a File menu item runs as
itself (every registered native command until then was a File menu item or a
header button). The runtime import cycle shrank from 61 to 60 modules, since
`20f-desktop.js` no longer imports `05s-script-zoom.js`. That routing has
since moved out of `20f-desktop.js` into `src/bootstrap/native-menu.ts`, which
the bootstrap supplies; a command added there the same way needs no edit to
either.

Tests run: `281-script-zoom-commands.txt` (new: the View menu's three
commands, the keys, both in the Writer, and not listed; 20/20 against
4.0-development 19c66f7, before the move and after it), `172-script-zoom.txt`
41/41, `134-settings.txt` 74/74, `135-settings-reload.txt` 22/22,
`21-desktop-shim.txt` 78/78, `279-command-menu-listing.txt` 15/15,
`174-scene-length-phone.txt` 20/20, and the unit tests.
