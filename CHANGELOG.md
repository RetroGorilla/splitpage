# Changelog

What changed for a person using Splitpage, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/); versions are in `VERSION`.

## 0.9.3 — 2026-12-30

This release stops shared scripts sending where your linked video files are
stored, and makes **Undo** and **Redo** bring back only your own changes. It
also closes more ways to lose work: words typed during a slow **Save As** or
just before closing the desktop app, left out of pasted text or lost with a
deleted B-roll line, a script lost in a crash right after leaving a shared one,
pictures and attached files removed or overwritten by mistake, and the file
kept for a shared script being overwritten. On phones, **Production**, **Post**
and **Packaging** each have their own tab, and printed pages are clearer.

Everyone who shares scripts should update: 0.9.2 still sends those folder paths.
If you have shared a script with linked videos, read **Security** below.

### Security
- Sharing a script with 0.9.2 or earlier also sent co-writers the folder path of
  each linked video file, which can hold your user name and folder names.
  Sharing a script, pasting beats into a shared one and putting a beat back no
  longer send it, and the file you shared from keeps it.
- In scripts that are already shared, this version hides those paths, but they
  stay in the stored data, in older versions and in backups. A co-writer on
  0.9.2 can still read them, and still sends their own. To get rid of a
  sensitive one, the owner uses **Stop sharing** and shares the script again as
  a new one, and the relay operator purges the old one.

### Added
- **Present** has an **Underlines** switch (button or **U**) that takes away the
  lines under commented and tagged words. It is remembered on this device.

### Changed

**Phones, Production and printing**
- In **Production**, the **Packing** tab is now **Gear**, with a **Group gear or
  add in bulk** button.
- On phones, the bottom bar is now **Script**, **Production**, **Post**,
  **Packaging** and **More**. Tap **Script** again to choose **Split** or
  **Write**. **Gear** and **B-roll** are in **Production**, and **Comments** and
  **Beat** are under **More**.
- On a phone, **Write** now opens at the beat you are reading instead of the
  end of the script, and going back without moving keeps your place.
- Rows in the Production sheets are easier to read on small screens.
- Printed scripts, shot lists and packing lists have a clearer layout.
- **Print** on the B-roll sheet now prints only the shots that its search and
  beat filter show, and says what is left out.
- Each repeat of a VFX or Music/SFX tag you add now has its own row in
  **Production** and in the saved Markdown breakdown, with its own details from
  the start. A file or status set on one beat's effect no longer shows on
  another when two people work at once.

**Importing**
- Importing a table now says which columns it left out.

**Speed**
- Moving between beats, editing Visual text and scrolling **Present** on a phone
  do less work on long scripts.
- Changing the status of many **Post** entries at once and searching a long
  script in **Write** are faster, and so is exporting app data with a long
  Version history in the browser.
- Viewers reconnect faster to shared scripts where much text has been deleted.
- Desktop: creating a bundle of a very large script no longer pauses the app
  while it compresses the text.

**Shared scripts**
- Opening a shared script or reconnecting to it no longer sends the relay
  pictures it already has. This needs the relay to be updated too.
- A shared script kept on this device in an older sharing format now opens
  read-only, with everything it holds. Export a copy to keep writing in an
  ordinary script, or **Leave** it. An invitation to such a script can no longer
  be joined: ask its owner to share it again.

### Fixed

**Words, pictures and files that could be lost**
- Words typed while **Save As** is still writing are no longer left out when you
  switch scripts.
- Desktop: closing or quitting right after typing no longer loses the last words
  while the script is busy. A script that does not answer in time is asked about
  first, as one that may have unsaved changes.
- Desktop: saves stuck on a drive that does not answer no longer stop Splitpage
  from keeping your unsaved work for recovery.
- Desktop: a crash right after **Leave** or **Stop sharing** can no longer lose
  the script. The shared copy is removed only once the script is stored on its
  own, and a notice says when it could not be removed.
- Pasting formatted text into **Split** or **Write** keeps words such as "not"
  and repeated lines that the formatted copy left out. In **Split**, this does
  not cover a copy that also has words the plain text lacks.
- **Split** also keeps a repeated web address, and the address of a blank link,
  when pasting.
- When **Replace** in **Write** replaces words that run across two beats, the
  punctuation and word endings next to them stay.
- Deleting a B-roll line keeps its latest name and description on the shot left
  in the B-roll list.
- Removing the last picture from a beat no longer leaves a blank picture whose
  removal deletes the attached files.
- **Replace** in the gallery no longer overwrites a different picture when a
  co-writer changed the cover while you were choosing a file.
- Desktop: **Save as a new copy…** and exports no longer overwrite the file kept
  for a shared script when they reach it through a folder link or another server
  name, or while its drive is slow or offline. Two exports made at once to one
  new file under two names no longer replace each other.
- Desktop: media files you drop in or that **Save As** copies are checked
  against the original, so a cut-off or changed copy is not accepted.
- Desktop: if the backup made before restoring a version is damaged, Splitpage
  repairs it or warns you before it goes on.
- Post now warns before you close or switch scripts while its Add form holds a
  file path or link and no asset name.

**Undo and Redo**
- They only bring back your own changes. In a shared script they no longer
  replace or bring back a note, owner, length or other detail that someone else
  has changed or cleared since; the rest of the step is still undone. A value
  two people set at the very same moment counts as one change either can undo.
- Undoing everything you did leads back to where you started: a value you set,
  cleared and restored yourself is no longer lost, also when you work alone.
- In a shared script, undoing a B-roll line keeps the shot's **Filmed** mark,
  note and other details when a co-writer added to it, and undoing a new owner
  keeps that person while a co-writer has items or shots assigned to them.
- In a shared script, undoing a person, packaging title or thumbnail you added
  keeps it once someone else has changed it.
- In a shared script, Undo after two people renamed the same B-roll shot no
  longer clears its note, owner, location, props and **Filmed** mark, in the
  B-roll list or in saved files.
- In a shared script, words no longer stay highlighted after the comment on
  them is undone.
- Undo no longer skips a step after you restore a beat from the archive and
  archive it again.

**Saving, version history and app data**
- A first Save or **Save As** that finishes while you are adding or replacing a
  picture, marking it up, importing or restoring a version no longer refuses or
  drops that work. In a browser, a first Save also no longer stops when you open
  a different file just as it finishes.
- **Put this beat back** no longer places the beat above the first scene, or in
  another scene that an old neighbour has moved to.
- A version that is too large to store no longer keeps other scripts' versions
  from being stored, and a version waiting to be stored keeps its pictures when
  the script gets a new identity, as after duplicating a tab.
- Importing or exporting app data no longer reports a picture as missing when a
  saved version holds it in an image conflict comment, and importing still warns
  when a version already in the history lacks one.

**Shared scripts**
- A shared script stays connected when you choose **File ▸ Open…** or **Open
  recent** and then cancel, when the file cannot be opened, or when it opens in
  another tab.
- A file that finishes loading late no longer ends a shared script you joined
  after choosing it.
- A file opened from Windows while a tab is joining a shared script no longer
  ends that shared session.
- When a version is restored while pictures or picture marks are still being
  added, they stay out of the restored version and Splitpage says so.
- A co-writer's new thumbnail appears as soon as it has downloaded, and marking
  it up waits for the picture instead of closing.
- Co-writers with the same display name no longer erase each other's thumbnail
  marks.
- A pasted video link gets its thumbnail without a click on the beat.
- A picture the relay stored damaged is repaired on reconnect. This needs the
  relay to be updated too.
- A picture added offline to a full shared script is shared after you reconnect,
  when you also removed one to make room.
- When two people close the same B-roll line at the same moment, its notes and
  other details stay with the line, in the B-roll panel and in saved files, and
  deleting the line no longer leaves an empty second one.
- A comment whose beat was joined to another no longer says "Deleted beat". It
  names the beat that has the words and says they are no longer marked.
- After two people gave overlapping words of one beat a Visual at the same
  time, its words stay in order when you press Enter in it, paste several
  paragraphs into it or give some of it another Visual.

**Importing**
- A damaged Word file is reported and your script stays as it was.
- CSV and Word import take the column headed Audio over one such as Audio notes,
  and no longer take an actor or effects column as the spoken words when a
  Dialogue, Narration, VO, Voiceover or Script column holds more text.
- Beside an **Audio** column, import now takes a Dialogue, Narration, VO,
  Voiceover or Script column as the spoken words when it holds more text,
  wherever the two stand.
- Tab-separated files and pasted sheets keep a quoted cell that holds tabs or
  quote marks in one piece.
- Importing by sentences keeps the words around decimals, web addresses and
  quotation marks.
- What you type in the import window is no longer overwritten when a chosen file
  finishes loading.
- A pasted or imported table headed **Picture** and **Words** is read by those
  headings, in either order, instead of bringing the heading row in as a beat.

**Writing, Present and printing**
- Pasting a copied link, or a numbered list of links, into **Write** keeps the
  titles instead of putting in the addresses, and a link pasted into a scene
  heading there gives its title too.
- **Write** no longer pastes a file name such as "image.png" in place of the
  words, or a Word comment that holds a link.
- Removing a scene header no longer puts its beats under a scene whose beats
  you had all deleted or archived.
- A B-roll shot now follows its prop when you delete the prop, add it again and
  rename or merge it, keeps a renamed prop's last name after the prop is
  deleted, and no longer switches props when an old name is tagged again.
- Pasting cut beats in **Write** is no longer refused after you join beats or
  edit the text under a B-roll line.
- **Replace** in **Write** moves past a scene heading that is already spelled
  that way.
- The **Beat** panel lists a B-roll shot by its name, not by the text under its
  line.
- **Present** keeps voice following and the beat number in step when you move
  through the script or it changes, and stays at your beat when you click
  **Beats**, or **Skip filmed** while in Beats. It also keeps your place when a
  co-writer splits or joins the beat you are reading.
- Resolved comments are no longer underlined in **Present**, nor left marked in
  **Split** or **Write** in the cases found.
- Printing the B-roll sheet keeps its grouping by location or prop, and the PDF
  preview now matches the PDF.
- Switching **Compact beats** keeps the line you are typing on in place.
- Cancelling a title edit in Packaging restores its character count and length
  warning.
- Comment filters keep a person selectable after a co-writer renames or removes
  them.
- Starting the tour with a side panel open and the script scrolled down shows
  its first card.

**Phones**
- Held sideways, the filtered B-roll list scrolls with **Mark Filmed** and
  **Done** above the bottom bar, and the **Write** toolbar is no longer cut off.
- The **Shoot** and **Prep** lists show item names in full.
- Tapping a comment's place link closes the comments panel so you can see the
  words.
- The beat **⋯** menu stays between the top and bottom bars. On every device,
  Esc now closes it after a click or tap.

**Desktop updates and small fixes**
- An update that cannot start is now reported instead of the app quitting
  without a word, and **Stay** cancels it at once.
- Fixed an error from undo or clear while holding a label in picture markup, and
  several small focus and layout faults, such as **Tab** stopping on two beats
  in the rundown.

### For relay operators
- A relay on 0.9.2 keeps working with this version. Update it to stop pictures
  being sent again when a shared script is opened or reconnects, and to repair
  pictures stored damaged. Storage stays at version 18.
- A script whose sharing was stopped stays on the relay until you purge it (see
  **Purge deleted scripts** in the relay setup guide). Purge it to remove old
  linked-file paths; backups keep their copies.

## 0.9.2 — 2026-12-24

This release closes many ways to lose words while saving, merging, leaving a
shared script, using version history or typing on a phone. Phones and tablets are much
easier to work on, Present can jump to any beat, and **Compact beats** fits more
of the script on screen. The screen is tidier too: the rundown starts as a thin
line, and the formatting toolbar no longer covers the line you are typing on.

Everyone who shares a script or a script file should update: an older version
can remove words in angle brackets, such as `<dim>`, from names, notes and
Packaging titles (narration keeps them) when it edits them or saves the file.

### Added
- **Compact beats**, a switch in **Settings > Editor**, the command menu and the
  desktop **View** menu, fits more of the script in Split view. Text keeps its
  size, and a beat's pictures show in one row.
- Click a timed block in the Present timeline to jump to that beat.
- Choose white, yellow, mint or blue text next to **Size** in Present. Splitpage
  remembers your choice on this device.
- **Edit tag** now works in the Writer's Audio text, in your own and shared
  scripts.
- **Settings > Appearance > Full rundown strip** brings back the full strip.
- Desktop: Ctrl+1 to Ctrl+9 go to a tab, Ctrl+Shift+T reopens a closed tab, a
  right-click on a tab offers **Close** and **Close others**, and a right-click on
  empty space in a script opens a menu.
- In a shared script, Alt+Up and Alt+Down now move beats from a Visual box in
  Split too.

### Changed

**Look and layout**
- The rundown starts as a thin line under the top bar; click it for the full
  strip. A choice you made before is kept.
- In **Split**, the formatting toolbar sits above the text box and no longer
  covers the line you are typing on.
- Beat numbers are written one way, `A.1`. Only the full rundown strip, which
  groups beats by scene, shows the plain number.
