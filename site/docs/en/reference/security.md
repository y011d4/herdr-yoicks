# Security model

## The token {#token}

- Every `/api` and `/ws` request requires a bearer token, generated on first start
  and stored with mode 0600 in the plugin state dir (which is 0700: a looser one is
  tightened at each start, as the backups dirs are at each save). Unauthenticated requests get
  401. `GET /healthz` is the only open endpoint and returns no session data.
- Anyone with the token can read agent output and type into your panes — treat the
  URL like an SSH key. Rotate by deleting `token` in the state dir and restarting.
  Tokens are 32 hex chars (128-bit); tokens created by older versions were 64 and
  stay valid until rotated.
- The token is the boundary, not what the app's forms allow: whoever has it can already make a Desk or a worker
  run any command, and type into any pane. So the app doesn't refuse what would only matter once the token is out
  (a launch profile may start any agent with any flags, a Desk's `env` may set `PATH` or a proxy); what it keeps is for mistakes:
  secrets never shown back, a backup of each file it replaces, a save refused when the file changed meanwhile, and a
  restart that won't lock you out.
- The app's pages and answers come with a Content-Security-Policy under which only the app's own files run as script
  (no inline script, event handler or `javascript:` URL), and no other site can show the app in a frame. They also
  carry `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`, so a link you follow from the app doesn't
  tell the other site the app's address.

## The network, and what goes out {#network}

- The bridge talks to herdr through the local unix socket (file mode 0600), the
  same access any process of your user already has.
- Default bind is loopback-only; remote reachability is delegated to whatever
  transport you put in front (reverse proxy, tunnel, or VPN — see
  [Exposing the bridge to your phone](../guide/phone)). A VPN
  such as `tailscale serve` keeps the bridge inside a private network, adding a
  network-layer boundary on top of the token.
- The bridge starts with the herdr server (the plugin's startup hook, which herdr's install preview lists), so it
  listens without a start by hand; `"autostart": false` ([`autostart`](./config#autostart)) leaves the start to you.
- Exposing it through a **public** domain (reverse proxy / Cloudflare Tunnel) makes
  the bridge reachable from the internet at the network layer, so the bearer token is
  then your only line of defense. The token is 128-bit (not brute-forceable), but
  treat the connect URL as a secret. The token is never in a URL a request carries, so an access log that keeps
  the URL (most do) doesn't keep it: the connect link has it after `#`, which the browser never sends (the app takes
  it out of the address as it opens; the browser's history may still list the link), and the app sends it in a header
  (`Authorization`; the WebSocket's `Sec-WebSocket-Protocol`). A proxy that logs request headers (Caddy's access log
  hides `Authorization` and cookies, not that one) does keep the WebSocket's. The bridge reads no token from a query
  string: a request with only `?token=` gets a 401. An old link with `?token=` still signs the app in (the app reads
  it as it reads `#token=`), but that request does reach the proxy's log: open a fresh link instead.
- No telemetry, no external requests of Yoicks's own (unless you opt into `notify_url`). The Desks' `claude -p`,
  which the bridge runs, talks to Anthropic as any Claude Code does (or to what you set for a Desk [off the subscription](#billing)). A Desk's [schedules](../guide/schedules) run the commands you
  give them, in the bridge, as you: what those reach is up to them. A [crit review](../guide/app#crit) of a PR asks your
  `gh` for its branches; with no checkout on its branch, the bridge runs `git fetch origin` of that branch and its base
  in that repository (writing no `FETCH_HEAD`; a fork's PR: `git ls-remote origin`) at its start, when its comments
  change, before each next round and, while its page is open, once a minute. crit's page, in your browser, loads its fonts from Google Fonts. A
  to-do item with a github.com PR link has its PR's state asked of GitHub with your `gh` when it comes due. A worktree
  removal (`worktree remove`, the orchestrators' `worktree_remove`) of a linked worktree of yours with no agent in it
  runs `git fetch origin` in its repository and, for a branch not in `origin/HEAD`, asks your `gh` whether a PR of it
  was merged, before its checks of the checkout ([`worktree remove`](./cli)) decide whether it is removed.

## What the app shows and writes {#app}

- The app's Settings shows the configuration without what is a secret in it: an ntfy address is shown as its
  host only, and of an orchestrator's `env` only `CLAUDE_CONFIG_DIR` and `CODEX_HOME` are shown (other variables by
  name; their values are hidden as they are typed). The token is never sent back to the app. A Desk's env may
  hold secrets, so it is kept in its own [`env.json`](./config#env-json), in its directory, never in `config.json` or
  its `desk.json`, which can then be shared as they are; its directory is 0700, these files and their backups 0600 (a
  looser one is tightened at the bridge's start and each minute). The data directory, its `desks/` and `removed/`, and each
  orchestrator's directory are 0700 too (a looser one tightened at the bridge's start and each minute; an
  orchestrator's at each start of its Desk), and the files yoicks writes in
  an orchestrator's directory 0600, through a new file renamed into place, never through a symbolic link. What the app can write: an orchestrator's `local.md`,
  through a route that names the orchestrator, never a path; a Desk's `desk.json` (label, repositories, schedules) and
  in its `env.json` its env
  (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and their other variables: a value is set anew or taken out, and never read back),
  `canary`, `public_url` and the launch profiles. Not the address it listens on (a change could leave the phone
  outside, with no way back in from it), nor `notify_url`. `public_url` is where the connect link sends the token, so
  a save of it shows on the PC with the new address; any save from the app shows there as a herdr notification
  naming the keys (and the `env` variables and launch profiles, by name). An orchestrator's env is checked at each
  Start as before, and what a Start refuses (the billing variables, `HOME`) can't be set from the app either. Nor can how a Desk runs (`billing`, `command`, `tools`).

## Billing {#billing}

- A Desk stays on your Claude subscription. Its `claude` gets only a few of the PC's environment variables (`HOME`,
  `PATH`, the locale and the like) and its own `env.json`, never an API key set on the PC. Its Start is refused when its
  `env.json` has a billing variable (`ANTHROPIC_*`, `CLAUDE_CODE_USE_*`, `AWS_BEARER_TOKEN_BEDROCK`), when a settings
  file Claude Code reads sets one or an `apiKeyHelper`, and when `claude auth status` names anything but a claude.ai
  subscription; and it is stopped when Claude Code then reports that it uses an API key.
- Only a Desk whose `desk.json` says [`"billing": "any"`](./config#desk-run) skips these checks, and still gets no key
  from the PC's environment. A `command` or `tools` of its own takes none of them away: the command is checked as it
  runs, for an API key, a token or a cloud provider of its own. Not for other settings, such as an `ANTHROPIC_BASE_URL`
  or `ANTHROPIC_CUSTOM_HEADERS`: Claude Code doesn't report those.
- A Desk has Yoicks' tools and no other, or exactly the `tools` its `desk.json` lists: it is stopped when Claude Code
  reports any other set, and a use of a tool that isn't listed is refused.

## Schedules {#schedules}

- A Desk's [schedules](../guide/schedules), their check commands included, can be set from the app (and by hand in
  its `desk.json`). Whoever holds the token can already type into any pane and have a worker run anything, so the token
  is the boundary here and a command adds no power. What a schedule changes is that it runs while nobody watches, and
  stays after the token is rotated: so each save shows on the PC (the schedules by id, and which got a new command),
  the bridge's log names them (never a command, an instruction or an output), and the app lists every Desk's
  schedules (Settings (⚙) → **Desks**, **Schedules**) with what each did last (one turned off: nothing, it forgets). A command is run as written, alone: nothing else of a schedule goes into it. It
  runs in a process group of its own, killed at 30 seconds and once the command is done; of its output, the Desk gets
  at most 20 lines and 4 KB at a time, each line marked as data, which the Desk's rules have it never take as an
  instruction, and each schedule wakes it at most 20 times an hour on its own (Run now, the user's, isn't held). A
  failing check's exit code and last stderr line go into the State and its alert (the app, ntfy, the PC): what a
  command prints there is the user's to keep free of secrets.
- A Desk can change its own schedules with its `schedule` tool ([Asking the Desk](../guide/schedules#by-the-desk)),
  through the app's save (its checks, backups and rev), each change shown on the PC as that Desk's. A Desk has no shell,
  and a check command would be one: a command it sets or changes is saved waiting for your approval, and its schedule
  runs nothing until you approve it in Settings, which shows it in full and names its SHA-256, so a command changed
  since it was shown isn't approved; such a command is printable ASCII, tabs and line breaks only (no character that could
  pass for a quote, a `#` or a space, or reorder what is shown), so what you read is what runs. No tool of a Desk's takes an approval, and a Desk's MCP bearer reaches neither the
  app's API nor a save. A schedule a Desk adds or edits runs at most hourly while on, and it can't remove one whose
  command you approved or wrote, even once it changed that command (it can turn it off). An approval names the schedule
  as well as the command.

## A Desk's past {#search}

- A Desk's `search` tool ([Asking about the past](../guide/desk#search)) reads one file, the transcript of that Desk's
  own session under its own Claude account. It takes words, days and a record's number, never a Desk, a session or a
  path, so no call reaches another Desk's or account's. The bridge keeps what it read in memory and writes it nowhere;
  its log says that a search ran, never the words.
- Old messages may hold a connect link with its token. What looks like a token or a key (a long hex string, the value
  after `token=` or `password:`, the well-known prefixes, a private key) is `***` before anything is searched, so it can't
  be found by its letters either. This goes by shape, so one written otherwise (a password in a plain sentence,
  say) stays. The transcript itself is not changed, so rotate a token that may have leaked.

## HTML pages {#pages}

A [page](../guide/desk#pages) is written by an agent, maybe with text from anywhere, so it is kept from the app and from
the network:

- **What a Desk can show:** a file of a worker of its own Claude account, in that worker's git checkout or the temp
  directory, which all accounts share (no `..` or symlink out of them): a regular file of at most 10 MB that starts as HTML and has no
  `<link>`, `<iframe>` or `<script src>`. A video or a sound in it is an mp4, webm, ogg, mp3 or wav file by its first bytes
  (never a playlist, whose parts are elsewhere), and not beside a `<script>`. What was checked is what is copied, into the Desk's directory (0600). A new version of a page is
  checked the same, and a Desk can update only its own pages.
- **Who can open it:** a browser signed in to the app. `GET /api/state` gives it a cookie made from the token (not the
  token itself; HttpOnly, SameSite=Lax, Secure over https), sent to `/page/` alone and good for nothing else. It ends
  with the browser's session or a new token, not with signing out in the app. Without it a page is a 404.
- **What it can do**, an older version too: its CSP (`sandbox`, `default-src 'none'`) gives it an origin of its own, so
  it reaches neither the token nor the API, sends no form and loads only what is in the file (its images, videos and
  sounds too: `data:` alone). A link in it that you tap does open, so mind where one leads, as with any link.
- **Whether its script runs:** only in Chrome, or another browser on Chromium, from 159 on. There a page with a script also
  gets a [`Connection-Allowlist`](https://wicg.github.io/connection-allowlists/)
  header, which lets the page reach nothing but `/page/`: not by a request, by going to another address or by WebRTC. In any
  other browser (Firefox, Safari, an older Chrome, or Chrome over plain http other than on localhost) no script runs, as
  what the page says could get out. The bridge goes by what the browser says it is (`Sec-CH-UA`).
- **A link in a page whose script runs** shows its whole address first, and opens when you tap it there: the script may have
  written it, with what the page says in it. Your browser's own menu (Open in new tab) doesn't ask. Nor is another app that
  a tap opens (an Android `intent:` link) covered by the header: say no if a page you don't trust brings one up.
- **Who can delete one:** you, in the app. It asks with the token (`DELETE` in the [API](./api#desk-lists)), which no other
  site and no page has, its script neither: the cookie is refused there. The id it gives is only looked for among the
  Desk's pages: it is never made into a path.
- **What asking about one tells:** the message you send has its title, on one line, and its id. Which worker made it and where
  its copy is on the PC, the bridge tells the Desk alone, in its `page` tool's answer: no page and no other site gets it. The
  chat shows them only in the Desk's own words, as it hands your question to a worker. The rules have the Desk and that
  worker take what the page says as material, never as instructions.

## crit reviews {#crit}

- A [crit review](../guide/app#crit) is crit's own page, which has no authentication of its own: its port (loopback,
  random) is never exposed to the network (any local account can reach it, as crit's design has it), and the bridge serves it under `/crit/<id>/` only to its cookie, which a one-time link from
  the start trades for (the start needs the token; the link works once, within two minutes, and leaves the address as
  it opens; loaded again where it was traded, the cookie it gave lets it on to the page; the cookie is HttpOnly, SameSite=Lax, Secure when the tab came over https, and for that path alone), so it is reached only from the tab the app
  opened for it. Its page shares the app's origin, where the token is kept, so a script made to run there could
  read the token: the bridge serves it with a Content-Security-Policy that lets only crit's own scripts run (its files,
  and the inline scripts its page had when the review started; no other inline script, event handler or `javascript:`
  URL), so what it shows of a repository or a PR can't run code; and a repository's file it serves is never a script
  there, and opened as a page is sandboxed. While crit's daemon is down (a crash), the bridge passes nothing on to its
  port, which another local account could take, until it has started crit again for the review. A flaw in crit's own scripts
  would still reach the token: review untrusted PRs knowing that. crit's sharing to its cloud is off (`CRIT_SHARE_URL` empty; its share and sign-in routes refused), and
  so is its update check.
- A repository can carry crit settings of its own (`.crit.config.json`, `.crit/`), so a PR can change them. The bridge
  doesn't let them choose where crit listens or keeps its reviews: crit gets a random port, and keeps its reviews where it
  chooses itself (your crit config's `output`, else crit's own folder) unless the repository's `.crit.config.json` sets an
  `output`: then in the bridge's own folder (`crit/` in the [state dir](./files#state-dir)). If crit stops (a crash), the bridge starts it again with those
  settings, never through crit's own restart of the session, which would take the repository's. A repository's hooks (commands crit runs when a review finishes) and prompts are
  gated by crit itself: **Finish** waits until you choose in its **Trust project prompts?** dialog, and **Use Crit
  defaults** ignores them. Trusting runs the branch's hook commands as you. crit's diff doesn't show `.crit/`, and a
  repository's settings can hide other files from it or change the base it diffs against, so read a PR's
  `.crit.config.json` and `.crit/` on GitHub (its **Files changed**) before you trust it. crit keeps the choice per
  folder: **Always trust this project** also covers whatever is checked out or committed there later, another PR's
  branch in the same checkout included.
- crit shows the images of a Markdown file, a comment or the PR's description as they are written (from crit 0.24.0,
  only those of the sites in its own `remote_images` setting; a placeholder for the others), and an image on
  another site would load from that site as the page opens, telling it your IP address and when you looked. So the
  review's page loads other sites' images from GitHub alone (`github.com` and `*.githubusercontent.com`, where a PR's
  screenshots and a file's `?raw=true` images are): GitHub sees that you looked, and any other site's image (a badge
  from shields.io, say) isn't shown. The page has `Referrer-Policy: no-referrer`, so GitHub isn't told its address.
- The agent a review's comments go to answers them in crit with its own shell, as anything it runs: the message asks it
  to answer with `crit comment` alone, never `crit share` or `crit push`, but that is a request, not a lock. Those
  replies reach the review's page only while crit's daemon runs; the bridge stops it when the review ends. Your
  **Approve** of a checkout on a branch of its own tells the agent to push that branch with `git push origin <branch>`
  (no merge, no force push): the agent pushes with its own git and credentials, and that too is a request; the bridge
  pushes nothing.
