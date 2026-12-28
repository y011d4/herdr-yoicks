# tools/e2e

The web UI's end-to-end checks, the PR screenshots and recordings: `node tools/e2e/main.ts`, headless Chrome over CDP, no
dependencies. `main.ts`'s header has the commands, their flags and the modules; the checks are in `items/` by area
(`app`, `pane`, `desk`, `settings`, `headless`, `pages`, `tier2`), run in `ITEMS`' order, each with the panes it `needs` set up
first (`fixtures.ts`). CI runs Tier 1 on every PR and every push to main (`ci.yml`'s e2e jobs; their comments: the
private herdr pinned by SHA-256, the two parts cut at `E2E_SPLIT`, one `e2e` check); main's run is the deploy gate
(scripts/CLAUDE.md).

## e2e by hand

Optional, for debugging a UI flow or writing a check: in a root of your own (its own lock: no other worker's run to
wait for), on a private herdr, so nowhere production shows:

```bash
export E2E_ROOT=$(mktemp -d /tmp/e2e-XXXX)  # short: the private herdr's socket lives under it
go build -o "$FC/claude" ./tools/fakeclaude   # FC: any dir; the H items' wc-h1 runs it
node tools/e2e/main.ts herdr start            # a private headless herdr for this root
node tools/e2e/main.ts preview start --bin bin/yoicks --port 8396 --fake-claude "$FC/claude"  # a port of your own
node tools/e2e/main.ts check --base http://127.0.0.1:8396 --tier 1  # lock, setup, checks, teardown
node tools/e2e/main.ts preview stop --port 8396 && node tools/e2e/main.ts herdr stop
```

