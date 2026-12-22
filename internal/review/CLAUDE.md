# internal/review

A diff review in crit (github.com/tomasz-tomczyk/crit), only where `crit` is on PATH at the bridge's start (state
`crit`), over model, account, fsx and gitx, its own `Logf`: `review.go` (`Reviews`: `New`, `Open`, `Views`, `Dismiss`,
`StopAll`; its rounds; its header tells the whole flow), `job.go` (`Job`, `PRJob`), `messages.go` (pure: a round's
message), `proxy.go` (`Serve`: its page) and `worktree.go` (a PR's review worktree). The routes are internal/app's
`crit.go` (`critTarget`, `deliverReview`, `promptTurn`, `critOrphaned`); the web's side is `web/src/review/Review.tsx`
(its header; one no one took: `chat/DeskBar.tsx`'s `UndeliveredReview`; `sw.ts` passes `/crit/` through). What the user
sees: `site/docs/en/guide/app.md#crit`; the routes: `reference/api.md#crit`; the security model:
`reference/security.md#crit`.

## Why it is done this way (checked live; don't rediscover)

- **Not `crit --pr`**: its daemon resolves the PR once, its next round only connects, `POST /api/focus` (its stack
  picker's) moves it but leaves the comments where they were but for a search of their text, and `--range` keys the
  comments by both commits (all hidden once moved); checked on 0.23.2. So a PR's review is `crit --no-open` in a
  checkout as an agent's is (a stacked PR's with `--base-branch` its base, `Job.Base`, not in its key): the one on the
  PR's branch first (`PRJob`), else a worktree of the bridge's (`reviewWorktree`), moved to the branch's latest commit
  (`moveReview`, `reviewTip`) before each next round and once a `comments-changed` on crit's event stream has settled
  (`followComments`: a worker's `crit comment` reply from any dir, or the user's own comment; never for a daemon it
  joined). crit re-reads a checkout at each round and as its page loads (it redraws a page's code only then: its
  `comments-changed` refetches comments alone) and moves the comments by its diff.
- **The review worktree** (`worktree.go`): `<checkout>-wt-review-<n>`, made with `git worktree add --lock --reason
  <owner>` (`Reviews`' `owner`, of its state dir: a preview bridge's isn't production's). It takes again only one a
  review of this bridge left (`ownWorktree`: that lock, clean, detached, at its top, of that repository); anything else
  there (a symlink, the user's, another bridge's) refuses it untouched. One PR's at a time (`wtBusy`: one still ending
  refuses a new start); released at its end (`releaseWorktree`), never with changes nor where the review only joined a
  daemon. git is cut short with a SIGTERM (`gitx.Run`), on which it removes its locks.
- **One review per checkout** (`byKey`, a PR's by its url; another pane's or item's is a 409 `review_open`), as a second
  crit there would only join it; one whose pane has no agent or whose PR left its Desk's to-do list (`critOrphaned`)
  gives way (`GiveWay`). A daemon it joined (the agent's own `crit`) is never stopped and nothing is handed over: its
  own crit gets the review.
- **Where crit listens and keeps its reviews** (`critEnv`, `critOutput`): crit takes a checkout's `.crit.config.json`
  port and output over the user's own, unasked, so a PR's would choose them (checked live, `user_config`,
  `project_config`): `CRIT_PORT=0`, and `--output <state>/crit` only when that file has an output (or can't be read as
  having none); else crit keeps them where it chooses. Looked at again at each client's start, a restart's too: the
  repository never chooses (a review then started again in another folder starts afresh there).
- **Rounds**, as crit's own agent loop (its `/crit` skill; 0.23.2 and 0.25.1): with comments open at Finish, crit's
  daemon stays and the bridge hands them over (`crit comments --json`, `critMessage`), then runs crit's next_command
  on the same locked thread (Pdeathsig). Trap: a daemon gone before the Finish ends its client with 0 too, so a round
  with comments open is stderr `approved: false` and the daemon still answering.
- **A crash restarts crit as the review first started** (`rv.args`, its `--output` with it; `critRestarts` times at
  most): crit keeps the review by session, its comments with it, and the page goes to the port and pid that start says
  (`follow`). Never crit's own restart of the session (its next_command's `Restarted`, on a daemon gone since the
  look): it keeps no `--output` that is crit's own folder, so a checkout's `.crit.config.json` would choose where the
  review is kept (and it fails, `no review found`, for one in another folder: 0.25.1); `follow` ends the review on
  one. While the daemon it knows is gone (its pid, `live`; one it joined: as long as the review runs) nothing is
  proxied, a 503: whatever answers on its old port, which another local account can take, isn't its crit. Checked on
  0.23.2 and 0.25.1 (`crash_restart`).
- **The round's message** (`critMessage`, `critNext`, `critApproved`) and the root CLAUDE.md's crit rule say the same
  (each comment answered with `crit comment --session <it> --reply-to <id>`, resolving left to the user, never `crit`,
  `crit share` or `crit push`; the fixes committed on the branch, unpushed until the Approve, which is the go-ahead to
  push `pushBranch`'s branch, `shellWord`-quoted): change them together. The message's own cases (`critNext`): a fork's
  PR's fixes are pushed before the answer; on origin's default branch or a detached HEAD, committed or not, no push.
- **Its log lines** (`critLogf`) carry their time, which bridge.log's other lines don't, and its start's crit session,
  port and daemon pid (or that it joined one), so a review id can be traced to crit's daemon; never a comment's text.

## Its page (`proxy.go`)

Served under `/crit/<id>/` (`Serve`, before the static files) to its cookie, traded for the POST's one-time code (the
cookie's attributes and why: `Serve`'s comments; the model: security.md#crit). Traps:

- Host rewritten to crit's (its DNS-rebinding check); our cookie and the bearer dropped; `/api/share*`, `/api/auth/*`
  and `/api/shutdown` refused, matched on the decoded, cleaned path.
- `critShim` goes first in its page's `<head>`, as crit's UI fetches `/api/…` from the root (fetch, XHR, EventSource);
  an `<img>` it writes with a root path isn't covered. `critHeadBar` after it (`/crit/<id>/.yoicks/head` and
  `.yoicks/refresh`: neither counts as the page's activity for the idle stop).
- The page shares the app's origin, beside the token in localStorage (it can't have one of its own: no other origin
  reaches the phone, tailscale serve gives one), so it gets `critPagePolicy`: only crit's own scripts run (`'self'`
  and its page's inline scripts as it started, by hash, read once at the start: `pagePolicy`, `rv.policy`, so a page
  that comes later with others, another listener on its port or a crit since changed, runs none of them). What crit
  serves of a repository is never a script type; any other response opened as a page, and the bridge's own answers
  here, are `sandbox`ed. Its `img-src`: GitHub's alone (`critPagePolicy`'s comment). crit 0.23.2 passes an `https?:`
  image src as it is (its `rules.image`, `rewriteImageSrcs`, the PR panel's `pr_body`: what to look at on a crit
  upgrade); from 0.24.0 the click-to-load placeholder of an image from another host is a frame, `/remote-image` from
  the root, which isn't proxied.
- Every answer keeps its caller's headers (the app's `httpapi.Secure`), crit's too: the proxy drops crit's values of
  those (`callerHeaders`, in the request's context: review can't import the transport). The app's CSP is taken off,
  not kept beside: the proxy adds crit's headers to the answer's, and two CSPs both apply.
- Its event stream has no read deadline (ServeHTTP's 5 min would cut it).

## Tests

- Tests run the test binary as a fake crit (`tools/fakecrit`, which review's and app's tests call from their `init`).
- **The real crit** only in `crit_live_test.go` (`//go:build critlive`; CI only vets it; its header lists the items):
  `go test -tags critlive -count=1 -run TestCritLive -v ./internal/review`. Run it when crit changes.
