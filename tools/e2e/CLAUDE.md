# tools/e2e

- **e2e** (`tools/e2e/`, run as `node tools/e2e/main.ts`: the web UI's end-to-end checks, headless Chrome over CDP, no
  dependencies; the checks by area in `items/` (`app`, `pane`, `desk`, `settings`, `headless`, `tier2`), run in `main.ts`'s
  `ITEMS` order, each with the panes it `needs` set up first, `fixtures.ts`): CI runs Tier 1
  on every PR and every push to main, over a private herdr (the release binary of `HERDR_VERSION`,
  pinned by SHA-256 in ci.yml), in two parts on two runners (`e2e (part 1|2)`: the items before
  ci.yml's `E2E_SPLIT` and those from it on, `--until`/`--from`) under one check, `e2e`, green when
  both passed; main's run is the gate before a deploy (above).
  By hand it is optional, for debugging a UI flow or writing a check: the same, in a root of your own
  (its own lock: no other worker's run to wait for) and nowhere production shows:
  ```bash
  export E2E_ROOT=$(mktemp -d /tmp/e2e-XXXX)  # short: the private herdr's socket lives under it
  go build -o "$FC/claude" ./tools/fakeclaude   # FC: any dir; the H items' wc-h1 runs it
  node tools/e2e/main.ts herdr start            # a private headless herdr for this root
  node tools/e2e/main.ts preview start --bin bin/yoicks --port 8396 --fake-claude "$FC/claude"  # a port of your own
  node tools/e2e/main.ts check --base http://127.0.0.1:8396 --tier 1  # lock, setup, checks, teardown
  node tools/e2e/main.ts preview stop --port 8396 && node tools/e2e/main.ts herdr stop
  ```
  The private herdr (`herdr server` under `$E2E_ROOT/herdr` as its HOME and XDG dirs: none of the
  desktop herdr's config, so not its plugins, which would start a second yoicks) takes every herdr call
  of that root and its previews while `$E2E_ROOT/herdr` exists; stopped, they fail rather than reach the
  desktop's. A preview and a run stay on the herdr they began on: `herdr start|stop` refuse while the root
  has a preview or an unfinished run, a run refuses a preview of the other herdr, and the default root
  (every worker's) gets none. Without `herdr start` (Tier 2, which needs the desktop's HOME and direnv),
  the preview is a throwaway bridge over the real herdr.
  Each check prints `PASS|FAIL <id> <measured> <condition>`; the exit code is the failure count.
  `--only P10,P12` picks checks, `--from ID`/`--until ID` the ones from an item on/before it; `--profile DIR` reuses a Chrome profile, for the old-SW round trip
  (`P2.old` → `P2.upgrade` → `P2.downgrade`, the old build served with `preview start --web-dir`).
  The file's header lists the rest (`setup --gonogo`, `block`, `teardown`).
  - Tier 1 is deterministic, shell panes only: `wc-shell` (`seq`) and `wc-less` (`less --mouse`,
    `report-agent`ed as claude, so it takes the app-scroll path). The checks start from and come back to
    `BASE`, `wc-o2`'s stopped Desk, and reach an agent as a phone does: its row in that Desk's drawer of
    Desks (`pg.goto` closes one a check left open), or `#/pane/<id>` (a notification). On the private herdr `wc-o1`/`wc-o2` get its panes'
    account (their HOME is its dir; `herdr start` drops `CLAUDE_CONFIG_DIR`), so those Desks list the run's agents; a reported agent needs a
    process in its foreground (`wc-probe` runs `cat`), or its account is unknown and no Desk lists it. `wc-o1`/`wc-o2` never
    start. Tier 2 (`--tier 2`) drives a real Claude (`wc-claude`, and `wc-h2` below) and refuses to run until
    `$E2E_ROOT/.envrc` sets the account's `CLAUDE_CONFIG_DIR` (`direnv allow`ed). `preview start`
    then gives the Desks that account as `env` (start the preview after the `.envrc`), and
    a Claude it starts in another account stops the run (`ENV: … account mismatch`). The default
    account is `unset CLAUDE_CONFIG_DIR`, not `~/.claude`: set, Claude Code reads a stale
    `~/.claude/.claude.json` instead of `~/.claude.json`.
  - `S3` saves from the app into the preview's config.json (Settings' General: the switch for the periodic check, the public URL and one more
    launch profile) and `wc-o2`'s desk.json and env.json (its Desks: its label and one more env variable) and checks the
    files: the key as the script greps it, the other keys and their order as they were, and that the variable's value is
    nowhere on the page once saved. It puts the files back.
  - `S4` is one more Desk from a phone: `+` after the Desks on its drawer's rail opens Settings on the form for it (nothing is saved), and
    `wc-o2`'s Desk, which never runs, says what a Desk is.
  - `S5` adds a schedule to `wc-o2` from Settings' Desks → Schedules (Run now off: it never runs), turns it off with its switch and
    deletes it, checking its desk.json at each step; it puts the file back.
  - `S2` edits the preview's `wc-o2` desk.json (its label), has Settings restart the bridge and checks it came back
    as the same pid on the new config, then puts the file back with one more restart: after H7, as both restart the preview.
  - The headless Desk: Tier 1's H1–H13 drive `wc-h1` on the fake claude (`--fake-claude`, needed for
    them); Tier 2's H-T2 the real `wc-h2`, which a preview *without* `--fake-claude` (and with the
    `.envrc`) has, answering on haiku (its dir's `settings.local.json`; H-T2 stops if the transcript
    says another model). Both with `YOICKS_HEADLESS_NO_TOOLS=1`; a run stops the ones it started.
  - Safety: over the real herdr (no `herdr start`), the preview controls it, and production (so the
    phone, notifications included) sees the scratch agents: say so before such a run. It mutates only what the run created
    and recorded whose live tab or workspace label starts with `wc-` (one guard, which the page's
    own API requests pass too), and refuses port 8390. Runs and `preview start`/`stop` take turns
    on `$E2E_ROOT/lock`, held by a separate `flock` process the bridge and Chrome never inherit.
    Teardown also runs on Ctrl+C; what it can't close stays recorded, and the next run retries it.
    `E2E_ROOT` defaults to `~/.local/state/herdr-yoicks-e2e`.
  - A new check first passes on the current UI (the main before a screen's port), so it isn't
    written to fit the new code.
- **PR screenshots** (`.github/workflows/screenshots.yml`): on a PR touching the web UI, CI shoots main's
  web build and the PR's (`node tools/e2e/main.ts shots`) and pushes the changed shots' before, after and where they
  differ (the after dimmed, the changed pixels magenta; Chrome decodes and compares the PNGs) to `refs/screenshots/pr-<n>`,
  outside the branches. One comment it updates says how many shots changed and how many didn't and names the changed
  ones (with their pixel count), each linked to the viewer, plus one link stepping through them all; it embeds no image.
  The viewer, https://yoicks.y011d4.com/vrt/ (`site/static/vrt/index.html`, one static page: slider, blink,
  diff, side by side; everything from its URL, `?sha=<that ref's commit>&s=<the changed shots>&pr=<n>#<a shot>`, the
  PNGs from raw.githubusercontent.com by commit, a CSP that allows nothing else).
  No herdr, no bridge: a stand-in serves `tools/shots-fixture/` (made-up data, typed as the web's
  `State`, so `pnpm run check:contract` fails when it goes stale; the shots are public, so never real
  data in it: `desks.ts` the State, config and rules, `agents.ts`, `todos.ts`, `questions.ts`, `chat.ts`, `activity.ts`,
  `scenes.ts`). Two kinds of shot. Four full screens, `screen-*` (`scenes.ts`: a running Desk on a phone and a PC, a pane
  over a Desk and Settings on a PC): how the components sit together, shown on the PR but outside the approval (a scene
  `extra`, the landing's drawer, is shot only when `--only` names it: `site/screens.sh`).
  And each component drawn alone (`web/src/shots/`, the comment lists them first: each feature's list, `chat.tsx`,
  `todos.tsx`…, joined in `index.tsx`, what more than one uses in `kit.tsx`): only a `vite build --mode shots`
  has it (main.tsx's branch, dead code in any other build; app.css leaves the dir out of Tailwind's sources, so the CSS
  is the same), at `#/shot/<name>`: that component on the fixture's State (or one made from it), in a box of a fixed
  width at the page's top left (a phone's viewport, or its place on a PC: `pc`), after its `act` (a tap that opens its
  menu…), shot as its box (or its `clip`) with any dropdown it opened, on the least of the State that shows it (a to-do item's menu, swipe or
  long press: a list of that one item, `todo-list` the whole list; `rail` the rail alone; `desk-drawer` the drawer over an
  empty Desk), so a change to one thing changes the few shots that show it. No topbar, rail or screen around it: a change to
  the layout changes the `screen-*` shots alone, a change to a component that component's. A new component is an entry in
  its feature's list (its sizes: a phone's alone unless it differs on a PC, `narrow-phone` for 320px), a new kind of screen a
  line in `scenes`. `node tools/e2e/main.ts shots --serve DIR` serves a build over the fixture to look by hand (`#/shot`
  lists them). A build without shots/index.tsx gets a 1x1 PNG for each component. CJK text is drawn from one font on every machine: a runner has none (a fixture's Japanese was shot as boxes) and a desk whichever it has, so the tool's Chrome, the checks' too, gets a fontconfig file of its own (`fontsConf` in tools/e2e/fonts.ts: the machine's fonts as they are, plus Noto Sans JP's variable font fetched once into `~/.cache/herdr-yoicks-e2e` by a pinned commit and SHA-256, `CJK_FONT`, and no other font that has kana, Han characters or CJK punctuation; Linux only), and the shots stop with `no font draws …` rather than shoot the CJK text a page shows as boxes (`cjkDrawn`, on each page before its shots; H13.long asks it of its headers); where the font can't be fetched, the machine's fonts are used as they are, with a line saying so. The same build shoots the same bytes: a browser
  context per shot, a frozen clock, UTC, no animations (CSS transitions off; not reduced motion, which made a
  popover's raster flip between runs), glyphs at whole pixels (`--disable-font-subpixel-positioning`: at 2x the check
  editor's monospace text, in a scroller of its own, now and then came out half a pixel lower), images decoded, one origin (a fixed port, 8397) for both builds and every run, the entry script
  under a fixed name (the app shows its hash). screenshots.yml only shoots (the PR's code, no token that can write)
  and uploads the shots; `screenshots-publish.yml` (`workflow_run` after each of its runs, and `issue_comment` when
  the bot's comment is edited: main's copy both, never the PR's, so a PR changes it only once merged; it checks out
  nothing) compares, publishes and sets the PR head's **`screenshots` commit status, the gate** (a required check):
  `pending` while a component shot's bytes differ from main's (the screens never gate) and the user hasn't approved exactly those pixels by **ticking
  "Approve these N visual changes" in the bot's comment** (a tick counts only from a sender the API says may write,
  on the bot's comment, and only when the digest that comment shows, its first line's `shown=`, is that of the head's
  component shots now, recomputed from its latest Screenshots run's artifact: the box as the comment has it now is the
  approval; a tick on an outdated comment approves nothing, unticking takes it back, a push whose shots differ
  brings the box back unticked; a run that finds the comment edited since it read it writes nothing),
  `success` when nothing changed or the user approved it, `failure` only when something is broken (the shots didn't
  render, a component not ready on the PR's side), `error` when the publish job fails; it links to the viewer on the
  changed shots. Pending blocks the merge without a failed
  run, so without a failure notification. No threshold, no masks: both sides render on one machine, in one Chrome.
  A change to `screenshots-publish.yml` runs only after it merges (no PR runs it first): check one by running its
  scripts locally with a stub `gh` on made-up manifests. By hand, for a
  quick look before pushing:
  ```bash
  T=$(mktemp -d) && git worktree add --detach "$T/before" origin/main && (cd "$T/before" && pnpm install --frozen-lockfile --ignore-scripts --filter herdr-yoicks && pnpm exec vite build --mode shots)
  pnpm exec vite build --mode shots --outDir "$T/after" && node tools/e2e/main.ts shots --before "$T/before/web/dist" --after "$T/after" --out "$T/shots"
  git worktree remove --force "$T/before"   # afterwards
  ```

