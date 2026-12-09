package review

import (
	"cmp"
	"fmt"
	"regexp"
	"strings"
)

// critComment is one of a finished round's open comments, as `crit comments --json` gives them (review-level first),
// with its thread.
type critComment struct {
	ID      string `json:"id"`
	Scope   string `json:"scope"` // review, file or line
	Path    string `json:"path"`
	Start   int    `json:"start_line"`
	End     int    `json:"end_line"`
	Body    string `json:"body"`
	Replies []struct {
		Author string `json:"author"`
		Body   string `json:"body"`
	} `json:"replies"`
}

// critNext is where a round's next one looks, for its message: a checkout as it is then (crit reads it again); on a
// branch its Approve pushes (push: pushBranch's), its fixes committed before they are answered and not pushed until
// then, as crit's page opens on the branch's commits (its Branch scope) and would not show one left uncommitted.
// Elsewhere (origin's default branch, a detached HEAD) crit has no Branch scope, its page opens on All, and a commit
// would never be pushed: committed or not. A review worktree of the bridge's (reviewWorktree) shows its branch's latest
// commit, the local one or origin's (moveReview): the fixes committed, unpushed; a fork's PR's as pushed.
func critNext(j Job, push string) string {
	if j.WtRepo != "" && j.Branch == "" {
		return "Push your fixes to the PR's branch before you answer, with the commit's hash in your answer: the review shows " +
			"the PR as pushed, and moves to it as you answer."
	}
	if j.WtRepo != "" {
		return "Commit your fixes on the branch " + shellWord(j.Branch) + " before you answer, with the commit's hash in your answer: the " +
			"review shows that branch's latest commit (in this repository, or origin's if newer), and moves to it as you answer. " +
			"Don't push: my Approve is the go-ahead."
	}
	if push == "" {
		return "Make your changes in " + j.Dir + ": the next round shows it as it is then, committed or not. Don't push."
	}
	return "Make your changes in " + j.Dir + " and commit them before you answer, with the commit's hash in your answer: " +
		"the next round shows the checkout as it is then. Don't push: my Approve is the go-ahead."
}

// critApproved is an Approve's message: with a branch to push (pushBranch), the go-ahead to commit what is left and push
// that branch to origin, unasked, and nothing more.
func critApproved(j Job, push string) string {
	s := critHead(j.Of) + ": approved."
	if push == "" {
		return s
	}
	where := "in " + j.Dir
	if j.WtRepo != "" { // the review's worktree is the bridge's: the branch is the agent's
		where = "on " + shellWord(push)
	}
	return s + " That is your go-ahead, don't ask: commit anything left " + where + ", push it with `git push origin " + shellWord(push) +
		"`, and tell me the hash you pushed. Nothing more: no merge, no force push, no other branch or remote."
}

// a word a shell takes as it is
var plainWordRe = regexp.MustCompile(`^[A-Za-z0-9._/-]+$`)

// shellWord is s as one word of a shell command: as it is when plain, else single-quoted (a branch may have a `$`, a `'`…).
func shellWord(s string) string {
	if plainWordRe.MatchString(s) {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// critHead is a finished review's message's first words: whose review it is, of what, and that yoicks sent it.
func critHead(of string) string {
	return "My review of " + of + " in crit (yoicks sent it at Finish Review)"
}

// critMessage is a finished round as its message: what was reviewed, each open comment by its file and lines, its id and
// its thread, then where the next round looks (next) and how to answer them in crit's session (not in the chat, as
// crit's own handoff asks), and not to run crit's next round, which yoicks does, nor share or push anything.
func critMessage(of, session, next string, comments []critComment) string {
	var b strings.Builder
	switch len(comments) {
	case 0:
		return critHead(of) + ": no open comments."
	case 1:
		b.WriteString(critHead(of) + ": 1 comment.")
	default:
		fmt.Fprintf(&b, "%s: %d comments.", critHead(of), len(comments))
	}
	indent := func(s string) string { return strings.ReplaceAll(strings.TrimSpace(s), "\n", "\n    ") }
	for _, cm := range comments {
		where := "overall"
		switch {
		case cm.Path != "" && cm.Start > 0 && cm.End > cm.Start:
			where = fmt.Sprintf("%s:%d-%d", cm.Path, cm.Start, cm.End)
		case cm.Path != "" && cm.Start > 0:
			where = fmt.Sprintf("%s:%d", cm.Path, cm.Start)
		case cm.Path != "":
			where = cm.Path
		}
		b.WriteString("\n- " + where + " [" + cm.ID + "]: " + strings.ReplaceAll(strings.TrimSpace(cm.Body), "\n", "\n  "))
		for _, r := range cm.Replies {
			b.WriteString("\n  ↳ " + cmp.Or(r.Author, "reply") + ": " + indent(r.Body))
		}
	}
	reply := "crit comment --session " + session + " --author '<your name>'"
	b.WriteString("\n" + next + " Answer each in crit, not here: `" + reply + " --reply-to <id> '<what you did, or why not>'`" +
		" (several at once: `" + reply + " --json --file <a file of [{\"reply_to\": \"<id>\", \"body\": \"…\"}]>`)." +
		" Leave resolving them to me. Don't run `crit` itself, nor `crit share` or `crit push`: yoicks starts the next round in my tab.")
	return b.String()
}
