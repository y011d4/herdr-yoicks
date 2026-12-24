# Development and releasing


For local development, clone and **link** a working tree, as [the install](./guide/install#setup) does until the
first release — `herdr plugin link` points herdr at your checkout so your edits take effect:

Building from source needs Go (the version in `go.mod`) and Node.js 26.x (`engines` in `package.json`, which CI
uses too; the web UI's Vite build and Vitest tests), with [pnpm](https://pnpm.io/) at the version
`packageManager` in `package.json` pins. Any pnpm you have switches to that version by itself, and so does
Corepack's (`corepack enable pnpm`; Node.js 25 and later no longer bundle Corepack: `npm install -g corepack`).
With neither, `scripts/plugin-build.sh` runs that version through `npx`, which comes with Node.js, so Node.js
alone is enough to build; the `pnpm` commands below then need pnpm installed (`npm install -g pnpm`).

```bash
git clone https://github.com/y011d4/herdr-yoicks
cd herdr-yoicks
sh scripts/plugin-build.sh          # web UI, then bin/yoicks (Go), from this checkout
herdr plugin link "$(pwd)"
```

The bridge and CLI are Go (`cmd/yoicks`, `internal/`: the server in `internal/app`, the commands in
`internal/cli`). The PWA is TypeScript and React under `web/src/` (`main.tsx` starts the shell,
`app/App.tsx`), built by Vite to `web/dist` and embedded in the binary.

```bash
sh scripts/plugin-build.sh          # rebuild after changes, web ones too (the binary embeds the web UI)
go test ./...                       # Go tests
pnpm test                           # web UI tests (Vitest)
pnpm test --coverage                # the same, with each source file's coverage (web/coverage/)
pnpm run check:tests                # the tests type-checked (Vitest runs them untyped)
pnpm exec biome check --write       # format, sort imports, lint (Biome), safe fixes applied: before committing; CI fails on an error
./bin/yoicks run                    # run against your live herdr in the foreground (config: see Configuration)
YOICKS_DEV_BRIDGE=http://127.0.0.1:8390 pnpm run dev  # the web UI from source on :5174 (hot reload),
                                    # /api and /ws proxied to a running bridge; open #token=<its token>
```

> When you run the bridge directly for development (`./bin/yoicks run`),
> `config.json` is only read if `HERDR_PLUGIN_CONFIG_DIR` points at the config dir
> (`HERDR_PLUGIN_CONFIG_DIR="$(herdr plugin config-dir y011d4.yoicks)" ./bin/yoicks run`).
> herdr sets that automatically for plugin actions and panes, so it "just works"
> when launched through herdr.

herdr never runs build commands for a linked plugin (not on `herdr plugin link`, nor on
`herdr plugin update`, which skips linked plugins) — rebuild with `sh scripts/plugin-build.sh`
after edits (and re-run `herdr plugin link` only when `herdr-plugin.toml` changed). It always
builds the checkout as it is; `sh scripts/plugin-build.sh release` instead downloads the release
binary of the version in `herdr-plugin.toml`, as an install does.

To deploy a linked checkout's new commits to its running bridge, or to roll it back, run this in
that checkout:

```bash
sh scripts/redeploy.sh main         # fast-forward main to origin/main, rebuild, restart
sh scripts/redeploy.sh <commit>     # the same for an earlier commit (detached)
```

It builds first, while the bridge runs on, in a git worktree of its own (the checkout and the
running binary stay as they are until the stop), so a commit that doesn't build stops nothing.
Then, right before the stop, it waits until no Desk is working, waiting on a question, compacting
or about to be woken up, since the restart would cut that turn short; after 5 minutes it gives up,
stopping nothing (`sh scripts/redeploy.sh --force main` doesn't wait: the Desks it interrupts
resume and are told so). It waits for the stop and start actions and for `/healthz`,
and prints the `BUILD` and `CACHE` that Settings → App version should then show. It refuses
before stopping anything on a dirty tree, while another one runs, when `herdr-plugin.toml` would
change (herdr caches a linked manifest: it prints the steps by hand, `herdr plugin link`
included), or, for `main`, until the CI run (GitHub Actions, through `gh`) of the commit it deploys
has passed: it waits for one still going. After any failure past the stop it starts the old
binary again, and leaves a line in the state directory (`deploy-failed`) that the bridge, as it starts,
gives the first Desk that runs, for its to-do list.

Logs for the detached daemon go to `<state dir>/bridge.log`
(`~/.local/state/herdr/plugins/y011d4.yoicks`, or `$HERDR_PLUGIN_STATE_DIR` inside plugin
commands).

## Checking Claude Code {#checking-claude-code}


A Desk relies on parts of Claude Code's `claude -p` stream that aren't
documented: the init's keys, the interrupt, the permission tool, the transcript, the usage
events. The live test checks them against the real `claude`, with haiku, a throwaway directory,
your default account (no `CLAUDE_CONFIG_DIR`) and a fake herdr: one session and one resume, about
six short turns. It prints a `PASS`/`FAIL` line per item and afterwards removes its own
`~/.claude/projects/` entry. It is never built into the binary (the `claudelive` tag); CI only vets
it.

```bash
go test -tags claudelive -count=1 -run TestClaudeLive -v ./internal/app
```

`scripts/claude-canary.sh` runs it periodically from the linked checkout and writes the result to
`<state dir>/canary.json`. The bridge reads that file every minute. The
state carries it as `claudeCheck` (Settings → Connection shows it), a failed check is a warning on each Desk, the
version warning ([below](#supported-versions)) tells the last check's result, and each failed check notifies once
(ntfy, the PC, the app). The script runs the test only when Claude Code's version differs from the last check's
or that check is 24 hours old (`--force` runs it now). An hourly systemd user timer runs it:

```bash
sh scripts/claude-canary.sh install   # writes ~/.config/systemd/user/yoicks-claude-canary.{service,timer}
systemctl --user daemon-reload && systemctl --user enable --now yoicks-claude-canary.timer
```

The script never enables the timer itself. Each check costs one short haiku session (tens of
thousands of tokens, mostly cache), about once a day and once per Claude Code update: small, but
part of your weekly quota. When that quota runs low, stop it with `"canary": false` in
`config.json` or `systemctl --user disable --now yoicks-claude-canary.timer`.

- **Built in:** the live test and [`scripts/claude-canary.sh`](./reference/files#checkout). The bridge shows the
  last result (Settings → Connection), warns while it failed, and alerts once per failed check.
- **Outside Yoicks:** running it: an hourly [systemd user timer](./reference/files#systemd) that
  `claude-canary.sh install` writes and you enable (the script itself checks only for a new Claude
  Code version or after 24 hours; it needs `go` and the checkout).
- **Turning it off:** `"canary": false` in `config.json` (the script reads it, not the bridge), or
  disable the timer.

The same test also runs with no account, on any Claude Code version. With `CLAUDE_LIVE_API=fake`, a fake
Anthropic API on loopback (`tools/fakeapi`) answers as the model, and the login is a made-up `claude.ai`
credentials file in a temporary `HOME`: your own `~/.claude` is never read, and the subscription checks run as they
do for a Desk, unchanged. It checks how Yoicks and Claude Code work together, not how a model behaves, and uses no
quota. Only here it also checks a message taken back: that a version which announces it takes out an unanswered one alone. A second test, `TestClaudeTUI` (`internal/question`), checks a worker the same way: Claude Code's TUI in a
private tmux, where the fake model asks a question and Yoicks answers it by its keys, as it answers from the phone.
`scripts/claude-matrix.sh` downloads a version's binary from npm (about 150 MB, checked against the registry's sha512,
kept in `~/.cache/yoicks/claude/<version>/`) and runs both tests on it, offline when user namespaces allow it
(`unshare -rn`):

```bash
sh scripts/claude-matrix.sh 2.1.341   # about 5 s once downloaded; needs go, curl, jq, openssl and tmux
```

It prints the `PASS`/`FAIL` lines and `{version, ok, failed}` (`headless:<item>`, `tui:<item>`). Its output directory
keeps the full output, with the requests the fake API got: a new endpoint a version calls shows there as a 404.
CI runs it on the last 10 published versions and the listed ones (below), one job each
(`.github/workflows/claude-matrix.yml`): nightly, by hand (optionally on given versions), and on a PR that changes the
list, the fake API or these tests. The run's summary has a table: each version, whether it is listed, its Desk and
worker checks, the items that failed. Under it, a run over the last 10 says whether the list should change and what it
should hold.

### The supported versions {#supported-versions}

[`internal/app/claude-versions.txt`](https://github.com/y011d4/herdr-yoicks/blob/main/internal/app/claude-versions.txt) lists
the Claude Code versions Yoicks supports, one per line: the last 10 published that passed both checks, the Desk's and
the worker's, one list for both. A version that falls out of the last 10 is dropped. The bridge embeds the list, the
matrix weighs it, and `claude-canary.sh` says whether the version it checked is in it.

The list changes only through a PR, and the workflow makes it (`scripts/claude-versions.sh`). When a nightly run on main
(or one by hand there, over the last 10) finds the list should change, it opens one PR from the branch
`bot/claude-versions`, or updates the open one: main's latest commit with the list it should hold, and fakeclaude's
default version (`tools/fakeclaude/main.go`) its newest. The PR's body has what changes, the run's table (each version
linked to its job) and a link to the run; its title is the change (`add`, `drop`). The branch is force-pushed only when
the proposed list changes (a commit added to it by hand goes then); the next run that finds main holding the list
closes the PR and deletes the branch. The PR is made with a [GitHub App](#claude-versions-app)'s token, so its CI runs
(one made with the workflow's own token would start none).

A version that failed is flagged, not dropped: a listed one stays in the proposed list until someone tells a break in
Yoicks from a failure of the check itself (every one of the last 10 failing the same item points at the check). The PR
says so when there is one. When the list needs no change but a version fails, the run opens one GitHub issue labelled
`claude-versions` instead (or updates the open one), its title the failing versions; so it does, with the change, when
no PR could be made: without the App, after a failing `pr` job, or on a run not on main. The issue says which. The next
run that has nothing more to say closes it.

### The GitHub App that makes the PR {#claude-versions-app}

The workflow's `pr` job opens the PR as a GitHub App you own, installed on this repository only, with a token it mints
for the run (`actions/create-github-app-token`, pinned): it can write the repository's contents and pull requests and
nothing else, and it is revoked when the job ends. The App's two secrets belong to an environment, `claude-versions`,
not to the repository: GitHub reads a repository's secrets for the whole run as it is queued, while it reads an
environment's only when a job that names the environment starts. Only the `pr` job names it. It runs only on main, after
the matrix, and runs nothing but checkout, the token action and the script; the jobs that download and run Claude Code
from npm never see the secrets. Without them the run makes no PR, and the issue says the App isn't configured.

To set it up (once, as the repository's owner):

1. **Create the App**: GitHub → your **Settings** → **Developer settings** → **GitHub Apps** → **New GitHub App**.
   - **GitHub App name**: any free name, e.g. `<you>-claude-versions`; **Homepage URL**: the repository's URL.
   - **Webhook**: untick **Active** (no webhook URL, no secret, no events).
   - **Repository permissions**: **Contents: Read and write** and **Pull requests: Read and write**. GitHub adds
     **Metadata: Read-only** itself. No other repository, organization or account permission.
   - **Where can this GitHub App be installed?**: **Only on this account**. Then **Create GitHub App**.
2. **Its ID and key**: on the App's page, note the **App ID** (the **Client ID** works as well). Under **Private keys**,
   **Generate a private key**: your browser downloads a `.pem` file.
3. **Install it**: the App's page → **Install App** → your account → **Only select repositories** → this repository
   → **Install**.
4. **The environment and its secrets**: the repository's **Settings** → **Environments** → **New environment**, named
   `claude-versions`. Under **Deployment branches and tags**, **Selected branches and tags** → **Add deployment branch
   or tag rule** → `main`. Under **Environment secrets**, add `CLAUDE_VERSIONS_APP_ID` (the App ID) and
   `CLAUDE_VERSIONS_APP_PRIVATE_KEY` (the whole `.pem` file, its `-----BEGIN`/`-----END` lines included). Then delete
   the `.pem` file from your disk.

The next nightly run (or **Actions** → **Claude Code matrix** → **Run workflow** on main) uses it; the `pr` job's log
shows the token minted, and the PR's author is the App (`<its name>[bot]`).

- **Rotating the key**: on the App's page, **Generate a private key** again, put the new `.pem` file in
  `CLAUDE_VERSIONS_APP_PRIVATE_KEY`, then delete the old key under **Private keys** (an App can have several at once,
  so nothing breaks in between). GitHub's keys don't expire: rotate on your own schedule, and at once if one may have
  leaked.
- **Revoking it**: delete the key under **Private keys**, so no new token can be minted (a token already minted lasts
  an hour at most, and the job revokes its own as it ends); or, to stop everything, **Suspend** or **Uninstall** the App
  (your **Settings** → **Applications** → **Installed GitHub Apps** → **Configure**), or delete it. Without the
  secrets the workflow falls back to the issue.

On a version outside the list, nothing is refused; the Desk shows a warning:

- **Its own `claude`** (`version`, at each start): the version is newer than the supported ones (not in the
  list yet: untested, or it failed), older than them (update it), or between them, with the last check's result. Like the
  Desk's other warnings, it notifies once per session.
- **Its workers** (`worker_version`): each agent of the Desk's Claude account whose newest reply in its transcript
  was written by a version outside the list, by name and version, newer and older worded the same way. The bridge
  looks about once a minute. It is only shown, with no notification, as it stands for as long as those workers run.

## Developing Yoicks {#developing}

Only for work on Yoicks's own repository; none of it affects a plugin you installed.

| Behavior | Decided by | Where |
|---|---|---|
| CI | the repository | `.github/workflows/ci.yml` |
| The Claude Code matrix | the repository | `.github/workflows/claude-matrix.yml`: the last 10 Claude Code versions on the fake API, nightly; a PR when the [supported list](#supported-versions) should change, made by a [GitHub App](#claude-versions-app) you set up |
| The e2e checks | the repository | `tools/e2e/`; CI runs Tier 1 on every PR and every push to main |
| PR screenshots | the repository | `screenshots.yml` shoots main's and the PR's screens, `screenshots-publish.yml` compares them and sets the `screenshots` status |
| Approving changed screenshots | the maintainer | ticking the box in the bot's comment on the PR, for the changed component shots (the few full screens are shown, not approved); nothing else approves |
| Which checks a merge into main needs | outside Yoicks | GitHub's branch protection, a repository setting (here: `web`, `bridge`, `e2e` and `screenshots`) |
| Deploying to the running bridge | the repository | `sh scripts/redeploy.sh main`, which waits for CI's run of that commit (through `gh`) |
| Running that deploy without a prompt in Claude Code | Claude Code settings | [the checkout's `.claude/settings.json`](./reference/files#checkout) allows exactly that command; a rollback still asks |
| An orchestrator deploying after a merge | you | a schedule's instruction or its `local.md` ([To-do watch](./guide/desk#todo-watch)) |
| Git hooks | outside Yoicks | [your clone's `.git/hooks`](./reference/files#checkout); the repository ships none |
| Releases | the repository | `scripts/release.sh` ([Releasing](#releasing)) |

## Releasing {#releasing}


Maintainers, from a clean checkout of the commit to release:

```bash
scripts/release.sh 0.2.0    # builds dist/release/* in a temporary worktree with the pinned Go
                            # toolchain; writes release/checksums.txt and the manifest version
git add herdr-plugin.toml release/checksums.txt && git commit -m "release v0.2.0" && git tag v0.2.0
git push origin main v0.2.0
gh release create v0.2.0 dist/release/* --title v0.2.0 --notes "…"
```

The binaries are uploaded as built, uncompressed: their checksums are the ones committed with the
tag, which `scripts/plugin-build.sh` checks on install. Name the verified herdr version and the supported Claude
Code versions ([the list](#supported-versions)) in the release notes.
