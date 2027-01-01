# Splitpage User Guide

Each beat puts what the viewer sees on the left (**Visual**) and
hears on the right (**Audio**). Switch views in the top bar: **Split** (two
columns), **Write** (flowing narration), **Production** (on-set breakdown),
**Post** (VFX and sound), **Beat** (current-beat side panel), and **Present**
(teleprompter).

## What's new in 0.9.3

- **Sharing** no longer sends the folder paths of your linked video files, which
  0.9.2 and earlier did. For a script that is already shared, see
  **Co-writing** under [Collaboration](#collaboration).
- **Undo** and **Redo** bring back only your own changes, so in a shared script
  they keep what a co-writer changed since.
- **Your words are safer** in a slow **Save As**, when you paste formatted text,
  use **Find and Replace** in **Write**, or delete a B-roll line.
- **Underlines** in **Present** can be switched off.
- **Links** pasted into **Write** keep their titles.
- **Desktop:** closing right after typing keeps your last words, and the file
  kept for a shared script is better protected from being overwritten.
- **Pictures and attached files** are safer: a co-writer's thumbnail marks and
  files attached in a gallery are no longer lost in the cases found.
- **Phones:** **Script**, **Production**, **Post** and **Packaging** sit along the
  bottom. Tap **Script** again to choose **Split** or **Write**, and find
  **Comments** and **Beat** under **More**. **Write** opens at the beat you are
  reading.
- **Printing** scripts, shot lists and packing lists is clearer, and the B-roll
  sheet prints the grouping and filtered shots you see.
- **Imports** keep more of your text in the right place, name the table columns
  they left out, and report a damaged Word file.

## Quick start

1. Click **New script**, or drop a `.docx`, `.md`, `.txt`, `.csv` or
   `.splitpage` file onto the start screen.

2. Name your script at the top left, write your first beat, and press
   <kbd>Ctrl</kbd>+<kbd>Enter</kbd> for the next.

3. Press <kbd>Ctrl</kbd>+<kbd>S</kbd> to save (Autosave takes over from there),
   click **Present** for the teleprompter, or press <kbd>Ctrl</kbd>+<kbd>E</kbd>
   to export.

Mac: use <kbd>Cmd</kbd> for <kbd>Ctrl</kbd>. Press
<kbd>Ctrl</kbd>+<kbd>K</kbd> to search any command, or open **File ▸ Help ▸
Take the tour**.

```text
Visual                                Audio
------------------------------------  ----------------------------------
Wide shot in {kitchen}, ^Maya^ grabs  ((pause, lean in))
[gaffer tape] @Alex                   SFX: tape rip
B-roll: close-up of [gaffer tape]     Here is the trick nobody mentions.
```

In one beat: `{kitchen}`, `^Maya^` and `[gaffer tape]` feed **Production**
(`@Alex` assigns them to Alex), `B-roll:` adds a shot, `((pause, lean in))` is
a stage direction, and `SFX:` tracks a sound cue in **Post**.

## Write a script

### Beats and scenes

Scenes group beats under a header and auto-letter (A, B, C… AA, AB), restarting
beat numbers at 1 (`B.8` is beat 8 of Scene B; `B.8.2` is its second B-roll
shot). Beats before the first header belong to Scene A.

- *Edit beats:* <kbd>Ctrl</kbd>+<kbd>Enter</kbd> adds a beat;
  <kbd>Alt</kbd>+<kbd>Enter</kbd> splits at the caret;
  <kbd>Alt</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> or dragging the beat number moves
  it; **⋯** opens **Add Scene Header** or deletes the beat.
- *Archive a beat:* open the beat menu and choose **Archive**. In a shared
  script, everyone sees the same archive. Open **File > This document >
  Archived beats** and choose **Restore** to return a beat to its scene, when
  that scene is still there (this needs edit access). **Delete** stays separate.
- *Scenes:* click a header to rename, drag its grip to move the scene, or click
  its arrow to fold beats for this session (saves and exports are unaffected).
  <kbd>Backspace</kbd> or <kbd>Delete</kbd> at a header boundary asks twice and
  removes only the header. Dragging a scene above the automatic first header
  gives the original opening beats a header named **Opening**.
- *Whole beats:* drag past a text box's edge to select beats, then copy, cut,
  delete, or right-click **New script from these beats**. Pasting inside
  Splitpage keeps visuals, comments, status, B-roll and up to 16 MB of pictures;
  pasting into Word or Google Docs makes a two-column table.
- *Read time:* new, pasted and imported scripts start at **Reading speed for
  new scripts** in **File ▸ Settings** (150 wpm unless you change it); project
  files keep their own. Click the script length to change speed or
  set a **Target length**; click any beat's time to override (`1:30`, `45s` —
  turns amber if spoken words run longer).
