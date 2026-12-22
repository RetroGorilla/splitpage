# Splitpage

Splitpage is an offline-first, two-column video script editor. Put what the
viewer *sees* on the left and what they *hear* on the right — tag props,
locations, cast, gear, VFX and sound cues as you write to build your production
breakdown, B-roll shot list, packing list and post tracker automatically.

![Two-column Splitpage script showing visual notes, narration, coloured production tags, beat statuses and a timed rundown.](docs/images/readme/hero.png)

Scripts save as plain Markdown (`.md`) or `.splitpage` files. Runs as a Windows
desktop app or in any modern browser.

## Get Splitpage

**Windows desktop app (recommended)** — Download the `x64` or `arm64` installer
from the [latest release](https://github.com/RetroGorilla/splitpage/releases/latest)
([changelog](CHANGELOG.md) · [roadmap](docs/ROADMAP.md)). Installs without
admin rights; because it is unsigned, click **More info ▸ Run anyway** if
Windows SmartScreen warns. Adds tabs, direct PDF export with bookmarks, local
file bundling, offline Windows speech recognition and crash recovery
([Desktop vs browser](docs/help.md#desktop-vs-browser)).

**Browser / portable** — Download and unzip `splitpage-<version>.zip` from the
same release and open `index.html`. For offline app install with full
microphone and storage support, serve it locally:

```sh
node start.mjs        # or start.bat (Windows) / ./start.sh (macOS, Linux)
```

Open `http://localhost:8791/`, click the install icon in Chrome or Edge's
address bar, and keep the launcher running while you work.

## What it looks like

```text
Visual                                Audio
------------------------------------  ----------------------------------
Wide shot in {kitchen}, ^Maya^ grabs  ((pause, lean in))
[gaffer tape] @Alex                   SFX: tape rip
B-roll: close-up of [gaffer tape]     Here is the trick nobody mentions.
```

One beat feeds **Production** (`{kitchen}`, `^Maya^`, `[gaffer tape]`, assigned
via `@Alex`), **B-roll** (`B-roll:`), and **Post** (`SFX:`), while keeping stage
directions like `((pause, lean in))` out of your read time.

Switch between **Split** (two columns) and **Write** (flowing narration), leave
anchored comments, read from the built-in teleprompter (**Present**, with
**Follow My Voice**), and export to PDF, Word, Markdown, Excel, CSV or a
single-file offline SplitShare `.html`.

## Collaboration

Real-time collaboration runs through a self-hosted relay built from
`collab-server/Dockerfile` — Splitpage does not host scripts for you. **Shared
scripts are not end-to-end encrypted**: whoever runs the relay (and any tunnel
in front of it) can read scripts stored on it.

See [Collaboration](docs/help.md#collaboration) for sharing and permissions, or
the [relay setup guide](docs/collaboration/relay-setup.md) to host your own.

## Documentation

- **[User guide](docs/help.md)** — quick jumps:
  [Write](docs/help.md#write-a-script) ·
  [Tagging & breakdown](docs/help.md#tagging-and-breakdown) ·
  [Save & export](docs/help.md#save-import-and-export) ·
  [Collaboration](docs/help.md#collaboration) ·
  [Shortcuts & platforms](docs/help.md#shortcuts-and-platforms) ·
  [Troubleshooting](docs/help.md#troubleshooting)
- **[Relay setup guide](docs/collaboration/relay-setup.md)** — hosting a relay,
  accounts, backups and storage commands

## Build from source

Requires the Node version in [.nvmrc](.nvmrc):

```sh
git clone https://github.com/RetroGorilla/splitpage.git
cd splitpage
npm ci
node build.mjs
```

Open `index.html` directly or serve it with `node start.mjs` (`start.bat` /
`./start.sh`). Tests and type checks also need the desktop and relay packages:
see [Contributing](CONTRIBUTING.md#sending-a-change).

## Project

[Development guide](docs/DEVELOPING.md) ·
[Handoff](docs/HANDOFF.md) ·
[Contributing](CONTRIBUTING.md) ·
[Security](SECURITY.md) ·
[Changelog](CHANGELOG.md) ·
[MIT licence](LICENSE)
