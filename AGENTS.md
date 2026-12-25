# Working on Splitpage as an agent

Read this first. It is the short version of the rules; the linked documents hold the detail. Where this file and a linked document disagree, the document wins, and this file needs fixing. Text a document marks as historical is a record, not a rule. Where two documents disagree about reviewing or merging, [review.md](docs/architecture/review.md) wins.

## Setup

- Node 24.22.1 (`.nvmrc`). The test runner warns on other versions and refuses versions outside `package.json`'s `engines`: 22.22.0, for one, decodes some text differently. Install the pinned version before anything else.
- `npm ci && npm ci --prefix desktop && npm ci --prefix collab-server` (in Windows PowerShell 5.1, separate them with `;`). The type check and parts of the test suite need all three.
- A new worktree or clone has no `node_modules`. Run those installs before the first `npm test`, `npm run ...` or `node tools/...`, `code-map.mjs` included; without them the tool stops with `ERR_MODULE_NOT_FOUND`.
- Branch from `main`, and open pull requests against `main`. It is the only long-lived branch; a release is a tag on it.

## Shell and search traps

- **Do not count on `rg`, Python, `jq`, `sed` or `awk`:** the maintainer's Windows machines differ. One has none of them, and on another `python` only opens the Microsoft Store notice. Do not probe for them. Search with your search tool or `git grep`; write anything longer as a small Node script.
- **Search tool:** it is ripgrep. It has no look-ahead or look-behind (`(?!...)`, `(?<=...)`) and no braces inside braces in a glob. To leave something out, search wide and filter the result; for several places, run one search for each.
- **Double quotes in `gh --jq`:** Windows PowerShell 5.1 drops them on the way to the program. Write filters without any, such as `--jq '.files[] | [.path, .additions] | @tsv'`, or take `--json` and use `ConvertFrom-Json`.
- **CI logs:** read one job with `gh run view --job <job id> --log`. `gh api .../logs` refuses coloured output.
- **Line history:** quote the range: `git log -L '100,130:src/file.ts'`. PowerShell splits it at the comma otherwise.
- **Script names are not file names:** `npm test` runs `tools/run-tests.mjs`, `check:size` runs `tools/size-gate.mjs`, `check:comments` runs `tools/comment-gate.mjs` and `check:deps` runs `tools/dep-report.mjs`. Do not open a path you have not seen in this session: search for the name first, across the folder.
- **Editing in a long session:** other agents and tools change files while you work. Before the first edit to a file after a new request, read the lines you will change again, even when you remember them. Never write `old_string` from memory.
- **Throwaway scripts:** create the file with your file-writing tool, then run it. A script typed into the command itself is blocked when it holds `../` paths.

`.claude/hooks/tool-help.mjs` helps Claude Code with these: it flattens nested braces in a search glob, shortens a read that is over the size limit, and says at the start when packages are missing.

## Where code lives