- **Visual** and **Audio** column headers are coloured and underlined.
- Buttons that discard work or cut someone off are red, switches are dark or light
  instead of blue or amber, text boxes are easier to see and drop-down lists
  match the rest of the app.
- Sliders, Gear statuses, sheet rows, buttons and close buttons line up, and Gear
  item names no longer break mid-word on a phone.
- On the B-roll list, long **Cuts against** text folds to three lines with
  **Show all**.
- In a shared script, the step names in the top bar stay for as long as they fit.
- Folding a scene and switching **Compact beats** slide the beats to their new
  places.
- Resolving a comment, reordering thumbnails and hiding the Present controls move
  smoothly, and the line you are reading in Present no longer shifts.
- Desktop: the window opens with the script already in it, the tab strip dims
  when the window is not active and uses the app's font, and the relay setup
  window looks like the rest of the app.

**Speed**
- Opening and closing side panels and searching the command menu are faster on
  long scripts.
- Autosaving and opening scripts with many pictures pause less.
- Opening one script after another no longer keeps the earlier ones in memory.
- A shared script with a long Version history opens its list much faster.

**Writing, shared scripts and Present**
- Text pasted into **Write** from Google Docs, Word or a web page keeps its bold,
  links and list markers, as it does in **Split**. Pasting as plain text still
  pastes plain words.
- In shared scripts, other people's names fade when they stop typing and come
  back when they move, type or you point at their cursor. Their place stays for
  30 seconds when they click away.
- **Follow My Voice** starts from the line you are reading, even far down a long
  script, and one misheard word no longer holds the prompter back.
- Present scrolls smoothly at low speeds and keeps the same pace from beat to
  beat. Each speed step is 0.1×.
- Splitpage tells you when a script opens in the older editor.
- Messages say "beats" rather than "rows", and Viewers no longer see
  **+ Add beat**.
- The merge review strikes out only words the merge will remove.
- Splitpage also opens shorter invitation links, which a later relay update will
  create.

### Fixed

**Saving, version history and opening files**
- Saving and replacing a script in the browser: the last words of an ordinary
  **Save** reach its file, unsaved words stay within reach when the file is
  deleted or replaced, a reload reopens that tab's script, and the tab asks
  before it closes during a save.
- Replacing a script while a slow save runs no longer puts the older script back
  over a newer one or ignores Ctrl+S in the new script.
- When two browser tabs save the same file at the same moment, the second one
  now shows that the file changed, instead of both saying "Saved" and one tab's
  words being lost.
- Saving works again in Firefox and Safari for a file you opened: **Save**
  downloads it. When browser storage is full, Splitpage no longer says the
  previous script is in Version history if it is not, offers its text, and asks
  before you close the tab.
- After you leave a shared script, changes that never reached the server are
  offered back when another script replaces them, also after the desktop app
  restarts.
- Restoring an earlier version, a recovered draft or a merged file no longer
  loses words you had typed but not yet confirmed, such as a new shot or a
  renamed person. A new script that holds only a list of people is offered again
  after you open another file.
- Words in angle brackets are no longer removed from notes, names, paths,
  packaging words and comment details, and a title that holds them survives
  being edited outside Splitpage.
- Words you type while a new script is saved for the first time are now
  autosaved too, and autosave goes on after joining a shared script fails.
- Turning autosave on or off now applies to every open tab at once.
- An export can no longer replace the script open in the same tab.
- Switching scripts no longer leaves **Save** greyed out and reading "Saving…"
  while the script before is still being written.
- Narration typed while a version is being restored or a script resumed, or
  while the desktop app reads a draft at startup, is no longer lost.
- A slow Word import no longer replaces a script you opened after it, and opening
  the script that is already open keeps what you type meanwhile.
- A half-written comment or reply is kept when a changed file is merged in, the
  file is reloaded, an earlier version is restored or the script is shared.
- Saving now includes the name you are typing in **Edit tag**, and closing asks
  first.
- A `B-roll:` line you are still in when you open another script or leave a
  shared one stays linked to its shot.
- Splitpage now tells you when the browser blocks a save, when **Save a copy…**
  is waiting for an earlier save and when a shared script could not be saved on
  this device.
- A first Save or **Save As** now asks again if the chosen file changes before it
  finishes.
- Open Version history lists update when another tab stores a version.
- **Export app data…** includes versions that could not be stored.
- A damaged script file with repeated or unreadable internal numbering keeps its
  scene headings, people, shots, comments, titles and thumbnails, and merging it
  with a changed file no longer loses a B-roll note, comment or reply.
- Version history no longer deletes older versions for nothing: copies of a
  script do not use up the limit again, and on a full disk a version is removed
  only if that makes room for the new one.
- Versions keep their pictures in the browser when its picture storage will not
  open or take them, as far as there is room, and an import says when it removed
  older versions to make room.
- Desktop: a version history that could not be read says so instead of looking
  empty, and works again by itself.
- Typing a file path in an item's side panel waits for the usual autosave pause
  instead of saving on every letter.
- A script file dropped on the **New script** page stays linked to its file, so
  **Save** writes back to it (desktop, Chrome and Edge). **Save a copy…** starts
  in the script's folder and suggests its name and file type. The desktop app
  says when a script file cannot be read.

**Merging changed copies**
- Merging a changed Markdown file whose table gained or lost beats asks which
  beats to use, instead of leaving out what was written outside Splitpage.
- Merging keeps edits to comments and replies, a renamed or re-described B-roll
  shot, a comment you unassigned and a reshoot flag you cleared.
- When both copies changed the same scene heading, tag name, B-roll shot or
  packaging field, the other wording is kept as an **Unmerged edit** instead of
  being dropped, and a new heading survives when the other copy deleted or moved
  its beat.
- Merging two copies keeps picture, video and link changes when one copy changed
  the beat's cover, and merging tags by renaming no longer says your changes were
  not saved.

**Shared scripts**
- Your typing no longer stops until you reload, or lands at the end of the beat,
  when a co-writer splits or joins a beat as you type in it. Your caret and
  selection stay with their own words.
- When a version is restored while your last words are on their way, you are
  offered the words it removed: a beat to put back or copy, and words in a
  heading, comment, item, shot, thumbnail, title or person's name to copy. Those
  words are listed to copy too if someone deletes them while you are offline.
- A co-writer's save is no longer replaced without a word by the box you are
  typing in: notes are merged, and one-line boxes say what yours replaced. Two
  notes written for the same thumbnail are both kept.
- Words held after a refused change no longer replace what a co-writer saved in an
  item's notes, file path or name without saying so.
- A beat left with an empty Audio after a join can be typed in again.
- Changing someone from Editor to Viewer no longer locks them out of the script.
  A new Viewer is told when words they typed were not sent.
- A co-writer's edits no longer move the Writer or the Comments list away from
  what you are reading, close tag suggestions, beat menus, the link box or a
  B-roll note, or interrupt scene names, comment drafts and the Inspector.
- **Show changes** in version history names changes outside the words, such as
  Production items, B-roll shots and comments, and **Put this beat back** also
  restores the details of a deleted shot or item.
- Words you were still typing in one script no longer appear in another script
  you join or open.
- Alt+Up and Alt+Down now ask before moving a scene's only beat removes its
  header.
- Redo no longer leaves two labels and two shots on a B-roll line that a
  co-writer had already turned into a shot.
- Holding a key such as Backspace no longer disconnects you briefly.
- When a co-writer deletes the beat where you are composing a word with an input
  method or phone keyboard, typing no longer stops. A word in Audio is kept; in
  Visual, a notice says it was discarded.
- Words composed with characters a script does not store, such as the zero-width
  space on a Khmer keyboard, are kept and no longer stop typing.
- A picture the server refuses is now reported. Removing pictures from a full
  script makes room for new ones on an updated server, and the waiting pictures are
  then shared.
- Backspace at the start of a scene heading in the Writer keeps the scene's name
  as a beat instead of deleting it, and Delete at its end moves on to the first
  beat.
- You can write a note on an item that came with pasted text and rename it, also
  after two people renamed an item at the same moment.
- Renaming a B-roll shot whose line a co-writer just changed works on the next
  try.
- Present and the rundown show a co-writer's new scene names at once, the time
  left follows their reading speed and beat lengths, **Follow My Voice** stops
  when no narration is left, and open thumbnail markup stays current.
- Dragging a beat no longer fails, or lands one place off, while a co-writer
  types.
- With several shared scripts open in tabs, each tab reopens its own after a
  reload, and pasting an invite link into a tab that already used it opens it
  again.
- Viewer links show the right read-only message and turn off the Comment
  controls.

**Writing and Split**
- Undo and Redo no longer lose text, waste presses or do nothing after B-roll
  lines and shots, and notes and file paths in Production and Post undo word by
  word. Undo no longer changes the script behind Present or a dialog.
- In the Writer, typing after pasting beats no longer replaces them, a cut beat
  with a comment can be pasted back, and Backspace in a blank beat no longer eats
  the text above it.
- **Replace** and **Replace all** now change text after a B-roll label, and
  **Replace all** keeps going past matches it cannot change and says how many it
  left.
- Pasting spreadsheet cells and other words that come with a picture of
  themselves into the Writer pastes the words.
- Typing or pasting the same text over a selection in the title or a scene
  heading no longer lets the next letter overwrite it.
- **Edit tag** stays beside its tag when a panel opens, the window changes size or
  the page moves.
- Typed words stay where the caret was after closing Find in the Writer, and a
  beat that becomes Filmed no longer collapses while you type in it with **Hide
  filmed beats** on.
- Keys next to a tag or B-roll label work as they do next to plain text, and you
  can keep typing after tagging, editing a tag or undoing either.
- **Edit tag** keeps your letters when someone else types beside the tag or
  after you undo a B-roll shot, and Tab stores the change.
- Pasting a very long text into the Writer no longer freezes the app, and typing
  in Find stays responsive on very large scripts.
- A line break at the end of a cell is stored once, dragged text moves instead of
  copying, and Ctrl+Backspace and Ctrl+Delete join beats at a beat's start or
  end, as the plain keys do.
- Backspace and Delete at a scene header in Split work again: the first press
  asks, the second removes the header.
- The page follows the caret as a typed line wraps past the bottom of the window,
  and the caret no longer jumps back just after it is moved. Ctrl+A, Page Up and
  Page Down right after correcting a letter keep the new selection or place.
- Selecting a whole B-roll or Packaging note and typing replaces it, also when
  the panel updates at that moment.
- Splitpage now explains what to do when it loses your editing position or an
  edit is still in progress.
- Plain text pasted over a whole tag stays plain, and Enter after undoing a typed
  tag no longer makes an item with `^` or `|` in its name. Enter or a pasted
  line break in the script title no longer shows a warning.
- The comment box always opens with the cursor in it, and Esc there keeps the
  Writer open. The formatting buttons work in the Visual box.
- A pasted picture and caption warns you if you switch scripts before the picture
  has loaded.

**Production, galleries and imports**
- Words typed into a panel but not yet entered stay when it redraws, and adding
  a post asset with a link and no name keeps what you typed.
- In a shared script, a new person or location you cancel or clear in Production
  or the B-roll panel is no longer saved later.
- Item notes stop at 2,000 characters and say so, instead of losing the end.
  Undo works on Scene prep notices, and Ctrl+Z works inside an item's Notes and
  File path boxes.
- When one of several dropped or pasted pictures cannot be read or stored, the
  others are still added.
- The picture window and its buttons stay put while a co-writer types.
- Restoring an archived beat puts it back in its scene after the scene has moved,
  and a comment keeps its whole quote when its words span beats.
- Import keeps Audio beside merged Word cells, keeps an opening row that begins
  with words like "Camera" or "Audio", reads bold or italic Markdown column
  headings and reads files with old Mac line endings.
- Removing a thumbnail or title offers **Undo**. Long video links are no longer
  lost, a file dropped outside a drop area no longer leaves the page, and a beat
  pasted into another script no longer points at that folder's same-named file.
- Production keeps the words you are typing when a shot is removed.
- In the gallery, removing annotations or Shift+Left and Shift+Right acts on the
  picture you chose, even if another change has just arrived.
- Renaming a B-roll shot with **Rename in script** keeps the comments, tags,
  links and formatting on the words that did not change.
- Production, Post and galleries keep the right pictures, labels, locations and
  scene filters when the script changes, and show clearer icons, counts and links.
- Word import keeps pictures in headings and text in nested tables, CSV import
  honours a single named script column, and **Paste a script** keeps multiline
  spreadsheet cells together.

**Exports**
- A Markdown export shows what you typed: lines that start with a dash, a number
  or `>` no longer turn into lists or quotes. Importing it again keeps blank lines
  and leaves sound cues upright.
- Exports other than **Splitpage** and SplitShare copies leave out comments on
  archived beats. Two-column Markdown, CSV and
  Excel carry video links and file names, two-column Markdown keeps every gallery
  picture, and Word and Markdown warn when pictures are missing.
