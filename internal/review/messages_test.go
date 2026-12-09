package review

import (
	"strings"
	"testing"
)

// A round's message says where the next round looks: the checkout as it is then (on a branch its Approve pushes, its
// fixes committed first and not pushed till then; elsewhere committed or not, as crit's page opens on All there), or a
// review worktree's branch as committed (a fork's PR's as pushed).
func TestNext(t *testing.T) {
	checkout := Job{Dir: "/r", Args: []string{"--no-open"}}
	if got := critNext(checkout, "feat"); got != "Make your changes in /r and commit them before you answer, with the commit's hash in "+
		"your answer: the next round shows the checkout as it is then. Don't push: my Approve is the go-ahead." {
		t.Errorf("a checkout's on a branch of its own: %q", got)
	}
	if got := critNext(checkout, ""); got != "Make your changes in /r: the next round shows it as it is then, committed or not. Don't push." {
		t.Errorf("a checkout's with no branch to push: %q", got)
	}
	pr := Job{Dir: "/r-wt-review-7", Args: []string{"--no-open"}, WtRepo: "/r", PRNum: "7", Branch: "feat"}
	if got := critNext(pr, "feat"); got != "Commit your fixes on the branch feat before you answer, with the commit's hash in your answer: the "+
		"review shows that branch's latest commit (in this repository, or origin's if newer), and moves to it as you answer. "+
		"Don't push: my Approve is the go-ahead." {
		t.Errorf("a PR's in a review worktree: %q", got)
	}
	pr.Branch = ""
	if got := critNext(pr, ""); got != "Push your fixes to the PR's branch before you answer, with the commit's hash in your answer: the "+
		"review shows the PR as pushed, and moves to it as you answer." {
		t.Errorf("a fork's PR: %q", got)
	}
}

// An Approve is the go-ahead to commit what is left and push the checkout's branch to origin, only where there is one
// to push; else it only says approved.
func TestApproved(t *testing.T) {
	j := Job{Dir: "/r", Of: "x"}
	head := "My review of x in crit (yoicks sent it at Finish Review): approved."
	if got := critApproved(j, ""); got != head {
		t.Errorf("none to push: %q", got)
	}
	if got := critApproved(j, "feat/a"); got != head+" That is your go-ahead, don't ask: commit anything left in /r, push it with "+
		"`git push origin feat/a`, and tell me the hash you pushed. Nothing more: no merge, no force push, no other branch or remote." {
		t.Errorf("feat/a: %q", got)
	}
	// a name a shell wouldn't take as it is: one word, quoted
	if got := critApproved(j, "it's+$(x)"); !strings.Contains(got, "`git push origin 'it'\\''s+$(x)'`") {
		t.Errorf("a name to quote: %q", got)
	}
	// a review worktree's (the bridge's): the branch, wherever the agent works on it
	if got := critApproved(Job{Dir: "/r-wt-review-7", WtRepo: "/r", Of: "x"}, "feat"); got != head+" That is your go-ahead, don't ask: "+
		"commit anything left on feat, push it with `git push origin feat`, and tell me the hash you pushed. Nothing more: no merge, "+
		"no force push, no other branch or remote." {
		t.Errorf("a review worktree's: %q", got)
	}
}

func TestMessage(t *testing.T) {
	head := "My review of x in crit (yoicks sent it at Finish Review)"
	if got := critMessage("x", "s1", "Next.", nil); got != head+": no open comments." {
		t.Errorf("none: %q", got)
	}
	reply := "crit comment --session s1 --author '<your name>'"
	want := head + ": 1 comment.\n- a.go:4 [c_1]: one\n" +
		"Next. Answer each in crit, not here: `" + reply + " --reply-to <id> '<what you did, or why not>'` (several at once: `" + reply +
		` --json --file <a file of [{"reply_to": "<id>", "body": "…"}]>` + "`). Leave resolving them to me. " +
		"Don't run `crit` itself, nor `crit share` or `crit push`: yoicks starts the next round in my tab."
	if got := critMessage("x", "s1", "Next.", []critComment{{ID: "c_1", Scope: "line", Path: "a.go", Start: 4, End: 4, Body: " one "}}); got != want {
		t.Errorf("got  %q\nwant %q", got, want)
	}
}
