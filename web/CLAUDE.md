# web

The PWA: TypeScript and React (Mantine draws, Tailwind places) under `web/src/`, built by Vite into `web/dist`, which
the binary embeds. This note has the shell (`app/`), what the features share (`shared/`), the styles, the build and the
checks. What the user sees is in the docs (`site/docs/en/guide/desk.md`, `app.md`, `phone.md`; the contract
`reference/api.md`); each file's own rules are in its header comment. The features have a note each: `src/chat/` (the
pane view and its engines), `src/desk/` (the Desk's frame, the rail, the column, the rows), `src/questions/`,
`src/todos/`, `src/topics/`, `src/settings/`, `src/schedules/`; a Desk's HTML pages (`pages/`) are listed
beside its topics, each with its older versions, Ask the orchestrator and deleting in its row (`PageList.tsx`, one list
wherever they show); the review page (`review/`) is internal/review's, the PR screenshots' components (`shots/`) tools/e2e's.

## Files

- `main.tsx` (index.html's entry) draws `app/App.tsx`, the shell, into `#app` over index.html's static first paint,
  under Mantine's provider (`theme.ts`), and loads the lazy screens on idle.
- `app/`: `routes.ts` (pure: a hash → what it shows), `routing.tsx` (renders it into `shell.ts`'s state; every State
  and WS message lands there too: `onStateUpdate`, `handleWsMessage`), `nav.ts` (the moves between screens and
  overlays: `openAgent`, `showAgent`, `openWorker`, `openTopic`, `answerAgent`, `go`, `closeOverlay`), `sheet.ts` (a
  sheet on a history entry of its own at the same URL: Rules, Schedules, a phone's drawer of Desks and its list of
  topics), `AgentDrawer.tsx` (`#/pane/<id>`), `Modals.tsx` (the dialogs, in `#modal-root`; a confirm of what can't be undone is
  `careful`: a history entry of its own, no answer to a double tap), `Toasts.tsx`, `Token.tsx`, `lazy.tsx`.
- `shared/`: `api.ts` (token, REST, a 401 → the token screen), `store.ts` (State, the link, `view`, seen done, the Desk
  chat on show and its topics; a component reads them by `useStore` or `useAppState`, a Desk by `deskNamed`), `ws.ts` and
  `watch.ts` (the socket, its polling while down, the server-side watches),
  `drafts.ts` (a composer's unsent text, quote and repository per Desk or pane), `notify.ts` (toasts, OS
  notifications), `sound.ts` with `desk-news.ts` (a Desk's news, by sound), `Column.tsx` (what the side columns' parts are
  drawn with, both sides alike, and the tabs a phone has them in), `SideDrawer.tsx` (a phone's two drawers, and the finger that pulls them), `rows.tsx` and `RowTouch.tsx` (a row's menu and long press: `src/desk/CLAUDE.md`),
  `Resize.tsx`, `Status.tsx`, `composer-keys.ts` (`DESKTOP_QUERY`), `ansi.ts` (pure ANSI → HTML), `image.ts`,
  `topic-colors.ts`, `storage.ts`.
- `transcript/`: the pure transcript readers (the chat's markdown, notices, posts, quotes, what a Desk's chat keeps,
  its topics). `sw.ts`: the service worker. `web/public/`: the manifest and the icons, which `scripts/icons.mjs` draws
  from one mark, run by hand, its output committed.

## The shell

- **Routes and overlays.** Each route render gives the screen and its topbar a new key, so a screen's effects start
  over. `#/pane/<id>` (an agent's drawer) and `#/settings` are overlays over the screen they were opened from
  (`view.paneBackRoute`), one at a time (`isOverlay`). A Desk under a drawer keeps its view, suspended
  (`suspendPaneView`/`resumePaneView`: no new view, no flicker); under Settings it runs on. Overlay to overlay replaces
  the history entry; a close goes back only to an entry it was opened on (`view.paneOverBase`), else replaces itself.
  Trap: an overlay with no screen under it (a notification's with the app closed, a reload) gets an empty one
  (`showBase`), never a Desk, whose view would run beside the drawer's, and closes to `#/desk`.
- **`#topbar`, `#reconnect-banner` and `#screen` stay the same elements** for the app's life (e2e observes `#screen`); a
  route render swaps only what is inside them. The PC sidebar comes first in `#app`, in a slot of its own, so they stay
  as it comes and goes.
- **A Desk is a pane to the chat screen**, `hl:<name>`: `findPane`/`markPaneSeen` (`store.ts`) make one from its
  `OrchestratorView`, which is never in `appState.workspaces` (the lists of agents go by those); `api.ts`'s
  `orchestratorPost` sends its composer, Clear, Stop, ■ and answers to `/api/orchestrators/:name/*`; `watch.ts` watches
  only its transcript; it has no terminal.
- **Notifications.** A toast is a result of the user's own action; a status push or a Desk's alert never toasts, it
  raises an OS notification while its window isn't in use (`notify.ts`'s `away`: a PC's goes by the focus too), a done on
  a phone only. Of a PC's windows, `sw.ts` picks the one that tells it: only it sees them all. A to-do reminder's tag is
  `#/desk/<name>`, not `hl:<name>`, whose done at the end of the turn that checked the item would replace it;
  `dismissNotificationsForPane('hl:<name>')` closes both.
- **Sounds** (`sound.ts`): at most one per State (`playNews`, from `handleWsMessage`, over `desk-news.ts`'s and
  `todos.ts`'s pure finders), and only for a State that came on the same socket as the one before (`store.wsOpens`):
  never a socket's first (a load, a reconnect) nor a poll's (`ws.ts` drops one landing once the socket is back). No
  AudioContext before a tap or a key, as browsers require. On a PC only the window in use plays (`away` again), and
  never as something merely ends (a reply is a phone's); a question that comes while none is in use has only herdr's
  sound, by the bridge's `notification.show`. Never for an agent's status: herdr sounds it.
- **Storage keys keep their old names** (`herdr_home`, the last Desk opened; a Desk's draft under `home:<name>`;
  `herdr_*`): phones have them saved. A State drops the drafts of panes and orchestrators it no longer has (herdr
  reuses pane ids).

## The engines and React

`chat/pane-view.ts` (an opened pane's body) and `chat/terminal.ts` are imperative, and an engine owns only its own DOM
subtree: `#pane-view`'s children, an empty container React draws and never renders into. The chat's items are React,
in a root of their own on the engine's `#chat-log`, under their own MantineProvider, drawn synchronously
(`flushSync`) so the engine measures and scrolls the new DOM at once. Their rules (one instance per pane, never a node
replaced under a finger): `src/chat/CLAUDE.md`.

The transcript readers (`transcript/`) take any text, long or odd: each runs in time linear in it (no regex that tries
each share of a long run, nor reads from each of its starts to the end; `test/chat.ts`'s `quick` checks one on such a
text), a quote nests at most `QUOTE_DEPTH` deep (the rest is its text), and a chat item that throws all the same is
drawn as its text alone (`ChatItem.tsx`'s `Fallback`), the chat drawn on.

## Build and serving

- `web/dist` (`//go:embed all:web/dist*`): one CSS file and the JS under `assets/`, named by content hash: the entry
  (`index-<hash>.js`, whose hash is the app's BUILD) and a chunk per rarely opened screen (`app/lazy.tsx`: Settings'
  body, a Desk's Rules and Schedules, what its Clear asks, its list of pages; and one more for what Settings and Schedules
  share; none in `--mode shots`). Trap: an open page that
  outlives a deploy can't fetch an old chunk from the new bridge, so `main.tsx` loads them all on idle and the SW
  precaches each.
- The pattern also matches the committed `web/dist-placeholder.txt`, so the Go code builds, vets and tests without a
  web build (CI's bridge jobs have no Node): such a binary has no UI and `Serve` refuses to start (a redeploy of it
  fails), `embed_test.go` skips (CI's web job sets `YOICKS_REQUIRE_WEB=1`) and `scripts/release.sh` checks for
  `web/dist/index.html`.
- The caching (`assets/*` immutable, `index.html` and `sw.js` `no-cache`) and the brotli and gzip copies
  (`vite.config.ts`'s `precompress()`, after `sw()`; each encoding its own ETag): `internal/httpapi/static.go`.
  `embed_test.go` checks the build, the copies and the budgets.
- Mantine's `displayName`s are dropped at build (`vite.config.ts`'s `noDisplayNames()`), so no component may go by one: the
  build fails, a new Mantine's too, once a part that is drawn does (Card, EmptyState, Persona and Stat would).
- The service worker: `vite.config.ts`'s `sw()` writes its `CACHE_VERSION` (a hash over every built file) and asset
  list (never edit them by hand), so any change to a served file renames the cache and phones pick the build up.
  Settings → App version shows `<version> (<BUILD>) cache <8 hex>` (`dev` for a source build).

## Styles

- `web/app.css` sets the cascade layers (its header: why that order) and imports `reset.css`, Mantine, `style.css` and
  Tailwind's utilities (no preflight, scanning `web/src` only). Mantine's CSS is a list, a file per component drawn: a
  component new to the app needs its file there, in Mantine's order (`TestWebBuild` and `theme.test.ts` fail
  without). `theme.ts` is the look (dark only; 15px text on the body, the root at 16px so rem is unscaled); the five
  breakpoints are in `theme.ts` and app.css's `@theme`, `lg` = 1024px = the PC layout. `theme.test.ts` checks them, the
  colors against the CSS, the topics' colors (3:1) and the Desks' tints (AA text on every one).
- What is drawn is Mantine's components; where it sits (flex, gaps, overflow, a width's breakpoints) Tailwind classes;
  colors are Mantine props with the theme's names (`dark.N`, `accent`, the statuses) or `var(--color-*)` in a class.
  `style.css` keeps the tokens, index.html's first paint, the engines' DOM (the terminal, `#chat-log`, `.chat-md`), the
  toasts' box, the drawers', the PC grid's and the Settings sheet's layout. Mantine's portals go into `#modal-root`.
- **A top bar is style.css's `.topbar`**: the screen's, an agent's drawer's, the Desk's name's. What one has otherwise is a
  Tailwind class beside it; the height is `--topbar-h`, which the rail's mark, in the same row, takes too.
- A button given no size and an input at its default size are 44px tall (`--touch-min`), an input's text 16px (below
  that iOS zooms in on focus; the composer keeps 14px): `theme.test.ts` checks it. What is clicked shows the pointer,
  a disabled one `not-allowed`.
- **An action in a menu has an icon**, the same one wherever it means the same: `shared/rows.tsx` (`RowMenuItems` for a
  row's, `actionItem` for any other), 16px, in its words' color, hidden from assistive tech; what ends an agent or a Desk
  or deletes is `--color-blocked`. What is picked from a list (a repository, a version, a topic, a time) has none.
  `shared/rows.test.tsx` checks every menu: a new one goes there.
- A Desk's color is `--desk`, set by `[data-desk-color=<name>]` (style.css's comment): on the root it tints the whole
  app (Mantine's `dark.4`–`dark.8` in its hue at their own lightness, `dark.9` its dark tone, the frame), and App.tsx
  gives `meta[name=theme-color]` the frame's tone.

Traps:

- Mantine's style props (`px`, `c`, `bg`…) are inline styles: they beat any class, a Tailwind `lg:` one too, so a value
  that changes with the width goes in classes only. A class (Tailwind's or `app`'s layer) beats Mantine's own CSS.
- Ids stay, and so do the class names the tests and e2e select on, as hooks without CSS (`agent-row`, `desk-chip`,
  `qkey`, `toast`, `ask-opt`…); a new hook is a `data-*` attribute.
- Mantine's focus trap focuses in a `setTimeout`: use `autoFocus` where the focus must be there as it mounts.
- Tailwind never finds a class written right before `${…}` in a template string (`self-end${x}`): leave a space.
- With no preflight, `border-dashed` dashes every side at the browser's default width: dash one edge with
  `[--tw-border-style:dashed]`.

## The PC layout

- Wide is `@media (min-width: 1024px)`, style.css's last block (`WIDE_QUERY` in `theme.ts`, which theme.test checks
  against it and `lg`); none of it applies below, so the phone layout (every phone, landscape too) stays as it is. The
  scroll containers stay full width; the readable column is their padding (`--wide-gutter`; the bars and the composer
  take it as `lg:px-(--wide-gutter)`). A PC's keys go by `DESKTOP_QUERY` (the pointer), never the width.
- At that width the shell draws the sidebar (`desk/Sidebar.tsx`: the rail, the Desk's column; `src/desk/CLAUDE.md`) on
  every screen but the token one, and `#app` is a grid (`#app:has(> #sidebar)`). `--sidebar-w`, its width (registered
  by `@property`, so it reads as a length), is where an overlay's dimmed part starts, so the sidebar stays usable under
  an agent's drawer. A running Desk adds a third column, its topics (`src/topics/CLAUDE.md`). **The top row says what is on
  show, and no part's heading is in it**: the Desk's name, which is the column's (`DeskPanel.tsx`) but drawn as the start of the
  topbar, then `#topbar` to the window's right edge, the third column under it; each column's first heading is right under
  that row. It is one line: in a narrow window the usage gives way, then the model's name. **The two side columns
  look like one**: a new part of either takes its heading, its count, its line, its rows' color and its empty words from
  `shared/Column.tsx`, on the chat's own background (`--color-bg`; a phone's drawer stays a surface). A line across the
  column is a new part; one within a part stops 16px from the edges. The side
  columns' widths are this browser's (`Resize.tsx`: `--desk-pref`, `--topics-pref`), clamped by style.css against the
  window; so is the height the topics have over the pages (`--topics-share`), and what needs the user over the agents
  (`--needs-share`: `src/desk/CLAUDE.md`).
- The connection dot (`#conn-dot`, App.tsx's: on the rail, else in the topbar) shows only while the link is down:
  green, it read as a Desk's status dot.

## Touch and the DOM (regression-prone)

- **The page never scrolls, not even by script**: `body` is `position: relative; overflow: clip` (style.css says why
  not `hidden`).
- **A phone's two drawers are in the page while closed too** (`shared/SideDrawer.tsx`: drawn ahead, past the screen's edge,
  so a finger pulls one out without a stop): `#desk-rail`, `#desk-panel` and the list of topics are found there, and an open
  one is `[data-desk-drawer]` or `[data-topic-sheet]`. A tap lands in one once it has slid in (`inert` until then). What a
  closed one's lists show of a State is drawn in slices (`useHeldState`'s `behind`). Both close alike, focus included
  (`SideDrawer`'s comment): what closes one is added there, for both. A swipe across is theirs over the whole
  Desk: a part with one of its own cancels its touchmove, and one that scrolls inside `#screen` or a drawer needs the
  `touch-action` of style.css's list, or the browser takes the swipe.
- **A node replaced under a finger cancels its gesture** (and a tap's touchend with it): the terminal holds its renders
  (`src/chat/CLAUDE.md`), the lists and rows hold their State (`src/desk/CLAUDE.md`).
- **Gesture work** is verified with CDP touch emulation (the root's rule). "The screen changed" is no proof on a busy
  pane: assert on content moving to older lines and on the composer staying clean. Pass each event its time
  (`tools/e2e/cdp.ts`'s `drag(…, stamped)`) where the page measures `timeStamp`s (terminal.ts's fling): left to Chrome,
  they carry when it delivered them, 12–50 ms apart for moves sent 8 ms apart, hundreds under load (P10.app-fling
  missed so).

## Tests

Beside their source (`web/src/**/*.test.ts(x)`): app.css and `tsconfig.web.json` leave them out, `tsconfig.test.json`
type-checks them (`pnpm run check:tests`). `web/test/` keeps the contract fixtures, the render helper (`render.ts`'s
`mantine()`: `env="test"`, no transitions, a portal stays in place) and the shared state builders.

- A test that answers a dialog opened from a Mantine Menu's item runs Mantine's timers out first (fake timers,
  `vi.runAllTimersAsync`): the menu's focus return, 10 ms after it closes, would else land after the answer and take
  the focus.
- What a test renders itself it unmounts in `onTestFinished`, so a failed assert leaves no menu behind for the next
  tests to click (`app/Modals.test.tsx`).
- `test/setup.ts` (Vitest's `setupFiles`) keeps a failed `assert.equal` or `deepEqual` on an element from taking
  gigabytes: it says the element's HTML. What it doesn't see into (a Map, a NodeList, an event), a test doesn't compare
  whole.
- happy-dom gets a complex `:not()` wrong: write the filter as `closest` calls.

## Running it from source

Vite on :5174 (hot reload, no service worker: it registers only in a build; React's StrictMode runs each effect twice
there, so an opened pane reads twice), against a dev bridge:

```bash
STATE=$(mktemp -d)   # the bridge's state (token, bridge.log) and data (the Desks' dirs)
HERDR_PLUGIN_STATE_DIR=$STATE XDG_DATA_HOME=$STATE HERDR_YOICKS_PORT=8392 ./bin/yoicks start   # stop: the same, with stop
echo "http://localhost:5174/#token=$(cat "$STATE/token")"   # the URL to open (this throwaway bridge's token only)
YOICKS_DEV_BRIDGE=http://127.0.0.1:8392 pnpm run dev         # /api and /ws proxied to that bridge
```

The built app, SW included, without rebuilding the binary: `pnpm exec vite build --watch` and the bridge run with
`YOICKS_WEB_DIR=web/dist`.