- Opening an export again keeps italic "Visual —" dialogue in Audio, spoken
  double parentheses in new Word files, parentheses inside CSV stage directions
  and transparent pictures in Word.
- Word and Excel files open when a script holds unusual characters, tall pictures
  stay on the page, Markdown comments keep their text, long titles leave the PDF
  page number in place, and Excel says when it cuts a long cell.

**Getting around**
- Present works from the Writer, going back to Split keeps your place, and side
  panels and the comment box no longer move you. The Production and Prep counts
  match what they list, and when you change your name, later edits are signed
  with the new one.
- Production and Post lists keep the keyboard when they update, and Esc and Tab
  keep working in dialogs. The "changed on disk" message and its merge review
  take the keyboard and give the caret back.
- Follow My Voice says what is wrong when it cannot start, hears nothing from the
  chosen microphone or cannot find your words in the script.
- A new notice always comes into view.
- Switching views keeps the keyboard, and Esc closes scene renaming at once.
- The tour opens in the script view, skips steps with nothing to point at, and its
  buttons are no longer covered.
- Command menu export entries follow changes made while it is open.
- Hide filmed beats, the rundown size, Writer text size and the Present switches
  now apply in other open tabs.
- Document shortcuts no longer act behind **Archived beats**, and Viewers are told
  why they cannot restore from it.
- The reading speed box closes when another script opens, and a file with a
  damaged beat edit time opens.
- Present: **Play** while **Follow My Voice** is starting cancels the start, and
  **Hide filmed** takes effect at once.
- Present's buttons no longer move when the microphone list fills in.
- In the browser, two videos with the same name and size no longer play each
  other's clip, and a video added in the desktop app plays after you drop it on
  its beat again.
- The teleprompter no longer jumps ahead when you come back to the app.

**Phones and tablets**
- On Android, tapping or changing a word no longer writes it twice, and tapping a
  tag, a hint or a formatting button, or another beat in the Writer, keeps the
  word you are typing.
- In **Write** on a phone, the bottom bar stays in view so **Script** takes you
  back.
- The caret, tag lists and the Writer's Visual box stay above the on-screen
  keyboard, and turning the phone keeps your place.
- Notices, **Import**, the Find bar, side panel titles and the script title in
  **Write** fit the screen.
- Phone keyboards and input methods can replace a selection that holds a whole
  tag or, in the Writer, reaches across beats, as typing already could.
- On a tablet, you can drag Production's column edges with a finger, and an
  interrupted panel resize ends.

**Desktop app**
- Full screen no longer shows the tab strip over the script.
- The window no longer grows at every start on a scaled display, a window left
  mostly off screen comes back within reach, and a tab that keeps crashing says so
  and offers **Reload**.
- Scripts on a drive or network that is away no longer hold up the start or lose
  their tabs, also when a tab is first shown or reloads after a crash; it offers
  **Try again**. Unsaved changes to such a script open after two seconds as an
  unsaved copy, and opening it from Recent no longer freezes the app.
- A file opened while its tab or window is still closing is no longer lost, and a
  file or shared script link opened while Splitpage is quitting keeps the app
  open and opens.
- Several files opened at once each get a tab, a maximised window stays maximised
  after a restart, a failed save says why in plain words, and opening Splitpage
  while it finishes a save works. A window you chose to close still closes when a
  tab was moved out of it, and a tab torn off a maximised window stays on the
  screen.
- A tab can be dropped anywhere on another window's tab strip. The strip keeps
  clear of the window buttons, keeps the current tab in view, scrolls with the
  mouse wheel and works from the keyboard.
- **Present in browser** is no longer offered in a shared script, where it could
  not work.

**Looks**
- Split no longer jumps or draws beats over each other when you edit a beat, fold
  a scene or rename one.
- Menus, dialogs and the Production inspector fade out when they close, and
  reduced motion also stops smooth scrolling.
- Resolved comments look resolved in the Writer.
- The formatting toolbar and your name in the top bar are no longer covered or
  cut off.
- Changing the theme no longer fades the text out for a moment, and the rundown
  stays lined up and moves smoothly.
- B-roll shot numbers, monospace text, Production arrows and labels and the empty
  Production, Post and sharing screens are tidier.

### For relay operators
- A relay on 0.9.1 keeps working with this version. Update it when you want the
  new picture limit, which counts only the pictures a script uses, and live
  updates of shared version history. The new limit does not apply to older shared
  scripts, which keep the old count until they are upgraded. Storage stays at
  version 18.

## 0.9.1 — 2026-12-22

Save now includes what you are still typing in a note or a name, and unsaved text
is much harder to lose when you open, reopen, merge or share scripts. In a shared
script you can copy a link to one beat.

### Added
- In a shared script, **Copy link to beat** copies a link that opens the
  script at that beat. It is in a row's **⋯** menu in the table and in the
  Writer beat menu. The link carries no invite: members jump to the beat, and
  anyone else is asked for the usual invite link. The relay needs 0.9.1 before
  these links work in a browser.

### Fixed
- Typing inside a link keeps the link in one piece again instead of splitting
  it, in your own and shared scripts.
- When a join in Split view keeps both beats' visuals, the notice says so
  again.
- Pasting text that holds a web or Google Docs image pastes the words again.
  The image is left out with a warning; stored pictures in the same paste are
  still added.
- Moving several selected beats with Alt+Up/Down or **Move beats** now asks for
  a second press before it removes a scene header, as moving one beat does.
- A scene emptied by moving its beats away no longer comes back when beats are
  later dropped above the next scene.

**Saving and opening files**
- Save now includes what you are still typing in a note, a scene or shot name, a
  new crew member, a packaging title and similar boxes. Until it is saved the
  header says "Unsaved changes" and closing asks first. Before, those words could
  be lost without a warning.
- When a first Save is refused because its file was opened or changed in the
  meantime, your unsaved text is kept as its own script. Splitpage keeps
  offering **Open as a new script** until you open or discard it.
- A first Save that finishes after you moved on to another script no longer
  writes over a file whose content changed in the meantime, even when its time
  and size stayed the same.
- A script you never saved to a file stays within reach however many scripts you
  open after it. Splitpage offers its text again with **Open as a new script**,
  also when you join a shared script, or when a first Save fails after you
  opened something else.
- A long list of notices scrolls instead of running off the top of the window,
  and long file names wrap.
- Reopening a file while it is still being saved waits for the save and opens
  the saved text, instead of showing the older version.
- The "changed on disk" message closes when you open another script, or the same
  file again, instead of staying over it. If your last changes were not saved to
  that file, Splitpage says so.
- Desktop: quitting right after Save waits for the file to be written, instead
  of losing that save.
- Desktop: the same script can no longer end up in two tabs when it is opened
  through a folder link, while another tab is still saving it, or (on macOS)
  under a name that differs only in letter case. Two tabs can no longer pick the
  same file for a save that has not finished either.
- Desktop: opening a file that is missing or that Splitpage can't read now says
  which file and why, from another window, the command line or at startup. A file
  opened during startup no longer leaves an extra blank tab.

**Merging and Production items**
- The merge review reads the file on disk again when it opens and counts a
  change only you made as a difference. For each tag, crew member, B-roll shot
  and comment it says whether the merge takes the file's version, keeps yours or
  combines them.
- Merging no longer drops your notes, owner or status when both copies added the
  same tag, and renaming an item onto another keeps its file path. Values that
  lose stay on the item as an **Unmerged edit**.
- An unmerged edit you already settled no longer comes back after the next
  merge, and removing a person from the crew no longer leaves their internal id
  in one.

**Writing**
- Typing a note in Gear or Production, or a reply to a comment, no longer loses
  the cursor when the panel updates.
- **Update list** in Gear changes only the lines you changed. An item renamed or
  added while the list was open is no longer deleted.
- In a shared script, a co-writer's typing no longer moves your cursor in the
  Writer's Visual box or in **What to film**, or closes the **+ Person** box.
- In a shared script, a note, name or title box you have clicked into but not
  typed in shows a co-writer's change at once. It used to write the old text back
  over it.
- Pasting an older beat that holds a tag inside another tag gives both the names
  of their Production items. An item's notes stay open when you rename it with
  **Edit tag**. Pasting into a very long beat, or renaming a tag in one, no
  longer fails.
- After joining two beats, a tag inside a tag that runs across the join can be
  changed again.
- Backspace at the start of a Visual cell, or Delete at its end, no longer shows
  "This action is not available here yet."
- A tag rename blocked by hidden characters in a mention says so, and a paste
  that has to take a tag off its words tells you which tag and why.
- Pasting from web pages and Word keeps the lines you see in the source: line
  breaks in code, headers and side panels on their own lines, one marker per
  Word list item, and no extra empty lines from nested quotes.
- A web address with a user name before the host, such as
  `https://name@site.com`, no longer becomes a link as you type or paste.

**Present**
- Playback keeps each beat's speed after a beat with a length of 0 seconds or
  one that ends partway along a line. It also keeps your reading place when the
  control bar changes height, a font loads late, or a co-writer edits around the
  word being read.

**Import and export**
- A picture that can't be loaded no longer stops a PDF export, and one with
  damaged data no longer prints blank. Either prints as a "Picture unavailable"
  box, and Splitpage says how many were affected.
- Warnings about pictures left out of an export appear after the file is saved,
  not behind the save dialog, and no longer appear when you cancel.
- A Word export you edited and saved in Word opens as your beats again, without
  an extra first beat, stage directions turned into spoken text or comment
  numbers in the words.
- Opening a Word file keeps text in form fields and boxed notes, one-column
  tables, tables with a picture column, every picture in a paragraph,
  non-breaking hyphens and the part of a link after `#`.
- A sound cue in an older Word file is read as a cue when formatting splits its
  `SFX:` label.
- Two-column Markdown no longer reads typed text that looks like a picture as a
  picture.
- A CSV file with a "Voiceover", "B-roll" or "Screen" column goes into the right
  columns, and its sound cues come in as cues. A Splitpage CSV saved again in
  Excel no longer gets apostrophes in front of lines that start with `-`, `@`,
  `+` or `=`.
- CSV and text files saved by Excel or an older Windows program keep their curly
  quotes, dashes and accents.
- Pasting from a spreadsheet keeps a cell with line breaks in one beat. Scripts
  that put `AUDIO:` before `VISUAL:` are paired correctly, and pasting a saved
  Splitpage `.md` no longer adds extra beats.
- A file whose title holds words in angle brackets keeps them.
- The packing list's "Back" heading fits on one line, and the export preview
  heads its first column "Beat".

### For relay operators
- A relay on 0.9.0 keeps working with this version. Update it when you want links
  to a beat to work in a browser. Storage stays at version 18.
- Removing someone's access right after they finished downloading a picture or
  version no longer breaks the next request on that connection.

## 0.9.0 — 2026-12-20

Post now tracks effects and music beat by beat. Click a task in Production
or Post to see its beat, and mark a thumbnail and title ready for approval
in Packaging. Web addresses become links as you type or paste them.

**Relay operators** should update the relay before rolling out the app.
Check the backup and invite link details under **For relay operators** below.

### Added
- In a shared script, Editors now have **Copy link** in the **Shared** menu,
  so the owner no longer has to send every invite. It copies the link as it is
  now, also after the owner resets it. Viewers don't have the button. The relay
  needs an update first; see **For relay operators** below.
- Clicking an item in **Production** or **Post** now shows its beat in the
  Inspector, with the Visual and Audio text side by side. If the item is in
  several beats, the arrows step through them.
- A web address you type or paste in the script becomes a link by itself:
  typed ones when you press Space after them, pasted ones right away. It works
  in the Visual and Audio columns and in Writer, in your own and shared
  scripts. After typing, the first Undo takes the link off and keeps the words.
- Packaging: mark a kept pair **Ready for approval**, show only the ready
  pairs, and copy them as a list. Kept pairs now show their thumbnail.
- More of the editor now works in a shared script, for everyone in it and
  with Undo:
  - Assign a comment thread to someone.
  - Set the target length and the reading speed; everyone sees the new
    target and timings.
  - Move a scene with **Move scene ↑/↓** or by dragging its header; all its
    beats move with it.
  - **Tag all mentions**, **Remove label** and deleting a tag that still has
    labels, each as one undo step.
  - Comment on selected words in Writer.
  - Cut selected beats when the browser only offers its newer clipboard, and
    use the **Undo** button on the "beats cut" and "beats deleted" notices.
  - Use the **Tag** button and tag field in Writer and in the Audio column,
    not only in the table's Visual column.
  - **Also tag the other mentions** (Shift+Enter) in the tag field tags every
    other mention of the words in both columns.
  - **Join Back**, **Join Next** and Alt+Backspace join beats in Writer.
  - In Writer, Backspace at the start of a scene and Delete just before a
    heading move the cursor into the heading.
  - In Writer, a heading whose text you delete stays empty while you are in
    it and is removed when you leave it.
  - **Use my version** on an imported conflict comment for text or a title.
    It does not set tag owners from an `@Name` or add people or B-roll shots
    named in the restored text.
- In a shared script, Undo and Redo now say so when they skip a step that
  someone else has since changed.

