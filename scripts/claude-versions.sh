#!/bin/sh
# The supported list (internal/app/claude-versions.txt) weighed against a run of the Claude Code matrix
# (.github/workflows/claude-matrix.yml), the one PR that changes it, and the one issue that says what no PR does:
#
#   sh scripts/claude-versions.sh weigh <results.json> <last>       the advice, as JSON: {status, title, body, list, add, drop, failing}
#   sh scripts/claude-versions.sh pr <advice.json> <run-url>        opens, updates or closes the PR (git, gh); prints its link
#   sh scripts/claude-versions.sh issue <advice.json> <run-url>     opens, updates or closes the issue (gh)
#
# weigh: <results.json> is the summary job's ([{version, ok, failed}], each version checked), <last> the last 10
# published as a JSON list ([] when the versions were given by hand). The list should hold the last 10 that passed both
# checks, a Desk's and a worker's, and nothing older; one of the last 10 that failed is flagged, never dropped by it: kept
# when listed, not added when not, for someone to tell a break (in Yoicks or Claude Code) from the check's own failure.
# status: change (something to add, drop or flag), holds, or none (no advice: versions given by hand, one of the last 10
# with no verdict, or nothing to propose). body: markdown, the run summary's, the PR's and the issue's; list: the list it
# should hold (change, holds).
#
# pr and issue take the advice with its `results` (the run's table, markdown) added by the summary job, as data: every
# version in it must be one, or nothing is done. status none changes nothing.
#
# pr, with PR_TOKEN (a GitHub App's installation token: a PR made with GITHUB_TOKEN starts no workflow, so no CI): the one
# PR from bot/claude-versions into main, main's latest commit with the list the advice proposes (fakeclaude's default
# version its newest); the branch force-pushed when that list changes, the PR's title and body new each run; closed, its
# branch deleted, once main holds that list. Prints the open PR's link, or nothing. GH_REPO is the repository,
# GITHUB_SERVER_URL its host.
#
# issue, with GH_TOKEN (the workflow's own token): the one issue labelled claude-versions that GitHub Actions opened, which
# says what no PR says: a version failing while the list needs no change, or the change itself when no PR could be made,
# and why (PR_JOB, the pr job's result; APP, whether the App is configured). PR is the pr job's link: an open PR says it
# all. Closed once nothing is left to say.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
label=claude-versions
branch=bot/claude-versions
list_file=internal/app/claude-versions.txt
fake_file=tools/fakeclaude/main.go
docs=https://yoicks.y011d4.com/docs/en/development#claude-versions-app

# advice <file>: its status, after checking that each version in it is a version (it goes into a file, a sed expression)
advice() {
	jq -er 'if ([.list, .add, .drop, .failing] | map(. // []) | add | all(type == "string" and test("^[0-9]+\\.[0-9]+\\.[0-9]+$")))
		and (.status | IN("none", "holds", "change")) and (.status == "none" or (.list | length > 0)) then .status else false end' "$1" ||
		{ echo "not advice: $1" >&2 && exit 1; }
}

