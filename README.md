# Splitpage

Splitpage is a two-column visual/audio script editor for people making
videos. Write what the viewer sees beside what they hear, plan the shoot,
collaborate on a script, and read the narration from a teleprompter.

![A film-camera video script with visual notes and narration side by side, coloured production tags, beat statuses and a timed rundown.](docs/images/readme/hero.png)

*0.4.1-era interface. Current `main` calls the rows beats and the completed status Filmed.*

## Get Splitpage

The latest published release is [0.5.1](https://github.com/RetroGorilla/splitpage/releases/tag/v0.5.1)
([changelog](CHANGELOG.md) · [roadmap](docs/ROADMAP.md)).

Download the Windows installer (`x64` or `arm64`) or the portable `.zip` from the
[latest release](https://github.com/RetroGorilla/splitpage/releases/latest).
The installers are unsigned, so Windows SmartScreen warns on first run: choose
**More info**, then **Run anyway**.

You can write and save scripts offline as plain Markdown (`.md`) or `.splitpage`
files. The desktop app saves directly to your files; Chrome and Edge also
support saving back to the same file. Other browsers download a fresh copy when
you save. Linked online videos, browser speech recognition, and collaboration
need an internet connection.

Start with the example script, or open the long demo to explore a complete
video. The [user guide](docs/help.md) explains the controls. The screenshots
below show the long demo in the 0.4.1-era interface (where beats were called
scenes, Filmed was Shot, and Beat mode was Scene mode); the descriptions below
use current terms.

## Write the picture and the words together

Each beat keeps its visual notes beside its narration, with a read-time
estimate and a To do, Ready or Filmed status. Named scene headers group beats,
with labels such as A1 and B1. The rundown above the script shows its pace and
length; click a beat to jump to it. **Write** opens narration as a flowing
document.

![Three beats of the camera-repair demo in the older interface, with tagged visual notes, narration, Shot statuses and read times.](docs/images/readme/editor.png)

## Write together

Share a script from the desktop app (**File ▸ Share this script…**) through a
relay you run yourself, configured in **Settings ▸ Collaboration**. Sharing
uploads a copy and gives you an invitation link (with an optional password) that
collaborators can open directly in a browser or paste into **File ▸ Join a
shared script…** in the desktop app.

- **Live presence:** **Shared** shows who is connected and where they are on
  the rundown; coloured carets and selections show where co-writers are editing
  in Split and Writer.
- **Production in shared scripts:** Production tags, `SFX:` / `Music:` sound
  cues, and `B-roll:` shots work in shared scripts.
- **Offline edits:** Keep writing when the relay is offline; changes sync when
  you reconnect, and **Review changes** lets you put overlapping offline beats
  back.
- **Shared version history:** Browse versions kept by the relay with edit-author
  names, open an earlier version to read it, save it as a separate script, or
  put one beat back.

Coming in the next release (on `main` now):

- **Viewer invitations:** Open a shared script with a read-only Viewer
  invitation to read it, preview its version history, or save a separate copy.
- **Shared version history extras:** Compare a version against the previous one
  with **Show changes**, let editors name versions when the owner turns on
  **Editors can name versions**, and let the owner restore an earlier version
  for everyone (keeping a **Before restore** backup).
- **Share from a browser:** A browser signed in to a relay account that the
  relay operator allows to share can share a script and manage it as owner:
  link password, version naming, link reset and stop sharing.
- **Relay hosting grants:** Relay operators choose which accounts may share
  scripts and cap how many each can share, see each account's usage in relay
  status. An account with a grant can claim a script that was shared before
  accounts existed.
- **Ownership transfer:** In **Sharing & people**, claim a script shared
  before accounts, or offer a script to another relay account. The recipient
  has 7 days to accept, and the previous owner stays on as an Editor.
- **Editors can restore versions:** The owner can let Editors who use their
  relay account restore an earlier version for everyone, separately from
  version naming.

### Running your own relay

Splitpage does not host scripts for you: sharing requires a self-hosted relay
built from `collab-server/Dockerfile` and served over HTTPS/WSS behind a
reverse proxy or tunnel. Whoever runs the relay (and any tunnel in front of it)
can read the scripts stored on it; shared scripts are not end-to-end
encrypted. See the [relay setup guide](docs/collaboration/relay-setup.md) for
Docker build, environment variables, backups, and storage commands.

## Read from the teleprompter

**Present** turns the Audio column into a teleprompter with adjustable speed
and text size. Play one beat at a time in Beat mode, skip filmed beats, or
mirror the text for a teleprompter display. Follow My Voice can listen on a
chosen microphone in Chrome, Edge, and the desktop app.

![The camera-repair narration in the older dark teleprompter, whose Scene mode and Skip shot controls are now Beat mode and Skip filmed.](docs/images/readme/teleprompter.png)

## Turn script notes into a production breakdown

Tag props, locations, cast, effects, sound and gear as you write, including
tags inside other tags. Use **Edit tag** and **Done** to label words inside a
finished tag. The breakdown gathers each item with the beats that need it, its
status and the person responsible. **Scene prep** walks through requirements by
scene and beat; **By scene** also groups Production, Gear, B-roll and Comments.
**Shoot** shows each location's beats under scene headings, with filmed and
current indicators.

<img src="docs/images/readme/production.png" width="490" alt="The older production breakdown, showing props, locations, sourcing status, beat references labelled Scenes, and assigned demo characters.">

## Keep a b-roll shot list

Start a visual line with `B-roll:` and it becomes a shot on the list. Tick
off footage as you get it, group shots by location, and flag a take that
needs shooting again.

<img src="docs/images/readme/broll.png" width="490" alt="The older dark b-roll panel with shots grouped by beat, then labelled scene, completed checkboxes, locations and a reshoot flag.">

## Leave notes where they belong

Anchor a comment to words in either column, reply in its thread and resolve
it when the change is done. Clicking a comment takes you back to the passage
it refers to.

<img src="docs/images/readme/comments.png" width="490" alt="A comment on a line of narration, with a reply from a fictional demo character and controls to resolve or assign the thread.">

## Go back to an earlier draft

Local version history keeps snapshots on your computer before changes that
could replace your work. Open **File ▸ Version history…** for the current
script and restore an earlier version when you need it.

<img src="docs/images/readme/history.png" width="490" alt="Version history in the older dark theme, listing snapshots with their times and beat counts, then labelled scenes.">

## Take the script into production

Export the script as PDF, Word, Markdown or a spreadsheet. You can also
export just the narration, production breakdown, packing list or b-roll
shot list, depending on what the next person needs.

Attach pictures and local files to beats. In the desktop app, **Create bundle…**
gathers linked files beside the script, and exporting a Splitpage script can
include that folder in one `.zip`. Pictures are embedded in saved projects and
sync in shared scripts; browser sessions cannot reopen saved local file paths.

![The export dialog with Word selected, a two-column script preview, and choices for narration, breakdown, packing list and b-roll exports.](docs/images/readme/exports.png)

## Build from source

Install the Node version in [.nvmrc](.nvmrc) (`24.22.1`), then:

```sh
git clone https://github.com/RetroGorilla/splitpage.git
cd splitpage
npm ci
node build.mjs
```

Open the generated `index.html` in your browser, or serve it locally with
`start.bat` on Windows or `./start.sh` on macOS or Linux.

Checks and tests:

```sh
npm test -- --only <path>   # focused unit tests
npm run typecheck           # TypeScript check
npm run check:deps          # layer dependency gate
npm run check:comments      # comment gate
npm run lint                # ESLint
npm run verify              # full local gate before pushing
```

See the [development guide](docs/DEVELOPING.md) for the source map, desktop
build setup, and browser test suites.

## Project information

[Development setup and source map](docs/DEVELOPING.md) ·
[Developer handoff](docs/HANDOFF.md) ·
[Relay setup guide](docs/collaboration/relay-setup.md) ·
[Contributing](CONTRIBUTING.md) ·
[Security](SECURITY.md) ·
[Changelog](CHANGELOG.md) ·
[MIT licence](LICENSE)