### Changed
- A tag can no longer go inside or around another tag, in your own scripts or
  shared ones. Splitpage says so and leaves the words as they were. Tagged
  words pasted into a tag you are editing take that tag only. Nested tags
  already in a script stay as they are.
- **Post** now lists VFX and tagged Music/SFX beat by beat. Each row shows the words tagged in that
  beat as they read now, so editing them in the script updates the list. An
  effect used in three beats is three rows, each with its own status, owner,
  file and notes, so you mark it done once per beat. A pasted copy of an effect
  already under way keeps its owner, file and notes, and starts as **Needed**.
  A `SFX:` or `Music:` line is still one row per sound, listing its beats.
- A beat's edit stamp is one short line: a dot in the editor's colour and the
  time for an edit today, then hours, then days. Hover over it to see who
  edited the beat and the full date and time.
- Pressing **Tag** on a tagged word now changes its category or item in
  Writer's beats and in boxes that hold a picture or video, as it does in the
  table, in shared scripts too. It is one undo step, and the picture or video
  stays where it is. A tag that continues past a picture or video can't be
  changed; the row is greyed out and says why.
- Present keeps the flow tabs at the top, with Present shown as the current
  step. Click any other step to leave Present and go there. While the script
  plays or follows your voice the tabs slide away; move the pointer to the top
  edge or pause to bring them back. Esc still closes Present.
- Beat mode is now a **Scroll | Beats** switch, so the way back to scrolling is
  always in view. The beat stepper opens out of the Beats side.
- Opening Present eases the script and the control bar in.

### Fixed
- In a shared script, typing `((words))` in the Audio column or the Writer now
  makes a stage direction, and one Undo gives the brackets back. With only the
  cursor in a direction, the **Direction** button takes that direction off.
- After Escape closes the list of names for a typed tag, the list opens again
  for the next tag typed right after it.
- Editing the words of a `SFX:` or `Music:` line keeps its item's status, owner
  and notes in Production and Post. The edit used to leave the old item behind
  and start a new one at Needed. Undo brings the old words and name back
  together.
- Present's control bar no longer wraps **Close** or other buttons onto a
  second row on windows a little wider than 1500 pixels. The bar now switches
  to its compact size whenever the full one would not fit on one row.
- A note being typed on the Production B-roll sheet is no longer saved early,
  and the box no longer loses the keyboard, when the sheet redraws, for
  example after a co-writer's edit. The same holds for the sheet's add-shot
  box.
- In a shared script, changing a tag's category no longer fails with "That
  tag changed" when the tag partly runs under another tag. A change that
  would flip how two tags nest across joined Audio rows is refused instead of
  written; remove the tag and tag the words again.
- In a shared script, **Tag all mentions** and Find's **Tag all as…** no
  longer skip a mention that runs across joined beats, and the number they
  offer is the number they tag.
- In a shared script, joining a beat onto a group that starts with an empty
  beat keeps the space between the two texts.
- Dragging a scene by its handle now works wherever you let go. The scene
  lands between scenes, at the place nearest the pointer, and the drop line
  shows that place, also while the page scrolls during the drag. Before, a
  drop in the gap above a scene heading or below the last beat was ignored,
  and the line could show a different place from where the scene landed.
- Importing a CSV or two-column Markdown file that Splitpage exported keeps
  its empty beats. Word files bring attached files back as attachments instead
  of beat text, and CSV files without a header row recognize beat numbers such
  as `B.8`.
- Word, PDF, Markdown and plain text exports now include Post links and
  relative paths. For absolute file paths, they show only the file name.
  Word and Markdown keep the line breaks in B-roll notes.
- **Export app data** includes the last sheet you had open in **Production**
  and **Post**. Importing it never replaces a choice already made on this
  device.

### For relay operators
- The relay upgrades its storage to version 18 the first time the new version
  starts, after a verified backup under `backups` in the data directory.
  Scripts already shared keep their links, members and passwords. An older
  relay cannot open the upgraded storage.
- The relay now keeps the current invite link of each shared script in readable
  form, so that Editors can copy it. Relay backups contain it too. For a script
  shared before the upgrade, Editors can copy the link once the owner has opened
  its **Shared** menu.

## 0.8.0 — 2026-12-10

This release adds Packaging, a step after Post for choosing a video's
thumbnail and title. Cast, Prop, Gear and Location tags now keep the script's words equal to the
item's name, and renaming or merging an item rewrites every mention in one
undo step. Tagging uses one small field that suggests items, typing a tag
symbol opens a list of that category's items, and the formatting toolbar sits
by the cursor. Pasting from Google Docs, Word, spreadsheets and web pages keeps
lists, headings and tables in shape. Many saving, desktop, shared-script,
export, Writer and teleprompter bugs are fixed. The relay's own code is
unchanged from 0.7.0; a relay rebuilt from this release serves the new app.

### Added
- **Packaging** is a new step after Post for choosing a video's thumbnail and
  title. Add up to ten thumbnails, mark them up with notes, write titles, try
  them together in a feed preview and keep the pairs you like. It works in
  shared scripts too. On phones, open it from the command menu.

### Changed
- For **Cast**, **Prop**, **Gear** and **Location**, the tagged words in the
  script are the item's name; only letter case may differ. Select `mugs` in
  the Audio column, tag it as the Prop **blue mug**, and the script reads
  `blue mug`. The same rule holds wherever a mention is made or changed, and
  each change is one undo step:
  - Renaming an item in Production rewrites every mention to the new name, in
    both columns and in Writer. Renaming it to another item's name merges the
    two.
  - When one tag sits inside another, the outer item follows. Renaming the
    Cast **Maya** to **Maya Lopez** renames the Location **Maya's kitchen** to
    **Maya Lopez's kitchen**. If the outer item can't follow, the rename is
    refused and the notice names it.
  - Changing a mention's words with **Edit tag** renames the item and its
    other mentions when you finish with **Done**, Enter or a click elsewhere.
    If you delete all its words, the mention stays open for a new name.
  - A pasted mention takes the item's name.
  - In shared scripts, items the script uses can now be renamed and merged
    the same way, and **Tag all as…** writes the item's name over matches
    that read differently. **Edit tag** works there too: finishing a changed
    mention renames the item, or changes only that mention when the name
    stays the same, on everyone's copy, and one Undo puts it back.
  - **Music/SFX** and **VFX** tags keep the words you wrote. Mentions in older
    scripts keep their words until their item is renamed.
- Tagging selected words opens a small field under them instead of a dialog,
  from **Tag** or Ctrl+Shift+L, in both columns and in Writer. The field is
  one list: items with a similar name first, then **New** with a row for each
  category (Prop, Location, Cast, VFX, Music/SFX, Gear), each showing its
  icon and wrap symbol. The highlight starts on the category you used last,
  or on an item whose name matches exactly, so Enter never tags with a
  different name than the one in the box. ↑ and ↓ choose, Tab fills in the
  highlighted item's name, Enter tags, Shift+Enter also tags the other
  mentions, and Esc or a click outside leaves the script as it was. A row
  that would change the words shows the new words before you press Enter.
  Each tag is one undo step, and tagging no longer shows a notice. In a
  shared script, **Tag** in the Visual column opens the same field.
- **Tag** or Ctrl+Shift+L on a word that is already tagged changes the tag
  instead of adding a second one inside it: pick another category or item
  from the list, and Enter on the current one leaves it as it is. A Cast,
  Prop, Gear or Location pick rewrites the words to the item's name. A choice
  that can't be made, such as one that would change a tag around or inside
  it or join the tag next to it, is greyed out and says why. This works in
  shared scripts too, as one change for everyone and one undo step. It isn't
  available yet in Writer's beats or in a box that holds a picture or video.
  To put a tag inside another, select part of its words, or use **Edit
  tag**.
- **Tag** or Ctrl+Shift+L with nothing selected picks the word at the cursor
  and opens the field on it. With the cursor between words, **Tag** in Visual
  still opens the category buttons for a typed tag. If the name you pick
  already reads in the words around it, such as `coffee` tagged as **coffee
  grinder** just before `grinder`, the tag covers those words and nothing is
  written twice.
- Typing a tag symbol and a letter, such as `[blu`, opens a list of that
  category's items under the cursor instead of one grey name. ↑ and ↓ choose,
  Enter tags with the highlighted name, Tab does too on an existing item, and
  Enter on the last row adds what you typed as a new item. On that row Tab
  keeps its usual job, such as finishing an open `VFX:` tag around the words.
  While the list is open, Enter doesn't start a new line.
  The closing symbol still tags exactly what you typed, and Esc closes the
  list and keeps your words. Items from other categories are no longer
  offered.
- Except on phones, the formatting toolbar sits just above the selected words
  or the cursor instead of at the box's corner, goes below them when the top
  bar is in the way, and hides while you type. A click, an arrow key or a
  selection brings it back.
- When you type on a line at the top or bottom edge of the window, the script
  moves only far enough to keep that line clear of the edge and of the top
  bar, instead of jumping the line to the middle. A list of tag items that
  opens on such a line stays open.
- Esc closes whichever side panel is open (Comments, Version history, the
  Production panel, Gear, B-roll or Beat), once anything nearer, such as a tag
  suggestion, an open tag, a menu or the Find bar, has used the press. Each
  press does one thing: with a panel beside Writer, the first Esc closes the
  panel and the next closes Writer. Focus goes back to where you were in the
  script, and a panel field you've typed in keeps the panel open.
- An empty title box shows a grey **Untitled Script** hint. The title itself
  stays empty.
- A script pasted on the New Tab page, or a `.txt`, `.md`, `.docx` or `.csv`
  file opened as a new script, starts at **Reading speed for new scripts**
  from Settings instead of 150 words a minute. A Splitpage project keeps the
  speed it was saved with.
- While the New Tab page is open, commands that act on the script behind it,
  such as Save, Export, Find and **Hide filmed**, no longer run. They say
  **Close the New Tab page first**, and Search commands shows them greyed
  out. Opening a file, a new script, the tour, Help and Settings still work.
- Pasted lists keep their markers as text: numbered lists keep their numbers,
  lettered and Roman lists keep their letters and numerals, and bulleted
  lists get a `•` before each item. A pasted heading, list or table goes on
  lines of its own, even in the middle of a line.
- Beats copied in Split and pasted into a comment or Writer's Visual box
  arrive as rows: one line per beat, with Visual and Audio separated by a
  tab.
- In Split, the Find bar is part of the top bar, so it stays in view while you
  step through matches.
- In **Select** mode, the Production, Post and B-roll sheets say how many
  picked rows the search or a filter is hiding, such as **2 selected, 1 not
  shown**, and so does the notice after a bulk change. Hidden picks are still
  changed.
- In Writer, typing `# ` before a line that holds an @mention, a link or a
  B-roll key leaves it as narration and a notice says why. Before, it made a
  scene header with a broken name.
- Picture annotation stops at 500 marks and says to erase a mark to add
  another. Before, the extra marks were lost on **Done**.
- Desktop: when several recovered drafts belong to one file, one tab reopens
  on the file and the others open as unsaved copies, so saving one can't
  overwrite another.

### Fixed
- Saving no longer goes to the wrong place when something else happens
  mid-save. If you open another script while a first Save is still choosing a
  file or writing, it saves the script it started from to the file you pick,
  and **Save a copy…** stops instead. An older first Save no longer
  overwrites a newer save of the same file. Restoring a history version while
  a save is writing no longer makes the next Save report that the file
  changed on disk, and **Merge them** no longer brings back text the restore
  removed. In the desktop app, bundled files are copied from the right
  folder, and a video stays linked when its move finishes just as you cancel.
- On Windows, saving no longer fails when a virus scanner, the search indexer
  or a sync program holds the file for a moment.
- Desktop: resuming unsaved work over a file that changed on disk waits until
  its undo backup is stored, so typing in the meantime is kept, and a
  recovered draft no longer takes over a file its save never reached.
- Desktop: a script you double-click while Splitpage is starting opens once
  startup finishes, and opening a file from a new tab opens it once, without
  an extra **Before opening** version in its history. A file that can't be
  read is reported as unreadable instead of missing, leaves no blank tab, and
  opens normally the next time. Edits made while it was loading stay in an
  untitled script, and closing that tab asks first.
- Desktop: an update check or download that stops getting data fails after a
  while instead of hanging, and you can try again.
- **Continue where you left off?** says when the last project can no longer
  be read and stops offering a file that was moved or deleted. **Open…** says
  when a picked file can't be read.
- Pasting from Google Docs, Word, spreadsheets and web pages no longer adds
  blank lines, stray spaces or tabs after a row's last filled cell, and table
  cells are separated by tabs. Word review comments, page backgrounds and
  Office clipboard data are left out; real highlights are kept.
- Tagging selected words in the Audio column labels exactly those words, even
  when the same words appear elsewhere in the cell. Tagging and untagged
  mentions also find a name that follows a partial match, as `mug mug` in
  `amug mug mug`, and Greek names that end in Σ in every cell.