case ${1:-} in
weigh)
	listed=$(grep -vE '^(#|$)' "$root/$list_file")
	jq -n --slurpfile r "$2" --argjson last "$3" --arg listed "$listed" '
	def vsort: sort_by(split(".") | map(tonumber));
	def both($a; $b): $a - ($a - $b);
	def words: map("`" + . + "`") | join(", ");
	$r[0] as $r | ($listed | split("\n") | map(select(length > 0))) as $listed
	| ($r | map(select(.ok) | .version)) as $passed
	| ($r | map({key: .version, value: (.failed | map(gsub("[^A-Za-z0-9_:. -]"; "?") | .[0:60]))}) | from_entries) as $items
	| both($last; $r | map(select(.failed | index("no result") or (length > 0 and all(endswith(":incomplete")))) | .version)) as $nov
	| both($last; $passed) as $want | ($last - $passed) as $failing
	| ($want + both($failing; $listed) | unique | vsort) as $propose
	| ($propose - $listed | vsort) as $add | ($listed - $propose | vsort) as $drop | ($failing | vsort) as $failing
	| ([$last[] | $items[.] // []] | if length > 0 then reduce .[1:][] as $f (.[0]; both(.; $f)) else [] end) as $everywhere
	| if $last == [] then {status: "none", body: "Versions given by hand: only a run over the last 10 weighs the list."}
	elif $nov != [] then {status: "none", body: "No verdict for \($nov | vsort | join(" ")) (its job, or a check, stopped before telling): run again before weighing the list."}
	elif $propose == [] then {status: "none", body: "None of the last 10 passed, and none of them is listed: no list to propose."}
	elif $add + $drop + $failing == [] then {status: "holds", body: "It holds what it should, the last 10 versions that passed: \($want | join(" ")).", list: $propose}
	else {status: "change", list: $propose, add: $add, drop: $drop, failing: $failing,
		title: ("Claude Code versions: " + ([if $add != [] then "add \($add | join(" "))" else empty end,
			if $drop != [] then "drop \($drop | join(" "))" else empty end,
			if $failing != [] then "failing \($failing | join(" "))" else empty end] | join("; "))),
		body: ([
			"It should change, to the last 10 versions that passed, with a listed one that fails kept until someone looks:",
			"",
			($add[] | "- add \(.)"),
			($drop[] | "- drop \(.) (no longer among the last 10)"),
			($failing[] | "- \(.) failed \($items[.] | words): " + (. as $v | if any($listed[]; . == $v) then "listed, kept" else "not added" end)),
			(if $everywhere != [] then "- every one of the last 10 failed \($everywhere | words): the check itself (the fake API, a test, the runner) more likely than Claude Code" else empty end),
			"",
			"The list it should hold, oldest first:",
			"",
			"```",
			$propose[],
			"```"] | join("\n"))}
	end'
	;;
pr)
	a=$2 run=$3
	status=$(advice "$a")
	[ "$status" != none ] || exit 0
	: "${PR_TOKEN:?}" "${GH_REPO:?}"
	tmp=$(mktemp -d)
	trap 'rm -rf "$tmp"' EXIT
	work=$tmp/repo
	# git with PR_TOKEN as the password, from the environment: never in an argument, the config or the output
	g() {
		GIT_TERMINAL_PROMPT=0 git -C "$work" -c user.name='github-actions[bot]' \
			-c user.email='41898282+github-actions[bot]@users.noreply.github.com' -c credential.helper= \
			-c credential.helper='!f() { echo username=x-access-token; echo "password=$PR_TOKEN"; }; f' "$@"
	}
	remote=${GITHUB_SERVER_URL:-https://github.com}/$GH_REPO
	git -c init.defaultBranch=main init -q "$work"
	g fetch -q --depth 1 "$remote" main
	g checkout -q -B "$branch" FETCH_HEAD
	{ sed '/^[0-9]/d' "$work/$list_file"; jq -r '.list[]' "$a"; } >"$tmp/list" # its comments as they are
	cat "$tmp/list" >"$work/$list_file"
	newest=$(jq -r '.list[-1]' "$a")
	sed "s/^var defaultVersion = \".*\"\$/var defaultVersion = \"$newest\"/" "$work/$fake_file" >"$tmp/fake"
	cat "$tmp/fake" >"$work/$fake_file"
	grep -qxF "var defaultVersion = \"$newest\"" "$work/$fake_file" || { echo "no defaultVersion in $fake_file" >&2 && exit 1; }

	open=$(GH_TOKEN=$PR_TOKEN gh pr list --head "$branch" --base main --state open --json url,isCrossRepository \
		--jq '.[] | select(.isCrossRepository | not) | .url')
	if g diff --quiet; then
		if [ -n "$open" ]; then
			GH_TOKEN=$PR_TOKEN gh pr close "$open" --delete-branch --comment "main holds the list this PR proposed ([run]($run))." >&2
		fi
		exit 0
	fi
	title="chore: supported claude code versions$(jq -r '[((.add // []) | select(. != []) | "add " + join(" ")),
		((.drop // []) | select(. != []) | "drop " + join(" "))] | join("; ") | if . != "" then ", " + . else . end' "$a")"
	{
		echo "A [run of the Claude Code matrix]($run) weighed the supported list, \`$list_file\`: this PR makes it the list that run proposes, and fakeclaude's default version (\`$fake_file\`) its newest."
		echo
		jq -r '.body, "", (.results // empty)' "$a"
		echo
		echo "A failing version is flagged, never dropped by this PR: listed, it is kept; new, it isn't added. Its job (its log, its \`claude-<version>\` artifact) tells a break in Yoicks with that version from a failure of the check itself (run it again)."
		echo
		echo "The nightly run keeps this PR up to date: it force-pushes \`$branch\` when the proposed list changes (a commit added here by hand goes then) and closes the PR once main holds that list."
	} >"$tmp/body"
	# the same list pushed already: the branch as it is, only the title and body new
	if [ -z "$open" ] || ! g fetch -q --depth 1 "$remote" "$branch" || ! g diff --quiet FETCH_HEAD -- "$list_file" "$fake_file"; then
		g commit -qam "$title"
		g push -qf "$remote" "HEAD:refs/heads/$branch"
	fi
	if [ -n "$open" ]; then
		GH_TOKEN=$PR_TOKEN gh pr edit "$open" --title "$title" --body-file "$tmp/body" >&2
		echo "$open"
	else
		GH_TOKEN=$PR_TOKEN gh pr create --base main --head "$branch" --title "$title" --body-file "$tmp/body"
	fi
	;;
issue)
	a=$2 run=$3
	status=$(advice "$a")
	[ "$status" != none ] || exit 0
	# why the run made no PR, when it should have: the pr job skipped (a run not on main), failed, or without the App
	case ${PR_JOB:-}/${APP:-} in
	success/true) why= ;;
	success/*) why="the GitHub App that makes it isn't configured (the \`claude-versions\` environment's secrets \`CLAUDE_VERSIONS_APP_ID\` and \`CLAUDE_VERSIONS_APP_PRIVATE_KEY\`): [set it up]($docs)" ;;
	skipped/*) why="only a run on main, nightly or by hand, makes one" ;;
	*) why="its job (\`pr\`) failed: see the run" ;;
	esac
	open=$(gh issue list --label "$label" --state open --json number,author \
		--jq '.[] | select(.author.login == "app/github-actions") | .number')
	changes=$(jq '.add + .drop | length' "$a")
	failing=$(jq '.failing | length' "$a")
	if [ -n "${PR:-}" ]; then
		for n in $open; do
			gh issue close "$n" --comment "The PR $PR proposes the list now, failing versions included ([run]($run))."
		done
	elif [ "$failing" -gt 0 ] || { [ -n "$why" ] && [ "$changes" -gt 0 ]; }; then
		body=$(mktemp)
		trap 'rm -f "$body"' EXIT
		{
			# (an issue's body breaks its lines where they break: one line per paragraph)
			echo "A [run of the Claude Code matrix]($run) weighed the supported list, \`$list_file\`."
			echo
			jq -r '.body, "", (.results // empty)' "$a"
			echo
			if [ -n "$why" ] && [ "$changes" -gt 0 ]; then
				echo "**No PR**: $why. Until there is one, a PR that makes the list the one above closes this issue (\`Closes #<this issue>\`)."
			else
				echo "The list needs no change, so there is no PR: this issue only flags the failing versions."
			fi
			echo
			echo "A failing version's job (its log, its \`claude-<version>\` artifact) tells a break in Yoicks with that version from a failure of the check itself (run it again). The next run over the last 10 that has nothing more to say closes this issue."
		} >"$body"
		title=$(jq -r .title "$a")
		if [ -n "$open" ]; then
			# one issue: the oldest open one (gh lists the newest first)
			gh issue edit "$(echo "$open" | tail -n 1)" --title "$title" --body-file "$body"
		else
			gh label create "$label" --color c5def5 --description "The supported Claude Code versions should change (claude-matrix.yml)" --force
			gh issue create --title "$title" --label "$label" --body-file "$body"
		fi
	else
		for n in $open; do
			gh issue close "$n" --comment "Nothing left to say: the supported list holds what it should ([run]($run))."
		done
	fi
	;;
*) echo "usage: sh scripts/claude-versions.sh weigh <results.json> <last> | pr|issue <advice.json> <run-url>" >&2 && exit 2 ;;
esac
