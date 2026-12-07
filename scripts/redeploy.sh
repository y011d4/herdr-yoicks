#!/bin/sh
# Deploys or rolls back the running bridge: the binary of the checkout herdr links.
#
#   sh scripts/redeploy.sh main            fast-forward main to origin/main, rebuild, restart
#   sh scripts/redeploy.sh <ref>           switch to <ref> (detached), rebuild, restart: a rollback
#   sh scripts/redeploy.sh --force <ref>   either, without waiting for the Desks: an emergency
#
# Run it in the linked checkout (it refuses anywhere else, and while another one runs). It
# refuses before touching the bridge when the tree isn't clean, when herdr-plugin.toml would
# change (herdr caches the linked manifest: that switch is manual, the steps are printed), when
# local main has commits origin/main lacks, or (main only) when CI's run of the commit hasn't
# passed (it waits for one still going). Then it builds, the bridge running on: the commit's own
# build in a worktree of its own (in the lock dir), so neither the checkout nor bin/yoicks, which
# the stop action runs, changes before the stop; a failed build stops nothing. Last, right before
# the stop, it waits (≤REDEPLOY_IDLE_WAIT, 300 s) until no Desk is mid-turn, at a question,
# compacting or about to take a wake-up, as the restart would cut that turn short (it resumes and
# is told so); past that it gives up, stopping nothing. Any failure after the stop restores and
# starts the old binary, then exits non-zero: the bridge is never left down.
#
# A commit from before this script existed: run main's copy,
#   t=$(mktemp) && git show main:scripts/redeploy.sh > "$t" && sh "$t" main
#
# REDEPLOY_HERDR and REDEPLOY_GH (the herdr and gh commands), REDEPLOY_HEALTHZ (the bridge's
# /healthz URL, default http://127.0.0.1:8390/healthz; its state is beside it), REDEPLOY_HEALTHZ_WAIT
# (seconds, default 60) and REDEPLOY_POLL (seconds between looks at the Desks, default 1) exist for
# testing (scripts/redeploy_test.go) and a non-default port.
set -eu

# Run from a copy: git switch must not rewrite the running script.
if [ -z "${REDEPLOY_COPY:-}" ]; then
	if [ -f "$(dirname "$0")/../herdr-plugin.toml" ]; then cd "$(dirname "$0")/.."; fi
	copy=$(mktemp)
	cp "$0" "$copy"
	REDEPLOY_COPY=$copy exec sh "$copy" "$@"
fi