- Merging a Music/SFX or VFX item into the item whose mention holds it, such
  as `umbrella` into **Rain on umbrella**, leaves one label, counted once in
  Production, instead of the item nested inside itself.
- The review before **Merge them** lists every change the merge makes,
  including beat lengths, comments, target length, reading speed, scenes and
  paragraph starts, instead of saying **Nothing differs**. A tag renamed in
  one copy reaches beats that only the other copy has, and a beat deleted in
  one copy stays deleted when the other only renamed a tag in it.
- Writer: beat labels continue with **AA1**, **AB1** and on after scene Z,
  opening Writer from a Visual cell puts the caret at the start of that
  beat's narration, the beat menu opens under the clicked beat while Writer
  glides in, and the browser tab follows the title as you type it.
- The teleprompter keeps your place when you change the text size or resize
  the window, and **Beat mode** still pauses at the end of the beat. An open
  teleprompter shows a co-writer's narration and **Filmed** changes.
- Closing Find or **Paste a script…** gives the keyboard back to where you
  were. Closing a dialog no longer scrolls back to the last Find match, and
  Esc in a dialog over Writer closes only the dialog.
- Shortcuts such as Find work on non-Latin keyboard layouts in the browser.
- With the title box focused, opening another script, reloading, restoring a
  draft or restoring a version shows the new title, and the next keystroke no
  longer writes the old title into the new script.
- Undo in the script title steps back about a word at a time, like the
  script, instead of one letter per press. Ctrl+Z in a title box you haven't
  typed in undoes the script's last edit.
- Markdown exports reopen as written: a two-column export keeps typed `**`,
  `<u>`, `<br>` and other Markdown look-alikes as text, and a stacked export
  keeps blank lines in a Visual. Reopening a hand-edited Markdown project
  table no longer moves **Filmed**, paragraph breaks and comments onto
  neighbouring beats when lines were added or removed.
- Reopening a narration exported to Word keeps every beat in Audio, and a
  stage direction over a line break comes back as one direction. PDF and Word
  print a comment's number once when the comment spans several lines.
- Opening a Word file no longer turns an Audio line that starts with a stage
  direction, such as `((SFX: tap)) Hello audience.`, into a sound cue; the
  words stay spoken and timed. Word exports now give every sound cue Word's
  **Sound cue** style, so cues come back as cues even when they are stage
  directions or their font was changed in Word. In such a file, a cue you
  type in Word needs that style. A cue an older export wrote entirely as a
  stage direction now reopens as a direction.
- The export dialog counts only the pictures the export can include, says how
  many are left out, names a Markdown export `.zip` when pictures follow a
  video in a gallery, and `.md` when no picture can be read.
- Pasting a video, picture or file a beat already has says **Beat A.1 already
  has this video** and changes nothing, instead of claiming it was added.
- In the gallery, after **Undo** on a notice, the restored tile is selected and
  the arrow keys work again. In the videos-only view, Shift+← and Shift+→
  reorder videos, and deleting one selects the video before it, or the next
  one when it was the first.
- The picture annotator's drawing no longer changes while it shows
  **Saving…**, so the saved picture matches the screen.
- Opening another script clears the previous one's workspace selections,
  inspectors and add forms, and a B-roll note you were typing is saved to the
  script it belongs to. **Assets & paths** keeps an item open while you edit
  its path. **People** and **Packing** keep the add box focused. The first
  click after editing a B-roll panel note reaches what you clicked.
- Settings shows your latest name and reading speed, forgets an unsaved relay
  address, device name or enrolment code when closed, and the **Script zoom**
  slider sits on the zoom its label shows.
- **Import app data…** applies the imported theme, tag icons, **Hide filmed**,
  teleprompter switches, clock, colour and name at once instead of after a
  restart. Script zoom and the minimised rundown still take effect at the next
  start, and settings already chosen on this device are kept.
- The Comments and Beat panels stay within their width limits while you drag
  them in a narrow window. On a phone, **Script** closes the Beat panel.
- The rundown keeps a block chosen with the keyboard inside the strip, keeps
  one Tab stop, keeps joined emoji whole in its snippets, and draws a
  readable ruler on very long scripts.
- Importing app data keeps each history snapshot's original date, so old
  versions no longer list above newer ones or push them out.
- Shared scripts: co-writers' changes keep arriving after the relay refuses
  your offline edits on reconnect. The offline-clash notice survives
  reopening the script, and **Put it back** works on a saved offline edit
  with a damaged formatting mark. If the browser's local copy stops, your
  writing is kept in an editable standalone copy. Retrying a join right after
  cancelling it works.
- Shared scripts with **Approval**: a guest the owner approved can ask again
  after the link password changes, and reopens with the access granted.
  Copying the link no longer turns off **Editors can name versions**.
- Shared scripts: a co-writer typing no longer closes a new scene's name box
  or cancels a pending Delete confirmation. Spelling suggestions work in
  cells. In the title, Backspace and Delete remove whole emoji, and
  Ctrl+Backspace removes whole words with accents and apostrophes. A scene
  header can be added above a beat just split off, Enter on **Cancel** in the
  link box adds no link, a tag label whose item a co-writer renamed gets a
  Production entry at once, and the **Autosave** switch stays off.
- Shared scripts: text typed in the add box on the **People**, **Packing** or
  Post sheets is kept when a shared session starts, joins, ends or
  reconnects. Opening another script still clears it.

## 0.7.0 — 2026-12-02

This release adds a full-width Production and Post workspace beside Write and
Split, a Beat sidekick, file paths and links on production items, and rich
editing in shared scripts. It also fixes many import, export, title and
gallery bugs. The relay is unchanged from 0.6.0.

### Added
- The top bar has four views in its centre: **Write**, **Split**,
  **Production** and **Post**. Switching between them slides in the
  direction you're going, unless your system asks for reduced motion.
- **Production** fills the window with sheets for **Items**, **B-roll**,
  **Prep**, **Shoot**, **People** and **Packing**. **Post** has **All
  post**, **VFX & graphics**, **Music & SFX** and **Assets & paths**. Click a
  row to open it in the inspector beside the sheet. **CSV** exports the
  breakdown or the B-roll shot list, and the breakdown prints by category.
- Drag a table's column headers to move columns, and drag their edges to
  resize them. Column layouts are kept on this device and included in
  **Export app data**.
- Click a beat or scene in the rundown while in Production or Post to show
  only what that beat or scene needs. The filter stays when you switch tabs;
  click it again or press **Clear** to show everything.
- The **B-roll** sheet groups shots **By beat**, **By location** or **By prop**,
  and you can type a shot's notes straight into the table. The Shot
  Inspector edits the rest.
- A post item can hold a file path or a link. In the desktop
  app, **Browse…** picks a file and **Open** shows it in its folder; a link opens in
  your browser. The CSV and Excel breakdowns add a **File path /
  link** column when a VFX or sound item has one.
- **Beat** in the top bar opens a sidekick with the current beat's on-set
  items, B-roll, post items and comments, with **Comments** as its second
  tab. Click a row to open it, then step through or go back.
- Shared scripts support rich cut, copy and paste, bold and other inline
  formatting, links and Find replacement in Split and Writer. In Writer a
  selection can span beats and scene headings. **Tag all as…** in Split's
  find bar works in shared scripts too, as one undo step.

### Changed
- The save status in the top bar is now a symbol. Point at it, or use a
  screen reader, for the full text. In a shared script it stays calm while
  you type instead of flickering between states.
- The **X / Y filmed** count moved from the top bar into the rundown.
  **Hide filmed** shows only in Split.
- Search commands is the magnifier at the right of the top bar. Present runs
  from Search or the desktop View menu; on a phone it is the header's play button.
- Gear and B-roll are in **Production**, and **Comments** is a tab in the
  Beat sidekick. Search commands can also open each panel.
- Opening Writer leaves the Beat and Comments sidekick as it was, open or
  closed.
- The top bar no longer shifts when you switch views or the save status
  changes, Writer no longer shows a second scroll bar, and Split's scroll bar
  starts below the top bar.
- Workspace tables fill the window's width.
- Resizing the window, dragging a side panel's edge and zooming the script
  respond faster on long scripts.

### Fixed
- `|` and `^` now make a Music/SFX or Cast tag only when the symbols touch
  the words, so `INT | KITCHEN | DAY` and `a^2 + b^2` stay as typed.
- Typing `((wave))((nod))` keeps two separate stage directions.
- Find stays on the occurrence you selected while you edit, and Replace moves
  on to the next match instead of reselecting its own text.
- Ctrl+Z and Ctrl+Y work while a button inside the script has focus, such as
  the gallery tile after closing a beat's gallery.
- Clicking outside the comment composer no longer throws away the comment
  you were typing.
- On a phone, **Write** no longer opens the Comments panel over the Writer.
- Finishing the welcome wizard with **Take the 5-step tour** closes the New Tab page
  first, so the tour isn't hidden behind it.
- Present's beat counter counts every beat, so it reads **Beat A.30 of 30**
  even with **Skip filmed** on.
- When every beat reads 0:00, the rundown gives each beat an equal slot so
  each one can be clicked.
- An invalid reading speed or target length now says why instead of being
  ignored or clearing the target.
- Renaming a Production item onto another keeps both items' notes. A file
  merge keeps a one-sided edit to an item's notes, or a B-roll shot's notes,
  audio or location.
- B-roll **Delete from list** is offered only for shots with no line left in
  the script; before, it quietly reset the shot.
- Renaming a sound tag and other tag actions no longer mistake a cell that
  mentions `<img` or a video card's name for one that holds a picture.
- A beat's gallery refuses a 62nd picture or video instead of showing it and
  then losing it on save. Opening, pasting, restoring a draft or reloading an
  import warns when a beat's gallery is over the limit, and a file whose
  gallery is already past it keeps all of its content.
- Two videos with the same thumbnail at different timestamps stay separate
  gallery items when a script is opened or joined.
- Title fields stop at the 300 characters a saved file keeps, without
  getting in the way of undo or typing in other languages. Angle brackets
  such as `<div>` in a typed title, an empty title and spaces at either end
  of a title now survive a Markdown save.
- A title containing `|` no longer turns into a beat when a Markdown project
  is reopened.
- A stacked Markdown export reopens with typed `*stars*`, `~~x~~` and
  backslashes as text, and stage directions as stage directions.
- Saved and exported file names keep the letters of every language, so a
  Japanese or Greek title, or **Café review**, names the file.
- A SplitShare page opens even when the title contains `<!--<script`.
- CSV exports start cells that begin with `=`, `+`, `-` or `@` with an
  apostrophe so spreadsheets don't run them as formulas; Splitpage removes
  it again when you import its own CSV.
- Pasting tab-separated text with an index or Notes column maps the columns
  by their headers.
- Word imports keep tracked insertions and text inside smart tags, content
  controls and fields, and recognise headers such as **Visuals**,
  **Narration** and **Voiceover** after an index column.

## 0.6.0 — 2026-11-30

This release adds relay accounts with Owner, Editor and Viewer roles, sharing
from the browser, restoring a version for everyone, and confirmation that your
shared work is saved on the server. Relay operators: the relay upgrades its
storage on first start and an older relay cannot open it afterwards; see
**For relay operators** below.

### Added
- A shared script shows **Saved to server** in the header, the File menu and
  Writer once the relay confirms your latest changes and their pictures.
  Until then it shows **Saved on this device**. If you leave before the relay
  confirms your changes, **Leave** warns you and offers **Save a copy first…**.
- Sign in to a relay account. The relay operator creates the account and gives
  you an enrolment link or code. In **Settings ▸ Collaboration**, under
  **Relay account**, enter the relay address and the code and choose **Enrol
  this device**. Each device gets its own access, which the operator can
  revoke.
- Shared scripts have Owner, Editor and Viewer roles. In **Shared ▸ Sharing &
  people**, the owner chooses who may join: **Link** (anyone with the
  invitation link), **Approval** (the owner approves each new device) or
  **Members only** (accounts the owner has added). The owner can add accounts
  as Editors or Viewers, change their role or remove them, and approve or
  decline requests to join.
- Open a shared script with a Viewer invitation to read it, preview its
  version history or save a separate copy.
- A browser signed in to a relay account that the relay operator allows to
  host can share a script, with the same link password, version naming, link
  reset and stop sharing controls as the desktop app.
- Hand a shared script to another relay account from **Sharing & people**. The
  other person has 7 days to accept. The previous owner stays on as an Editor.
- If you shared a script before accounts existed, use **Claim ownership** in
  **Sharing & people** to move it to your relay account. Owner access on other
  devices stops working; guest links keep working.
- Version history keeps a version for each change the relay stores. Unnamed
  versions are grouped by activity, day and week, and **Only show named
  versions** hides the rest. The owner can name, rename or remove a version's
  name.
- **Show changes** in Version history compares the selected version with the
  one before it: added, removed and moved beats, text changes, formatting and
  pictures.
- The owner can restore an earlier version of a shared script for everyone.
  Version history keeps a **Before restore** backup, and Undo and Redo clear
  when the restore syncs. On an older relay the button does not appear.
- Owners can turn on **Editors can name versions** in **Sharing & people** to
  let Editors name and rename versions. The switch is off by default.
