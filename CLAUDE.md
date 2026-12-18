# herdr-yoicks

A herdr plugin: one Go binary, `yoicks`, a bridge that turns herdr's unix-socket API into HTTP/WebSocket, and the
mobile-first PWA it serves, so a phone can watch and drive every coding agent running in herdr. herdr itself is never
modified: everything goes through its public socket API.

```
phone (PWA: web/src → Vite → web/dist)
  │ REST /api/* + WS /ws (bearer token)
bridge (Go: cmd/yoicks + internal/*, web/dist embedded; binds 127.0.0.1:8390)
  │ ndjson over $HERDR_SOCKET_PATH
herdr server
```

A **Desk** is an orchestrator: a headless `claude -p` the bridge runs as its child, one per Claude account as a rule
(config.json and the API keep the name `orchestrators`; some web storage keys keep `home`). A **worker** is an agent in a
herdr pane. Both are confined to one Claude account (the process's `CLAUDE_CONFIG_DIR`).

## Where the detail is

This file is the map and the rules. The detail sits next to the code, in a `CLAUDE.md` per directory, which Claude Code
loads when you work there: `internal/{app,question,herdr,gitx,account,worker,desk,fsx,schedule,activity,todo,review,cli,
transcript}/`, `web/` and `web/src/{chat,desk,questions,todos,topics,settings,schedules}/`, `tools/e2e/` (e2e and the PR
screenshots), `scripts/` (the plugin manifest, builds, release, redeploy) and `site/`. Read the one of what you change
first, and keep it true in the same PR. `testdata/README.md` has the recordings. The user-facing docs are
`site/docs/en/` and `ja/`: `reference/api.md` is the REST/WS/State contract, `reference/security.md` the security model,
`development.md` the setup, the Claude Code canary and releasing.

## Go packages (`internal/`)

| Package | What |
|---|---|
| `model` | the shared kernel: State, the contract types, WS messages, `Rpc`, pure snapshot/event → State (`state.go`) |
| `herdr` | herdr's socket API: `Call` (one request per connection), `Client` (subscription, reconnect, `Wait`) |
| `account` | whose a process, pane or dir is (`/proc`, direnv); a worker's Codex home |
| `gitx` | git: the context herdr omits (the branch), `PlaceWorktree`, `Run`/`Top`/`NewerRef` |
| `fsx` | the files the web UI edits: `SaveText` (rev check, backups, never a symlink), `WriteIn`, `Object` |
| `transcript` | Claude Code's JSONL transcripts: `NormalizeLine` (pure), `Resolve`, `ReadTail` |
| `question` | a pane's dialog answered by its keys: the screen parsed (pure), `Drive` |
| `schedule`, `todo`, `activity` | a Desk's schedules (pure rules + `Runner`), its to-do list (+ PR states), its activity log |
| `desk` | the Desks' dirs and the bridge's configuration: read, view, edit, rules |
| `review` | a diff review in crit: rounds, the proxied page, review worktrees |
| `worker` | the agents in panes: lifecycle, task delivery, the account-confined commands, overview, purposes |
| `notify` | a status change told: WS `agent_status`, optional ntfy |
| `httpapi` | the bearer token, JSON answers and errors, the static files, the security headers (`Security`, `Secure`) |
| `cli` | the subcommands (`cmd/yoicks` is its main) |
| `app` | the server: the route table, WS, the minute's tick, the headless orchestrators; one package, split by file |

Dependency rules (`arch_test.go`, run by `go test ./...`): `model` imports only the standard library; the transport
(`app`, `cli`, `httpapi`) is imported by nothing else under `internal/`; the pure files listed in its `pure` map import no
I/O package (`os`, `net`, `path/filepath`…) and never call `time.Now` (clocks are passed in). Beyond the test: the
adapters (`herdr`, `account`, `gitx`, `fsx`) import only `model`; a domain package takes what it needs as function types
or func fields (`Rpc`, a `Clock`, the schedule `Runner`'s hooks), never an interface with one implementation.

## Web (`web/src/`)

`main.tsx` starts `app/App.tsx`, the shell. `shared/` holds what more than one feature uses (api, store, ws, drafts,
rows); each screen is in its feature's dir: `app/` (the shell, routes, nav, overlays), `desk/`, `chat/` (the pane view,
its engines `pane-view.ts` and `terminal.ts`), `questions/`, `todos/`, `topics/`, `schedules/`, `settings/`, `review/`;
`transcript/` the pure transcript readers; `shots/` the PR screenshots' components (only in a `--mode shots` build).
`types.ts` and `transcript.ts` stay at the root: the contract generator imports them. Mantine draws, Tailwind places,
little hand-written CSS (`web/CLAUDE.md`). Relative imports carry their `.ts` extension; no raw control bytes in source
(write ESC as `\u001b`); `innerHTML` takes only the escaped HTML of `ansiToHtml` and `renderMarkdown`/`inlineMarkdown`.

The Go bridge and the web share only the JSON contract: change both sides together. `go test ./internal/app -run
TestContract -update` rewrites `testdata/contract/` and `web/test/contract.gen.ts`; `pnpm run check:contract` type-checks
the web's types against it.

## Build, test, check

```bash
pnpm install --frozen-lockfile --filter herdr-yoicks && pnpm run build:web   # tsc (web, sw), then vite → web/dist
pnpm test                       # web tests (Vitest); `pnpm test --coverage` writes web/coverage/
pnpm run check:tests            # the web tests type-checked (Vitest runs them untyped)
pnpm run check:contract         # the contract fixtures against the web's types
go vet ./... && go test ./...   # bridge, CLI, arch test, recordings; no web build needed (CI: go test -race ./...)
go test -count=1 -run '^TestWebBuild$' -v .   # the embedded web build and its budgets (after build:web)
go build -o bin/yoicks ./cmd/yoicks          # after build:web: without a web build the bridge refuses to start
S=$(mktemp -d) && HERDR_PLUGIN_STATE_DIR=$S XDG_DATA_HOME=$S HERDR_YOICKS_PORT=8392 ./bin/yoicks run   # a dev bridge, its own Desks
pnpm install --frozen-lockfile --filter herdr-yoicks-docs && pnpm --dir site run build   # the site → site/dist, links checked
```

The web UI from source against a dev bridge (Vite on :5174): `web/CLAUDE.md`.

- **Golden files**: what a Desk's orchestrator dir gets (`testdata/orchestrator-golden/`) is pinned by
  `go test ./internal/desk -run TestOrchestratorGolden`; `-update` rewrites it, only for an intended change.
- **Recordings** (`testdata/README.md`): `TestGoMatchesWireRecordings` (part of `go test ./...`) drives the bridge and
  the CLI through `testdata/wire` on a fake herdr; the herdr client replays `testdata/scenarios`. Re-record only for an
  intended change of behaviour, then review the diff:
  `go build -o /tmp/record-wire ./tools/fakeherdr/cmd/record-wire && /tmp/record-wire`.
- **Live tests**, never against a real account in CI (it only vets them): the real Claude Code (`-tags claudelive`,
  `internal/app/CLAUDE.md`; run when Claude Code changes, it uses the weekly quota) and the real crit (`-tags
  critlive`, `internal/review/CLAUDE.md`).
- **The Claude Code matrix** (`claude-matrix.yml`): the claudelive tests on a fake API, no account (`sh
  scripts/claude-matrix.sh <version>`: a Desk headless, a worker's question in the TUI), on the last 10 published
  versions and the listed ones: nightly, by hand, and on a PR changing the supported list, the fake API, those tests,
  the script or the workflow. The supported list is `internal/app/claude-versions.txt` (the bridge embeds it and warns on
  a Desk whose claude, or one of its workers', is outside it; the summary says when the list should change, and a
  nightly run on main keeps one PR, branch `bot/claude-versions`, open while it should: `scripts/claude-versions.sh`, made
  by a GitHub App whose secrets only the `pr` job's environment holds, never a job running npm's binaries; one issue,
  label `claude-versions`, says what no PR does: a failing version, or no PR made and why. The App's setup: the docs'
  Development page).
- **e2e** (`tools/e2e/`, headless Chrome over CDP): CI runs Tier 1 on every PR and every push to main, over a private
  herdr; main's run is the gate before a deploy. By hand it is optional, in an `E2E_ROOT` and a port of your own (the
  steps: `tools/e2e/CLAUDE.md`). Never on port 8390 (production).
- **PR screenshots (VRT)**: a PR touching the web UI gets its component shots compared with main's
  (`screenshots.yml`, then `screenshots-publish.yml`), a bot comment linking the viewer
  (https://yoicks.y011d4.com/vrt/) and the required `screenshots` status: pending while any component shot differs and
  the user hasn't approved exactly those pixels. The full-screen shots are shown, never gated. By hand, and the fixture
  rules (made-up data only: the shots are public): `tools/e2e/CLAUDE.md`.
- **Bundle budgets** (`embed_test.go`): a cold open as sent (brotli) ≤ 217,000 bytes, its JS raw ≤ 676,000 bytes, all
  the JS raw (the rarely opened screens' chunks too, `web/src/app/lazy.tsx`) ≤ 750,000 bytes. Over one, look at what
  grew first; a budget is raised only with the user's approval, in its PR.
- **Service worker**: the build generates `CACHE_VERSION` and the SW's asset list; never edit them by hand.

## Deploying

Only in the checkout herdr links (normally the main checkout), with the PC at hand, and only by
`sh scripts/redeploy.sh main`, which `.claude/settings.json` allows as it is. It waits for CI's run of the very commit it
deploys (`gh run watch`; no run yet, a failed or a cancelled one refuses: try again later), builds that commit in a
worktree inside its lock (`.git/yoicks-redeploy.lock`, its pid inside; one run at a time) while the bridge runs on, waits
up to 5 minutes for every Desk to be free (no turn, question, compaction or queued wake-up; it gives up stopping
nothing), then stops the bridge, fast-forwards, starts it and checks `/healthz`. A failure after the stop puts the old
binary back. It refuses before stopping anything outside the linked checkout, on a dirty tree, when main can't
fast-forward and when `herdr-plugin.toml` would change (it prints the steps by hand). Report the `BUILD` and `CACHE` it
prints (Settings → App version shows them on the phone), or the Desks it gave up on. `--force` and a rollback
(`sh scripts/redeploy.sh <commit>`) are the user's call. Details: `scripts/CLAUDE.md`.

## Conventions

- Lowercase conventional commits (`fix: …`, `refactor: …`), no emojis, no AI co-author lines. The same for PR titles.
- **Neutral names only** (the repository is public): fixtures, tests, docs, commits, PR text and comments never carry
  the user's work names (Desks, organisations, repositories), even ones seen in production data or a herdr pane; use
  `personal`, `work`, `side`, `o/r`. A local git hook checks commits and pushes against a private list (where it is
  set up, `sh ~/.config/herdr-yoicks/check-names.sh text FILE` checks a PR's title and body before posting). A refusal
  is reported to the user, never bypassed (`--no-verify`).
- A behaviour change updates the user-facing docs in both `site/docs/en/` and `site/docs/ja/`, in the same PR (a page in
  one language only fails the site build); a new docs page goes into both READMEs' tables.
- Dependencies: the binary's are `github.com/coder/websocket` and `github.com/modelcontextprotocol/go-sdk` (the Desks' MCP
  server: Claude Code's MCP client changes, and the official SDK follows it). Don't add more without a strong reason
  (the QR code uses the system `qrencode`, else a plain URL). Node, pnpm and the npm packages are development-only:
  React and Mantine are bundled into the web UI, the rest builds and tests it. pnpm refuses versions younger than 7 days
  (`pnpm-workspace.yaml`'s `minimumReleaseAge`).
- herdr's API schema is saved in `testdata/herdr-schema/`: a herdr field or event the bridge newly reads, whichever
  package decodes it, goes into `internal/herdr/schema_test.go`'s lists; `internal/app/herdr_schema_test.go` checks
  what internal/worker decodes and the statuses its waits and the wake-ups name.
- Live verification before claiming a change done: `/healthz` and an `/api/state` sanity check, and for an input path a
  scratch-tab round trip (`herdr tab create` → POST input → read back → close the tab). Gestures: headless Chrome's CDP
  touch emulation, a fresh `--user-data-dir` profile (a registered SW survives runs).

## Hard rules

- **Only the user ticks or unticks the approval box** in the bot's screenshots comment. A worker never does, by any
  means (`gh`, the API): workers share the user's GitHub account, so this rule is what keeps the approval the user's.
  A worker never sets the `screenshots` status either. A pending or failing `screenshots` status over intended changes
  is reported to the user, never worked around (no edit to the fixture, a scene or the workflows to make it pass).
- **In a crit review**, a worker answers each comment with `crit comment --session <it> --reply-to <id>`, leaves
  resolving to the user and never runs `crit`, `crit share` or `crit push`. It commits its fixes on the branch, unpushed;
  the Approve is the go-ahead to push that branch to origin: no merge, force push, other branch or remote.
- **The token is never printed or logged**: not in action stdout (herdr keeps it in its plugin logs), bridge.log, an
  error or a request line. Only the `qr` entrypoint shows the connect URL.
- Recordings, golden files and the contract are rewritten only for an intended change, and their diff is reviewed.
- Deploy only as above; no budget raised without the user.

## Security invariants

- Every `/api` and `/ws` request needs the bearer token (`subtle.ConstantTimeCompare`); `/healthz` is the only open
  endpoint. A Desk-scoped token (`yoicks desk-token`, its SHA-256 alone in the Desk's `state/`) reaches only what
  `internal/app/desktoken.go` lists for its Desk, everything else a 403: a route is added there or not at all. A crit review's page, `/crit/<id>/`, takes instead its own cookie, traded for a one-time code that the
  token-authenticated `POST /api/crit` gave (404 without it); crit's own port stays on loopback.
- `TestGoLifecycleCommands` (record-wire) checks the actions' output, bridge.log and the run pane for the token.
- The bind is loopback-only by default; remote access is Tailscale's job (`tailscale serve`). No outbound request
  unless `notify_url` is set, a schedule's check command reaches out itself, the user reviews a PR in crit (gh, `git
  fetch origin`), a to-do item with a github.com PR comes due (gh), or a worktree removal is asked for (`git fetch
  origin`, gh for a merged PR).
- Static file serving keeps its resolve-and-prefix path-traversal guard.
- Every answer carries `httpapi.Security`: the app's CSP (`script-src 'self'`, `frame-ancestors 'none'`), `nosniff` and
  `Referrer-Policy: no-referrer`, set once, by `httpapi.Secure` at the top of `ServeHTTP`, before anything answers; a
  review's (`/crit/`) puts only its own CSP over it. So `index.html` keeps no inline script, and a new header goes into
  that table. The app tests' `headerCheck` (`startBridge`) fails any answer they get without them, or with two values.
- The web UI edits files only through routes that name what they edit, whole, through `fsx.SaveText`, regular files only;
  never where the bridge listens or `notify_url`, never the token, a login, Claude Code's settings, an `.envrc` or
  anything of the user's own setup; an env value is write-only (`internal/desk/CLAUDE.md`).
- **The token is the boundary** (the user's decision): whoever has it can already run anything through a Desk or a
  pane, so the app holds back nothing that would only matter once it leaked; what it keeps guards against mistakes
  (masked values, backups, the rev check, a restart that can't lock out).
- A Desk stays on the Claude subscription, fail closed (an env allowlist, no billing variable, `claude auth status`,
  the init's `apiKeySource`), and its MCP listener is loopback with a bearer per child (`internal/app/CLAUDE.md`).
- Agents start only from a named `launch_profiles` entry, never a caller-supplied command.
