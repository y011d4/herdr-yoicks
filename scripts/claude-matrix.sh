#!/bin/sh
# Checks one Claude Code version from npm against yoicks, with no account, on that version's real binary: the
# claudelive tests (tools/fakeapi answers as the model, a made-up login in a temp HOME): internal/app's
# TestClaudeLive in its fake mode (CLAUDE_LIVE_API=fake), a Desk's headless mode, and internal/question's
# TestClaudeTUI, a worker's question answered in the TUI (in a private tmux).
#
#   sh scripts/claude-matrix.sh <version> [out-dir]      e.g. sh scripts/claude-matrix.sh 2.1.341
#
# The platform's package (@anthropic-ai/claude-code-<os>-<cpu>, ~150 MB) is downloaded once, checked against
# the registry's sha512 (dist.integrity), and only its `claude` kept, in ${XDG_CACHE_HOME:-~/.cache}/yoicks/claude/
# <version>/. The tests run offline (unshare -rn, loopback only) where user namespaces allow it, else with the
# network and Claude Code's nonessential traffic off. out-dir (default: a new temp dir) gets result.json
# ({version, ok, failed}: the items as headless:<item> and tui:<item>), and per test headless|tui.json (its own
# verdict) and .txt (its PASS/FAIL lines, the fake API's requests, a failed TUI's last screen). Needs go, curl, jq,
# openssl, tmux; exits 0 only when every item passed.
set -eu

version=${1:-}
case $version in
'' | *[!0-9.]*) echo "usage: sh scripts/claude-matrix.sh <version> [out-dir]" >&2 && exit 2 ;;
esac
cd "$(dirname "$0")/.."
root=$(pwd -P)
out=${2:-$(mktemp -d)}
mkdir -p "$out"
out=$(cd "$out" && pwd -P)

case $(uname -s) in
Linux) os=linux ;;
Darwin) os=darwin ;;
*) echo "no Claude Code package for $(uname -s)" >&2 && exit 1 ;;
esac
case $(uname -m) in
x86_64 | amd64) cpu=x64 ;;
aarch64 | arm64) cpu=arm64 ;;
*) echo "no Claude Code package for $(uname -m)" >&2 && exit 1 ;;
esac
pkg=@anthropic-ai/claude-code-$os-$cpu
bindir=${XDG_CACHE_HOME:-$HOME/.cache}/yoicks/claude/$version
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

if [ ! -x "$bindir/claude" ]; then
	meta=$(curl -fsS "https://registry.npmjs.org/$(printf %s "$pkg" | sed 's|/|%2f|')/$version")
	tarball=$(printf %s "$meta" | jq -er .dist.tarball)
	integrity=$(printf %s "$meta" | jq -er .dist.integrity)
	t0=$(date +%s)
	curl -fsSL -o "$work/claude.tgz" "$tarball"
	got=sha512-$(openssl dgst -sha512 -binary "$work/claude.tgz" | openssl base64 -A)
	if [ "$got" != "$integrity" ]; then
		echo "$pkg@$version: the download's sha512 isn't the registry's ($got, not $integrity)" >&2
		exit 1
	fi
	mkdir -p "$work/x" "$bindir"
	tar -xzf "$work/claude.tgz" -C "$work/x" package/claude
	chmod 755 "$work/x/package/claude"
	mv "$work/x/package/claude" "$bindir/claude.part"
	mv "$bindir/claude.part" "$bindir/claude"
	echo "downloaded $pkg@$version in $(($(date +%s) - t0)) s"
fi

go test -c -tags claudelive -o "$work/" ./internal/app ./internal/question
offline=
if command -v unshare >/dev/null && command -v ip >/dev/null && unshare -rn ip link set lo up 2>/dev/null; then
	offline=1
else
	echo "no user namespace here: running with the network (Claude Code's nonessential traffic off)"
fi
export PATH="$bindir:$PATH" CLAUDE_LIVE_API=fake
status=0
# check <surface> <package> <test>: its test binary, in its package's dir, offline where it can be (a network of its
# own: loopback only); <surface>.txt gets its output, <surface>.json its {version, ok, failed}
check() {
	surface=$1 dir=$root/internal/$2
	set -- "$work/$2.test" -test.run "^$3\$" -test.count=1 -test.v
	[ -z "$offline" ] || set -- unshare -rn sh -c 'ip link set lo up && exec "$@"' sh "$@"
	(cd "$dir" && CLAUDE_LIVE_OUT="$out/$surface.json" "$@") >"$out/$surface.txt" 2>&1 || status=1
	[ -s "$out/$surface.json" ] || echo '{"ok":false,"failed":["incomplete"]}' >"$out/$surface.json"
	grep -E '^(PASS|FAIL) |^--- ' "$out/$surface.txt" | sed "s/^/$surface: /" || true
}
check headless app TestClaudeLive  # a Desk: claude -p through the bridge's headless runner
check tui question TestClaudeTUI   # a worker: its AskUserQuestion answered in the TUI, as the answer route does
jq -nc --arg v "$version" --slurpfile h "$out/headless.json" --slurpfile u "$out/tui.json" \
	'{version: $v, ok: ($h[0].ok and $u[0].ok), failed: (($h[0].failed | map("headless:" + .)) + ($u[0].failed | map("tui:" + .)))}' \
	>"$out/result.json"
cat "$out/result.json"
echo "out: $out"
exit "$status"