- Owners can turn on **Editors can restore versions** to let Editors who use
  their relay account restore a version for everyone. It is off by default
  and separate from version naming.
- Use **Open in the desktop app** from a shared script in the browser. The
  desktop app opens the script if it is already on this device. Otherwise, if
  this device's relay account has access, it joins with that account in one
  step; if not, it asks for the original invitation.
- On Linux, a Splitpage AppImage now registers itself for **Open in the
  desktop app** links when it starts.
- Click a co-writer's icon beside **Shared** to jump to their beat, which is
  briefly outlined. In Writer, the icons show at the right of the top bar.
- In a shared script, use **Locate…** or **Choose media folder…** to reconnect
  local files in the desktop app. Locations are kept on this device. The
  browser shows the file's details and points you to the desktop app or a web
  link.
- Help and the relay setup guide now say who can read a shared script:
  whoever runs the relay, any tunnel provider in front of it, and anyone with
  a relay backup that isn't encrypted. Shared scripts have no end-to-end
  encryption.

### Changed
- Shared scripts no longer have a fixed 15 MB size limit. A single transfer
  can carry up to 32 MiB on a fast enough connection. If a change is too
  large to send, Splitpage tells you and keeps your local work.
- A B-roll label and its shot name stay on one line when you leave a Visual
  edit, in shared scripts and saved copies. Older files open with the shot
  name on the label line, keeping the shot's notes and comments.

### Fixed
- Joining a shared script from an invitation link no longer opens the setup
  wizard, and the join dialog's name and colour fields have room.
- In a shared script, Undo after editing a Production card that someone else
  had just deleted takes back that edit and keeps the card. Tagging a word as
  a Prop in Split's **Visual** column also works beside a B-roll line two
  people closed at the same time.
- Deleting a comment removes its highlight from every part of the text it
  covered, including parts overlapped by another comment or split into
  another beat.
- Draft recovery no longer loses a comment's note or reply when the file and
  the draft both edited the same thread. The other side's text is kept as a
  reply in that thread.
- Moving the caret away from a beat you haven't edited no longer marks the
  script as changed or adds an undo step when a comment sits inside a tag.

### For relay operators
- The relay upgrades its storage to version 17 the first time the new
  version starts. Before upgrading, it makes a verified backup under
  `backups` in the data directory. If that backup fails, the relay does not
  start. An older relay cannot open the upgraded storage; to go back, restore
  the backup taken before the upgrade. The relay setup guide has the steps
  under **Upgrade the relay**.
- The relay keeps a journal of committed edits, so shared scripts recover
  them after a relay crash. `status` reports updates still waiting for
  verified recovery.
- Create relay accounts and enrolment codes with `account-create` and
  `account-enrolment`, list and revoke a device with `account-devices` and
  `account-revoke-device`, and turn an account off with `account-disable`.
- Grant an account a hosted-script cap with `account-host`, remove it with
  `account-unhost`, and see storage by owner in `status`.
- `status` and `scripts` report storage and growth, and `status` also reports
  transfer sizes. The read-only `inventory` command shows per-script storage
  and reclaimable bytes.
- Use `purge` to remove the contents of deleted scripts from live storage and
  `--dry-run` to preview what would be removed. Automatic purge is off by
  default. Existing backups keep their copies until they rotate out or you
  remove them.
- `issue <script-id> viewer <label>` issues a read-only Viewer invitation.
  Viewers need this version of the app or later.

## 0.5.1 — 2026-11-27

This release brings tags, sound cues and B-roll to shared scripts.

### Added
- Add production tags in Split's **Visual** column of a shared script. Select
  words and choose **Tag**, or type `Prop: lamp` and press **Tab**. Tags with
  the same category and name share one **Production** entry. Undo removes the
  tag and keeps the entry; once nothing uses it, it shows **Not in script**
  with **Delete from list**.
- Start a line with `SFX:` or `Music:` in Split's **Audio** column or in
  Writer narration to make a sound cue in a shared script. The first Undo
  removes the cue formatting and keeps the text.
- In a shared script, start a line in Split's **Visual** column with
  `B-roll: Desk`. The shot appears in **B-roll** when you leave the cell. If
  two people finish the same line offline, they see one shot after syncing,
  with any differing values under **Unmerged edit**.

### Fixed
- Typing in the Audio or Visual column of a shared script no longer stops
  after a space.
- When someone deletes a beat, other people's carets and selections in that
  beat disappear until they move them again, instead of jumping to the
  previous beat.

## 0.5.0 — 2026-11-27

This release lets you write a script together.

### Added
- Write a script together. In the desktop app, **File ▸ Share this script…**
  uploads a copy to a relay and gives you one link for everyone you invite.
  Sharing needs a relay that you run; set it up once in **Settings ▸
  Collaboration**, with the relay setup guide. If you shared a saved script,
  its file stays where it was and the desktop that shared it keeps it up to date.
- Join a shared script by opening its link in a browser, or with **File ▸ Join
  a shared script…** in the desktop app. A link can require a password. You
  choose the name and colour others see.
- **Shared** beside Write and Present shows the connection and who is here
  now, and where each person is on the Rundown strip. Select someone to jump to
  their beat. The owner can copy or reset the link, add or change its password,
  or stop sharing for everyone. Anyone can save a copy or leave.
- See where other people's carets and selections are in Split and Writer, with
  their name and colour.
- Keep writing when the relay can't be reached. Your changes stay on this
  device and sync when you reconnect. If edits may have overlapped, **Review
  changes** shows them, and **Put it back** adds your offline version as a
  new beat.
- **Version history** for a shared script lists the versions the relay keeps
  and, where recorded, who edited each one. Open a version to read it, save it
  as a separate script, or put one beat back.
- Shared scripts come back after a restart: in the desktop app they appear in
  Recent with a `Shared` badge, and in the browser under **Shared scripts on
  this device**. If the desktop app closes unexpectedly, reopen a shared
  script from Recent or from its original file.
- **Manage sharing on this computer** gives the owner controls on a second
  desktop that has the relay set up.
- Typing stays responsive in Split and Writer while co-writers are working.
- Pictures in a shared script travel through the relay. If an export has to
  leave out pictures that are still unavailable, it tells you.
- The sharing and offline review screens fit on phones. Their controls work
  with a keyboard, and screen readers announce connection changes.

### Fixed
- Click buttons through the empty space beside and between notifications.
- Keep every tag picker choice clickable while editing a tag, with Done available when the picker closes.
- The Production panel stays open beside the script while you use **Edit tag**.
- Find and Replace no longer deletes an inline picture or video. A match next
  to one is replaced; a word interrupted by one is skipped.
- In Writer, Undo steps back through Markdown shortcuts in reverse order. In
  a shared script, Redo after a co-writer joins beats puts the caret at the
  nearest edge of the restored text; if that text is gone, Writer waits for
  you to place the caret before typing.
- In Writer, Tab accepts the tag suggestion shown in a Visual box, even when
  a selection event arrives late.
- When two people create the same tag at the same time, Production shows one
  tag with all its uses. Differing notes, assignments or statuses appear as
  **Unmerged edit** entries.
- Delete or cut a selection of beats in Split in one step in a shared script.
- If the owner changes a link password, returning guests can enter the new
  password from their shared copy and resume syncing.

### For maintainers
- Replaced the old shared-document adapter, its editor wiring, dedicated test suites and CI job with the standard-Yjs native layer under `src/adapters/collab/native/`.
- Release builds now include collaboration. Test hooks and the loopback test relay stay in test builds only. The relay image now uses storage version 8, and its build stage copies the desktop preload inputs that `build.mjs` needs.

## 0.4.3 — 2026-11-09

This release brings nested tags, the flowing writer, scenes and beats, files
that travel with a script, and controls placed beside what they change. There
is no 0.4.2.

### Added
- Nest tags while typing, or use **Edit tag** and **Done** to label words inside
  a finished tag, with category colours, enclosing outlines and undo. Nested
  production tags appear in breakdowns, Gear, shot props and exports with their
  own details. Nested tag labels are preserved through project saves, clipboard,
  undo and merge.
- Select beats like in other apps: Shift+click selects a run of beats,
  Ctrl+click (Cmd+click on a Mac) adds or removes one, and Ctrl+A outside a
  text field selects all beats.
- Ctrl+click (Cmd+click on a Mac) on a link in a beat's text opens it: in a new
  window in the browser, and in your default browser in the desktop app.
- In the writer, Ctrl+scroll changes the text size, the same setting as the
  Size slider.
- Production now opens in **Scene prep**, an outline of scenes and beats. Under
  each beat you can mark what you already have, set its status, assign it and
  add notes. The Category, Person, Beat, Shoot, CSV and Gear views are still
  there.
- **Attach** (was Add picture) links any file to a beat, such as a PDF, a
  document or a sound, next to its pictures. Pictures are still kept inside the
  script. Programs, scripts, shortcuts, macro-enabled Office files and files
  without an extension are refused.
- In the desktop app, a video or file dropped on a beat keeps its location, so it
  opens again after a restart. For a saved script, Splitpage offers to copy it
  into a "<script name> files" folder next to the script, so it still opens when
  the script and its folder move together.
- Save As asks whether to copy the script's linked files to the new location,
  with a warning when they add up to more than 250 MB. **Copy files** saves the
  script at once and copies in the background; **Hide** tucks the progress away
  while you keep working. **Don't copy the files** links the new script to the
  files where they are. A save that can't copy everything keeps what it copied
  and says so.
- Type `@` and a name in a Visual cell to give every tag in that sentence an
  owner. The name becomes a chip; deleting the chip removes the owner. New names
  are added to People. Chips don't appear in the teleprompter or any export.
- Follow My Voice can listen on a microphone you choose, in the teleprompter and
  in Settings, in Chrome, Edge and the desktop app, including Present in Browser
  from the desktop app. The choice is remembered;
  if it isn't connected, the default is used and the status says so.
- Tags can be chosen from a compact menu above the Visual text toolbar, with the
  typing shortcut shown beside each category.
- Export can save a Splitpage script (.splitpage). In the desktop app it can
  also include the script's files as one .zip: the script plus its
  "<script name> files" folder, with every link pointing into that folder.
  Files that are missing, linked from elsewhere on the computer, or of a type
  Splitpage doesn't attach are left out, and the export says how many.
- While you type a keyword tag such as `prop:`, Splitpage suggests a matching
  name already in that category. Tab or a click on the hint uses the existing
  entry. Esc dismisses the suggestion so Tab makes a new tag.
- Attaching a file to a saved script in the desktop app now offers **Move it**
  as well as **Copy it** and **Leave it where it is**. Move puts the file in the
  script's folder: a rename on the same drive, otherwise a checked copy and then
  the original is deleted. It keeps both copies when the original is in use or
  changed. A path link whose file has moved into the script's folder still
  opens.
- Create a bundle of a script's linked files after its first save, from the
  outside-files bar, or from **File ▸ Create bundle…**. Old document paths are
  copied, and files added in this session can be moved.
- B-roll and Comments can be grouped by scene, with each panel remembering its
  choice.
- Scene headings can be created and renamed in place: Enter saves, Esc cancels,
  clicking away saves, and a brief animation respects reduced motion.

### Changed
- Show a subtle category-coloured underline when a visual tag is awaiting its
  name.
- Group Shoot view beats by scene in a responsive grid with filmed and current
  indicators.
- Printed shot list: the Notes handwriting lines are now 8 mm apart (they were
  about 4 mm), so there is room to write on them.
- Desktop updates now verify the installer's release name, tag, API digest and
  size before allowing installation.
- **Hide filmed beats** is now a switch beside the filmed count, the rundown has
  a labelled **Minimise rundown** / **Show rundown** control, and **Present in
  browser…** sits in a dropdown beside Present. All three left the File menu,
  and Use Chromium Speech Recognition is gone.
- The File menu is tidier: **Create bundle…** sits under **Save a copy…**, the
  bottom has full-width **Settings** and **Help** rows, and Help opens User guide,
  Take the tour, Getting started…, Tagging reference and About Splitpage.
  **Export app data…** and **Import app data…** now live only in **Settings ▸ Data**.
- After a Save As, the new script starts with no undo history.
- The Production Panel labels an unnamed scene "Scene A" (its scene letter)
  instead of "Untitled scene".
- Production and Gear items are grouped by scene, with separate remembered
  choices for each panel.
- The Export dialog says to use **File ▸ Create bundle…** first when files
  outside the script's folder would be left out.
- Export with the script's files: a confirmed Replace now overwrites the
  existing .zip. The zip is still written to a temporary file first, so a
  cancelled or failed export leaves the old one as it was.
- The merge review shows both folders when a video sits in different folders
  and says which one is kept. A copy beside the script is now always kept over
  a path on one computer.
- Scene headers in the editor look like headings, with quieter controls that
  appear when needed.
- Clicking a beat in the Rundown scrolls the script there with a short, smooth
  scroll (or jumps, if you prefer reduced motion). The Rundown's magnifier
  keeps the beat under the pointer steady and every beat reachable, also with
  the keyboard and while dragging.