- *Compact beats* (**File ▸ Settings ▸ Editor**, the command menu or the desktop
  **View** menu) makes each beat shorter in **Split**, so more of the script fits
  on a wide screen. Text keeps its size; use Script zoom to change that. A beat
  with several pictures shows them in one row, and **+N** opens the rest. The
  setting is yours alone: it isn't saved in the script.
- *Find & replace* (<kbd>Ctrl</kbd>+<kbd>F</kbd>): skips tagged words (rename
  tags in **Production** or **Post**). **Tag all as…** tags every untagged
  whole-word match in **Visual**. You can replace the text after a B-roll label;
  **Replace all** is one undo step and says how many matches it had to leave.

| Audio syntax | Teleprompter & read time | Tracked |
| --- | --- | --- |
| `((beat))` or **( )** button (stage direction) | Shown in **Present** (skipped by **Follow My Voice**); excluded from read time | No |
| `SFX:` or `Music:` at line start (sound cue) | Hidden in **Present** and narration exports; excluded from read time | **Post** |

### Flowing writer

Click **Write** to draft **Audio** as continuous prose: <kbd>Enter</kbd> adds a
beat, <kbd>Enter</kbd> again starts a paragraph,
<kbd>Shift</kbd>+<kbd>Enter</kbd> adds a line break.

- Click a beat number for **Join Back**, **Join Next** or **Add Visual**
  (<kbd>Alt</kbd>+<kbd>Backspace</kbd> joins back, keeping both visuals).
- Click the visual note beside the active line (or **Visual**) to edit it; add
  pictures in **Split**.
- Start a paragraph with `# ` for a scene header; use `**bold**`, `*italic*`
  or `~~strike~~` for formatting.
- Text pasted into **Write** or **Split** from another program keeps its
  formatting, links and list markers. In **Write**, each pasted paragraph becomes
  its own beat. To paste only the words, press
  <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd>.

## Media and annotations

