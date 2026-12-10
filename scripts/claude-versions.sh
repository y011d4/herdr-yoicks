#!/bin/sh
# The supported list (internal/app/claude-versions.txt) weighed against a run of the Claude Code matrix
# (.github/workflows/claude-matrix.yml), and the one GitHub issue that says when it should change:
#
#   sh scripts/claude-versions.sh weigh <results.json> <last>       the advice, as JSON: {status, title, body}
#   sh scripts/claude-versions.sh issue <advice.json> <run-url>     opens, updates or closes the issue (gh)
#
# weigh: <results.json> is the summary job's ([{version, ok, failed}], each version checked), <last> the last 10
# published as a JSON list ([] when the versions were given by hand). The list should hold the last 10 that passed both
# checks, a Desk's and a worker's, and nothing older; one of the last 10 that failed is flagged, never dropped by it: kept
# when listed, not added when not, for someone to tell a break (in Yoicks or Claude Code) from the check's own failure.
# status: change (something to add, drop or flag), holds, or none (no advice: versions given by hand, one of the last 10
# with no verdict, or nothing to propose). body: markdown, the run summary's and the issue's.
#
# issue: the open issue labelled claude-versions that GitHub Actions opened (gh, GH_TOKEN; GH_REPO the repository):
# on change, edited (title and body) or, with none open, opened; on holds, closed; on none, left as it is. Its title is
# the change in one line, which the Claude Code versions schedule template's check prints for a Desk.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
label=claude-versions

case ${1:-} in
weigh)
	listed=$(grep -vE '^(#|$)' "$root/internal/app/claude-versions.txt")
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
	elif $add + $drop + $failing == [] then {status: "holds", body: "It holds what it should, the last 10 versions that passed: \($want | join(" "))."}
	else {status: "change",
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
issue)
	status=$(jq -r .status "$2")
	open=$(gh issue list --label "$label" --state open --json number,author \
		--jq '.[] | select(.author.login == "app/github-actions") | .number')
	case $status in
	change)
		body=$(mktemp)
		trap 'rm -f "$body"' EXIT
		{
			# (an issue's body breaks its lines where they break: one line per paragraph)
			echo "A [run of the Claude Code matrix]($3) weighed the supported list, \`internal/app/claude-versions.txt\`."
			echo
			jq -r .body "$2"
			echo
			echo "A PR that makes the list the one above closes this issue (\`Closes #<this issue>\`); so does the next run over the last 10 once the list holds what it should."
			echo
			echo "A failing version's job (its log, its \`claude-<version>\` artifact) tells a break in Yoicks with that version from a failure of the check itself (run it again)."
		} >"$body"
		title=$(jq -r .title "$2")
		if [ -n "$open" ]; then
			# one issue: the oldest open one (gh lists the newest first)
			gh issue edit "$(echo "$open" | tail -n 1)" --title "$title" --body-file "$body"
		else
			gh label create "$label" --color c5def5 --description "The supported Claude Code versions should change (claude-matrix.yml)" --force
			gh issue create --title "$title" --label "$label" --body-file "$body"
		fi
		;;
	holds)
		for n in $open; do
			gh issue close "$n" --comment "The supported list holds what it should again ([run]($3))."
		done
		;;
	none) ;;
	*) echo "no advice in $2" >&2 && exit 1 ;;
	esac
	;;
*) echo "usage: sh scripts/claude-versions.sh weigh <results.json> <last> | issue <advice.json> <run-url>" >&2 && exit 2 ;;
esac
