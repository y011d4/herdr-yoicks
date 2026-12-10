#!/bin/sh
# Checks one Claude Code version from npm against yoicks's headless mode, with no account: the claudelive
# test in its fake mode (CLAUDE_LIVE_API=fake: tools/fakeapi answers as the model, a made-up login in a temp
# HOME), on that version's real binary.
#
#   sh scripts/claude-matrix.sh <version> [out-dir]      e.g. sh scripts/claude-matrix.sh 2.1.341
#
# The platform's package (@anthropic-ai/claude-code-<os>-<cpu>, ~150 MB) is downloaded once, checked against
# the registry's sha512 (dist.integrity), and only its `claude` kept, in ${XDG_CACHE_HOME:-~/.cache}/yoicks/claude/
# <version>/. The test runs offline (unshare -rn, loopback only) where user namespaces allow it, else with the
# network and Claude Code's nonessential traffic off. out-dir (default: a new temp dir) gets result.json
# ({version, ok, failed}) and test.txt (the PASS/FAIL lines and the fake API's requests). Needs go, curl, jq,
# openssl; exits 0 only when every item passed.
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

go test -c -tags claudelive -o "$work/app.test" ./internal/app
set -- "$work/app.test" -test.run '^TestClaudeLive$' -test.count=1 -test.v
if command -v unshare >/dev/null && command -v ip >/dev/null && unshare -rn true 2>/dev/null; then
	set -- unshare -rn sh -c 'ip link set lo up && exec "$@"' sh "$@" # a network of its own: loopback only
else
	echo "no user namespace here: running with the network (Claude Code's nonessential traffic off)"
fi
export PATH="$bindir:$PATH" CLAUDE_LIVE_API=fake CLAUDE_LIVE_OUT="$out/result.json"
cd "$root/internal/app"
status=0
"$@" >"$out/test.txt" 2>&1 || status=$?
grep -E '^(PASS|FAIL) |^--- ' "$out/test.txt" || true
cat "$out/result.json" 2>/dev/null && echo || echo "no result.json: see $out/test.txt"
echo "out: $out"
exit "$status"
