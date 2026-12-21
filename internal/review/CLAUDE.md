# internal/review

A diff review in crit, over model, account, fsx and gitx, its own `Logf`: `review.go` (`Reviews`: `New`, `Open`,
`Views`, `Dismiss`, `StopAll`; its rounds), `job.go` (`Job`, `PRJob`), `messages.go` (pure: a round's message),
`proxy.go` (`Serve`: its page) and `worktree.go` (a PR's review worktree).

- A diff review in crit (internal/app's `crit.go`: the routes, `critTarget`, `deliverReview`)
  (github.com/tomasz-tomczyk/crit), only where `crit` is on PATH at the bridge's start
  (state `crit`): `POST /api/crit {paneId}` (`crit --no-open` in the agent's checkout, `gitx.Top` of its launch cwd) or
  `{desk, url}` (a to-do's github.com PR: in a checkout of its repo among herdr's
  workspaces, `PRJob`'s `checkoutsOf`, by its origin's last two parts, the one on the PR's branch first, `prRefs` (gh: its two
  branches, a fork's never on one here), with `crit --no-open` as an agent's (a stacked PR's with `--base-branch` its base,
  `Job.Base`, not in its key); with none on it (two stacked PRs in one worktree), a worktree of the bridge's,
  `reviewWorktree`: `<checkout>-wt-review-<n>` next to the first checkout (`reviewWorktreeDir`), made at the start with
  `git worktree add --lock --reason <owner>` (`Reviews.owner`, of its state dir: a preview bridge's isn't
  production's), or one a review of this bridge left taken (`ownWorktree`: that lock, clean, detached, at its top, of that
  repository; anything else there, a symlink, the user's, another bridge's, refuses it untouched; one whose dir was
  deleted by hand, still in git's list under that lock, has its entry removed first); one PR's at a time
  (`wtBusy`: one still ending refuses a new start); detached at the branch's latest commit, `reviewTip`: `gitx.NewerRef`, after
  `git fetch --no-write-fetch-head origin +refs/heads/<b>:refs/remotes/origin/<b>` (a single-branch clone's too), the
  local branch where it has origin's (a worker's unpushed commits), else origin's (behind or apart: a stale branch of that
  name, a PR rebased elsewhere); a fork's `refs/pull/<n>/head`; reviewed against the PR's base as `gitx.NewerRef` gives it;
  released at its end (`releaseWorktree`, after a move on its way: unlocked and removed, never with changes nor where the
  review only joined a daemon). git is cut short with a SIGTERM (`gitx.Run`), on which it removes its locks. `moveReview` moves it to the
  branch's latest commit (its checkout never cut short) before each next round and once a `comments-changed` on crit's
  event stream has settled (`followComments`, `settle`: a worker's `crit comment` reply, from any dir, or the user's own
  comment; never for a daemon it joined), and crit, which re-reads a checkout at each round and as its page loads (it
  redraws a page's code only then: its `comments-changed` refetches comments alone), moves the comments by its diff. Its page
  shows the commit it shows, `critHeadBar` after the shim, from the proxy's own `/crit/<id>/.yoicks/head` (`heads`: the
  commit crit last read, `noteServed`, at its start, each round and its page's GET /, and `reviewTip`, looked up once a
  minute, `look`), orange while the branch has a later one, with Show the latest, `POST …/.yoicks/refresh` (`moveReview`,
  then a reload); neither counts as the page's activity for the idle stop. Not `crit --pr`: its
  daemon resolves the PR once, its next round only connects, `POST /api/focus` (its stack picker's) moves it but leaves the
  comments where they were but for a search of their text, and `--range` keys the comments by both commits (all hidden
  once moved); all checked live on 0.23.2, review's `crit_live_test.go`, `-tags critlive`. The round's message says to commit on
  the branch, unpushed (a fork's: push), `critNext`; its Approve pushes that branch), or the one running for the same (`byKey`, a PR's by its url, `PRJob`'s `running`; one of that checkout for another pane or item is a 409 `review_open`: one
  review per checkout, as a second crit there would only join it; one whose pane has no agent or whose PR left its Desk's
  to-do list, `critOrphaned`, gives way, `GiveWay`, to the new one). It runs under the pane's
  (the Desk's) account (`account.Env`), refused where `account.OfDir` says another, with none of crit's own `CRIT_*`
  (loopback, any free port: `CRIT_PORT=0`, no public or share url, no update or integration check) and no
  `--output` (`critOutput`, at each client's start): crit keeps its reviews where it chooses (the user's own config's
  output, else its own folder, whatever its version and layout), unless the checkout's `.crit.config.json` has an
  output (any key encoding/json matches to it, any value: with a bad port crit re-encodes the file, sorted, and another
  spelling's may win) or can't be read as having none (not a regular file, never read then; over 1 MiB; not a JSON
  object): then `--output <state>/crit` (`Reviews.output`), as crit takes a checkout's
  `.crit.config.json` port and output over the user's own unasked, so a PR's would choose them (checked live, `user_config`,
  `project_config`). Looked at again at each client's start, a restart's too: a commit since (a PR's, moved into its
  worktree) may have set one, and the repository never chooses (a review then started again in another folder starts
  afresh there). A project's hooks and
  prompts crit gates itself: its Finish is a 403 until a choice in its "Trust project prompts?" dialog (Use Crit defaults
  ignores them), kept per folder (a PR's review worktree: per PR). crit's first stderr line says where it listens
  and whether it `Started` a daemon (its pid) or joined one (`critStartRe`: a whole line, never one inside another; `Restarted`:
  crit's own restart of a session, below). Its page is proxied under `/crit/<id>/`
  (review's `Serve`, before the static files): Host rewritten to crit's (its DNS-rebinding check), our cookie and the
  bearer dropped, `/api/share*`, `/api/auth/*` and `/api/shutdown` refused, and `critShim` put first in its page's
  `<head>`, as crit's UI fetches `/api/…` from the root (fetch, XHR, EventSource; an `<img>` it writes with a root path
  isn't covered). The app opens it in a tab of its own, which can't carry the bearer (and an installed app's tab may be the
  browser's, another cookie jar): the POST answers `{id, open}`, `open` the page with a one-time code (`rv.Code`, two
  minutes, used once), which the tab's first GET trades for a cookie (`yoicks_crit`, HttpOnly, SameSite=Lax: that GET
  may come as a cross-site navigation, Path `/crit/<id>/`, Secure where the tab came over https: TLS or `X-Forwarded-Proto`,
  tailscale serve's; not over plain http, where a browser wouldn't send it back) and a 303 to the page without it (the link loaded again with that cookie, as a phone may hand it from one window to
  another, gets the 303 alone: the cookie gives no more than it already did). The page shares the app's origin, beside the token in
  localStorage (no other origin reaches the phone: tailscale serve gives one), so it is served with `critPagePolicy`, a
  CSP where only crit's own scripts run (`'self'`, and the inline scripts and the shim of crit's page as it started, by
  hash: `pagePolicy`, read once at the start, `rv.policy`, so a page that comes later with others, another listener on its
  port or a crit since changed, runs none of them; no other inline script, handler or `javascript:` url); what crit serves of a repository (`/files/`, `/api/`) is never a script type
  (one naming a script, javascript, ecmascript…, or none: text/plain, nosniff), and any other response opened as a page is `sandbox`ed. Every
answer under `/crit/` keeps its caller's headers (the app's `httpapi.Secure`: `nosniff`, `Referrer-Policy: no-referrer`),
crit's too: the proxy drops crit's values of those the answer already has (`callerHeaders`, in the request's context:
review can't import the transport); the CSP alone is the review's, `sandbox` on the bridge's own answers here (its head,
refusals, the code's trade, the 503 while its daemon is gone, the proxy's 502 once crit is gone), taken off before the proxy, where crit's get theirs. Its `img-src` takes other sites' images from GitHub alone (`https://github.com`,
`https://*.githubusercontent.com`: both ends of a blob's `?raw=true` and an attachment's redirect): crit 0.23.2 shows a
Markdown file's, a comment's and the PR description's images as written (its `rules.image`, `rewriteImageSrcs`, the PR
panel's `pr_body`: an `https?:` src passes as it is); from 0.24.0 only its own `remote_images` hosts' (the user's global
config), a click-to-load placeholder for the others (its frame, `/remote-image` from the root, isn't proxied), and any other site would see the reviewer's IP; GitHub sees
it, not the page's address. The app's CSP is taken off, not
kept beside: the proxy adds crit's headers to the answer's, and two CSPs both apply. Its event stream has no read
  deadline (ServeHTTP's 5 min would cut it); the refused routes are matched on the decoded, cleaned path. A start
  waits for crit's `/api/session` (a PR's fetch) and fails with crit's last line if crit ends meanwhile. It goes in
  rounds, as crit's own agent loop (its `/crit` skill; checked live on crit 0.23.2 and 0.25.1): a round's `crit` client ends at Finish
  Review with 0; with comments open (stderr `approved: false`, and the daemon still answering: a daemon gone before the
  Finish ends its client with 0 too) crit's daemon stays, its page "waiting for your agent" (`nextRound`): the open
  comments are read with `crit comments --json --session <its session>`, crit's handoff for agents, and `deliverReview`
  sends them, `critMessage` (each with its id and replies, then: answer each with `crit comment --session <it>
  --reply-to <id>`, which reaches the daemon from any dir while it runs, never in the chat; leave resolving; never run
  `crit`, `crit share` or `crit push`; `critNext`: in a checkout on a branch the Approve pushes, commit the fixes before
  answering, the hash in the answer, no push till then, as crit's page opens on its Branch scope, the branch's commits
  alone, unless the user picks another; on origin's default branch or a detached HEAD crit has no Branch scope and opens
  on All, so committed or not, and no push, checked live on crit 0.23.2),
  by herdr's agent.prompt (which refuses an agent at a dialog) to the pane the
  review was started on; a PR's to its to-do item's worker by name, else its running Desk's `Send`; an agent only of the
  review's account (`worker.OwnPane`). An agent's comes back once its turn on it has ended (`promptTurn`: agent.prompt's
  edge wait until done/idle on `herdr.Client.Wait`; a stall, `worker.TakeUp`; no answer after it went out, `herdr.ErrNoAnswer`, as herdr
  restarts: the agent looked at, taken if working, at a question or past the completion read before), a Desk's at once (no shell: a worker answers);
  then the bridge runs crit's next_command, `crit --session <it> --no-open`, while its daemon lives (`live`) (round-complete:
  the page shows the new round, threads carried forward with their replies), on the same locked thread (Pdeathsig). Its
  daemon gone (a crash: mid-round crit's client ends with 1, `crashed`; or during the agent's turn) has crit started again
  as the review first was (`rv.args`, its `--output` with it; `critRestarts` times at most): crit keeps the review by
  session, its comments with it, and the page goes to the port and pid that start says (`follow`), once reloaded;
  `followComments` listens there again. Never crit's own restart of the session (its next_command's `Restarted`, on a
  daemon gone since the look), which keeps no `--output` that is crit's own folder, so a checkout's `.crit.config.json` would choose where the review
  is kept (and fails, `no review found`, for one in another folder: 0.25.1): `follow` ends the review on one. While the daemon it knows is gone (its pid, `live`; one it joined: as long as
  the review runs), nothing is proxied, a 503: whatever answers on its old port, which another local account can take, isn't
  its crit. All checked live on 0.23.2 and 0.25.1 (`crash_restart`). One no one takes is
  `undelivered` (an id of its own: the review runs on, its next round at once), in the State and
  `<state>/crit-undelivered.json`, until `DELETE /api/crit/<id>` dismisses
  it. It ends at an Approve (`approved: true`: crit's client stops its daemon itself; the agent is told, `critApproved`,
  and where `pushBranch` gives the checkout's branch (a review worktree's: its PR's, not a fork's), not origin's default or
  a detached HEAD, that is
  the go-ahead, unasked: commit what is left, `git push origin <branch>` (quoted where a shell wouldn't take it as it is: `shellWord`), report the hash; no merge, force push or other
  branch or remote), at Stop
  (`DELETE /api/crit/<id>` on one running: its `ctx` cancelled, between rounds too, nothing sent), after `critIdle` (15
  min) with no request in flight (an open page's event stream is one), and at the bridge's stop or restart (`StopAll`);
  `ended` then tells the daemon it started (the latest, after a crash) `/api/shutdown?pid=`, as `crit stop` does; one it joined is
  never stopped, nor hands anything over: its own crit gets the review. Its lines in bridge.log (`critLogf`) carry their
  time, which the log's other lines don't, and its start's its crit session, port and daemon pid (or that it joined one),
  so a review id can be traced to crit's daemon. State
  `critReviews`: those running, then those no one took (one of no configured Desk shows on the first one). The web: `review/Review.tsx` (`openReview`: the tab opened in the
  tap, then sent to `open` once the POST answers; a pop-up blocker's: the link opened then, else a toast), from an agent
  row's menu, a pane's ⋮ (`AgentMenu`'s `paneId`) and a PR to-do item's menu, which while one runs show `ReviewMark` and
  Open review / Stop review; one no one took is on its Desk's warnings (`chat/DeskBar.tsx`'s `UndeliveredReview`: Copy, Show,
  Dismiss); `sw.ts` passes `/crit/` through. Tests run the test binary as a fake crit (`tools/fakecrit`, which review's and app's tests call from their `init`).
- **The real crit** only in `crit_live_test.go` (`//go:build critlive`; CI only vets it): `go test -tags critlive
  -count=1 -run TestCritLive -v ./internal/review` runs the `crit` on PATH through `Reviews` on a throwaway repository
  with a bare origin of its own, two stacked PRs worked on in one worktree, a stub `gh`, a throwaway HOME without
  `~/.crit` (empty `XDG_*`) and state dir, the worker being the test inside the handover, and prints `PASS|FAIL <item> <detail>`: a review worktree
  moved to the worker's unpushed commit at its reply and the comments moved by crit's diff, kept so at the next round,
  origin's commit when ahead, the page bar's `heads` and its button on a push mid-round, the worktree gone at the end, the review kept
  where crit chooses and no `~/.crit` made (crit 0.25.0 on: its XDG state folder), a checkout's commit at its next round, kept
  where the user's own config says, each stacked PR its own diff, a checkout's `.crit.config.json` port and output unused
  (the review in the bridge's folder), and a daemon killed mid-round started again there, its comment kept and that output
  still unused. Run it when crit changes.