- A preview and a run stay on the herdr they began on: `herdr start|stop` refuse while the root has a preview or an
  unfinished run, and the default root (every worker's) gets no private herdr. Without `herdr start` (Tier 2, which
  needs the desktop's HOME and direnv) the preview is a throwaway bridge over the real herdr: it controls it, and
  production (the phone, notifications included) sees the scratch agents: say so before such a run. Either way a run
  touches only what it recorded under a live `wc-` label (`herdr.ts`'s `guard`) and refuses port 8390.
- The old-SW round trip (`P2.old` → `P2.upgrade` → `P2.downgrade`) reuses one `--profile DIR`, the old build served
  with `preview start --web-dir`.
- Tier 1 is deterministic: shell panes only (`wc-less` is `report-agent`ed as claude, so it takes the app-scroll path)
  and the fake claude for the H items' `wc-h1`. The checks start from and come back to `BASE`, `wc-o2`'s stopped Desk
  (`wc-o1`/`wc-o2` never start), and reach an agent as a phone does (`probes.ts`). Trap: a reported agent needs a
  process in its foreground (`wc-probe` runs `cat`), or its account is unknown and no Desk lists it.
- Tier 2 (`--tier 2`, a real Claude) refuses to run until `$E2E_ROOT/.envrc` sets the account's `CLAUDE_CONFIG_DIR`
  (`direnv allow`ed); start the preview after it, as `preview start` gives the Desks that account. The default account
  is `unset CLAUDE_CONFIG_DIR`, not `~/.claude`: set, Claude Code reads a stale `~/.claude/.claude.json` instead of
  `~/.claude.json`.
- A new check first passes on the current UI (the main before a screen's port), so it isn't written to fit the new code.

## PR screenshots

On a PR touching the web UI, `screenshots.yml` shoots main's web build and the PR's (`node tools/e2e/main.ts shots`, no
herdr, no bridge) and `screenshots-publish.yml` compares them, pushes the changed ones to `refs/screenshots/pr-<n>`,
updates the bot's comment (linking the viewer, https://yoicks.y011d4.com/vrt/, `site/static/vrt/index.html`) and sets
the PR head's `screenshots` status, the gate. The two workflows' headers say how: the untrusted and the trusted half,
the statuses, what the approval box approves. Only the user ticks that box (the root's hard rules).

- **The fixture** (`tools/shots-fixture/`) is all the shots see, and they are public: made-up data only, never real
  data (`desks.ts` the State, config and rules; `agents.ts`, `todos.ts`, `questions.ts`, `chat.ts`, `activity.ts`, `pages.ts`;
  `scenes.ts` the full screens). Typed as the web's `State`, so `pnpm run check:contract` fails when it goes stale.
- **Two kinds of shot.** The few full screens, `screen-*` (`scenes.ts`; a new kind of screen is a line there), show how
  the components sit together, on the PR but never gated: a change to the layout changes them alone. Each component
  drawn alone (`web/src/shots/`, only in a `vite build --mode shots`; `index.tsx`'s header: how to add one; `kit.tsx`:
  the sizes) is gated. `shots --serve DIR` serves a build over the fixture to look by hand (`#/shot` lists them).
- **A change to a part changes that part's shots alone**: what a component shot is made for. So it shows one part: a
  list in a column is clipped to the list, its box tall enough that none of it is cut (`topicRows`); a menu is shot
  without what it opened from (`index.tsx` does it), but for the few that show where one opens, which say `place` (a
  row's: `agent-menu`). A part reaches the shot's edges as it does its column's, with no padding round it: a margin of
  its own is in the shot, what it paints outside itself (an outline, a shadow) is not. Before a shot is narrowed, see
  that what leaves it is in another shot or a test. A PR's text names each changed shot that isn't of the part it
  changes, and why.
- **How parts sit together is shot with the parts as plain boxes**, all of one height: at the sizes a shot's `layout`
  names, whatever matches `kit.tsx`'s `PARTS` (by the hooks the app has anyway: it knows nothing of this). One shot of
  each side column stays as it is, `home-panel` and `topics-pane`: a color or an overlap in that column alone shows
  nowhere else. A new part of a column or a sheet gets a shot of its own and a selector in `PARTS`; forgotten there, it
  shows as itself among the boxes.
- **The same build shoots the same bytes** (`shots.ts`: a browser context per shot, a frozen clock, UTC, images
  decoded, the software raster, glyphs at whole pixels, one origin on port 8397, the entry script under a fixed name),
  so the comparison is the bytes: no threshold, no masks. Trap: animations are off by CSS, not by reduced motion, which
  made a popover's raster flip between runs. CJK text is drawn from one font the tool fetches (`fonts.ts`), and the
  shots stop (`no font draws …`) rather than shoot it as boxes.
- A change to `screenshots-publish.yml` runs only after it merges (no PR runs it first): check one by running its
  scripts locally with a stub `gh` on made-up manifests.

A quick look before pushing:

```bash
T=$(mktemp -d) && git worktree add --detach "$T/before" origin/main && (cd "$T/before" && pnpm install --frozen-lockfile --ignore-scripts --filter herdr-yoicks && pnpm exec vite build --mode shots)
pnpm exec vite build --mode shots --outDir "$T/after" && node tools/e2e/main.ts shots --before "$T/before/web/dist" --after "$T/after" --out "$T/shots"
git worktree remove --force "$T/before"   # afterwards
```

## PR recordings

A video of what a PR changes, in an HTML page for the user's phone (a Desk's `page` tool shows it). Write the script and
the page in your temp dir (under `/tmp`: the `page` tool takes one from there), then `pnpm run build:web && node
tools/e2e/main.ts record SCRIPT.ts --out PAGE.html` (`record.ts`; no herdr, no bridge; it needs the PC's ffmpeg):

```ts
export default {
  title: 'Escape drops the reply', // the video opens on it
  about: 'One press does one thing: the draft stays.',
  pc: true, // a mouse and keys, in a window as narrow as a phone; without it a phone's touch
  run: async ({ key, type, until }) => {
    await key('k', 'Select the latest post'); // the caption: over the page now, and in the list under the video
    await key('r', 'Reply to it');
    await until(`!!document.querySelector('#composer-quote')`); // else it fails: no video of what didn't happen
    await type('On it', 'Write a draft');
    await key('Escape', 'Leave the composer');
    await key('Escape', 'Drop the reply');
    await until(`!document.querySelector('#composer-quote')`);
  },
};
```

- It starts on the shots' `personal` chat, over their fixture: a write answers ok and changes nothing, so what needs the
  bridge to answer (a message sent, a worker's status) can't be shown.
- `tap(selector, caption)` is a finger (a click with `pc`), `say(caption)` a caption alone, `pg` cdp.ts's `Page` for the
  rest (`pg.drag`). A last `ms` is how long a step stays. The captions sit at `--rec-top` (228px), a CSS variable of the
  root: `pg.ev` sets it where they would cover what the script shows.