herdr=${REDEPLOY_HERDR:-herdr}
gh=${REDEPLOY_GH:-gh}
healthz=${REDEPLOY_HEALTHZ:-http://127.0.0.1:8390/healthz}
healthz_wait=${REDEPLOY_HEALTHZ_WAIT:-60}
idle_wait=${REDEPLOY_IDLE_WAIT:-300}
poll=${REDEPLOY_POLL:-1}
say() { echo "redeploy: $*" >&2; }
die() {
	say "$*"
	why=$* # what on_exit leaves for the bridge, after the stop
	exit 1
}

why=
lock=    # this run's lock dir, once taken; the build's worktree is in it
stopped= # set once the stop is invoked: from then on, a failure restarts the old binary
backup=  # the old bin/yoicks, kept until the new one is healthy
on_exit() {
	code=$?
	rm -f "$REDEPLOY_COPY"
	trap - EXIT
	if [ -n "$stopped" ]; then
		say "failed after stopping the bridge: starting the old binary again"
		# the bridge reads it as it starts and wakes a Desk with it, so the failure reaches the to-do list
		printf "deploy of %s (%s) failed after the bridge was stopped: %s; the bridge was started on its previous build again\n" \
			"$(git rev-parse --short "$target")" "$ref" "${why:-it exited with $code}" >"$state/deploy-failed" || true
		# the new binary may be up but unhealthy: stop it before putting the old one back
		action stop || true
		if [ -n "$backup" ] && [ -f "$backup" ]; then mv -f "$backup" bin/yoicks; fi
		if action start && healthy; then
			say "the old binary is running again (healthz ok); the checkout is at $(git rev-parse --short HEAD)"
		else
			say "the old binary did not come back: check $healthz and herdr plugin log list --plugin $id"
		fi
		code=1
	fi
	[ -z "$backup" ] || rm -f "$backup"
	if [ -n "$lock" ]; then
		rm -rf "$lock"
		git worktree prune
	fi
	exit "$code"
}
trap on_exit EXIT
trap 'exit 130' INT TERM HUP

force=
if [ "${1:-}" = --force ]; then
	force=1
	shift
fi
[ $# -eq 1 ] || die "usage: sh scripts/redeploy.sh [--force] <main|commit>"
ref=$1
for tool in git jq curl "$herdr"; do
	command -v "$tool" >/dev/null 2>&1 || die "needs $tool"
done
root=$(git rev-parse --show-toplevel 2>/dev/null) || die "run it in the plugin's checkout"
cd "$root"
id=$(awk -F'"' '/^\[/ { exit } /^id = / { print $2 }' herdr-plugin.toml) # the top-level id
[ -n "$id" ] || die "no plugin id in herdr-plugin.toml"
state=${XDG_STATE_HOME:-$HOME/.local/state}/herdr/plugins/$id # the bridge's state dir

# Only the checkout herdr links: a worktree or another clone has no bridge to redeploy.
linked=$("$herdr" plugin list --json --plugin "$id" |
	jq -r --arg id "$id" '.result.plugins[]? | select(.plugin_id == $id and .source.kind == "local") | .plugin_root') || linked=
if [ -z "$linked" ] || [ "$(cd "$linked" 2>/dev/null && pwd -P)" != "$(pwd -P)" ]; then
	die "herdr links $id to ${linked:-no local checkout}, not this checkout ($(pwd -P)): run it there"
fi
[ -x bin/yoicks ] || die "no bin/yoicks to fall back to: build it first (sh scripts/plugin-build.sh)"

# One at a time: another's build would share this checkout, its stop fall between this one's.
l=$(git rev-parse --absolute-git-dir)/yoicks-redeploy.lock
if ! mkdir "$l" 2>/dev/null; then
	pid=$(cat "$l/pid" 2>/dev/null) || pid=
	if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then die "another redeploy (pid $pid) is running: wait for it"; fi
	rm -rf "$l" # its run is gone (its build's worktree with it: pruned below)
	mkdir "$l" || die "can't take $l"
fi
lock=$l
echo $$ >"$lock/pid"

if [ "$ref" = main ]; then
	git fetch -q origin
	target=$(git rev-parse --verify --quiet 'origin/main^{commit}') || die "no origin/main"
	switch="git switch main && git merge --ff-only $target" # the commit CI checked, even if origin/main moves
	# The gate, before anything is built: CI's run of this very commit (ci.yml on its push to main,
	# e2e's Tier 1 included) passed. One still going is waited for (a few minutes); none yet,
	# a failed one, or a cancelled one (main moved on: run this again) refuses. A rollback skips it.
	command -v "$gh" >/dev/null 2>&1 || die "needs $gh (CI's run of the commit is the deploy gate)"
	short=$(git rev-parse --short "$target")
	run=$("$gh" run list --workflow ci.yml --commit "$target" --limit 1 --json databaseId -q '.[0].databaseId') ||
		die "gh run list failed: can't see CI's run of $short"
	[ -n "$run" ] || die "no CI run of $short yet: try again in a moment"
	say "waiting for CI run $run of $short"
	"$gh" run watch "$run" --exit-status >/dev/null 2>&1 || die "CI run $run of $short didn't pass: not deploying (gh run view $run)"
	# this and the clean tree below come after the wait
	if git show-ref --verify --quiet refs/heads/main && ! git merge-base --is-ancestor refs/heads/main "$target"; then
		die "local main has commits $short lacks: it can't fast-forward"
	fi
else
	target=$(git rev-parse --verify --quiet "$ref^{commit}") || die "can't resolve $ref (git fetch first?)"
	switch="git switch --detach $target"
fi

# A clean tree: nothing uncommitted may end up in the build. git status leaves out
# ignored files, so build output passes, but a changed or new .gitignore doesn't (nor one
# that ignores itself, listed separately): the cleanup below goes by the .gitignore files,
# and one of those could make it take someone's file for build output.
dirty() { git status --porcelain && git ls-files --others -- ':(glob)**/.gitignore'; }
changes=$(dirty)
[ -z "$changes" ] || die "the checkout has uncommitted or untracked files (a .gitignore too): commit or remove them first
$changes"
# Then the build output goes: what the .gitignore files ignore among web/*.js (tsc's
# output, before Vite) and web/dist (since); not a personal ignore (core.excludesFile,
# .git/info/exclude).
git ls-files -z --others --ignored --exclude-per-directory=.gitignore --directory -- ':(glob)web/*.js' web/dist |
	xargs -0 rm -rf --

if ! git diff --quiet HEAD "$target" -- herdr-plugin.toml; then
	die "herdr-plugin.toml differs between HEAD and $ref. herdr caches the linked manifest, so this
switch is by hand, in this order:
  herdr plugin action invoke $id.stop      # wait until it has finished
  $switch
  sh scripts/plugin-build.sh source
  herdr plugin link .
  herdr plugin action invoke <the new id>.start
  curl -s $healthz                         # expect {\"ok\":true,\"herdrConnected\":true}
When the plugin id changes, so do its state dir and token
(~/.local/state/herdr/plugins/<id>): log the phone in again from bin/yoicks qr (the connect pane)."
fi

# action <stop|start> invokes it and waits (≤120s) for its log to finish; true if it succeeded.
action() {
	log=$("$herdr" plugin action invoke "$id.$1" | jq -r '[.. | objects | .log_id? | strings][0] // empty') || return 1
	[ -n "$log" ] || return 1
	i=0
	while [ $i -lt 120 ]; do
		status=$("$herdr" plugin log list --plugin "$id" |
			jq -r --arg l "$log" '.result.logs[]? | select(.log_id == $l) | .status') || status=
		case $status in
		running | "") ;;
		succeeded) return 0 ;;
		*)
			say "$id.$1 ended $status"
			return 1
			;;
		esac
		sleep 1
		i=$((i + 1))
	done
	say "$id.$1 still running after 120s"
	return 1
}

