# Why the desktop packaging configuration looks the way it does

`desktop/electron-builder.yml` carries no comments
([plan](../IMPLEMENTATION-PLAN.md) section 2; `npm run check:comments` enforces
it). This page explains each of its settings whose reason is not visible in the
file, under the key that holds it. [docs/RELEASING.md §2](../RELEASING.md#2-desktop-installers-windows)
covers building the installers, and [ci.md](ci.md#githubworkflowsreleaseyml)
covers the release workflow that runs `npm run dist:win`.

The nine `ipc-*.ts` modules run directly through Electron's main-process
type stripping. They use erasable syntax and keep CommonJS `require` and
`module.exports`; `main.ts` names their `.ts` extensions explicitly. Electron
44.10.0, the version when this was checked, loads these files from the checkout
and from the packaged asar.
`tsconfig.desktop.json` checks them with strict TypeScript, including the
channel-specific arguments and results in `shared/desktop-contract.d.ts`.
The channel table constrains contract coverage and supplies the names and
directions accepted by the registration wrappers. The contract and
`desktop/ipc-boundaries.d.ts` contain types only and need no packaged copy.
Install both tooling packages (`npm ci` and `npm ci --prefix desktop`) before
running lint, typecheck or the full gate: the desktop check uses Electron's
own declarations. `voice-helper.ts`, `voice-composition.ts`, `prompter-share.ts`, `update-release.ts`, `print-pdf.ts`, `blob-store.ts` and `desktop-state.ts` also run through main-process type
stripping, checked by the existing `desktop/*.ts` include in that config.
`main.ts` is checked and stripped by the same main-process path. Its block-scoped
composition functions satisfy the named dependency ports at each factory call;
converted services derive their signatures from their real implementations.
The main-owned tab and window records are declared in `main-types.d.ts`, so importing their types does not
pull the composition root into each compile fixture. Native input
views retain the original rejection or coercion of unvalidated test-dialog paths
and nullable installer slots; no guard or default is inserted.

The file service, recents and document claims use the same strict check and
main-process type stripping, with real types at their IPC dependencies.

`drafts.ts` also runs through main-process type stripping. Its real store type
replaces the handwritten draft boundary, while the shared contract keeps
complete writer metadata separate from the reader's partly validated header.
The existing `desktop/*.ts` include in `tsconfig.desktop.json` checks it.

`quit-watchdog.ts`, `tab-registry.ts`, `restore-notice.ts`, `unsaved-dialog.ts`
and `window-appearance.ts` use the same main-process type stripping and
strict desktop check. Their callers name `.ts` explicitly; the restore
notice and theme-choice IPC dependencies derive from their implementations.

`close-keep.ts` and `close-quit.ts` use the same main-process type stripping
and strict desktop check. The close coordinator derives its watchdog and
dialog signatures from the converted helpers and keeps its existing
question, draft flush, settlement and quit order.

`history-fs-backend.ts` also uses main-process type stripping and the existing
`desktop/*.ts` strict check. Its transactions and disk reader use the shared
store's real types. The filesystem reader checks snapshot ids and SHA hashes;
other metadata stays unknown until the shared store sanitizes it. The shared
reader also covers IndexedDB, whose snapshot headers are not validated there.

`session-restore.ts` uses the same strict desktop check and main-process
type stripping. Its draft initialization and listing types come from the
real store, and its routing and notice functions come from their owners.
Window creation, restoration, activation and persistence keep their order.

A restored file tab that is not its window's active tab gets no page until it
is shown. `session-restore.ts` defers it only when its file is there, no other
tab holds the path, and the draft store is up and has no draft for it. Every
other tab, including any with a draft or a shared script, opens at launch. A
deferred tab is a full entry in the tab maps with `view: null`: it keeps its
id, place, path claim, saved title and the file it has to open. `layoutWindow`
in `main.ts` makes the page for whichever tab is active, so a click, a cycle,
a close, a move and reopening the file all go through one place. The file is
read then, through the normal open. Closing or quitting with a deferred tab
asks nothing, because no loaded copy exists to lose.

Measured with `tools/perf-desktop-restore.mjs` over five pairs, opening every
tab against deferring: private memory of the whole process tree at rest went
from 811 to 415 MiB with 5 tabs and from 1364 to 409 MiB with 10 (30-beat
scripts), and from 1203 to 496 MiB with 5 tabs of 300 beats. The first switch
to an unopened tab takes about 0.3 s at 30 beats and 0.66 s at 300, where an
opened tab takes under 10 ms. Once every tab has been shown, the memory saving
is gone.

Both `dist` and `dist:win:test` use `electron-builder.yml`; the latter relies
on electron-builder's default config discovery and changes the output folder
and staged app to a test build. Both therefore ship the same IPC modules.

The sandboxed renderer cannot strip TypeScript: when last tried, on Electron
44.4.5, a sandbox:true preload containing a type annotation was a syntax error.
`desktop/preload.ts` is therefore the checked source, whose bridge object
must implement `DesktopPort`. `node tools/build-preload.mjs` strips it with
Node's stripTypeScriptTypes and writes the committed `desktop/preload.js` that the sandbox runs.
The generated script still requires only Electron. Both `npm run verify`
and CI regenerate it and run `node tools/check-preload.mjs`, which requires
`git status --porcelain` to be empty for all generated scripts, including
untracked files. Run the generator after editing the source, and commit both files.
The TypeScript source and its type-only imports are not packaged;
`preload.js` remains the preload path in `main.ts` and the builder file list.
`desktop/tabstrip-preload.ts` follows the same checked-source pattern, and
the generator writes both committed preload scripts and the tab strip page script. The tab strip still
runs `tabstrip-preload.js`, which reads the same channel table over IPC;
its TypeScript source and type-only imports are not packaged. Both the
verify command and CI check freshness of all three generated JavaScript files.

`desktop/tabstrip/tabstrip.ts` is the checked source for the page script served
as `tabstrip.js` over `splitpage://tabstrip`. The generator erases types,
and `stage.mjs` copies only the HTML, generated JS and CSS into the package.
Its bridge and the preload share `DesktopTabStripBridge` in the IPC contract;
the typed page source and type-only imports stay outside the package.

## `files`

Everything listed here goes inside the asar.

| Entry | Why |
| --- | --- |
| `main.ts`, `preload.js`, `tabstrip-preload.js`, `drafts.ts` | `main.ts` requires `./drafts.ts` at load and loads both preloads by path. If one is missing from the asar, the packaged app crashes on startup. |
| `ipc-channels.ts` | The IPC channel table. `ipc-setup.ts` requires it at startup, and both preloads read it over `splitpage:ipc-table-sync`, so a packaged build without it has no bridge at all. |
| `ipc-setup.ts` | How a channel is registered (`createIpcSetup`): the `ipcHandle`, `ipcOn` and `ipcOnSync` wrappers, the sender origin and trust checks, the argument check, the refusal results and log lines, and `registerIpc`, which registers the table read, the app version and the test-mode flag itself and calls `main.ts`'s handler groups in a fixed order. The handlers live in seven named group functions that each take the wrappers: `registerFileIpc` (in `ipc-files.ts`), `registerShellIpc` (in `ipc-shell.ts`), `registerDocumentIpc` (in `ipc-document.ts`), `registerHistoryBlobIpc` (in `ipc-history-blob.ts`), `registerTabStripIpc` (in `ipc-tabstrip.ts`), `registerTestModeIpc` (in `ipc-test-mode.ts`) and, last, `registerPrintIpc` (in `ipc-print.ts`). `main.ts` passes in `ipcMain`, `app`, the test-mode flag and the window map. |
| `ipc-files.ts` | The file and recent-documents channels (`createFileIpc`, which returns `registerFileIpc`): the open and save dialogs, reading, writing and statting a file by its id, the recents list, and the session info the test harness reads. `main.ts` builds its dependency object: `dialog`, the file id registry, the file comparison (`fileKeys`), the lookup of the tab that has a file open (`tabOnFile`), `recents`, `tabOf`, `dialogParentFor`, the test dialog answers and their count, and the test-mode flag. |
| `ipc-shell.ts` | The tab boot, theme, video file, update, teleprompter browser and Follow My Voice channels (`createShellIpc`, which returns `registerShellIpc`). The work behind them stays in `main.ts` or `voice-composition.ts`: launch intents, the draft store, the update check, download and installer, opening the teleprompter in a browser and the voice helper (`voiceHelperInstance` from `voice-composition.ts`) are passed in, and the draft store, `hadPriorSession` (from `session-restore.ts`) and the update status are read through getters because they change after startup. |
| `ipc-document.ts` | The document state, renderer-ready, route-open and crash-draft channels (`createDocumentIpc`, which returns `registerDocumentIpc`): writing, discarding, taking and settling a tab's draft and answering a draft flush. It requires `./drafts.ts` (`restoreDoneAction`), `./file-service.ts` and `./desktop-state.ts` itself. The tab and window maps, the session write, routing, the draft header and size rules and the pending flushes stay in `main.ts` and are passed in; the draft store and the previous session's state are read through getters. |
| `ipc-history-blob.ts` | The six version history channels and the three image blob channels (`createHistoryBlobIpc`, which returns `registerHistoryBlobIpc`). It requires `./file-service.ts` (`toBuffer`) and `./blob-store.ts` (the image rule, the MIME sniff and the sha check) itself. `main.ts` passes in the history holds and their helpers, `shared/history-policy.ts` and the document id rule (both found through `APP_ROOT`), and getters for the history and blob stores, which it opens after startup. |
| `ipc-tabstrip.ts` | The tab strip's channels (`createTabStripIpc`, which returns `registerTabStripIpc`): its window id and state, and new tab, activate, close, reorder, move here, tear off and the right-click menu. Creating, activating, closing, reordering and moving tabs stay in `main.ts` and are passed in, with the tab map and `tabStripWindowOf`. |
| `tab-commands.ts` | The Tab menu, the tab strip's right-click menu, jumping to a tab by its number and reopening closed tabs (`createTabCommands`). It holds the closed tabs' files and shared scripts, in memory only. `main.ts` passes in the tab and window maps, activation, closing, the existing open paths and the missing-file notice, and calls `remember` as it forgets a tab. |
| `context-menus.ts` | The page's right-click menu (`pageMenuTemplate`) and showing a native menu (`createContextMenus`). Under test mode no menu is shown; the test shell reads and clicks the last one. |
| `ipc-test-mode.ts` | The `__test` channels (`createTestModeIpc`, which returns `registerTestModeIpc`): close, close tab, quit, draft status, renderer crash, duplicate-loser choice and the test shell. It registers them only when the test-mode flag is on, as before. The tab and window functions, the test logs and getters for the draft store and the previous session's state come from `main.ts`; the prompter share getter and the voice helper come from `voice-composition.ts`. |
| `ipc-print.ts` | The PDF channel (`createPrintIpc`, which returns `registerPrintIpc`): `splitpage:print-to-pdf` takes one captured print page as an HTML string and answers the PDF bytes with the number of pictures printed as placeholders. It hands the asking tab's web contents to the printer, so the print ends if that tab closes. The renderer saves the bytes through the usual save dialog and `splitpage:write-file`; the channel takes no path. |
| `print-pdf.ts` | Desktop PDF export (`createPdfPrinter`, [print-layout.md](print-layout.md#desktop-printtopdf-p3)). For each request it opens a sandboxed `WebContentsView` that no window shows, with no preload, in the in-memory `splitpage-print` partition. The page is served from memory at a one-time `splitpage://print/<random>.html` address with the print CSP as a header, and every other request is refused. Once fonts and pictures are ready it calls `printToPDF` with CSS page sizes, backgrounds, a tagged PDF and headings as bookmarks. The view is closed and the page forgotten on success, failure, a 60-second deadline, the asking tab closing and `will-quit`. |
| `prompter-share.ts` | The teleprompter's loopback listener (#86). `voice-composition.ts` creates it. |
| `voice-composition.ts` | The one owner of Follow My Voice's lifetime in the main process (`createVoiceComposition`): it creates the voice helper and the prompter share lazily, on first use, and holds both. It chooses the listener command (the fake helper named by `SPLITPAGE_TEST_VOICE_HELPER` in test mode; otherwise, on Windows only, PowerShell running `desktop/voice/listen.ps1` in development or `resources/splitpage/voice/listen.ps1` when packaged), sends a tab's events to that tab on `splitpage:voice-event` and a `relay:<tab>` session's events to the browser copy through the share, and forgets a closed tab (`forgetTab`: the share first, then the tab and its relay). It requires `./voice-helper.ts` and `./prompter-share.ts` itself. `main.ts` passes in whether the app is packaged, `APP_ROOT`, the test-mode flag, the tab map, the static allowlist and the CSP reader. The IPC channels stay in `ipc-shell.ts` and `ipc-test-mode.ts`, and `close-quit.ts` still closes the share and stops the helper at `will-quit`, through the composition's getters. |
| `close-quit.ts` | Closing a tab or a window, quitting and a Windows session end (`createCloseQuit`). It owns the flags they share: quit confirmed, quit waiting on the question, session ending, session writes frozen, the windows already cleared to close, and the update installer waiting for the quit. It asks the unsaved-changes question, waits for kept copies of gone files, settles drafts, registers each window's `close` and `session-end` handlers (`attachWindowClose`) and the app's `before-quit`, `window-all-closed` and `will-quit` handlers (`registerQuitHandlers`), and quits to run a downloaded update (`quitToInstall`). It requires `./close-keep.ts`, `./quit-watchdog.ts` and `./unsaved-dialog.ts` itself. `main.ts` passes in the tab and window maps, the draft store helpers and a getter for the store, the draft flush, the test dialog answers, tab activation, focus and destruction, starting the installer, and getters for the prompter share and the voice helper (from `voice-composition.ts`); it reads the flags back through `isQuitConfirmed`, `isSessionEnding` and `sessionWritesAreFrozen`. |
| `session-restore.ts` | Restoring the last session at launch (`createSessionRestore`): windows and tabs from `desktop-state.json`, crash drafts held and placed, launch files routed, the restore notice, and whether there was a prior session. It also registers macOS `activate`, which opens a window when none is left. `main.ts` passes in the state store, window and tab creation, the routing helpers and the draft store getter, and reads back `hadPriorSession` and `isRestoringSession`, which pauses session writes while the restore runs. |
| `close-keep.ts` | The close-time checks for a tab whose file is gone: a file check with a one-second limit, so an unreachable drive can't freeze a close (#497), and whether a kept copy really reached the draft folder (#496). It also runs the close check's question rounds (`runCloseCheck`, with `close-quit.ts`'s tabs and helpers passed in). |
| `quit-watchdog.ts` | The update restart's 3 s quit timer, which waits while the quit is still asking the user and starts again once they answer. |
| `blob-store.ts` | The content-addressed folder where images live (#82). |
| `voice-helper.ts` | Follow My Voice's listener process (#8). `voice-composition.ts` creates it and gives it its command. The PowerShell script it runs (`desktop/voice/listen.ps1`) cannot be read from inside the asar, so `stage.mjs` stages it into `resources/splitpage/voice` instead. |
| `history-fs-backend.ts` | Version history on disk (#83): the file-system backend the shared history store runs over in the main process. It requires `./blob-store.ts`, `./drafts.ts` and `./history-waiting-list.ts` itself. |
| `history-waiting-list.ts` | The version texts that no version names any more but that are still on disk: which of them wait, and removing them. |
| `desktop-state.ts` | `desktop-state.json` in the user-data folder: the windows, tabs and recent documents the next launch restores. It reads, migrates (v1 to v2) and normalizes the file, and writes it through one queue with `writeFileDurableSync` from `./drafts.ts`. |
| `update-release.ts` | Which release the update check offers: version order, the installer for this platform and architecture, allowed download hosts, URL name/tag binding, the GitHub API asset digest and the release's published SHA-256. `main.ts` fetches and downloads, enforces the release metadata's byte size, finishes partial writes and checks both SHA-256 values before installation. `desktop/test/update-release.test.mjs` covers refusals and cleanup. It also starts the downloaded installer once every window is closed. On Linux it first copies the download beside the running AppImage (`$APPIMAGE`, used only when the app runs from its `$APPDIR`) and renames that copy over it. The copy is made by `dd` in a child process that is killed after two minutes, because Electron cannot exit while one of its own file calls is stuck. It keeps a running AppImage when the download folder is cleared. |
| `file-service.ts` | The documents the renderer opens and saves: the opaque file ids that stand for paths (`createFileRegistry`), the case rule for comparing paths (`pathKey`), the one check of whether two paths are the same file (`createFileKeys`, see [saving.md](saving.md)), which launch arguments are files to open, reading a file entry, the atomic write and writing a file entry (the atomic write plus its stamp). |
| `doc-claims.ts` | Which tab holds which document id from which file, so that two tabs holding the same document from different files are noticed and the later one is asked to take a new id. The id rules come from `shared/doc-id-policy.ts`, which `main.ts` passes in, and `main.ts` still sends `splitpage:reassign-doc-id` itself, so the IPC table test sees it. |
| `recents.ts` | The recent documents list (`createRecents`): noting an opened file, removing one by its file id, clearing, persisting into `desktop-state.json` and describing the list for the renderer without paths. When a note is written straight away or with the next session write stays in `main.ts`. |
| `window-appearance.ts` | The stored theme choice in `<userData>/theme.json` (`createThemeChoice`), the window and title bar colours for dark and light, and whether saved window bounds still overlap a display. `main.ts` passes in `nativeTheme` and `screen` values. |
| `tab-registry.ts` | The maps of open tabs and windows and the two routing indexes (web contents to tab, file path to tab), how a tab or window id is minted unique, and which tab a routed path or file belongs to (`createTabRegistry`; `tabOnFile` also finds a tab that reached the file by another path). Creating, moving and closing tabs stay in `main.ts`. |
| `restore-notice.ts` | The one notice, after a session restore, that some files could not be reopened (`createRestoreNotice`): which tab it waits for, delivering it once that tab is ready, and moving it to another tab if that one closes first. `main.ts` still sends `splitpage:restore-notice` itself. |
| `unsaved-dialog.ts` | The wording and buttons of the unsaved-changes question asked before closing a tab, a window or the app, the titles it lists, and which answer each button means. Whether to ask, the test-mode answers and showing the dialog are in `close-quit.ts`. |
| `handoff-registration.ts` | Registers the build's `splitpage://` (or `splitpage-dev://`) handoff scheme at startup outside test mode (`registerHandoffScheme`). Windows and macOS use Electron's `setAsDefaultProtocolClient`; on macOS the scheme must also be in the bundle's `Info.plist`, which `mac.protocols` provides. An AppImage installs no desktop file, so on Linux it writes `<XDG_DATA_HOME>/applications/<scheme>-handoff.desktop` (hidden from menus) that starts `$APPIMAGE` when packaged (or the packaged executable, or Electron with the app folder in development) with the link, and runs `xdg-mime default` for `x-scheme-handler/<scheme>`. The entry is written asynchronously to a new file beside it and renamed into place (`writeHandoffEntry`), so an existing symlink there is replaced, not followed. It writes nothing when a path or the product name holds a control character, or the executable path holds `%` or `=`. `main.ts` passes in the platform, `app`, the scheme, the paths, the file write and the `xdg-mime` call. |

From `ipc-channels.ts` down, `main.ts` requires each of these modules at
startup, directly or through another module in this list, so each must ship
for the same reason `drafts.ts` does. A new `./module` that any of them
requires has to be added to this list: `desktop/test/packaged-requires.test.mjs`
follows the requires from the packaged files and fails if one is missing.

Two things `main.ts` needs at startup are deliberately left out of `files`:

- **The tab strip's files** (`desktop/tabstrip/index.html`, `tabstrip.js`,
  `tabstrip.css`, the two Chivo font subsets and their licence). `protocol.handle` reads them off disk, so they
  are served from `resources/splitpage/tabstrip`. `stage.mjs` stages them and
  `extraResources` ships them.
- **`shared/`** (#76). It lives at the repository root, one level above
  `desktop/`. `main.ts` finds it through `APP_ROOT`, which is the repository root
  in development and `resources/splitpage` when packaged. `stage.mjs` copies it
  there with the rest, so one path expression works in both layouts. Requiring a
  plain file from outside the asar works like any other `require`. Taking
  `shared/` out of `stage.mjs` would stop the app launching, not just break one
  feature.

  Shared modules are synchronous ES modules. `main.ts` keeps its `require`
  calls: Electron 44.10.0, the version when this was checked, returns their namespace objects before and after
  `app.whenReady`, including when the requiring code runs from an asar.
  `stage.mjs` copies their ESM `package.json` with the five modules the main
  process reaches. They have no top-level await or observable initialization
  effects, and their dependency graph has no cycles. The renderer bundles the
  same named exports directly; it needs no CommonJS wrappers.

## `extraResources`

`.stage/splitpage` → `resources/splitpage` is the folder `stage.mjs` fills: the
built app, `server/`, `shared/`, `tabstrip/` and `voice/`. Everything that
`main.ts` reaches through `APP_ROOT` comes from here, not from the asar.

## `win.target`

Both architectures, x64 and arm64, are pinned here. Without the pin,
electron-builder builds only for the architecture of the machine running it.
On the maintainer's Snapdragon machine that means ARM64 only. The old IExpress
setups fell into the same trap: 1.0.1's "x64" setup came out as an ARM64 binary
that no x64 PC could start. `npm run dist:win` also passes `--x64 --arm64`, then
runs `verify-dist.mjs`. That script reads the PE machine field of each binary
the build produced and fails the build on a mismatch (docs/RELEASING.md §2).

## `nsis`

| Setting | Why |
| --- | --- |
| `useZip: true` with `differentialPackage: false` | The app payload ships as a ZIP rather than a 7z archive. Differential packaging has to be off for that, because it forces 7z back on whatever `useZip` says: app-builder-lib's `NsisTarget.js` picks the format from `!isBuildDifferentialAware && options.useZip` (line 78 in electron-builder 26.15.3). See the 7z note below. |
| `menuCategory: Splitpage` | Puts the main Start Menu shortcut in a `Splitpage` subfolder. |
| `include: build/installer.nsh` | The installer's own macros: removing a Splitpage 1.0 install first (`customInit`), deleting the old "Splitpage (shared session)" shortcut (`customInstall`, `customUnInstall`), and the check for a running app that never force-closes one showing an unsaved-changes question (`customCheckAppRunning`, #198). |

Why 7z is a problem: 7-Zip applies an architecture-specific BCJ filter to
executables. The differential path builds the archive non-solid (`dictSize` 1,
`solid` false), so the filter lands on each PE file separately. Whatever
unpacks the payload inside NSIS cannot decode the ARM64 variant. The 2.0.1
ARM64 setup unpacked every `.pak`, `.dat`, `.bin` and `.html` file correctly
but silently dropped all seven top-level binaries, `Splitpage.exe` among them.
It then wrote the shortcuts and the uninstaller and exited 0, so the user saw
Windows looking for a `Splitpage.exe` that was never written. The x64 setup
built on the same machine in the same minute was fine, because the x64 BCJ
filter is old and every unpacker understands it. `verify-dist.mjs` now unpacks
each installer's payload to catch this ([ci.md](ci.md#githubworkflowsreleaseyml),
step `Desktop installers`).

Turning differential packaging off costs nothing here. Blockmaps are not
published (docs/RELEASING.md §3 publishes the zip, the two per-architecture setups and
`SHA256SUMS.txt`), and the updater downloads whole installers.

## `mac` and `linux`

Configured but not published. Only the Windows installers ship
(docs/RELEASING.md §2, "What's NOT verified").

`linux.icon` names `build/linux-icon.png`, a 512x512 picture of `icon.svg` with
transparent corners. Without it electron-builder takes `build/icon.ico`, which it
cannot use for Linux, and the build fails. The file is not named `icon.png`,
because electron-builder would then use it for `mac` too.