| Folder | What it holds | May import |
| --- | --- | --- |
| `src/core/` | Pure document, text, merge and production logic. No DOM, no timers, no globals | core, `shared/` |
| `src/application/` | Owners: the one module that holds a piece of state and is the only way to change it (session, preferences, saving, undo) | core, `shared/` |
| `src/adapters/` | Files, storage, formats (DOCX, PDF, XLSX), desktop, transport | core, `application`, `shared/` |
| `src/features/<name>/` | One part of the screen. Where present, `ports.ts` lists what it needs, `actions.ts` its actions, `mount.ts` its DOM events | core, `application` (types and pure functions only), `features/common`, `shared/` |
| `src/features/common/` | Stateless DOM helpers shared by features | as features |
| `src/bootstrap/wiring/<name>.ts` | Builds one feature's ports from the real owners and mounts it | anything |
| `src/bootstrap/wiring/ports/` | Shared ports, one module per responsibility (document, editing, text, preferences, screen, effects...) | anything |
| `src/bootstrap/actions.ts` | The one ordered list of action registrations, pinned by `tests/bootstrap/action-order.test.ts`. The command menu applies its own display order; see [feature-ports.md, Rule 6](docs/architecture/feature-ports.md#rule-6-features-own-their-action-definitions-bootstrap-owns-their-order) | anything |
| `src/bootstrap/main.ts` | The composition root and build entry: wires the app, then mounts owners and features in a fixed order. `tests/bootstrap/composition-root.test.ts` pins the order | anything in `src/bootstrap/`; outside it, only its frozen set |
| `server/`, `desktop/` | Static file server for `start.mjs`, Electron shell | see the layer table |
| `collab-server/` | The collaboration relay. Only tests and tools may import it | itself, `shared/`, Node and service packages |
| `shared/` | Code shared by the app, the servers and the desktop shell | itself |

`npm run check:deps` enforces the layers in [dependencies.md, Layers](docs/architecture/dependencies.md#layers). It does not check that a feature imports only types and pure functions from `application`; review does.

Loading a module under `src/application/` may only define functions, types, plain classes and frozen data. At the top level of a module:

- No call except `Object.freeze`, no `new`, and no other statement that does work.
- No mutable binding, with one exception: an empty `let x: T | null = null` slot. An explicit start fills it from the wiring, and its accessors throw while it is empty.

`tests/application/owners-construct-nothing.test.ts` scans every module in the folder and checks each one's exports.

A feature never imports another feature. To reach one, it runs that feature's action, reads or subscribes to an owner, gets an output callback from the wiring, or shares a stateless helper in `features/common`: [feature-ports.md, Rule 5](docs/architecture/feature-ports.md#rule-5-features-reach-each-other-four-ways).

## Which editor engine runs

The app has two:

- **Native editor:** solo scripts open on it, over a Format 4 Yjs document held in memory, and every shared script uses it. Input goes through `src/bootstrap/wiring/native-shared-input.ts`, and undo is the Yjs document's own.
- **Old engine:** `DocumentSession` and the undo owner in `src/application/editing/undo/`. It runs before the first script opens, while Format 4 is switched off (`?solo-format4=0`), and when Format 4 cannot open a script.

A change to typing, splits, pasting or undo made only in the old engine does not reach most scripts. Importing `src/test/_legacy-solo.mjs` sets the old engine as the default for that file. Individual tests can switch engines. For a case that applies to both, use `testOnBothEditors` from `src/test/_m4-solo.mjs` and check that the `legacy` and `Format 4` subtests both ran. See [What runs today](docs/architecture/session.md#what-runs-today) for the engine selection rules.

## Finding your way for a feature change

Start with the feature map: run `node tools/code-map.mjs` to see, for every feature folder, its files, its wiring, the shared ports that wiring uses, its actions and its tests. Then, for feature `X`, read in this order and stop when you have enough:

1. `src/features/X/` (logic, and `ports.ts`, `actions.ts` and `mount.ts` where present) and its tests (`src/features/X/*.test.ts`, `tests/features/X/`).
2. The wiring files the map lists for it, usually `src/bootstrap/wiring/X.ts`: which real owner each port field comes from.
3. The port module or owner it names, under `src/bootstrap/wiring/ports/` or `src/application/`.

Write new feature code as a factory: `create<Name>(ports)` returns the feature's methods and `dispose`, and keeps its state inside. Older feature files start through `start<Name>(ports)`, such as `startFind` in `find.ts`; leave them that way unless the task is to change it. See [feature-ports.md, Rule 1](docs/architecture/feature-ports.md#rule-1-a-move-keeps-the-files-code). Changing logic inside a feature is normally one file. Giving a feature a new dependency means its `ports.ts`, its wiring file, its tests and the fake in `tests/features/fakes.ts`.

## Hard rules

These come from the maintainer. Each one has been broken by an agent before.

1. **No new comments, except reason comments.** A reason explains why, not what; review judges that. It is at most two consecutive comment lines of at most 120 characters each, beginning `// why: ...`, `# why: ...` in shell, PowerShell or YAML run blocks, or `/* why: ... */` in CSS. A second line is a plain continuation directly below. A `docs/<file>.md#<anchor>` link is optional, but its heading must exist. All other new comments fail; reasons never enter the baseline. See [plan section 2](docs/IMPLEMENTATION-PLAN.md#no-comments-in-authored-code).
2. **Never skip, disable or loosen a product test.** An assertion may be updated when the behaviour is meant to change, never weakened to get green. Tests may be removed with the code they cover when that code is deleted on purpose: tool code, or a product feature the maintainer decided to remove.
3. **Structural PRs change no behaviour.** A move says which responsibility moves where and which dependency it removes, in a "Structure" section of the PR body. A bug found in the code being moved gets its own PR, even when it loses data or crashes; if it blocks the move, that PR merges first. See [review.md, Where bugs get fixed](docs/architecture/review.md#2-where-bugs-get-fixed).
4. **No compatibility re-exports.** When something moves, update every importer. Never leave a file that re-exports the old name. This includes the composition root, which imports each mount from the module that defines it.
5. **Features take named ports.** Build ports from `src/bootstrap/wiring/ports/` and owner types narrowed with `Pick`; never turn a file's import list into a port field by field: [feature-ports.md, Rule 2](docs/architecture/feature-ports.md#rule-2-a-port-is-built-from-shared-ports-owner-types-and-the-features-own-needs).
6. **Stay in scope.** No features nobody asked for. Fix a bug that was already there only for data loss, a crash, or something that blocks the task, and in its own PR. Fix it in the current PR only when that PR depends on it, exposes it or makes it worse, and never in a structural PR (rule 3). File anything else as an issue.
7. **One name per exported type.** Two modules may not export a type or interface with the same name. Import the existing one when it means the same thing, otherwise pick a name that says the difference. `tools/test-code-map.mjs` enforces this.
8. **Baselines never grow.** `tools/dep-baseline.json` and `tools/comment-baseline.json` may lose entries, never gain them. The sizes of big files and functions in `tools/size-baseline.json` only go down, by moving a whole responsibility out, not by cutting code up to pass the number. A resolved entry only warns; drop it with `--prune` when you see the warning.
9. **Read the invariants before touching saving, merging, history, undo or the document format.** They are in [invariants.md](docs/architecture/invariants.md); [document-format.md](docs/architecture/document-format.md) says what each field means and how it merges. Several tests exist only to hold them in place.
10. **PR titles and bodies name no AI model or tool.** The one exception is the `claude-projects-attribution` comment and its project link at the top of a PR body.
11. **New source is strict TypeScript.** Everything under `src/features/`, `src/application/` and `src/adapters/` already is. Do not add JavaScript there.
12. **A library's standard behaviour is the default.** Use Yjs, and any established library, through its public API and the pattern its official bindings use. A result that only differs from a rule we wrote is a preference; a defect is copies that disagree, lost content or a crash. A departure needs a reproduced defect, its cost measured per keystroke and per stored character, and the maintainer's decision, before anything is built on it. Then add the smallest thing on top of the library.

## Checking your work

While you work, run only what covers your change. It takes seconds:

```
npm test -- --only src/features/find tests/features/find   # files or folders, one or more
npm run typecheck                         # about 10 s after an edit, 40 s when a core type changed
npm run check:deps                        # about 7 s
npm run check:comments
npm run check:size                        # big files and functions may only shrink
npm run lint:changed                      # the files you changed, about 5 s; npm run lint does all, 45 s and 4 GB
npm run check:mutants                     # each mutation entry still applies
node tools/code-map.mjs                   # prints the feature map; fails on duplicate type names
npm run gates                             # all of the above except npm test, at once; prints only what failed
```

Send the output of a slow command (typecheck, lint, browser suites) to a file and read the file; do not run it again to see more of the output, or again with no edit in between to be sure. Never pipe one straight into `Select-Object`, `Select-String`, `tail` or `grep`: what the filter drops is lost. In PowerShell: `npm run typecheck *> "$env:TEMP\typecheck.log"; "exit $LASTEXITCODE"; Get-Content "$env:TEMP\typecheck.log" -Tail 20`. Start a long run in the background and wait for its completion notice instead of a sleep loop.

Some tests hold a list that a new thing must be added to. They sit outside the folder you changed, so a focused run misses them:

| You added | Add it to |
| --- | --- |
| A module under `src/core/` | `tests/core/environment.test.ts` |
| A text box in the B-roll, comments, gallery or tags folder | `tests/features/common/typed-drafts-inventory.test.ts` |
| An action | `tests/bootstrap/action-order.test.ts` |
| A mount in `main.ts` | `tests/bootstrap/composition-root.test.ts` |

Before a push, use `npm run gates` instead of running the gates one after another. When it and your tests pass, push. CI is the full run: it runs the same gates and every unit, desktop and tool test, and a PR merges only when CI is green on its head commit. Do not run `npm run verify` or the whole test suite on your own machine as a routine step; it takes about 10 minutes and CI repeats it.

CI's pull request checks run on Linux. When a change touches `desktop/`, file paths, or PowerShell or process handling, run its tests on Windows before you push. If you have no Windows machine, say so in the PR body.

A PR that changes only Markdown prose needs none of this, and CI skips its code jobs. `docs/help.md` is part of the app and does not count as prose.

Anything a person can see also needs its browser suites. PR CI runs a small set of them and the nightly run covers the rest. Rebuild with `node build.mjs --test` first, or you test the previous version. Then:

- Windows: `powershell -NoProfile -ExecutionPolicy Bypass -File .claude/skills/run-splitpage-app/run-tests.ps1 -Only <start of the suite filename>`
- Linux and macOS: `node tools/run-suites.mjs <out-dir> '<regex over suite filenames>'`

Which suites go with which change: [testing.md, What to run for which change](docs/architecture/testing.md#what-to-run-for-which-change). The browser harness is described in [the run-splitpage-app skill](.claude/skills/run-splitpage-app/SKILL.md).

Do not run a performance comparison (`tools/perf-ab.mjs`) for each PR. One is run occasionally, normally after a batch of PRs has merged. Say in the PR body when a change touches typing, editing, undo or repainting, so a slowdown can be traced. Two kinds of PR do measure their own effect: one whose purpose is speed, and a departure under rule 12. See [performance-record.md](docs/architecture/performance-record.md).

## Documents

- [IMPLEMENTATION-PLAN.md](docs/IMPLEMENTATION-PLAN.md): the completed implementation record. Sections 2–4 and 6 hold standing rules, except the parts they mark as historical; the rest is history.
- [docs/architecture/](docs/architecture/): current design. Start with [feature-ports.md](docs/architecture/feature-ports.md) (ports and wiring for features), [dependencies.md](docs/architecture/dependencies.md) (gates and layers), [saving.md](docs/architecture/saving.md), [session.md](docs/architecture/session.md) and [testing.md](docs/architecture/testing.md).
- [review.md](docs/architecture/review.md): what review checks before a merge.
- [ROADMAP.md](docs/ROADMAP.md): the current release, completed work and links to open work. Check GitHub before starting.
- [COLLABORATION-PLAN.md](docs/COLLABORATION-PLAN.md): the plan of record for collaboration. Collaboration has shipped since 0.5.0. [native-adapter-design.md](docs/collaboration/native-adapter-design.md) describes the shared-document layer and wins where the two disagree. Do not start unbuilt parts of the plan without being asked.
- Finished milestone plans and gate records were removed from the tree. Read them in git history if you need the record, and do not treat them as current rules.
