# web

The PWA: TypeScript and React (Mantine, Tailwind) under `web/src/`, built by Vite to `web/dist`, which the binary
embeds. This file has the shell (`app/`) and what the features share; `chat`, `desk`, `questions`, `todos`, `topics`,
`settings` and `schedules` under `web/src/` have a CLAUDE.md each, and the review page (`review/`) is in
`internal/review/CLAUDE.md`.

## The shell and the shared modules

- `web/src/main.tsx` (index.html's entry) starts `app/App.tsx`, the SPA shell, and draws it into
  `#app` over index.html's static first paint (the same topbar, banner and `#screen`): hash routing
  (`routes.ts`, pure `resolveRoute`, rendered by `app/routing.tsx` into `app/shell.ts`'s state; each route render gives the screen and its topbar a new key,
  so they mount afresh; `#/pane/<id>` opens the pane in `app/AgentDrawer.tsx`, Mantine's Drawer, over the
  screen it was opened from, `view.paneBackRoute`, which stays as it is: a Desk with its view suspended, resumed as it was on close (`suspendPaneView`/`resumePaneView`: no new view, no
  flicker); a sheet from the bottom on a phone, at 1024px and up in the middle of the main column, as Settings' dialog
  (the same Drawer, placed by style.css: up to 1200px wide, `--sheet-gap` of the dimmed screen around it); a Claude pane opens on its chat,
  its terminal only when chosen for it, remembered per pane for the app's life (pane-view's `chosenView`);
  `#/settings` likewise opens Settings in `settings/SettingsSheet.tsx`, Mantine's Modal, centered at 1024px and
  up, the whole screen on a phone, a Desk under it running on; one overlay at a time, `isOverlay`),
  `nav.ts` (`openAgent`: a click on an agent's name (a notice's, a chip), its drawer on a phone, on a PC `focusInHerdr`, herdr's
  `pane.focus` (the PC's herdr switches to it); `openWorker`, a worker's name in a Desk's chat or on a to-do item:
  (`deskChatShown`: that Desk running on screen, nothing over it) the chat filtered to its topic, else (none, or filtered to it
  already) `openAgentNamed`; `openTopic`, a to-do item's topic: that Desk's chat filtered to it (drawn, or suspended under an agent's drawer, which closes first), else a toast; `showAgent`, a row menu's Show here (a phone's Open), is the drawer; `go`: overlay → overlay replaces the history entry, so Settings from a drawer
  takes its place; `closeOverlay`: back to the entry under it when it was opened on it,
  `view.paneOverBase`, else a replace (opened afresh, a notification's with the app closed or a reload, it has no screen
  under it: `showBase` draws an empty one, never a Desk, whose view would run beside the drawer's, and it closes to `#/desk`,
  the default Desk); ✕, the dimmed screen, Escape with no other layer over it and the
  phone's Back close it), the topbar (each screen fills its three slots), the connection dot and the
  reconnect banner, the SW's `navigate` message, visibilitychange's global part (the watch, the
  open pane's OS notifications, seen done), `visualViewport` → `--app-height` and the startup (token,
  WS, first `/api/state`, a 401 → the token screen). Under it: `api.ts` (token, REST; a 401 →
  callback), `store.ts` (State, WS link, `view`, seen done, kept tasks; subscribe/emit), `drafts.ts` (the
  composer's unsent text per Desk name or pane id, in localStorage until sent, a Desk's under `home:<name>` as phones
  have them saved, as the last Desk opened is `herdr_home`; a connected State
  drops those of panes and orchestrators it no longer has), `ws.ts`
  (socket, ping, backoff, state polling, watches) and `notify.ts` (the toast store: short-lived
  results of the user's actions, and the OS notifications; a status push or an alert never
  toasts), `sound.ts` (what a Desk brings, each its own sound: a question, a new to-do item, a turn's reply; Web Audio
  tones, no file; one switch, on until Settings turns it off on the device; no AudioContext before a tap or a key, as
  browsers require; `routing.tsx`'s `handleWsMessage` plays one per State, a question's over a to-do item's over a
  reply's (`playNews`), for the Desks the pure finders name, `todos.ts`'s `addedTodos` and `desk-news.ts`'s
  `askedQuestions` (a `headless.pending` neither open nor put off before, by id or by its questions) and `endedTurns`
  (`completionSeq` up: once a turn, however many posts; an interrupted one none), against a State that came on the same
  socket, `store.wsOpens`: never for a socket's first State, a load's or a reconnect's, nor a poll's (`ws.ts` drops one that lands once the socket
  is back), nor for the item the user asked a Desk for (Add to to-do, `askedToAdd`: its next one within 2 minutes);
  never for an agent's status, which herdr sounds). Those are `shared/`, with what more than one feature uses; each screen is in its feature's dir (`app/` the shell and its overlays, `desk/`, `chat/`, `questions/`, `todos/`, `topics/`, `schedules/`, `settings/`, `review/`; `types.ts` and `transcript.ts`, the TimelineItem types, stay in `web/src/`, where the contract generator imports them, and the pure transcript readers beside it in `transcript/`).
  The screens: `app/Token.tsx`, `chat/Pane.tsx` and `questions/PromptPanel.tsx` (`desk/AgentRow.tsx` has an agent's row, `AgentRow`, and its pieces), and on a PC the sidebar beside them, `Sidebar.tsx`: the rail of Desks and the Desk's column
  `DeskPanel.tsx` (a phone has the two in `DeskDrawer.tsx`); `Status.tsx` is an agent's status as they show it (`StatusBadge`, `StatusDot`, a Desk's `StatusCounts`); `Toasts.tsx` draws into `#toast-container` (each toast
  Mantine's Notification; only the toasts take taps, the box too while the stack overflows) and `Modals.tsx`
  (Confirm, Rename, the image preview and a PC's list of keys, `showKeys`: its ?, all on Mantine's Modal) is portalled into `#modal-root`;
  a pane's ⋮ is a Mantine Menu (`chat/PaneHeader.tsx`'s `AgentMenu`, in its drawer's header, its dropdown in `#modal-root`
  too, over the drawer; at the PC width, `wide`, its first item is Open in herdr: `POST /api/panes/:id/focus`, herdr's
  `pane.focus`, which switches the PC's herdr to that pane; never on a phone, where it would switch it out of sight). An opened
  pane's body is `pane-view.ts` (`createPaneView` → setMode/onState/echo/destroy, one per opened
  pane or Desk: the chat log, the transcript probe, its own WS messages and agent_status, the 3s
  refresh, the pane's visibilitychange, the prompt poll and closing the drawer after an answer, and the chat's pin to its
  end: `pinned` follows appends, images coming in and a shrinking box; a scroll up or an opened tool result past the end
  unpins it, and `Pane.tsx`'s ↓ (`opts.jump`, `toBottom`) shows meanwhile) over `terminal.ts` (`createTerminal`:
  the continuous buffer, fit/pinch, wheel forwarding and fling). These two are the imperative
  engines, and an engine owns only its own DOM subtree: `#pane-view`'s children, an empty
  container React draws and never renders into. `chat/Pane.tsx` draws, around `#pane-view`,
  a Desk's status bar (`DeskBar.tsx`, its topbar's parts too), the composer (`Composer.tsx`: an uncontrolled textarea) and the
  quick keys (`InputBar`), and
  `questions/PromptPanel.tsx` the answer panel pane-view reports (`opts.prompt`: taps, in-flight guard, cooldown, 409). An
  orchestrator's Desk (`hl:<name>`) is the same screen: `findPane`/`markPaneSeen` (`store.ts`) make it
  a pane from its `OrchestratorView` (never in `appState.workspaces`: the lists of
  agents go by those), `api.ts`'s `orchestratorPost` sends its composer, Clear, Stop, ■ and answers to
  `/api/orchestrators/:name/*`, `watch.ts` watches only its transcript, pane-view has no terminal for
  it (the chat, empty until its session's first line) and `PromptPanel.tsx`'s `HeadlessQuestions` answers
  `headless.pending`; its usage and warnings (■, Clear) sit on the status
  bar. `orchestrator_alert` raises an OS notification while hidden (`notifyOrchestratorAlert`; a to-do reminder's tag
  is `#/desk/<name>`, not the Desk's `hl:<name>`, whose done at the end of the turn that checked it would replace it;
  `dismissNotificationsForPane('hl:<name>')` closes both). `shared/ansi.ts`: pure ANSI→HTML;
  `transcript/` — pure: the chat's markdown as escaped HTML (`markdown.ts`), a turn's notices (`notices.ts`), a message's
  posts and tags (`posts.ts`), its quote lines (`quotes.ts`), what a Desk's chat keeps (`conversation.ts`) and its topics
  (`topics.ts`), drawn by `chat/ChatLog.tsx` (each item `ChatItem.tsx`'s; the items as React components on Mantine's: bubbles and cards are Paper, the prose
  Typography, a thinking block, a tool result and the answer panel's terminal a native `<details>` (`Disclosure`);
  in a React root of its own on pane-view's `#chat-log`, under its own MantineProvider,
  synchronously, so the engine keeps measuring and scrolling it), `sw.ts` — service worker (built
  into `sw.js` by `vite.config.ts`'s `sw()`). `web/index.html` is Vite's input, `web/public/`
  (manifest, icons: `scripts/icons.mjs` draws them from one mark, by hand, outputs committed) is copied as is, and `web/dist` (`//go:embed all:web/dist*`) is the output: one
  CSS file and the JS under `assets/`, named by content hash: the entry (`index-<hash>.js`, the app's BUILD) and a chunk
  per rarely opened screen, `app/lazy.tsx`'s `lazyScreen` (Settings' body, a Desk's Rules and Schedules: their sheets
  stay in the entry and draw a spinner until it is in; main.tsx loads them all on idle after the shell's first render,
  so an open PWA that outlives a deploy, whose bridge has no old chunk, holds them already; the SW precaches each, and
  one that fails to load says so, with Reload; none in `--mode shots`, whose page loads them before drawing). The bridge serves `assets/*` as `immutable`,
  `index.html` and `sw.js` as `no-cache`, and a text file as the best of its brotli and gzip
  copies the client accepts (`vite.config.ts`'s `precompress()` writes them next to it, after
  `sw()`; each encoding its own ETag); `embed_test.go` checks the build, the copies and the size
  budgets (a cold open as sent, brotli; its JS raw; all the JS raw). The pattern also matches the committed
  `web/dist-placeholder.txt`, so the Go code builds, vets and tests without a web build (CI's
  bridge jobs have no Node): such a binary has no UI and `Serve` refuses to start (so a start,
  and a redeploy, fails), `embed_test.go` skips (CI's web job runs it with `YOICKS_REQUIRE_WEB=1`)
  and `scripts/release.sh` checks for `web/dist/index.html`

## Styles

- **Styles: Mantine's components, Tailwind for layout, little hand-written CSS.** `web/app.css` (index.html's one
  stylesheet) sets the cascade layers, lowest first: `theme` (Tailwind's variables), `base`
  (`reset.css`: the element resets, which over Mantine would strip its buttons), `mantine`
  (`@mantine/core/styles.layer.css`, all of it), `app` (`style.css`, over Mantine's baseline body
  rules), `utilities` (Tailwind, scanning `web/src` only; no preflight, as Mantine advises).
  `main.tsx` puts the app under `MantineProvider` with `theme.ts`, dark only (`forceColorScheme`;
  index.html has `data-mantine-color-scheme="dark"` for the first paint). The theme is the app's
  look: style.css's colors as Mantine's `dark` palette and the primary `accent`, 15px text. The
  root stays 16px (style.css sets 15px on the body), so rem is unscaled. Both have the same five
  breakpoints (xs 36em, sm 40em, md 48em, lg 64em = the PC layout's 1024px, xl 80em), in `theme.ts`
  and app.css's `@theme`; `web/src/theme.test.ts` checks them and the colors against the CSS (and the topics' colors,
  `TOPIC_COLORS`, for contrast, and the Desks' shades). A Desk's color (Settings; state `orchestrators[].color`) is style.css's
  `--desk`, set by `[data-desk-color=<name>]`: on the root while that Desk is on show (App.tsx; none: no attribute), on its
  square (`DeskSquare`: its tones, `--on` on show) and on a swatch. On the root it tints the whole app, as a browser's profile
  color: Mantine's `dark.4`–`dark.8` (and the `--color-*` over them) in its hue at their own lightness (`oklch(from …)`, so each
  text keeps its contrast; the dimmed text a little lighter), `dark.9` its dark tone, the frame (the rail; the topbar,
  `#desk-panel` and a phone's drawer take it as their `--color-surface`), which App.tsx gives `meta[name=theme-color]` too
  (index.html's `#111318` with none); theme.test.ts computes them as the browser does and checks AA text and the topics' 3:1
  on each, for every color.
  Mantine's portals go into `#modal-root` (the theme's Portal default). Tests render under
  `render.ts`'s `mantine()` (`env="test"`: no transitions, a portal stays in place).
  What is drawn is Mantine's components (Button, ActionIcon, CloseButton, the inputs, Card, Badge, Text,
  Group/Stack, Modal, Menu, NavLink, SegmentedControl, Notification…); where a thing sits (flex, gaps,
  overflow, a width's breakpoints) is Tailwind classes; colors are Mantine props with the theme's names
  (`dark.N`, `accent`, the statuses `idle`/`working`/`blocked`/`done`/`unknown`) or `var(--color-*)` in a
  class. `style.css` keeps the tokens, index.html's first paint (the topbar, the banner, `.loading-spinner`,
  which `terminal.ts` uses too), the engines' DOM (the terminal; the chat's `#chat-log` box, and `.chat-md`,
  which tunes Mantine's Typography for the chat's prose), the toasts' box, the drawer's and the PC grid's
  layout, and the Settings sheet's. The theme makes a button given no size, and an input at its default size (sm; every
  Mantine input has one), 44px tall (`--touch-min`), an input's text 16px (below that iOS zooms in on focus;
  the composer keeps 14px); `theme.test.ts` checks it. What is clicked shows the pointer: a Mantine control by
  the theme's `cursorType`, a `summary` or `[role=button]` by reset.css, a disabled one `not-allowed` (style.css). Mantine's style props (`px`, `c`, `bg`…) are inline
  styles, so they beat any class, a Tailwind `lg:` one too: a value that changes with the width goes in
  classes only. A class (Tailwind's layer, or `app`) beats Mantine's own CSS. Ids stay; the class names the
  tests and e2e select on stay on their elements as hooks without CSS (`agent-row`, `desk-chip`,
  `qkey`, `toast`, `ask-opt`…); a new hook is a `data-*` attribute. Mantine's focus trap focuses in a
  `setTimeout`: `autoFocus` where the focus must be there as it mounts. Tailwind never finds a class written
  right before `${…}` in a template string (`self-end${x}`): leave a space. With no preflight, `border-dashed`
  dashes every side at the browser's default width: dash one edge with `[--tw-border-style:dashed]`

## The two scrolling mechanisms (phone pane view)

1. **Panes with terminal scrollback** — the view is one continuous buffer:
   `#term-history` (recent-source prefix, refreshed ≤ every 10s) above
   `#term-live` (current screen, WS-pushed). Scrolling is local and smooth.
2. **Zero-scrollback panes** (full-screen apps; e.g. Claude Code with
   `"tui": "fullscreen"`) — nothing exists to scroll locally. Swipes are
   forwarded as SGR wheel events through `POST /api/panes/:id/scroll`
   (batched steps, fling momentum); the app scrolls its own view and the
   updated screen comes back via watch pushes. Heuristic: empty history
   prefix + pane has an agent (`appScrollPane`). Arrow keys are NOT a
   substitute — they trigger composer history in Claude Code.


## Touch/DOM rules in the web UI (regression-prone)

Per component and engine (the feature dirs' CLAUDE.md have theirs). innerHTML (and `dangerouslySetInnerHTML`) takes only escaped HTML:
`ansiToHtml`'s and `renderMarkdown`'s / `inlineMarkdown`'s output. The transcript readers (`transcript/`) take any
text, long or odd: each in time linear in it (no regex that tries each share of a long run, nor reads from each of
its starts to the end: test/chat.ts's `quick` on such a text), a quote nested at most `QUOTE_DEPTH` (the rest its text),
and a chat item that throws all the same is its text alone (`ChatItem.tsx`'s `Fallback`), the chat drawn on.

- **`app/App.tsx`: `#topbar`, `#reconnect-banner` and `#screen` stay the same elements** for the
  app's life (e2e observes `#screen`); a route render swaps what is inside them only.
- **The page never scrolls, not even by script**: `body` is `position: relative; overflow: clip` (style.css). With
  `overflow: hidden` a `scrollIntoView` or a focus could still scroll it whenever something placed absolutely with no
  positioned ancestor sat past the window's bottom (an `sr-only` label far down a Desk's long column): bringing an item into
  view (a worker's thread opened at it, as there was) scrolled the whole shell up and left an empty strip under it.
- **Wide screens (a PC)**: the PC layout is `web/style.css`'s last block, `@media (min-width:
  1024px)` (the `lg` breakpoint); none of it applies below 1024px (every phone, landscape too), so the phone layout stays
  as it is. It keeps the scroll containers full width and makes the readable column with their padding
  (`--wide-gutter`; the bars and the composer around the chat take it as a `lg:px-(--wide-gutter)` class).
  At that width (`WIDE_QUERY`, `theme.ts`; theme.test checks it against style.css and `lg`) the shell
  also draws the sidebar (`#sidebar`, `desk/Sidebar.tsx`, 368px by default) on every screen but the token one: the rail of Desks
  (`#desk-rail`, 68px: the app's mark; a square per orchestrator's Desk, `.sidebar-desk`, its first letter, its needs count
  and its dot on its corners, its name under it, a link that opens it; after the last `+`, Settings on the form for one
  more; at its bottom the connection dot, `#conn-dot`: App.tsx draws it there, else in the topbar (a phone's drawer has one without the id), shown only while the link is down (style.css hides `.connected`: green, it read as a Desk's status dot), and ⚙, `SettingsButton`:
  the rail's, `rail`, one `#btn-settings`: a phone's is in its drawer of Desks, the topbar has one only on the no-Desk screen), then the Desk on show's column (`#desk-panel`,
  `desk/DeskPanel.tsx`, `--desk-w`, 300px by default; its right edge is `shared/Resize.tsx`'s handle: a drag, ←/→ while focused, a double click its default again; the width this browser's, localStorage, set on the root as `--desk-pref` as the module loads, which style.css clamps against the window, the chat keeping its room: 220–560px, `--sidebar-w` registered by `@property` so it reads as a length; the Desk's name at the topbar's height, its needs, its agents with their counts,
  `StatusCounts`, then Other: the agents no Desk's account lists, of every status, blocked first, as `AgentRow`s,
  `deskGroups`; no Desk has them, and a phone has only their notifications). The Desk on show is `shown.hash`'s
  (App.tsx), so a drawer or Settings in front of a Desk leaves it marked and its column as it is (its rows have no Ask
  while an agent's drawer covers the Desk's composer). The topbar beside it is the
  screen's own. It comes first in `#app`, in a
  slot of its own, so `#topbar`/`#reconnect-banner`/`#screen` stay the same elements as it comes and
  goes; while it is there `#app` is a two-column grid (`#app:has(> #sidebar)`) and `--sidebar-w` is its
  width, for an overlay that should leave it usable (an agent's drawer, from Show here or a notification: the dimmed part
  starts at `--sidebar-w`, so the sidebar stays usable under it). It holds still while a finger is down
  (`useHeldState`). A click on an agent's name at this width (a blocked chip, a worker's name) opens
  it in herdr (`openAgent` → `focusInHerdr`), but a worker's in a running Desk's chat or on its to-do item filters the
  chat to its topic (`openWorker`); the chat takes the rest of the width; a click on a row opens its menu, Open in herdr, then Show here, the drawer, and Stop agent… (a Desk's rows: Ask the orchestrator too).

- Gesture work: verify with headless Chrome CDP touch emulation
  (`Input.dispatchTouchEvent`, mobile metrics, fresh profile). "The screen
  changed" is not proof by itself on a busy pane — assert on content moving
  to *older* lines and on the composer staying clean. What the page measures from the events' `timeStamp`s (terminal.ts's
  fling velocity) is fixed by passing each its time (`timestamp`; tools/e2e/cdp.ts's `drag(…, stamped)`): left to Chrome, they
  carry when it delivered them, 12-50ms apart for moves sent 8ms apart, hundreds under a CPU's load (P10.app-fling missed so).

## Tests

Beside their source (`web/src/**/*.test.ts(x)`: app.css and tsconfig.web.json leave them out, tsconfig.test.json
type-checks them, `pnpm run check:tests`); `web/test/` keeps the contract fixtures, the render helper and the shared
state builders. A test that answers a dialog opened from a Mantine Menu's item runs Mantine's timers out first (fake
timers, `vi.runAllTimersAsync`): the menu's focus return, 10ms after it closes, would else land after the answer and take
the focus; what a test renders itself it unmounts in `onTestFinished`, so a failed assert leaves no menu behind for the
next tests to click (`app/Modals.test.tsx`).

## Running it from source

The web UI from source (Vite on :5174, hot reload, no service worker: it registers only in a
build; React's StrictMode runs each effect twice there, so an opened pane reads twice), against a
dev bridge:

```bash
STATE=$(mktemp -d)   # the bridge's state (token, bridge.log) and data (the Desks' dirs)
HERDR_PLUGIN_STATE_DIR=$STATE XDG_DATA_HOME=$STATE HERDR_YOICKS_PORT=8392 ./bin/yoicks start   # stop: the same, with stop
echo "http://localhost:5174/#token=$(cat "$STATE/token")"   # the URL to open (this throwaway bridge's token only)
YOICKS_DEV_BRIDGE=http://127.0.0.1:8392 pnpm run dev         # /api and /ws proxied to that bridge
```

To check the built app, SW included, without rebuilding the binary: `pnpm exec vite build --watch`
and run the bridge with `YOICKS_WEB_DIR=web/dist`.

**Service worker cache**: the build generates `CACHE_VERSION` (`herdr-yoicks-` + 8 hex of a hash
over every built file's name and content) and the SW's asset list: never bump or edit them by
hand. Any change to a served file renames the cache, so phones pick the new build up; Settings →
App version shows `<version> (<BUILD = the JS hash>) cache <8 hex>` (the version: the State's, the bridge's
`Version`, `dev` for a source build). Headless-browser checks keep
a registered SW across runs — always use a fresh `--user-data-dir` profile.