Click **Attach** under **Visual**, or drop/paste images, videos, PDFs, audio or
YouTube/Vimeo links (macro-enabled Office files are refused). Click any tile to
open the gallery: reorder, **Make cover**, view full size, or click **▶** to
play web links and session-dropped videos. The desktop app also fetches the
thumbnail of a Dropbox video link anyone can open. Pictures embed in the script file;
local videos and files differ on desktop vs browser (see
[Desktop vs browser](#desktop-vs-browser)).

In the gallery, click **Annotate** (Pen, Highlighter, Text, Eraser) → **Done**.
Marks appear in the script, exports and teleprompter without altering the
original (**Edit annotations** / **Remove annotations**).

In the browser a dropped video plays until the page is closed. If the gallery
asks for the file again, drop it on that beat.

## Tagging and breakdown

### Tag syntax

- *Production:* Prop `[gaffer tape]` (`Prop:`), Location `{kitchen}` (`Loc:`),
  Cast `^Maya^` (`Cast:`), Gear `<tripod>` (`Gear:`)
- *Post:* VFX `~lens flare~` (`VFX:`), Music/SFX `|rain|` (`SFX:` or `Music:`)

Three ways to tag (cheat sheet: **File ▸ Help ▸ Tagging reference**):

1. *Wrap symbols* — either column, including shared scripts (no inner spaces for `^`
   or `|`). After the symbol and a letter (`[blu`), a list of that category's
   items opens: <kbd>↑</kbd>/<kbd>↓</kbd> choose, <kbd>Enter</kbd> tags with
   that name (<kbd>Tab</kbd> too, on an existing item), and <kbd>Enter</kbd> on
   the last row adds a new item. The closing symbol tags exactly what you
   typed; <kbd>Esc</kbd> closes the list.
2. *Prefix and* <kbd>Tab</kbd> — in **Visual**, including shared scripts (tap
   the hint on phones). <kbd>Tab</kbd> also completes existing names and tags
   dotted-underlined mentions.
3. *Tag field* (**Tag** on the formatting toolbar, which sits above the text box
   and hides while you type, or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd>)
   — select words, or put the cursor in a word, and a field opens under them.
   One list shows similar items, then a **New** row per category;
   <kbd>↑</kbd>/<kbd>↓</kbd> choose, <kbd>Tab</kbd> fills in an item's name,
   <kbd>Enter</kbd> tags, <kbd>Shift</kbd>+<kbd>Enter</kbd> also tags the
   other mentions, <kbd>Esc</kbd> cancels. On a word that is already tagged,
   **Tag** changes its category or item instead. With the cursor between words in **Visual**,
   **Tag** opens the category buttons for a typed tag.

- *Item names:* for Cast, Prop, Gear and Location, the tagged words become the
  item's name (letter case aside): tag `mugs` as the Prop **blue mug** and the
  script reads `blue mug`; the field shows this before you press
  <kbd>Enter</kbd>. Renaming an item rewrites every mention. Music/SFX and VFX
  keep your words.
- *Editing a tag:* click it → **Edit tag** to change its words, in **Split** and
  in **Write**. For Cast, Prop, Gear and Location that renames the item. A tag
  can't go inside or around another tag.
- *Owners:* type `@` in **Visual** to assign the production tags in that
  sentence (including tags on a `B-roll:` line) to a person. It does not assign
  the B-roll shot itself.

### Production and Inspector

**Production** opens on **Overview**, which shows what still needs prep and
who has what. **Items** lists all production tags, with a row for each repeat of
a VFX or Music/SFX tag. In **Gear**, add off-script gear or print a packing list
for sign-off. Choose **Group gear or add in bulk** to group by beat or scene, or
enter several items, one per line.
**B-roll** lists shots from `B-roll:` lines and **Add a shot**. Group shots by
beat, location or prop and mark them **Filmed** or **Reshoot**. **Print** on
this sheet prints the shots its search and beat filter show. The remaining
tabs are **Prep**, **Shoot** (by location) and **People** (**Add person**).

Click any item or shot in **Production** or **Post** to open its Inspector: set
status (Needed → Sourcing → Have it → Returned), owner, notes or links, jump to
beats, rename, or remove. Deleting a script tag leaves its entry marked **Not in
script** until removed. Both **Production** and **Post** toolbars include
**Search**, **Select** (bulk edits), **CSV**, **Print** and **Reset columns**;
**Overview** keeps only **Print**. An item's Inspector also shows its beat,
**Visual** and **Audio** side by side.

## Shoot and post

- *Filmed status:* click a beat's left-gutter lamp to cycle To do → Ready →
  Filmed; **Hide filmed** (<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>H</kbd>)
  collapses filmed beats. The beat you are working in stays open until you leave
  it.
- *Rundown:* a thin line below the top bar shows the script's progress and
  length. Click it (**Show rundown**) for the full strip: click a beat to jump,
  or drag a beat onto it to reorder. **File ▸ Settings ▸ Appearance ▸ Full rundown
  strip** is the same choice.
- *Beat side panel* (**Beat**): keeps the current beat's items, B-roll, post
  assets and comments beside **Split** or **Write**.
- *Post-production* (**Post**): tracks VFX and sound across **All post**,
  **VFX & graphics**, **Music & SFX** and **Assets & paths**. Add paths in
  **File path / link** (**Open** reveals local files; desktop adds **Browse…**)
  and use **Add post asset / edit note** for untagged deliverables. VFX and
  tagged Music/SFX have one row per beat, showing the words in the script, with
  its own status, owner, file and notes. Edit the words in the script, not in
  the list. A `SFX:` or `Music:` line is one row per sound, listing its beats.
- *Packaging* (**Packaging**, after Post): choose the video's thumbnail and
  title. Drop images on the board, paste them with <kbd>Ctrl</kbd>+<kbd>V</kbd>
  or click **Add images** (up to ten); drag to reorder, and give each a name or
  a note. The pen opens markup: draw on the picture and write a note. Your
  marks are your own layer and the picture itself never changes; **Show
  markup** hides or shows everyone's marks, and the preview always shows the
  clean picture. Write titles in the list above the thumbnails; the counter turns
  amber past 70 characters, where feeds start to cut titles off. Click a
  thumbnail, or drop a title onto one, to preview that pair in a dark or light
  feed. **Keep this pair** adds it to Kept pairs, such as "B2" for thumbnail B
  with title 2, and **Shuffle** tries another combination. Tick a kept pair's
  check mark to mark it ready for approval; **Ready for approval** shows only
  those pairs, and the copy button copies them as a list, one pair per line. In a
  shared script everyone sees the same thumbnails, titles, kept pairs and ready
  marks.
- *Publish kit* (**Packaging**, second tab): everything to paste into YouTube.
  Each scene is a chapter, with a time marked ~ while it is an estimate. Type the
  real start times from your edit, such as `1:05`, `65` or `1m 5s`, and the
  estimates around them adjust; **Paste times** fills them from a list of
  markers, and **Final length** fits the rest to the finished video. Untick a
  scene to join it to the chapter above; a scene under ten seconds starts that
  way, because YouTube needs ten. Web links from your script, comments and
  Production, and the people and music you tagged, are listed to tick; nothing
  is published until you tick it. Turn on **Use on new scripts** to start every
  blank or pasted script with this ending. The preview on the right shows the
  finished description, points out what YouTube would refuse, and takes you to
  the box behind any line you click. **Copy description**, **Copy title** and
  **Save thumbnail** hand over each part. In a shared script everyone edits the
  same description.

## Comment and review

Select words in **Split** or **Write** and click the comment button. Comments
stay anchored as you edit and accept formatting, links, images and video links.
When you cut all of a comment's words in a Split cell or a Write Visual and
paste them into another such field in the same tab, the comment moves with
the first paste. Pasting again copies just the formatted words.
Manage threads in **Beat ▸ Comments** (or **Comments** on phones): jump to
beats, reply, **Resolve**, **Assign**, or filter Open, Resolved or All. Panel
sort order never changes export order. A comment can span several beats, and its
card quotes the marked words in script order. Comments on archived beats stay in
the list.

## Presenting

Click **Present** for the teleprompter (**Size** scales text, and the list
beside it sets the text colour; click a timed block in the timeline to jump to
that beat; **Beat mode** pauses per beat; see [Keyboard
shortcuts](#keyboard-shortcuts) for controls). Turn on **Follow My Voice** to
scroll as you read aloud, starting from the line you are reading, and pick an
input under **Microphone** where supported. It tells you if it can't find your
words near that line. On desktop, click the arrow beside **Present** →
**Present in browser…** (save first; not for shared scripts) for a read-only
browser prompter while the desktop app listens.

**Hide controls** (or <kbd>H</kbd>) gives the script the whole screen; the
button in the corner, <kbd>H</kbd> or <kbd>Esc</kbd> brings them back. The
controls also hide when **Follow My Voice** starts and come back when it stops.
**Underlines** (or <kbd>U</kbd>) switches the underlines under commented and
tagged words off and on; underlining of your own and links stay.

## Save, import and export

### Saving your script

On first save (<kbd>Ctrl</kbd>+<kbd>S</kbd>), choose **Markdown** (`.md`,
default — readable table plus a Splitpage data block at the end; keep that
block intact) or **Splitpage** (`.splitpage`, data only). Saving an untitled
script sets its title from the filename (a trailing `v3` becomes a version
tag). Toggle Autosave in **File ▸ Autosave**; **Save a copy…** writes a new
project file.

The Autosave setting is the same for every Splitpage tab in this browser or app.
Turning it off in one tab stops autosave in all of them; when you turn it on
again, the other tabs save with their next edit. If two browser tabs have the
same file open and both save, the second tells you the file changed and lets you
choose what to keep.

If a save does not finish, use **Export** to keep a copy.

Display switches such as **Hide filmed**, **Mirror** and **Beat mode**, and the
Writer's text size, apply to every open tab.

**File ▸ Open…** reopens `.md` and `.splitpage` projects in full; opening
`.docx`, `.txt`, `.csv` or plain Markdown starts an unsaved script without
touching the source file. **File ▸ Version history…** keeps automatic local
snapshots on this device before destructive actions (pre-upgrade snapshots stay
under **Older history** for 90 days). From a table, Splitpage takes the Visual
and Audio columns and says which other columns it left out.

Replacing a script you never saved to a file does not lose your changes. After
**File ▸ New script** they stay in the new script's **Version history**. After
that, or when you open a file or join a shared script, a notice offers **Open as
a new script**, again at each start until you open or discard it.

### Import a revised draft

To update script text without losing your breakdown, cast, B-roll or comments,
use **File ▸ Import ▸ Paste a script…** (not **File ▸ Open…**). Paste text or
choose `.docx`, `.md`, `.txt` or `.csv` to replace or append beats. For Google
Docs, run **File ▸ Import ▸ Google Doc link…** first. In a Word file Splitpage
exported, give a sound cue you add in Word the **Sound cue** style, or it comes
back as spoken words.

### Export formats

Press <kbd>Ctrl</kbd>+<kbd>E</kbd> (**File ▸ Export…**) to export a handoff
copy without touching your saved project; **File ▸ Export again** repeats your
last export (including **Production** and **Post** CSVs).

| Format | Files | Notes |
| --- | --- | --- |
| PDF | `.pdf` | Full script, colours, comments, breakdown, B-roll (bookmarks on desktop; print dialog in browser) |
| Word | `.docx` | Full script, pictures, Post paths and B-roll notes. Re-import restores attachments and skips empty beats. |
| Markdown | `.md`, `.zip` | Stacked (`.zip` with images) or Two columns (pictures in the one file; video links and file names in the Visual column; re-importable via **Paste a script…**) |
| Spreadsheet | `.xlsx`, `.csv` | Beat rows, times, tags, B-roll, open comments, video links and file names (`.csv` reopens in Splitpage) |
| SplitShare | `.html` | Script and full Splitpage app in one offline file; edits stay inside it |
| Splitpage | `.splitpage`, `.zip` | Project copy; desktop `.zip` bundles `<script name> files` (run **Create bundle…** first for files stored outside it) |
| Narration | `.docx`, `.txt` | Audio only, no sound cues, optional stage directions (Word puts beat numbers in margin) |
| Breakdown | `.xlsx`, `.csv` | Tagged items, status, beats, owner, notes |
| Packing list | `.pdf` | Printable Gear or Props sign-off checklist |
| B-roll list | `.pdf`, `.xlsx`, `.csv` | Shots, beat, props, reshoot flags, note lines (PDF keeps current grouping) |

PDF, Word, Markdown, spreadsheets and plain text leave out comments that are only
on archived beats. **Splitpage** and **SplitShare** copies keep them.

PDF, Word, Markdown and plain text show Post links and relative paths in full.
For absolute file paths, they show only the file name.
**Breakdown** spreadsheets and **Splitpage** copies keep the full path.

## Collaboration

> **Privacy notice:** Shared scripts are **not end-to-end encrypted**. Whoever
> runs the relay, any tunnel provider in front of it, and unencrypted relay
> backups can read scripts stored on it.

Collaboration uses a self-hosted relay — see the
[relay setup guide](collaboration/relay-setup.md) to host one.

- *Share:* configure the relay in **Settings ▸ Collaboration** (desktop) or
  enrol under **Settings ▸ Collaboration ▸ Relay account** (browser), then
  choose **File ▸ Share this script…**. Desktop keeps updating an existing
  local file until you stop keeping a copy.
- *Join:* open an invite link in a browser or paste it into **File ▸ Join a
  shared script…** on desktop (enter password if asked). **Viewer** links are
  read-only (can preview history and **Save a copy…**). Use **Shared ▸ Open in
  the desktop app** to switch to desktop.
- *Co-writing:* click **Shared** (or co-writer icons) to jump to who is **Here
  now**. Wait for **Saved to server** before leaving (**Leave** warns if
  unconfirmed). Wrap-symbol tags work in both columns. You can also use prefix +
  <kbd>Tab</kbd> or **Tag**, which opens the same tag field in **Visual**. **Edit tag** changes a
  Cast, Prop, Gear or Location mention for everyone, as in your own scripts. Pictures sync; local videos and
  files stay per device. A script can share up to 200 MB of pictures at a time;
  if it is full, remove some and the waiting ones are shared (older relays
  and older shared scripts still count removed pictures).
- *Linked videos:* a shared script is not sent the folder paths of your linked
  video files; a **File path / link** in **Post** is shared as you typed it.
  Versions up to 0.9.2 did send the folder paths. They are hidden now, but stay
  in the stored data and its backups. To be rid of one, the owner uses **Stop
  sharing** and shares the script again, and the relay operator purges the old
  one.
- *Older shared copies:* one kept on this device in an older sharing format
  opens read-only. Use **Export a copy** to keep writing, or **Leave** it. An
  invitation to it can't be joined; ask its owner to share the script again.
- *Undo:* <kbd>Ctrl</kbd>+<kbd>Z</kbd> and Redo bring back only your own
  changes. A detail someone else has changed or cleared since stays as it is,
  and the rest of your step is still undone.
- *Typing together:* if a co-writer saves a note while you are typing in it,
  both versions are kept. In a one-line box such as a name or title, yours is
  saved and a notice says what it replaced. If a co-writer deletes the beat you
  are typing in, the narration you are typing stays in the script beside where
  the beat was. What you typed in its Visual goes with the beat; a word your
  keyboard had not finished there is discarded, and a notice tells you.
- *Seeing others:* another person's name shows beside their cursor while they
  type or move, then fades; point at the cursor to see it again. If they click
  outside the script, their cursor turns dotted and stays for up to 30 seconds.
  Select a person at the top to jump to them.
- *Access & ownership* (**Shared** or **File ▸ Sharing & people…**): set **Join
  policy** (Link, Approval, Members only), manage Editor/Viewer Account IDs,
  approve devices, reset link or password, **Claim ownership**, or **Offer
  ownership** (7-day expiry; previous owner becomes Editor; promoted Viewers
  must reopen). Editors can **Copy link** too while online; Viewers can't.
- *Offline edits:* offline changes sync on reconnect; overlaps open **Review
  changes** (**Put it back** restores your beat as a new beat). The same review
  opens up if a restore removes a beat, or a heading, comment, Production item,
  B-roll shot, thumbnail, title or person, while your words are still on their
  way. Only a beat can be put back; other words can be copied.
- *Shared history* (**File ▸ Version history…**): browse relay versions,
  **Show changes** diffs, named versions (**Editors can name versions**), and
  **Restore for everyone** (owner, or account Editors if enabled — saves a
  **Before restore** backup and clears Undo for everyone).
- *Exit:* **Save a copy…** makes an independent local copy; **Leave** removes
  this device only; **Stop sharing** (owner, online) ends sharing for everyone
  while keeping your local work.

## Shortcuts and platforms

### Keyboard shortcuts

Standard file, find, zoom and desktop tab shortcuts apply
(<kbd>Ctrl</kbd>+<kbd>S</kbd>/<kbd>O</kbd>/<kbd>F</kbd>,
<kbd>+</kbd>/<kbd>−</kbd>/<kbd>0</kbd>, <kbd>T</kbd>/<kbd>W</kbd>/<kbd>Tab</kbd>;
<kbd>Cmd</kbd> on Mac), plus:

| Shortcut | Action |
| --- | --- |
| <kbd>Ctrl</kbd>+<kbd>K</kbd> | Search commands… |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> / <kbd>Ctrl</kbd>+<kbd>E</kbd> | Save a copy… / Export… |
| <kbd>Ctrl</kbd>+<kbd>Enter</kbd> / <kbd>Alt</kbd>+<kbd>Enter</kbd> | New beat / Split beat (**Split**) |
| <kbd>Alt</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Move beat up or down |
| <kbd>Alt</kbd>+<kbd>Backspace</kbd> | Join with previous beat (**Write**) |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>H</kbd> | Hide filmed beats |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd> | Tag the selected words, or the word at the cursor |
| <kbd>Esc</kbd> | Close a suggestion, open tag, menu, dialog or the Find bar; once none is open, close the side panel |
| <kbd>Space</kbd> / <kbd>↑</kbd><kbd>↓</kbd> / <kbd>←</kbd><kbd>→</kbd> / <kbd>M</kbd> / <kbd>F</kbd> / <kbd>H</kbd> / <kbd>U</kbd> | **Present**: play/pause, speed, beat step, mirror, flip, hide controls, underlines |
| <kbd>P</kbd> / <kbd>H</kbd> / <kbd>T</kbd> / <kbd>E</kbd> | **Annotate**: pen, highlighter, text, eraser |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> / <kbd>F1</kbd> | **Present in browser…** / User guide (desktop) |
| <kbd>F11</kbd> | Enter or leave full screen (desktop) |
| <kbd>Ctrl</kbd>+<kbd>1</kbd> to <kbd>8</kbd> / <kbd>Ctrl</kbd>+<kbd>9</kbd> | Go to that tab / the last tab (desktop) |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> | Reopen the last closed tab (desktop) |

### Desktop vs browser

| Feature | Desktop app (Windows) | Browser |
| --- | --- | --- |
| PDF export | Direct `.pdf` with bookmarks | Print dialog (**Save as PDF**, allow pop-ups) |
| Local videos & files | Copy, Move or Leave in `<script name> files` | Lost on reload; reattach or use web links |
| Shared local files | **Locate…**, **Relink…**, **Choose media folder…** | Captions only |
| **Follow My Voice** | Offline Windows speech (one tab at a time) | Browser speech (HTTPS / localhost) |
| **Save a copy…** | Switches file, clears Undo, offers to copy files | Same with file picker; download-only browsers keep current file and Undo |
| Reopening work | Restores open local and shared tabs | Chrome/Edge reopen last file |

- *Windows desktop app:* get `x64` or `arm64` from
  [releases](https://github.com/RetroGorilla/splitpage/releases) (no admin
  rights; SmartScreen: **More info ▸ Run anyway**). Also adds `.splitpage`
  association, **Create bundle…**, `.zip` with files, **Browse…** in **Post**,
  **Present in browser…**, crash recovery and in-app updates.
- *Desktop tabs:* with many tabs open, turn the mouse wheel over the tab strip to
  scroll it. With a tab focused, the arrow keys, <kbd>Home</kbd> and
  <kbd>End</kbd> move between tabs, <kbd>Enter</kbd> opens one and
  <kbd>Delete</kbd> closes it. Right-click a tab for **Close** and **Close
  others**.
- *Phones:* Beats stack vertically. **File** and **Present** are at the top.
  Tap **Script** to return to the editor and tap it again to choose **Split**
  or **Write**. **Production** includes **Gear** and **B-roll**. **Post** and
  **Packaging** have their own tabs. Open **More** for **Comments** or **Beat**.
  Tap tag hints and long-press
  items to multi-select. When you turn your phone, the beat you are editing stays
  on screen; if you had scrolled away from it, the beat at the top stays instead.
- *App data:* **File ▸ Settings ▸ Data** (**Export app data…** / **Import app
  data…**) transfers local history, settings and column layouts; scripts stay
  in their own files.

## Troubleshooting

- **“Not saving” or file changed on disk** — Click the save status to **Merge
  them**, **Load the newer file**, **Save as a copy** or **Overwrite it** (or
  **Export a copy** from the banner). Overlapping merges keep disk text and
  save yours as an **Unmerged edit** comment (**Undo merge** reverses it).
- **External `.md` edit broke rows** — Pick **Keep Splitpage's record** or
  **Use the table's text** (rebuilds beats while keeping breakdown, comments
  and reading speed).
- **Follow My Voice hears nothing (Windows desktop)** — In Windows Settings,
  check **System ▸ Sound**, **Privacy & security ▸ Microphone** (allow desktop
  apps) and **Time & language ▸ Speech** (installed recogniser); make sure no
  other tab is listening. If the status names a microphone you aren't speaking
  into, pick another under **Microphone**.
- **Browser PDF will not download** — Allow pop-ups and pick **Save as PDF** in
  the print dialog.
- **“Image unavailable” or video will not open** — Desktop: **File ▸ Create
  bundle…**, or **Locate…** / **Choose media folder…** in shared scripts.
  Browser: reattach or use a web link.
- **Shared script “Offline”, “Access removed” or “Too large to sync”** — Local
  edits stay on this device. Keep editing offline to sync later; if access was
  removed or the script is over the sync limit, **Export a copy** before
  clicking **Leave**. Re-enter the link password if it changed.
