# Exposing the bridge to your phone


The bridge binds to `127.0.0.1` only, so something has to carry traffic from your
phone to that loopback port. Pick **one** of the transports below and set
`public_url` (see [Configuration](../reference/config)) to the address your phone will
use. The bridge doesn't care which one you use — it just serves the PWA and the API
on loopback.

Prefer a transport that gives you **HTTPS with a valid certificate**: that makes the
page a *secure context*, which is what enables the service worker, "Add to Home
screen", and Web Notifications. Plain HTTP still works for viewing, but those PWA
features stay off.

**Reverse proxy + your own domain** (Caddy / nginx / Traefik) — terminate TLS with a
real certificate and forward to the bridge. Caddy needs one line and provisions the
certificate for you:

```
# Caddyfile — DNS for herdr.example.com must resolve to this host
herdr.example.com {
    reverse_proxy 127.0.0.1:8390
}
```

Set `"public_url": "https://herdr.example.com"`. (On nginx, pass the WebSocket
`Upgrade`/`Connection` headers through so `/ws` works, and set `Host` to `$host` and `X-Forwarded-Proto` to `$scheme`, which
the links in an [HTML page](./desk#pages) with a script need.)

**Cloudflare Tunnel** — no open ports, no public IP, valid HTTPS:

```bash
cloudflared tunnel --url http://127.0.0.1:8390   # prints an https://…trycloudflare.com URL
```

Set `public_url` to that URL, or bind a named tunnel to your own domain for a stable
address.

**Quick tunnel** (ngrok, localtunnel, …) — fastest to try, but the URL changes each
run:

```bash
ngrok http 8390                                  # prints an https URL with a valid cert
```

Because the address is ephemeral, either update `public_url` each run, or skip the QR
pane and just open `<printed-url>/#token=<token>` on the phone.

**VPN** (Tailscale, WireGuard, ZeroTier, …) — put the phone and the machine on the
same private network. Tailscale can also terminate HTTPS for you, so it needs no
separate reverse proxy:

```bash
tailscale serve --bg 8390                        # tailnet-only HTTPS, valid cert
```

Then open `https://<machine>.<tailnet>.ts.net/#token=<token>` (stop with `tailscale
serve reset`; don't use `tailscale funnel`). With a plain VPN IP instead, the bridge must listen on it: set
`"host": "100.x.y.z"` as well as `"public_url": "http://100.x.y.z:8390"` (the default `127.0.0.1` isn't
reachable from the phone). It works over HTTP but without a secure context, so the PWA features above stay
off; front it with a reverse proxy if you want them.

Whichever you pick, open `<public_url>/#token=<token>` on the phone (the connect QR
pane builds exactly this link) and use Chrome's "Add to Home screen".

## Notifications {#notifications}

The app updates live over WebSocket while it is open. To be told when an agent becomes blocked (on a phone, done too)
while you are not at the app (a tap jumps to the pane; a Desk tells you too, as the table below lists):

1. Open the app through a transport with HTTPS (above): notifications need a secure context. On the PC,
   `http://127.0.0.1` is one too.
2. In Settings (⚙) → **General** → **Notifications**, turn on **Enable notifications** and allow them when the
   browser asks. Each device has its own switch.

When a notification comes:

- **On a phone**, while the app is in the background.
- **On a PC**, while the app's window is hidden or not the one in use: behind another, on another monitor, or on a
  workspace you are not on. The address bar or the developer tools in use count as another window. With the app open at
  one address in several windows or tabs of one browser, none comes while you are in one of them, else one, not one for
  each. Going back to the window closes those for the agent or the Desk it shows.

On a PC, the title of one that waits for your answer says whose: `Personal needs an answer`. A Desk's question is in the
notification, after the Desk's name, on one line and cut short: `Personal: Which branch should the fix go to?`. An agent's
names the agent and where it runs, not what it asks. The question's words are only in the notification on your device:
neither ntfy nor the PC's (herdr's) has them.

To be told while the app is closed, set `notify_url` in `config.json` at the PC to an [ntfy](https://ntfy.sh) topic
of yours, restart the bridge, and subscribe the ntfy app to the same topic ([Configuration](../reference/config)).

| Where | What | Decided by |
|---|---|---|
| The device's OS notifications, a phone's or a PC's | an agent's or a Desk's blocked, and on a phone its done; a Desk's warnings and due to-dos, a failed Claude Code check, while you are not at the app (above) | Settings → **General** → **Enable notifications**, on each device, and the browser's permission |
| [ntfy](https://ntfy.sh) | the same as on a phone, at the app or not | `config.json`'s `notify_url` (unset: nothing is sent) |
| The PC (herdr's notification, with its sound) | a Desk's blocked, its warnings and due to-dos, a failed Claude Code check | built in, while herdr is open in a terminal there; none for agents in panes, which herdr tells itself. With herdr's pop-ups off (`[ui.toast]` in its config) it is the sound alone, with its sounds off too (`[ui.sound]`) nothing |
| The app's toasts | the results of what you did | built in |
| The app's sounds | while the app is open (on a PC, only in the window in use; a question that comes while none is has herdr's sound, the row above), one of its own for each: a Desk's question as it opens; a new item on a Desk's to-do list, but not the one you asked for with **Add to to-do**; on a phone, not on a PC, a Desk's reply as its turn ends (once a turn, however many posts; none for one you interrupted or one that failed); none for what was there when the app opened or reconnected; none until you have tapped or typed in it since it opened (the browser's rule); none for an agent's status, which herdr sounds itself | Settings → **General** → **Play sounds**, on each device (on by default) |