# healthy polls /healthz (≤REDEPLOY_HEALTHZ_WAIT, 60s) until the bridge is up and connected to herdr.
healthy() {
	i=0
	while [ $i -lt "$healthz_wait" ]; do
		if curl -fsS --max-time 2 "$healthz" 2>/dev/null | jq -e '.ok == true and .herdrConnected == true' >/dev/null 2>&1; then
			return 0
		fi
		sleep 1
		i=$((i + 1))
	done
	return 1
}

# The build, with the bridge running on: the commit's own (its plugin-build.sh, whichever it is),
# in a worktree of its own inside the lock, so neither the checkout nor bin/yoicks changes before
# the stop (bin/yoicks is what the stop action runs).
work=$lock/build
git worktree prune # one a run that is gone left
git worktree add -q --detach "$work" "$target"
say "building $ref ($(git rev-parse --short "$target"))"
(cd "$work" && sh scripts/plugin-build.sh source) || die "the build failed: nothing was stopped"
[ -x "$work/bin/yoicks" ] || die "the build made no bin/yoicks: nothing was stopped"
# what Settings → App version shows with it, from this build (not whatever web/dist the checkout has then)
if [ -f "$work/web/dist/sw.js" ]; then
	build=$(basename "$work"/web/dist/assets/index-*.js .js)
	build=${build#index-}
	cache=$(sed -n 's/^const CACHE_VERSION = "\([^"]*\)";$/\1/p' "$work/web/dist/sw.js")
else # before the Vite build: hand-bumped constants
	build=$(sed -n "s/^const BUILD = '\([^']*\)';$/\1/p" "$work/web/src/app.ts")
	cache=$(sed -n "s/^const CACHE_VERSION = '\([^']*\)';$/\1/p" "$work/web/src/sw.ts")
fi
backup=$(mktemp bin/.yoicks.old.XXXXXX)
cp -p bin/yoicks "$backup"

# busy says what the restart would cut short, "" for nothing: a Desk's turn, its question, its
# compaction, or a wake-up about to start a turn. Wake-ups go 3 s after they come, so none queued
# at this look means none starts before the stop; one that comes after it is saved and goes after
# the restart. A bridge not answering has no Desk running. The token comes from its state dir
# and goes to curl on stdin, never on a command line (printf is a builtin).
token_file=$state/token
busy() {
	curl -fsS --max-time 2 "$healthz" >/dev/null 2>&1 || return 0
	if [ ! -r "$token_file" ]; then
		echo "the Desks can't be read (no $token_file)"
		return 0
	fi
	st=$(printf 'Authorization: Bearer %s\n' "$(cat "$token_file")" |
		curl -fsS --max-time 2 -H @- "${healthz%/healthz}/api/state" 2>/dev/null) || {
		echo "the Desks can't be read (GET /api/state failed)"
		return 0
	}
	printf '%s' "$st" | jq -r '[.orchestrators[]? | .name as $n | .headless // {} |
		if .status == "working" then "\($n) is working"
		elif .status == "blocked" or .pending != null then "\($n) is at a question"
		elif .compact.state == "running" then "\($n) is compacting"
		elif (.queued // 0) > 0 then "\($n) has a wake-up queued"
		else empty end] | join(", ")' 2>/dev/null || echo "the Desks can't be read (not the state)"
}
# Then the Desks, right before the stop, with nothing between: free on two looks in a row, since a
# message written mid-turn starts its own turn right as that one ends, which reads done meanwhile.
if [ -n "$force" ]; then
	b=$(busy)
	[ -z "$b" ] || say "--force: not waiting ($b): the restart interrupts it (each resumes and is told so)"
else
	began=$(date +%s) free=0 told=
	while :; do
		b=$(busy)
		if [ -z "$b" ]; then
			free=$((free + 1))
			[ $free -lt 2 ] || break
		else
			free=0
			[ $(($(date +%s) - began)) -lt "$idle_wait" ] ||
				die "after ${idle_wait}s, still: $b. Not stopping the bridge: run it again once the Desks are free, or with --force to interrupt them (each resumes and is told so)"
			[ "$b" = "$told" ] || say "waiting: $b"
			told=$b
		fi
		sleep "$poll"
	done
fi

stopped=1
say "stopping $id"
action stop
say "switching to $ref ($(git rev-parse --short "$target"))"
sh -c "$switch" >/dev/null
# exactly the commit built, clean: a main moved past it would merge as "Already up to date", and
# git switch carries an edit made since the clean-tree check along
[ "$(git rev-parse HEAD)" = "$target" ] && [ -z "$(dirty)" ] ||
	die "the checkout isn't a clean $(git rev-parse --short "$target") (at $(git rev-parse --short HEAD)): something moved it"
mv -f "$work/bin/yoicks" bin/yoicks
[ -e web/dist ] || [ ! -d "$work/web/dist" ] || mv "$work/web/dist" web/dist # the build's, as before
say "starting $id"
action start
healthy || die "$healthz not ok within ${healthz_wait}s"
stopped=

say "running $(git rev-parse --short HEAD): $(git log -1 --format=%s)"
echo "BUILD $build"
echo "CACHE $cache"
