# Security model


- The bridge talks to herdr through the local unix socket (file mode 0600), the
  same access any process of your user already has.
- Every `/api` and `/ws` request requires a bearer token, generated on first start
  and stored with mode 0600 in the plugin state dir. Unauthenticated requests get
  401. `GET /healthz` is the only open endpoint and returns no session data.
- Default bind is loopback-only; remote reachability is delegated to whatever
  transport you put in front (reverse proxy, tunnel, or VPN — see
  [Exposing the bridge to your phone](../guide/phone)). A VPN
  such as `tailscale serve` keeps the bridge inside a private network, adding a
  network-layer boundary on top of the token.
- Exposing it through a **public** domain (reverse proxy / Cloudflare Tunnel) makes
  the bridge reachable from the internet at the network layer, so the bearer token is
  then your only line of defense. The token is 128-bit (not brute-forceable), but
  treat the connect URL as a secret: it also rides in the query string, so it can
  land in reverse-proxy access logs. A VPN transport avoids that exposure.
- No telemetry, no external requests of yoicks's own (unless you opt into `notify_url`, or `pr_watch`: then your
  `gh` asks GitHub for the state of the PRs on the orchestrators' to-do lists, nothing more). The Homes' `claude -p`,
  which the bridge runs, talks to Anthropic as any Claude Code does.
- The app's Settings shows the configuration without what is a secret in it: an ntfy address is shown as its
  host only, and of an orchestrator's `env` only `CLAUDE_CONFIG_DIR` and `CODEX_HOME` are shown (other variables by
  name). The token is never sent back to the app. What the app can write: an orchestrator's `local.md`, through a
  route that names the orchestrator, never a path; and in `config.json` the Homes (name, label, `CLAUDE_CONFIG_DIR`,
  `CODEX_HOME`, and their other `env` variables: a value is set anew or taken out, and never read back), `pr_watch`,
  `canary` and `public_url`. Nothing else of the file can be set from it: not the address it listens on, not
  `notify_url` (where notifications go), not the launch profiles (what an agent is started with). `public_url` is
  where the connect link sends the token, so a save of it shows on the PC with the new address; any save to
  `config.json` shows there as a herdr notification naming the keys (and the `env` variables, never a value). An
  orchestrator's env is checked at each Start as before, and what a Start refuses can't be set from the app either,
  nor a variable that would make its process load code or send its traffic elsewhere (`PATH`, `LD_*`, `NODE_OPTIONS`,
  `GIT_*`, a proxy and the like): the file may set those, at the PC, where the change is yours to see.
- Anyone with the token can read agent output and type into your panes — treat the
  URL like an SSH key. Rotate by deleting `token` in the state dir and restarting.
  Tokens are 32 hex chars (128-bit); tokens created by older versions were 64 and
  stay valid until rotated.