- The desktop Open dialog starts in the folder where you last saved a script.
- The writer is new and types like a word processor. Beats flow together inside
  paragraphs: Enter starts a beat, Enter again starts a paragraph, and
  Shift+Enter is a line break. You can select, type over, delete, cut and paste
  across beats, and each edit is one Ctrl+Z. Every beat has a small number. The
  caret's beat shows its visual beside the line, and **Visual** edits it in a
  small box. `# ` starts a scene header, and `**bold**`, `*italic*` and
  `~~strike~~` convert as you type. Joining two beats that both have visuals
  now keeps both. The old writer and its Visuals, Numbers and Compact button are
  gone. Older scripts get their paragraphs once, by sentence, the first time
  they open in the writer. See [Flowing writer](docs/help.md#flowing-writer).
- The teleprompter also starts a paragraph at each paragraph break from the
  writer.
- New words throughout the app. A section is now a **scene**, and a scene is now
  a **beat**. As a status, Shot is now **Filmed** and To shoot is **To film**.
  Scene mode in Present is now **Beat mode**.
- Numbering follows the new words. Scenes are lettered A to Z, then AA, AB and
  so on. Beats restart in each scene, as in `B.8`, and B-roll shots follow tag
  order, as in `B.8.2`. The number beside each beat in the editor drops the dot,
  as in `B8`. Beats before the first header are in an automatic, unnamed Scene
  A. Numbers shift when you move beats or scenes. Saved scripts keep their
  contents; old files open as they are.
- Beat lists in Production and the Shoot view are grouped by scene: the letter
  appears once, followed by that scene's beat numbers. Dotted numbers elsewhere
  sit tighter around the dot.
- Excel columns are now `Beat` and `Beats`. Images in exported Markdown are
  named like `images/beat-A-3.jpg`; old `images/scene-N` names still import.
- Status markers are colour coded: Needed is hollow, Sourcing is yellow and
  Have it is green, in light and dark.
- Scene headers scale with the script zoom in the editor and with the Size
  slider in the writer.
- **Tag** with the cursor in the Visual column now opens the category menu right
  after or inside a word, and no space is added. In the Audio column, a link or
  another tag, it says why it can't start one.
- A video link whose thumbnail didn't download gets another try when you click
  its beat.
- Resizing the window with a script open does less work: the rundown strip moves
  its blocks and ruler instead of rebuilding them on every resize step.

### Fixed
- Production, Scene prep: renaming an item whose detail is open keeps the detail
  open and focus on the item.
- Production and Gear By-scene views no longer rescan the document's scene
  numbering on every render.
- A cut that finished late can no longer delete beats from a different script
  opened, merged or saved under a new name in the meantime.
- Copying whole beats from the writer into Split keeps their visuals, pictures,
  status, comments and scene headers.
- Edit > Undo and Redo now work in the script whenever the keyboard shortcuts
  do.
- The merge review now says what really happens to a beat that one side edited
  and the other deleted.
- Each key typed restyles much less of the page.
- The automatic Scene A at the top of a script can now be named: **Add a name**
  on its header turns it into a normal scene you can rename, move or fold.
- Naming a scene no longer covers the header or the whole beat. The name box has
  a set length, and the letter, beat count and run time stay visible.
- The comments panel's filter and sort dropdowns follow dark mode.
- Move up and Move down in a beat's menu ask before removing a one-beat scene's
  header, as Alt+Up and Alt+Down already did.
- Selecting across a folded scene no longer includes its hidden beats, so Delete
  can't remove beats you can't see.
- A link with an incomplete address now shows a warning in the desktop app too,
  when you Ctrl+click or Cmd+click it.
- Ctrl+press or Cmd+press on a link no longer changes your beat selection or
  starts a beat drag. The link opens only if you let go on it.
- Formatting or pasting while a tag is open no longer ends the tag: Tab still
  makes it, and text you formatted stays formatted. A paste with several lines
  cancels the open tag and keeps all the text.
- Cancelling a tag with nothing typed no longer adds an extra undo step.
- Naming yourself in a comment or reply box now sets your name everywhere at
  once: the name chip and your colour update straight away, and the name stays
  for every script.
- The open-tag highlight covers the first word of the tag again.
- A stalled Save As in one script no longer blocks Undo and Redo in a script
  opened afterward.
- A video link you removed stays removed when another editor only changed its
  thumbnail.
- Old scripts with an embedded picture show that picture in the beat again,
  instead of an empty Attach button.

## 0.4.1 — 2026-11-02

This release removes collaboration and server documents and fixes several
saving bugs. If you open or share scripts on a Splitpage server, read
**Removed** before you upgrade.

Version numbers restart here: 0.4.1 follows 3.1 and the 4.0 beta. Those copies
won't offer it as an update, so download it from the
[releases page](https://github.com/RetroGorilla/splitpage/releases). Older
release tags were renamed to match, such as `v3.1.0` to `v0.3.1`; the headings
below keep the numbers those releases shipped with.

### Added
- Downloads and update checks now use the Splitpage repository releases page.
- Named section dividers group scenes, fold for the current session and move
  as a group. Add one with **Add Section Header** in a scene's **⋯** menu. Section cues appear in the rundown and Present; print, PDF,
  Word and Markdown exports retain headings and section totals.
- First save through a desktop dialog or browser file picker names an untouched
  untitled script from the filename. A trailing version such as `v3` becomes a
  small tag beside the title. Typed titles are preserved; Save a copy updates
  only the tag while the title is still file-derived. Download-only browsers
  leave title and tag unchanged.
- With nothing selected in a Visual cell, **Tag** opens the existing label
  dialog with just its categories. Choose one to start an open tag at the
  cursor, then type its name as with a typed keyword. Escape or clicking
  outside dismisses the dialog without an edit; selected-text tagging is
  unchanged.
- Present: Ctrl+F opens Find above the script. Matches are highlighted, and
  Enter and Shift+Enter jump between them while playback stays paused.
- Pressing Tab straight after a tag keyword typed before existing words tags
  the rest of that line, stopping before an existing tag or link.
- Pasted text links lose known tracking parameters and keep their other
  parameters. Links with a recognised signature parameter are left alone.
- App-data export: when some history or images can't be read, **Export the
  rest anyway** exports what is readable and says how much was left out.

### Removed
- Collaboration and server documents are gone: live collaboration,
  presence, invite, share and review links, server bookmarks and PINs,
  saving and opening documents on a Splitpage server, hosting from the
  desktop app, and Google Drive. A Splitpage server now only serves the app.
  It does not read, change or delete the scripts a 3.1 or 4.0 server
  stored, but this version cannot open them. Before you upgrade, open each
  server script in your current version and save it to a file. Drafts and
  sessions that pointed at a server document open as unsaved local
  documents with their content intact. Collaboration will come back,
  rebuilt, in a later release.
- **Save to file** is gone, in the File menu and the desktop menu bar.
  Opening a `.docx`, `.txt`, `.csv` or other Markdown file now starts a
  separate script that is not saved yet, like a new script: Save asks where
  to keep it, and Splitpage never writes to the file you opened. Use
  **File ▸ Export…** to make a Word, CSV or other file.

### Fixed
- Desktop: a save now reaches the disk before it replaces the old file, so
  a power cut during a save can no longer leave an empty script.
- A save that reached the file is no longer reported as failed when reading
  the file's time afterwards fails, and the next save no longer sees a
  false "changed on disk".
- When the browser withdraws permission to a file, saving it now fails with
  an error and keeps your work instead of showing a conflict, and saving
  again once you grant permission works.
- Crash recovery that paused because the script could not be copied now
  starts again with your next change, and its notice closes once a copy
  works.
- Settings keeps keyboard focus after **Show the desktop-app notice
  again**, so Escape still closes it.
- Draft recovery keeps scenes and unsaved text when an older file has missing
  ids, and row ids stay the same when a file loads.
- Damaged history entries no longer hide intact snapshots or stop new backups,
  and History reports how many could not be listed.
- App-data exports keep intact history and images when a snapshot is damaged,
  cancel by default when stored data can't be read, and say what a partial
  export left out.
- Undo and redo after a crew merge keep removed people removed and restore item
  assignments correctly. Undo notices no longer count item owners who were
  already missing from the crew.
- Cancelling an IME composition after undoing its own update no longer leaves
  cancelled text in redo.
- Desktop: quitting checks for edits made in another window while a question or
  a draft copy was pending, before it discards drafts.
- Desktop: reviewing a script whose file is missing or unreadable at close now
  explains the problem and how to save a copy.
- On macOS, a window reopened after closing the last window saves its layout
  again.
- Update checks refuse untrusted release links and downloads, and cancel
  installation safely if the download is cleared.
- Toasts announce their messages and have a keyboard-accessible dismiss button
  that returns focus. They avoid repeating refusals, and stay visible with
  dialogs in fullscreen Present. A repeated warning comes back to the front for
  a full display time without being announced twice.
- Redraw recovery keeps focus in Writer, length editors keep their row
  highlight, and first-run setup waits for the screen to be ready.
- The tour waits for open pages and dialogs, app-data pickers wait for dialogs
  and the tour, and page focus stays with the overlay in front.
- Closing About returns keyboard focus, and the next Escape reaches the active
  view.
- Gear rename drafts keep their text and cursor when script edits refresh the
  panel.
- Pasting a gallery picture loads its image, or warns when the picture can't be
  copied.
- **Tag** on a selection that includes an existing tag now explains why it can't
  label it, and leaves the text and tags unchanged. It used to label a later
  plain copy of the words instead.

### Changed
- Export format cards put file extensions beneath the name, so B-roll shot list
  stays on one line, and its Format selector says **PDF**.
- Printed PDFs keep each table row on one page.
- In a browser, PDF exports now open the print dialog. Choose **Save as PDF**
  to save the script, a gear or prop packing list, or the B-roll shot list.
- The rundown's hover lens eases in and out instead of jumping.

## 4.0.0-beta.1 — 2026-10-16

This is the 4.0 beta. 4.0 rebuilds how Splitpage is put together and adds no new feature. Your 3.1
scripts, `.splitpage` and Markdown files and shared-script servers work as
before, and a 4.0 app and a 3.1 server work with each other either way.

### Changed
- A shared-script server now refuses a document whose state is not an object
  (400 `bad-state` when creating or saving, 409 `no-state` for a comment) and
  cuts names, comment quotes and titles by whole characters, not by UTF-16
  units. Nothing else in the server differs from 3.1.

### Fixed
- Saving and switching scripts: a save that failed or was cancelled after you
  opened another script no longer changes that script's revision, and a save
  that finishes after you reopen the same script no longer marks the reopened
  one saved. Retry, Overwrite and Save a copy on the save-error banner, and
  saving from the teleprompter, now wait for a save that is still writing
  instead of starting a second one.
- A save to a server now keeps to the server and sign-in it started with.
  Pointing the tab at another server, or a changed sign-in, part-way through
  no longer sends the rest of that save there. A publish that finishes after
  you have moved the tab to another server, or after your sign-in changed,
  now says so instead of saying nothing or claiming you opened another script.
- A paste, drop, thumbnail or annotation that finishes after you opened
  another script, or reopened the same one, is no longer written into it.
  A paste or drop says the picture was not added. A delayed paste puts its
  text where the paste began, not where the caret has since moved.
- Restoring a version from history, or a draft, after the script was
  replaced no longer overwrites the newer one. A draft restored onto a file
  that has not changed since is no longer written to the file by autosave
  before you save. A late draft write for the previous script no longer
  deletes the current script's draft, and a Google Drive list that arrives
  after you close the dialog no longer redraws it.
- Exports are built from the script as it was when you chose them: edits, or
  a changed clock setting, while an export is being prepared no longer change
  it, and an edit made while a file is being written back is no longer
  counted as written.
- A file or server copy whose top level is not a script is treated as no
  document, and a damaged or hand-edited file no longer stops a script
  opening or merging: scenes, comments, people, tags and shots stored as
  lists are dropped, names and reply times of the wrong type are ignored, and
  a merge no longer saves its revision as blank.
- If drawing the screen fails part-way, the previous picture stays instead of
  a mix of old and new scenes.
- Editing next to an emoji no longer splits it: no cell edit leaves half of
  one, and tag and person names cut at their length limit no longer keep half
  an emoji or end in a space. Titles and notes are cut by whole characters too.
- A cancelled IME composition, and typing a letter then deleting it, no
  longer leave an empty step in Undo. Ctrl+Z during a composition that is then
  cancelled no longer drops real typing.
- In review mode the writer refuses every edit with "Viewing only", and a
  split or join in the writer refreshes the Production and B-roll panels.
- At 1440 px with a long title focused, the search button and the identity
  chip no longer overlap.
- A tag name of only invisible characters is refused. Deleting a person
  clears them as owner of their b-roll shots at once, not at the next load.
  Gear quick add and tag suggestions handle names such as `constructor`.
  Drawing the b-roll badge no longer creates or renames shots; they are made
  when you create them.
- Pasting deeply nested formatting around many links can no longer produce a
  huge result: the extra markup is capped, and past the cap repeated
  formatting is kept once and the inner links are unwrapped.
- In the desktop app, some menu-bar commands ran behind an open dialog, the
  writer or Present. They now stop and say what to close first: Save and
  Save As… (Ctrl+S, Ctrl+Shift+S) while a dialog or the command menu is
  open; Open… (Ctrl+O) and Export… while either of those, the writer or
  Present is; Find & replace while a dialog or the writer is; Hide shot
  scenes (Ctrl+Alt+H) while a dialog is. Search Commands… already stopped
  under a dialog, the writer, Present or the tour, and now says why too.
- In the desktop app, more menu-bar commands ran behind the writer, Present,
  the B-roll shot list page or the tour. They now stop and say what to close
  first: Present, Write, Production (Ctrl+Alt+P), Gear, Comments
  (Ctrl+Alt+C) and Version history… while a dialog, the command menu, the
  writer, Present, the shot list or the tour is open (Present and Write not
  for themselves); Open… (Ctrl+O), Export… (Ctrl+E), Search Commands…
  (Ctrl+K) and Find & replace (Ctrl+F) also while the shot list or the tour
  is, and Find & replace while Present is; Save to file, Put this script on
  the server, Present in Browser (Ctrl+Shift+P), Use Chromium Speech
  Recognition and each File ▸ Export format while a dialog or the command
  menu is.
- In the desktop app, a menu-bar command that opens a dialog opened it
  underneath the tour, or on top of a dialog that was already open. About
  Splitpage, Settings…, Servers…, Collaborate…, Paste a script…, Import from
  Google Doc link…, Google Drive files…, Open from the server…, Set up
  Splitpage… and Tagging reference now stop and say what to close first while
  the tour or a dialog is open. User guide… (F1) still opens during the
  tour, but not over another dialog.
- Ctrl+Z right after opening writer mode closes writer instead of undoing a
  change hidden behind it in the split view. Ctrl+Shift+Z brings writer back.
- Merging two versions of a script could drop, duplicate or keep a deleted
  scene, comment, crew member, breakdown entry or b-roll shot whose id was a
  special word such as `constructor` or `__proto__`, and could blank a
  scene's text. Only a hand-edited or damaged file has such ids. They now
  merge like any other, and files that have them open unchanged.
- A scene, comment or person whose id was a special word such as
  `constructor` also tripped up undo, Hide shot scenes, comments, Find and
  the Production panel: undoing the delete of such a scene could fail, and
  such a shot scene never hid. They now behave like any other.
- When a merge found that you and someone else had both added the same
  person, the production items and b-roll shots you had given that person
  came out unassigned. They now keep that person as their owner.
- Commenting a b-roll key's line no longer moves the comment off the key or
  gives the shot a new id.
- Words marked as both a comment and a production tag or b-roll key in one
  piece of markup, as a script or paste from elsewhere can carry them, kept
  the tag or key but lost the comment's highlight, leaving its card "No
  longer in script". Both are now kept.
- A comment on a stage direction or a sound cue, in a script or paste that
  carries both marks on the same words in one piece of markup, kept the
  comment but lost the direction or cue mark. Both are now kept.
- Markdown export wrote `[text](null)` for a link with no address. It now
  writes the text alone.
- Deleting one SFX: or Music: cue and editing another in the same cell at
  once could hand the deleted cue's Production item, with its status and
  notes, to the edited cue, and leave the edited cue's own item "Not in
  script". The edited cue now keeps its own item when its new words are
  close to its old ones and to no other cue that went. When that can't be
  told, it gets a new item at Needed and both old items stay, "Not in
  script", rather than the wrong one being renamed.
- Fixed: when one edit to a cell's sound cues lost a cue, added another and
  changed a third, the changed cue's item could be renamed to the wrong name.
  Cues are now matched to their old names by how alike they are, and when
  that is unclear they get a new item instead. Find-and-replace across
  several cues in one cell no longer renames their items.
- Saving while a script was still opening, with **Save** in the header or in
  the desktop app's menu bar (Ctrl+S), did nothing and reported an error in
  the background. It now says "Still loading…", as the File menu's commands
  already did.
- In Present, Ctrl+F, Ctrl+M, Alt+F and the like flipped or mirrored the
  text, and Ctrl, Cmd or Alt with Space still played or paused it. M, F and
  Space now do nothing in Present while Ctrl, Cmd or Alt is held, none of
  Present's keys act while you type in a field such as the Find box, and
  pressing M or F with the caret still in a script cell no longer types the
  letter into it.
- An emoji no longer breaks in two when a tag name cut inside it is tagged
  with "Tag all mentions", or when text is pasted, cut or split at a
  position inside it.
- Pasted or imported text with a link inside another link could lose text
  the next time it was saved, merged or pasted. The inner link now keeps its
  own address and the outer link continues around it, as when you set a link
  inside a link in the editor, and a video card inside a link stays a card.

### For maintainers
- The source moved from one set of numbered modules to owned folders:
  `src/core` (document, text, merge and production rules), `src/application`
  (session, commands, saving, recovery), `src/adapters`, `src/features`, and
  `src/bootstrap`, which wires them at startup. Milestones 0 to 7 of
  `docs/IMPLEMENTATION-PLAN.md` are closed; the composition root as build
  entry, the remaining bridges and the `S` fields are 4.x work. Building and
  testing need Node 24.22.0 (`.nvmrc`).

### Remaining legacy code

4.0 does not remove the old startup code; it fences it in.

- **The legacy initializer shim** is `src/js/_entry.js` (170 lines). It calls
  `wireApp` with dependencies it imports from the numbered modules, then starts
  **69 of the 79 numbered modules** in `src/js/`. The other ten (`03c`, `14c`,
  `14d`, `14e`, `22a` to `22f`) load only as imports. Its import list is frozen
  at 72 specifiers by `tests/bootstrap/legacy-shim.test.ts` and may only shrink.
- **23 bridge files** remain in `src/legacy/` (1,452 lines). Numbered modules
  import them 106 times from 57 files; `_entry.js` imports none of them.
- **Owner:** every bridge is owned by the integration owner until the 4.x
  bridge work (plan section 8, item 2), which removes each bridge together
  with the legacy modules that keep it.

| Bridge file | Lines | Kept alive by |
| --- | --- | --- |
| `richtext.ts` | 60 | the editor and format modules still in `src/js/` |
| `session-bridge.ts` | 218 | every numbered module that edits or reads the session |
| `transition-bridge.ts` | 89 | open, new, restore and publish callers in `src/js/` |
| `app-actions.ts` | 43 | numbered modules invoking actions by id |
| `document-ports.ts` | 42 | state entry and format modules (`02`, `02b`, `03`, `07`, `14b`, `14c`, `15`) |
| `plain-text.ts` | 7 | `08c`, `14b`, `14c`, `15`, `18a`, `19` |
| `save-bridge.ts` | 108 | `03`, `12`, `13`, `14`, `18` |
| `export-formats.ts` | 28 | `14e`, `18`, `18c`, `18d` |
| `review-wording.ts` | 1 | `05h`, `06`, `13`, `19` |
| `cache-freeze.ts` | 18 | `05f`, `07`, `14b` |
| `recovery-bridge.ts` | 86 | `03`, `20g` |
| `tour-pause.ts` | 18 | `20c`, `20e` |
| `screen.ts` | 69 | `18d` and the action bridges |
| `screen-state.ts` | 26 | the action bridges |
| `undo-adapter.ts` | 27 | `12a-undo.js` |
| `menu-items.ts` | 21 | the share actions |
| `file-actions.ts`, `help-actions.ts`, `share-actions.ts`, `this-document-actions.ts`, `view-actions.ts`, `zoom-actions.ts`, `native-menu.ts` | 99, 121, 166, 55, 82, 20, 48 | action definitions that call numbered modules |

Also still legacy: one runtime import cycle of 46 modules and 310 edges, three
modules that assign the global `S` (`00-prelude.js`, `02b-doc-id.js`,
`03-sync.js`), and 514 recorded dependency exceptions in
`tools/dep-baseline.json` (`npm run check:deps`: 0 new, 0 resolved).

Measured at `7b7b430`.

## 3.1.0 — 2026-09-29

### Added
- **Collaborate.** **Collab** in the header (or **File ▸ Collaborate…**)
  puts the script on your server and gives you a Can edit and a Can comment
  link. Each opens that one script only, needs no account, and can be
  renewed or turned off.
- Unsaved changes to a script on a server are kept in the browser and
  merged back in when it is next opened, so a closed tab or dropped
  connection no longer loses them.
- **Draw on your pictures.** In a scene's gallery, **Annotate** marks up a
  picture with a pen, a highlighter, text and an eraser (P, H, T and E pick
  them). The marks stay editable, and **Remove annotations** gives you the
  original back.
- **Export to Excel.** File ▸ Export… ▸ **Spreadsheet** makes an Excel
  workbook: sized columns, wrapped text, a frozen header with filters, a
  Notes column to write in, and a sheet for each part. **CSV** is the second
  choice on the same card, and the Breakdown and the B-roll shot list offer
  both.

### Changed
- An empty scene (no words, pictures, set length or comments) deletes with
  one click on **⋯ ▸ Delete**; any other scene still asks for a second click.
- Search commands (Ctrl+K) puts the tagging reference first, and searching
  *tags* finds it.
- The writer's tools are at the top, under the title, where the script's
  formatting bar is, and **Close** is beside **Save**.
- The tagging reference lists every word form (`Prop:`, `Location:` or
  `Loc:`, `Cast:`, `VFX:`, `Gear:`, `SFX:` or `Music:`), each in its tag
  colour, beside the bracket shortcuts.
- **About Splitpage** is a dialog in the app's own look, and no longer shows
  command-line instructions in a browser alert.
- The "get the desktop app" notice and start-screen line show only in a
  Windows browser, not on phones, Macs or Linux.
- The bottom button and several messages say "scene" where they said "row".
- Failure messages say what to check ("the connection failed — check that
  you are online") instead of the browser's own wording, and Google Drive
  errors say what to do.
- Messages read "Could not …" throughout, and menu text uses one spelling
  ("Minimise the rundown").

### Removed
- Version history from 2.x is no longer converted. Coming straight from
  2.x, install 3.0 first to keep it.

### Fixed
- Text typed while a script is publishing is no longer marked saved before
  it reaches the server; it is saved right after.
- Opening another script while one is publishing no longer attaches it to
  the published server copy.
- **Save As** on a shared script makes a copy without marking the shared
  script saved.
- **Save to** an opened CSV, Word or text file no longer says "up to date"
  when you typed more while it was saving.
- A malformed request can no longer stop a shared-script server.
- The Help contents list no longer shows raw backticks around code in a
  heading.
- The browser tab shows the script's name ("Keepwarm Mug — Splitpage"), so
  several open at once can be told apart.
- The link, video, import, Google Doc, Drive folder and tag name boxes are
  labelled for screen readers.
- The "×" on the update and desktop-app notices is an icon in the notice's
  colours, readable in both themes.
- Shorter, clearer wording in the setup wizard, the Import dialog and the
  Export dialog's b-roll message.

## 3.0.0 — 2026-09-26

### Added
- **A new look.** Calmer dark and light themes, a running order of the whole
  script under the header, each scene's status as a lamp, and side panels
  that open beside the script instead of over it.
- **A start screen for every new tab:** a blank script, three starter
  scripts, a long demo that shows off every feature, recent documents and a
  drop zone for a file.
- **One undo for everything:** typing, tags, scene moves, statuses, pictures,
  comments and Production changes.
- **Stage directions** (`((beat))`) and **sound cues** (`SFX:` / `Music:`) in
  the Audio column.
- **Timing:** a target length for the piece, or a scene's length by hand.
- **Several pictures and videos per scene,** with YouTube, Vimeo and dropped
  video files playing in the gallery; click a picture to see it full size.
- **Settings in one place,** script zoom (Ctrl + wheel), Search commands
  (Ctrl+K) and one Export dialog (Ctrl+E).
- **A B-roll panel built for the shoot,** with prop statuses and a full-page
  shot list.
- **Exports that match the app:** the PDF and Word script carry each scene's
  status, timecode and read time, tags in their colours, numbered comments,
  the breakdown and a b-roll shot list; Markdown and spreadsheets gain the
  same, and the packing list has sign-off lines.
- **Merging a word at a time:** two people's edits to one scene combine
  unless they changed the same words.
- **Plain-language tags:** type `VFX:` or `Prop:` in the Visual column and
  press Tab.
- **Tag every mention at once:** find a word (Ctrl+F), then **Tag all as…**.
- **Whole scenes:** drag out of a text box to select scenes, then copy, cut,
  paste or delete them, comments and pictures included.
- **The rundown** magnifies the scenes under the pointer, shows the script's
  length, and shows where other people are working.
- **In the desktop app:** Follow My Voice through Windows' own speech
  recognition, Google Drive, and a server connection per tab.

## Before 3.0.0

3.0.0-beta.1 to beta.8 were pre-releases of the 3.0 work above.
