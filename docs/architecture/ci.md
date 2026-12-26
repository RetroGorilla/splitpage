# Why the CI configuration looks the way it does

Workflow and configuration files carry no comments
([plan](../IMPLEMENTATION-PLAN.md) section 2; `npm run check:comments` enforces
it). A setting whose reason is not visible in the file itself is explained
here, under the file and the step that holds it. [testing.md](testing.md#ci)
lists what each job runs.

## `.github/workflows/ci.yml`

The change classifier reports `code`, `app` and `desktop` separately.
`desktop` is `app` plus any non-prose change under `desktop/test/`, so an edit
to the smoke itself runs the smoke; it decides whether `desktop-smoke` runs.
For non-prose
changes requiring a fresh run, the static checks always run. The twenty-one root
shards run when `root_due=true`. On pull requests and hotfix pushes that means
`code=true`. A push to `main` skips the matrix only when the pull request that
introduced the pushed merge commit already passed all twenty-one shards for the exact
tree. Direct and prose-only pushes without that proof run the matrix.
Only known test-only paths, the classifier itself, issue templates, Dependabot configuration and
selected non-browser workflows can skip the app build, browser suites and
built-app upload in `browser-suites`. Runtime source, server code, dependencies,
browser tooling, `ci.yml`, `nightly.yml` and unknown paths retain full app
coverage. Unknown or empty diffs also run everything. Renames are expanded
into removed and added paths so moving runtime code into a test folder cannot
hide the runtime change. Test shards retain their own build and stamp check.
A root shard asks the test runner whether its selection includes printed PDF
tests. Only those shards install Chromium and its system dependencies.
`browser-suites` still installs Chromium for the app's browser suites.

Chromium is stored outside the checkout in
`$RUNNER_TOOL_CACHE/splitpage-playwright/$PLAYWRIGHT_VERSION`. Self-hosted
runners reuse that version across checkout cleanup; a version bump selects
a new directory. On GitHub-hosted runners, pull request jobs install system packages only when a library is missing;
the nightly browser suites still install Playwright's full list, fonts included.
Where present, nightly and native Windows workflows use the same versioned
cache layout. No new schedule or runner routing is introduced.

| Where | Why |
| --- | --- |
| `browser-suites` and `tests` jobs, `SPLITPAGE_CHROME_ARGS: --no-sandbox --disable-dev-shm-usage` | Ubuntu 24.04's AppArmor blocks the user namespaces Chromium's sandbox needs. Without these flags the browser dies before it opens a DevTools (CDP) port, and every browser step fails. |
| `changes`, `checks`, `browser-suites`, the root test matrix and `gate` jobs, `runs-on: ${{ contains(github.event.pull_request.labels.*.name, 'ci-github') && 'ubuntu-latest' \|\| vars.CI_RUNNER \|\| 'ubuntu-latest' }}` | The label `ci-github` is left from when CI ran on self-hosted runners, and now selects the same runner as `CI_RUNNER`. The label's string literal makes the comment gate's runner reading `unknown`, so a comment in these jobs' scripts that reads differently as bash and as PowerShell needs a `shell:` on its step. The repository variable `CI_RUNNER` is `ubuntu-24.04` since 9 December 2026: `ubuntu-latest` began to hand out Ubuntu 26.04 images, on which the pinned Playwright cannot install Chromium's system packages (`fonts-unifont` and six more font packages are gone), so the job that ran the browser suites failed on whichever runs drew the new image. Without it, `nightly.yml` falls back to `ubuntu-latest` for the root tests and to `ubuntu-24.04` for the other jobs (see [below](#githubworkflowsnightlyyml)). Move it forward together with the Playwright version. The repository is public and has no self-hosted runners; a fork's pull request can edit `runs-on`, so don't register one. `CI_RUNNER` must name a Linux runner: the comment gate reads a `runs-on` expression by its string literals, here `'ubuntu-latest'`, and so scans these jobs' scripts as bash. |
| `checks` job, `fetch-depth: 2` and `check:size -- --base HEAD~1` | The size gate compares `tools/size-baseline.json` with the one in the commit before, so a number raised by hand past the real size fails. In a pull request `HEAD` is GitHub's trial merge and `HEAD~1` is the tip of the base. On a push to `main` it is the previous `main`. Without the second commit the size gate exits with 2 and fails the step. |
| `checks` job, step `Lint, types and repository checks` | Two ESLint workers check the whole tree alongside a fresh type check. The dependency, comment, size and mutant checks run in sequence on the same runner, starting alongside lint. This saved 7–14 seconds across [four paired runs](https://github.com/RetroGorilla/splitpage/actions/runs/51892850478) without taking another runner. The step waits for both background processes, prints their logs and fails if any check failed. |
| `checks` and `browser-suites` jobs | They were one job that ran everything in sequence. The browser suites need nothing from the static steps, so they have their own runner, and a lint or type error no longer stops them. `gate` requires both by name; `browser-suites` runs only when `app` is true, so the gate expects it skipped otherwise. Lint and the type check stay in one job: on its own runner lint took as long as the two together did (109 s against a median of 104 s, one run, 25 December 2026), so a third job would save only a few seconds. |
| Tab strip width check | Removed by the maintainer's decision (2026-10-14). It guarded PR #17's bug (editing one tab's title resized every other tab) and cost about 55 s per run; see `ci-audit.md` in the project files. `desktop/tabstrip/` still ships. |
| Node 24 | CI has no separate Node 24 job: `checks`, `browser-suites` and the root test matrix read `.nvmrc`, which pins Node 24.22.1 since the end-of-M5 upgrade. Node 22 stays inside `package.json`'s `engines` for the portable install, which uses the user's own Node, but CI no longer runs it. |
| `browser-suites` job, step `Browser suites for save, typing, undo and export` | Real-app coverage of the four paths a pull request most often breaks, on four lanes, as the nightly run uses, in the same port block as the step before it. Save: `19-save-conflict`, `28-autosave`, `185-autosave-every-edit`, `261-import-save-back-late-edit`, `270-save-open-every-surface`, `283-save-status-by-destination`, `285-save-buttons-one-state`. Typing: `06-writer`, `81-draft-edit`, `282-editor-operations`, `289-script-cell-ime`, `595-writer-flow-mode-position`, `596-writer-flow-typing-work`. The two writer guards check visible position in both directions and count redundant text-child replacements, full-host repair scans and unrelated decorations; they use no latency threshold. Undo: `73-undo`, `84-undo-caret`, `267-writer-undo`. Export: `03-exports`, `41-export-polish`, `259-xlsx-export`, `284-exports-from-a-fixture`, `98-export-dialog`. The original 19 passed twice locally on Windows before listing. The two phase-8 guards have focused and full runs recorded in the PR. The known flaky suites (186, 247, 266, 173, 30, 134) are not in it and no suite in it is retried; a suite that turns flaky leaves the list, it is not retried or relaxed. The original step added about 75 s to `checks` (2 min 8 s against about 55 s without it, first hosted run of the pull request that added it); the budget is 6 min. Its logs go to the `suite-logs` artifact in `suites-flows` when it fails. |
| Root test matrix | `tests` runs `npm run test:all -- --shard 1/21` through `21/21` in parallel with `checks` and `browser-suites`, across every discovered root test. With `checks`, `browser-suites`, four desktop smoke legs and the relay smoke, a full PR uses 28 runners at once. Two full runs in parallel need 56 runners, so jobs queue at the observed capacity of 40. On 25 December 2026 at 21:12 UTC, 40 distinct runners were active while more jobs waited. On `main`, `npm-cache` starts alongside `changes` and can briefly take another slot. In November the matrix had eight shards and 887 tests (down from 1,132 before the legacy shared-adapter removal in #1746–#1750; 258 departed and 13 joined, net -245 files; the former `old-adapter-tests` job is removed). On successful `main` push runs before and after the cut ([45046093872](https://github.com/RetroGorilla/splitpage/actions/runs/45046093872) vs [45078179364](https://github.com/RetroGorilla/splitpage/actions/runs/45078179364), one run each on `ubuntu-latest` with npm cache and different runner images), total workflow time dropped from 691 to 404 s, root matrix wall time from 660 to 379 s, aggregate shard job-seconds from 3,890 to 2,077 s, and test shard jobs from 11 to 8. The shared `.github/actions/root-test-setup` action installs tooling, builds the app, checks the worker stamp and installs Chromium when a selected test requires it. `tools/run-tests.mjs` balances the files by measured weights from `tools/test-weights.json`, heaviest first, with a one-second estimate for new files. `fail-fast: false` lets the remaining shards finish after a failure. `tools/test-ci-shards.mjs` verifies that the PR and nightly matrices each cover every discovered root test exactly once. |
| `desktop-smoke` job, `if: needs.changes.outputs.desktop == 'true' && needs.changes.outputs.tested != 'true'` | The Electron dev-target smoke (`desktop/test/smoke.mjs --only-target dev`, about 600 checks launching real Electron processes under Xvfb) runs on every pull request and every push to `main` whose change touches app or desktop code, unless the same tree already passed. It names `ubuntu-24.04` directly, because it needs `sudo apt-get` for Xvfb and Playwright's `install-deps`, which fails on the Ubuntu 26.04 image (see `CI_RUNNER` above). Four matrix legs split its groups (`--shard 1/4` through `4/4`) by the seconds `GROUP_SECONDS` in `smoke.mjs` records, so they end close together: unsplit, the smoke step alone took about 5 min 25 s, longer than most test shards. Each group starts its own app on its own data folder, and a leg's summary says that every shard is required. The 90-minute timeout is unchanged. |
| `nightly.yml`, jobs `mutants-fast-baseline`, `mutants-fast` and `mutants-fast-report` | The collaboration mutants no longer gate pull requests: their baseline and six shards took about 86 of a pull request run's 140 runner minutes. They run nightly under a 30-minute limit each (one baseline with `--baseline-only --baseline-timeout 1500`, six shards with `--no-baseline --concurrency 4 --fail-on-survivor`), so a survivor is reported the next morning. [testing.md](testing.md#collaboration-mutants-in-ci) records the measurements behind running the baseline once. |
| `gate` | The summary check is a merge requirement by convention. `main` has no branch protection or required checks. It requires successful classification and the expected result of each job. The matrix follows `root_due`. Other jobs follow their change flags and the existing tree lookup. Every job that was due must succeed and every job outside the run must be skipped. The gate then lists the workflow jobs with `actions: read` and requires one successful result at the latest attempt of each expected test shard and, when the smoke was due, each smoke shard. This catches cancellations that GitHub can omit from a matrix aggregate, including a leg cancelled before acquiring a runner. A partial rerun can use earlier successful jobs for legs it did not rerun. Missing, duplicate, failed, cancelled or skipped legs and job-list API errors fail the gate before marker upload. `tools/test-ci-shards.mjs` exercises both gate steps. |
| `on.push` and `concurrency` | Pushes to `hotfix/**` run CI because a hotfix is tagged on its own branch, and the [release gate](#release-gate) needs a passed run of that commit; they never skip the tree check. Every merge to `main` runs CI again on the merged commit, the only run that tests the merged result when the base moved after the pull request's last run (unless the `changes` job finds the same tree already passed, below). A push run classifies only the files its own push changed (`github.event.before` to the new commit), so a docs-only merge skips `checks` and `browser-suites`. Pull-request runs share a concurrency group per ref and cancel superseded runs. Push runs use their run id in the group, so a later docs-only merge does not cancel an earlier push's code checks. |
| `changes` job, step `Find a passed run of this exact tree`; `gate` job, `ci-passed-tree-<tree>` upload | Pull request CI checks out GitHub's trial merge (`refs/pull/N/merge`), and the marker uses the tree of that checkout. The marker requires successful `checks`, `browser-suites` when due, and all twenty-one `tests` shards, with each applicable smoke passed. On a push to `main`, `tools/ci-tested-tree.mjs --lookup` uses the pushed tree to find an unexpired marker from a successful `ci.yml` run on this repository's own branches. That match sets `tested=true` for `checks`, `browser-suites` and both smokes. The root matrix also requires `root_tested=true`, set only when the pushed commit is the recorded `main` merge commit of a pull request and a matching marker came from a completed, successful run on that pull request's head. Missing proof or a lookup error leaves the matrix due. The job uses `actions: read` for artifacts and `pull-requests: read` for the merge association. A test-only `main` push with no match skips the app build and `splitpage-app` upload. It runs `desktop-smoke` only if it changes a non-prose file under `desktop/test/`. Build the commit locally with `node build.mjs` when the app artifact is absent. `tools/test-ci-tested-tree.mjs` covers which runs count, and `tools/test-ci-shards.mjs` exercises the gate scripts. |
| `browser-suites`, `desktop-smoke` and `.github/actions/root-test-setup`, installing system packages only when `ldd` reports a missing library | The runner image already has every library Chromium and Electron need, and Xvfb. `playwright install --with-deps` then only downloaded nine extra font packages, and Ubuntu's mirror sometimes stalls. From 21 to 24 December 2026, a setup step that included this download took over 90 s in 104 of 864 runs, once 19 minutes. |
| `.github/actions/print-fonts` | The printed PDF tests fail when a character has no glyph, and the runner image has no font for some of them. The shards that print take five font packages from the Actions cache and use the mirror only when the cache is empty. The cache key is a hash of the action file, so a changed font list is fetched again. The `npm-cache` job on `main` keeps the cache filled, because a pull request can read only its own caches and those of `main`. |
| Nightly browser suites, step `Install Chromium`, `--with-deps` only when `runner.environment == 'github-hosted'` | `--with-deps` runs `sudo apt-get`, which the self-hosted runners used until 1 November 2026 couldn't do without a password. |
| `browser-suites`, nightly browser suites, and `.github/actions/root-test-setup`, step `Install Chromium` | The runner's `/usr/bin/chromium` is a snap that never opens a debugging port. The step installs Playwright's Chromium (pinned by `PLAYWRIGHT_VERSION`) under `PLAYWRIGHT_BROWSERS_PATH`, finds its `chrome` binary and hands it to the driver as `SPLITPAGE_CHROME`. |
| `browser-suites` job, step `Pick this runner's port block` | Two runners on one machine would start their suite servers on the same ports. The step takes the number at the end of `RUNNER_NAME` (1 when there is none, as in `splitpage-wsl`) and maps it to a block of 100 ports, `(n + 9) % 10 * 100`, passed to `tools/run-suites.mjs` as `--port-base`. Numbers 1 to 10 get blocks 0 to 900; numbers ten apart (1 and 11) share one. Runners that share a machine must get different blocks; `splitpage-unraid-1` and `splitpage-wsl` share block 0 but run on different machines. |
| `desktop-smoke` job, step `Install desktop dependencies` | Runs `npm ci` without an architecture override. Architecture selection is confined to the subsequent Electron binary fetch; desktop/.npmrc has been removed. |
| `desktop-smoke` job, step `Fetch the dev Electron binary` | Runs `npm run fetch-electron`. `desktop/electron-arch.mjs` selects the machine architecture, detecting native Windows ARM64 even under x64 Node emulation, then sets `npm_config_arch` for Electron's installer. Explicit `npm_config_arch` or `ELECTRON_ARCH` wins, in that order; unknown values fail. Electron 45 has no postinstall. |
| `desktop-smoke` job, step `Desktop smoke (dev target)` | Xvfb is started by hand because `xvfb-run` intermittently returns its own cleanup failure as the exit status. The `grep` on Xvfb's stderr drops xkbcomp's harmless unknown-keysym warnings, about 1,700 lines a run. |
| `changes` job, `filter: blob:none`, `sparse-checkout: tools`, no `setup-node` and no `npm ci` | Every other job waits for this one. The diff needs commits and trees, not file contents, and both scripts import only Node built-ins and each other, so they run on the runner's own Node with nothing installed. A step here that needs a package or the pinned Node must add the install back. `tools/test-ci-changes.mjs` runs both scripts from a copy of `tools/` alone. A diff that cannot be read still runs every check. |

## `.github/workflows/nightly.yml`

Every browser suite, once a day and on demand, on `CI_RUNNER`. The `suites` job is a matrix of
three shards with four lanes each: `tools/run-suites.mjs --shard 1/3` through `3/3` takes every
third suite in name order, so each suite runs in exactly one shard (`tools/test-run-suites.mjs`
checks this against the suite folder and the workflow). The three suite shards share runners
with the ten root test shards and seven mutant jobs. The
nightly root matrix runs every discovered unit, desktop and tool test across ten shards. The
collaboration mutants run here too. `mutants-fast-baseline` and `mutants-fast`
(six shards) run every `tests/collab/*-mutants.json`; no job runs the other mutant files. [Testing](testing.md#collaboration-mutants-in-ci) lists them and describes the baseline and shards.
Where `CI_RUNNER` is unset, as in a fork, the root test jobs fall back to `ubuntu-latest`; the browser suites and mutant jobs fall back to `ubuntu-24.04`, the image the pinned Playwright can install on.
When a job fails, `mutants-fast-report` opens or comments on the issue "Nightly collaboration mutants failed".

| Where | Why |
| --- | --- |
| `actions/checkout` with no `ref` | A scheduled run checks out the default branch, `main`. A run started by hand (`gh workflow run nightly.yml --ref <branch>`) tests that branch, so a pull request that changes a suite can be checked with the full nightly before it merges. |
| step `Run the failing suites again one at a time` | Runs only after a failure, on one lane, into `suites-alone`. It never changes the run's result: a suite that failed stays failed. It tells a suite that fails on its own from one that fails only beside three others on the runner's CPUs. |
| steps `Keep the failing suites' output` and `Upload the failing suites' output` | The step log keeps only each suite's RESULT line. Each failed shard's `nightly-failures-<shard>` artifact holds `failures.txt` and, for each run (`suites`, `suites-alone`), `summary.txt`, the failing suites' logs with each FAIL line and the screenshots those logs name. It is limited to the failing suites to stay small; the repository's artifact retention (3 days) applies. |

## `.github/workflows/nightly-windows.yml`

The Electron dev-target smoke on `windows-latest`, once a day and on demand
(Actions ▸ Nightly Windows desktop smoke ▸ Run workflow). Pull request CI runs
the smoke on Linux, where the Windows-only groups (the OS key store, relay
owner setup, relay account enrolment, sharing a script and its tab restore,
the desktop handoff startup queue) are skipped; before this workflow only a
release build ran on Windows, and it runs no smoke. When the smoke fails,
`report` opens or comments on the issue "Nightly Windows desktop smoke failed",
the same way `mutants-fast-report` does in `nightly.yml`. The smoke runs in
three shards (`smoke.mjs --shard 1/3` through `3/3`), each on its own runner;
`report` runs when any of them fails, and each failed shard uploads its own log.

| Where | Why |
| --- | --- |
| its own workflow, not a job in `nightly.yml` | It runs on a GitHub-hosted Windows runner, not on `CI_RUNNER`, and a run started by hand runs only the smoke, not the browser suites, mutants and root shards beside it. |
| `smoke` job, `runs-on: windows-latest` | Windows on purpose: the groups it exists for skip everywhere else. It does not read `CI_RUNNER`, which names a Linux runner. |
| `smoke` job, step `Install relay dependencies` | The relay account and sharing groups fork `tests/adapters/collab/native/server-process.ts`, which imports `collab-server/`'s packages. Without them the relay exits at once and those groups fail with `The test relay did not start`. |
| `smoke` job, step `Desktop smoke (dev target)` | `bash` so `tee` keeps the whole log for the artifact while the step still fails with the smoke (the runner's `bash` sets `pipefail`). The smoke's last lines report the groups that ran (`GROUPS - n of m ran`), so a run cut short does not read as a full one. |
| `smoke` job, `timeout-minutes: 60` | Even an unsharded dev run, installs included, takes well under that; a hung Electron launch should not hold a runner for the default six hours. |
| `report` job, `permissions` | The workflow default stays `contents: read`. Only this job, which runs no repository code, can write issues. |

## `.github/workflows/release.yml`

The workflow builds what docs/RELEASING.md §3 publishes, from a `v*` tag, on a
GitHub-hosted Windows runner: `node tools/package.mjs` (which builds `index.html`
itself before zipping), then `npm run dist:win` in `desktop/`, then
`SHA256SUMS.txt`. docs/RELEASING.md §3 has the release procedure. A run started by
hand (Actions ▸ Release ▸ Run workflow) builds from any branch and never
drafts a release; the `draft` job runs only for a tag.

| Where | Why |
| --- | --- |
| every `uses:` | Pinned to a full commit SHA, so a moved or compromised tag cannot change what a release runs. The version is not written beside the SHA, because the comment gate allows no comment in `.github/` outside a `run:` script; it is listed here instead. Looked up with `gh api repos/<owner>/<repo>/git/ref/tags/<tag>` (dereferencing annotated tags): `actions/checkout` v7 `3d3c42e5aac5ba805825da76410c181273ba90b1`, `actions/setup-node` v7 `949feb2413d6458794dcd2491c4babbbce0c15c1`, `actions/upload-artifact` v7 `cf430e030ddbb5b0abf93d22962f4752f3646cd9`, `actions/download-artifact` v8 `9000827ccba6bdab643e8b6fd33ac0654aef8333`. `ci.yml` keeps its own pins. |
| `verify-ci` job, `permissions` | The workflow default stays `contents: read`. This job alone adds `actions: read` (artifact and run lookups) and `checks: read` (the `gate` check run). |
| `build` job, `needs: verify-ci` | Nothing builds, and so `draft` never runs, for a commit with no passed CI run. See [Release gate](#release-gate). |
| `build` job, `CSC_IDENTITY_AUTO_DISCOVERY: 'false'` | The installers are unsigned (#81). Without this electron-builder looks for a signing certificate in the runner's store. |
| `build` job, step `Read VERSION and check the tag` | `VERSION` is the single source of truth (`desktop/stage.mjs` checks `desktop/package.json` against it). A tag naming another version would publish files whose names and update checks disagree with it. |
| `build` job, step `Release notes from CHANGELOG.md` | Runs here, right after the tag check and only for a tag, because this job already has the tagged commit checked out with the read-only token, so the `draft` job, which can write, needs no checkout. It runs before the installs and builds, so a missing or empty changelog section fails the run in seconds. `tools/release-notes.mjs` takes the `## <version> — <date>` section; a version with a `-` in it that has no section of its own takes `## Unreleased`. It joins wrapped lines, because a release body shows each line break, and refuses notes over GitHub's 125,000 limit (counted in UTF-8 bytes) rather than cutting them. The notes travel to `draft` as their own artifact and reach `gh release create` through `--notes-file`, so no changelog text is ever on a command line. |
| `build` job, step `Desktop installers (dist:win, with verify-dist)` | `dist:win` runs `stage.mjs`, electron-builder for x64 and arm64, then `verify-dist.mjs`: the architecture checks and the payload extraction that caught 2.0.1's empty ARM64 installer. A mismatch fails the job there. |
| `build` job, step `Collect the release files and their checksums` | Only the per-arch installers are published, not the combined one (docs/RELEASING.md §3). The `sha256sum` output format is the one `desktop/main.ts` reads to check a downloaded update. |
| `draft` job, `permissions` | This job alone grants `contents: write` to `GITHUB_TOKEN`, so it can create a draft release in this repository for review and publication. |

### Release gate

A tag can be pushed on any commit, including one whose CI run failed or never
ran. The `verify-ci` job runs `tools/release-ci-check.mjs` on the tagged commit
(`GITHUB_SHA`) before `build`, and passes only if one of these holds:

1. The commit has a completed, successful `gate` check run (checks API,
   `GET /repos/{owner}/{repo}/commits/{sha}/check-runs?check_name=gate`) from
   GitHub Actions. The check run's own `head_sha` and its linked workflow run's
   `head_sha` must both be that commit, and the run must be of
   `.github/workflows/ci.yml` on this repository, not a fork. `gate` also
   succeeds for a change that was prose only, and for a push whose tree an
   earlier run had already passed, so those commits count too.
2. The commit's tree has a `ci-passed-tree-<tree>` artifact from a successful
   `ci.yml` run, found with `passedRun` from `tools/ci-tested-tree.mjs`. This
   covers a commit that only has a merge-equivalent tree, such as a pull
   request's own run. The artifact expires with the repository's artifact
   retention (3 days in October 2026); the `gate` check run does not.

Both listings are read page by page (100 per page, at most 30 pages, a longer
listing fails), and the artifact lookup still goes through `passedRun`, which
`tools/release-ci-check.mjs` hands a listing that has already been read in full.
Both release proofs still apply when a `main` push reuses the root matrix.

Every lookup error fails the check (fail closed), including one on a later page.
An error on the check listing or the gate run's lookup fails the job even if a
marker exists, and the artifact lookup is not tried; only "no `gate` check run
found" or "found, none a success" falls through to the artifact lookup. A
failure is an `::error::` line naming the commit and what was missing.

A run started by hand (`workflow_dispatch`) runs the same check on the dispatched
commit but reports a failure as `::warning::` and succeeds, because it is a dry
run that drafts nothing (the `draft` job runs only for a tag).
`tools/test-release-ci-check.mjs` covers gate success, gate failure, no run found,
the tree artifact, API errors and the tag and dispatch messages. Only the first
real tag proves the token permissions and the live check-run data.

## Desktop packaging (`desktop/electron-builder.yml`)

The configuration that `dist:win` hands to electron-builder is explained,
setting by setting, in [desktop-build.md](desktop-build.md): what goes into the
asar and what is staged beside it, why both architectures are pinned, and why
the NSIS payload is a ZIP with differential packaging off.

## `.github/dependabot.yml`

Dependency updates arrive as pull requests, so they run through the same CI
as any other change. They are weekly and grouped, so a week's updates are
one pull request per area rather than a stream.

| Entry | Why |
| --- | --- |
| npm, `/desktop` | The Electron shell and its installer builder. Major Electron releases change Chromium and the security defaults, so they are read, not merged on green. |
