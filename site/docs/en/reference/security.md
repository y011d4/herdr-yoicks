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

## A Desk-scoped token {#desk-token}

- For a program that needs one Desk only (a mirror of its chat, say), `yoicks desk-token <desk> <file>`
  ([CLI](./cli#desk-token)) makes a second kind of token. It reaches that Desk's slice of the API and nothing else:
  - the state, over `GET /api/state` and the WebSocket, with that Desk alone and the panes of the agents under its
    Claude account;
  - the status changes and alerts of that Desk and those agents;
  - the transcripts of that Desk and those agents (an agent's account is looked up at each read, as the Desk's own tools
    do, and a transcript found outside that account's projects is none);
  - `POST /api/orchestrators/<desk>/send` with a `text` alone, a message rather than a command (one starting with `/`
    or `!` is refused).

  Any other route, method or body field is refused with 403 before it does anything, and its WebSocket watches no
  pane's screen ([API](./api)).
- It guards against mistakes, not against a hostile holder. Its send reaches the Desk, and through the Desk's workers,
  whose shells run as your user, whatever your user can, the full token included. Keep the file as private as the full
  token, and give it only to a program you trust.
- The token goes only to the file you name, mode 0600. The bridge keeps its SHA-256 alone, in the Desk's
  `state/desk-token.sha256` (0600). Running the command again makes a new token, and the old one stops working.
  `yoicks desk-token <desk> --revoke` removes the hash. Both hold from the next request. An open WebSocket of an old
  token is closed within a minute.
- The full token is unchanged: it still reaches everything.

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
  which the bridge runs, talks to Anthropic as any Claude Code does. A Desk's [schedules](../guide/schedules) run the commands you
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
  Start as before, and what a Start refuses (the billing variables, `HOME`) can't be set from the app either.

## Schedules {#schedules}

- A Desk's [schedules](../guide/schedules), their check commands included, can be set from the app (and by hand in
  its `desk.json`). Whoever holds the token can already type into any pane and have a worker run anything, so the token
  is the boundary here and a command adds no power. What a schedule changes is that it runs while nobody watches, and
  stays after the token is rotated: so each save shows on the PC (the schedules by id, and which got a new command),
  the bridge's log names them (never a command, an instruction or an output), and the app lists every Desk's
  schedules (Settings (⚙) → **Desks**, **Schedules**) with what each did last (one turned off: nothing, it forgets). A command is run as written, alone: nothing else of a schedule goes into it. It
  runs in a process group of its own, killed at 30 seconds and once the command is done; of its output, the Desk gets
  at most 20 lines and 4 KB at a time, each line marked as data, which the Desk's rules have it never take as an
  instruction, and the schedules wake it at most 6 times an hour on their own (Run now, the user's, isn't held). A
  failing check's exit code and last stderr line go into the State and its alert (the app, ntfy, the PC): what a
  command prints there is the user's to keep free of secrets.

## crit reviews {#crit}

- A [crit review](../guide/app#crit) is crit's own page, which has no authentication of its own: its port (loopback,
  random) is never exposed to the network (any local account can reach it, as crit's design has it), and the bridge serves it under `/crit/<id>/` only to its cookie, which a one-time link from
  the start trades for (the start needs the token; the link works once, within two minutes, and leaves the address as
  it opens; the cookie is HttpOnly, SameSite=Lax, Secure when the tab came over https, and for that path alone), so it is reached only from the tab the app
  opened for it. Its page shares the app's origin, where the token is kept, so a script made to run there could
  read the token: the bridge serves it with a Content-Security-Policy that lets only crit's own scripts run (its files,
  and the inline scripts its page had when the review started; no other inline script, event handler or `javascript:`
  URL), so what it shows of a repository or a PR can't run code; and a repository's file it serves is never a script
  there, and opened as a page is sandboxed. While crit's daemon is down (a crash), the bridge passes nothing on to its
  port, which another local account could take, until it has started crit again for the review. A flaw in crit's own scripts
  would still reach the token: review untrusted PRs knowing that. crit's sharing to its cloud is off (`CRIT_SHARE_URL` empty; its share and sign-in routes refused), and
  so is its update check.
- A repository can carry crit settings of its own (`.crit.config.json`, `.crit/`), so a PR can change them. The bridge
  doesn't let them choose where crit listens or keeps its reviews: crit gets a random port and your own `output` (from
  `~/.crit.config.json`, else `~/.crit`), and if crit stops (a crash), the bridge starts it again with those
  settings, never through crit's own restart of the session, which would take the repository's. A repository's hooks (commands crit runs when a review finishes) and prompts are
  gated by crit itself: **Finish** waits until you choose in its **Trust project prompts?** dialog, and **Use Crit
  defaults** ignores them. Trusting runs the branch's hook commands as you. crit's diff doesn't show `.crit/`, and a
  repository's settings can hide other files from it or change the base it diffs against, so read a PR's
  `.crit.config.json` and `.crit/` on GitHub (its **Files changed**) before you trust it. crit keeps the choice per
  folder: **Always trust this project** also covers whatever is checked out or committed there later, another PR's
  branch in the same checkout included.
- crit shows the images of a Markdown file, a comment or the PR's description as they are written, and an image on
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
