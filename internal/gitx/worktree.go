// Package gitx is the bridge's git: the context herdr's snapshots lack (a workspace's branch, worktree.go), a new
// worktree's place, and the review's fetches and refs (git.go).
//
// A workspace's git context is resolved with `git rev-parse` from its path: a herdr-tagged worktree from its stable
// checkout path (not the mutable pane cwd) and only its branch layered in; an untagged checkout gets its whole worktree
// info from the pane cwd. repoKey is git's shared --git-common-dir, as herdr's own repoKey. Resolution runs in the
// background into a cache (Refresh) and states only read the cache (Enrich), so a snapshot never waits on git; a short
// TTL lets a `git checkout` show on the next refresh.
package gitx

import (
	"context"
	"maps"
	"os"
	"os/exec"
	"path"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

const (
	worktreeTTL       = 30 * time.Second
	maxGitConcurrency = 4
)

// A cache entry's info is a resolved repo (known, non-nil), a confirmed non-repo (known, nil), or unknown (!known: never
// resolved). A transient failure keeps the last known info, so a resolved branch survives a timeout or a git hiccup; at
// is the last attempt, so failures still back off.
type worktreeCacheEntry struct {
	at    time.Time
	info  *model.WorktreeInfo
	known bool
}

var (
	worktreeMu       sync.Mutex
	worktreeCache    = map[string]worktreeCacheEntry{}
	worktreeInflight = map[string]bool{}
	// process-wide, so overlapping refreshes can't together exceed it
	gitSem = make(chan struct{}, maxGitConcurrency)
)

func parseGit(stdout string) *model.WorktreeInfo {
	var lines []string
	for _, l := range strings.Split(stdout, "\n") {
		if l = model.JSTrim(l); l != "" {
			lines = append(lines, l)
		}
	}
	if len(lines) < 4 {
		return nil
	}
	commonDir, gitDir, toplevel, branchRaw := lines[0], lines[1], lines[2], lines[3]
	isLinkedWorktree := gitDir != commonDir // a linked worktree's gitDir is <common>/worktrees/*
	// The repo is its main checkout, git's top level there (its git dir may be anywhere: --separate-git-dir, a
	// submodule's). A linked worktree's checkout dir isn't the repo, and git names its main checkout only from the common
	// dir, as `git worktree list` does: `<repo>/.git` → the repo, any other (a separate git dir, a submodule's
	// `<super>/.git/modules/<name>`) → that dir itself.
	repoRoot := toplevel
	if isLinkedWorktree {
		repoRoot = strings.TrimSuffix(commonDir, "/.git")
	}
	repoName := path.Base(repoRoot)
	var branch *string
	if branchRaw != "HEAD" { // `--abbrev-ref HEAD` says HEAD on a detached checkout
		branch = model.Strp(branchRaw)
	}
	return &model.WorktreeInfo{
		RepoKey:          commonDir,
		RepoName:         repoName,
		RepoRoot:         repoRoot,
		CheckoutPath:     toplevel,
		IsLinkedWorktree: isLinkedWorktree,
		Branch:           branch,
	}
}

// Anchored to git's own diagnostic line, so an unrelated 128 whose path or detail merely contains the phrase isn't
// taken for it. JavaScript's multiline ^ also follows \r, U+2028 and U+2029.
var notARepoRe = regexp.MustCompile(`(?m)(?:^|[\r\x{2028}\x{2029}])fatal: not a git repository`)

// isNotARepo is whether a `git rev-parse` failure says the dir is no repository. git exits 128 for many fatal
// conditions (dubious ownership, permissions, a deleted cwd…), so only its "not a git repository" line is an
// authoritative negative that clears worktree data; a missing git, a timeout (-1) and every other 128 must not erase
// herdr's. Needs LC_ALL=C, so the message is English.
func isNotARepo(code int, stderr string) bool {
	return code == 128 && notARepoRe.MatchString(stderr)
}

// resolveOutcome is the value to cache from a git outcome, given the last known one (prevKnown false = unknown): the
// parsed info on a success, nil (known) on an authoritative "not a git repository", else (a transient failure, or
// output it can't read) the last known value.
func resolveOutcome(prev *model.WorktreeInfo, prevKnown, failed bool, parsed *model.WorktreeInfo, notARepo bool) (*model.WorktreeInfo, bool) {
	if !failed {
		if parsed != nil {
			return parsed, true
		}
		return prev, prevKnown
	}
	if notARepo {
		return nil, true
	}
	return prev, prevKnown
}

// gitResult is one git run: code 0 on success, the exit code on a failure, -1 when git is missing or was killed by the
// timeout.
type gitResult struct {
	code           int
	stdout, stderr string
}

func defaultRunGit(cwd string) gitResult {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", "-C", cwd, "rev-parse", "--path-format=absolute",
		"--git-common-dir", "--git-dir", "--show-toplevel", "--abbrev-ref", "HEAD")
	cmd.Env = append(os.Environ(), "LC_ALL=C") // isNotARepo reads git's English
	var stdout, stderr strings.Builder
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	code := 0
	if err := cmd.Run(); err != nil {
		code = -1
		if ee, ok := err.(*exec.ExitError); ok {
			code = ee.ExitCode()
		}
	}
	return gitResult{code, stdout.String(), stderr.String()}
}

// runGit is a seam for tests (the concurrency cap) that run no git.
var runGit = defaultRunGit

// resolveCwd resolves one cwd (reserved in worktreeInflight by the caller) under gitSem, updates the cache and clears
// the reservation: whether the cached value changed.
func resolveCwd(cwd string) bool {
	gitSem <- struct{}{}
	defer func() { <-gitSem }()
	r := runGit(cwd)
	failed := r.code != 0
	var parsed *model.WorktreeInfo
	if !failed {
		parsed = parseGit(r.stdout)
	}
	worktreeMu.Lock()
	defer worktreeMu.Unlock()
	delete(worktreeInflight, cwd)
	prev := worktreeCache[cwd]
	info, known := resolveOutcome(prev.info, prev.known, failed, parsed, failed && isNotARepo(r.code, r.stderr))
	worktreeCache[cwd] = worktreeCacheEntry{at: time.Now(), info: info, known: known}
	return prev.known != known || !reflect.DeepEqual(prev.info, info)
}

// worktreeForCwd is the cache's answer for a cwd: !ok, not resolved; ok with nil, no repo; else its checkout.
func worktreeForCwd(cwd string) (*model.WorktreeInfo, bool) {
	worktreeMu.Lock()
	defer worktreeMu.Unlock()
	e := worktreeCache[cwd]
	return e.info, e.known
}

// CwdFor is the dir to resolve a workspace's git from ("" = none): a herdr-tagged one's stable checkout path, so an
// agent that `cd`s its pane elsewhere can't repoint the workspace to another repo or clear its grouping; else its cwd.
func CwdFor(ws *model.WorkspaceNode) string {
	if ws.Worktree != nil && ws.Worktree.CheckoutPath != "" {
		return ws.Worktree.CheckoutPath
	}
	if ws.Cwd != nil {
		return *ws.Cwd
	}
	return ""
}

// Enrich is s with every workspace's cached git context (the same s when nothing changed; s itself is never modified).
// It only reads the cache, so it is safe on the snapshot's hot path. lookup nil = the cache.
//
// A herdr-tagged workspace keeps herdr's repo identity (repoKey, paths, isLinkedWorktree): only the branch comes from
// git, so a moved pane cwd or a git hiccup can neither repoint it nor drop its grouping. An untagged one takes git's
// answer whole, nil (no longer a repo) included.
func Enrich(s *model.State, lookup func(cwd string) (*model.WorktreeInfo, bool)) *model.State {
	if lookup == nil {
		lookup = worktreeForCwd
	}
	changed := false
	workspaces := make([]*model.WorkspaceNode, len(s.Workspaces))
	for i, ws := range s.Workspaces {
		workspaces[i] = ws
		cwd := CwdFor(ws)
		if cwd == "" {
			continue
		}
		info, ok := lookup(cwd)
		if !ok { // not resolved yet: the snapshot's own stays
			continue
		}
		// A resolved info's branch replaces the shown one, nil (a detached HEAD) too; a nil info keeps herdr's.
		merged := info
		if ws.Worktree != nil {
			m := *ws.Worktree
			if info != nil {
				m.Branch = info.Branch
			}
			merged = &m
		}
		if reflect.DeepEqual(ws.Worktree, merged) {
			continue
		}
		changed = true
		n := *ws
		n.Worktree = merged
		workspaces[i] = &n
	}
	if !changed {
		return s
	}
	n := *s
	n.Workspaces = workspaces
	return &n
}

// Refresh resolves the cwds missing from the cache or past their TTL, in the background, and calls onChange once (on
// its goroutine) when any cached entry changed. The returned channel closes when it is done.
func Refresh(cwds []string, onChange func()) <-chan struct{} {
	done := make(chan struct{})
	now := time.Now()
	var stale []string
	// Reserved before going async, so an overlapping refresh (a snapshot's and the 30 s one) skips them, and a cwd
	// named twice is resolved once. gitSem bounds the git runs, so every stale cwd can start at once.
	worktreeMu.Lock()
	for _, cwd := range cwds {
		if worktreeInflight[cwd] {
			continue
		}
		if hit, ok := worktreeCache[cwd]; !ok || now.Sub(hit.at) >= worktreeTTL {
			worktreeInflight[cwd] = true
			stale = append(stale, cwd)
		}
	}
	worktreeMu.Unlock()
	if len(stale) == 0 {
		close(done)
		return done
	}
	go func() {
		defer close(done)
		var wg sync.WaitGroup
		var changed atomic.Bool
		for _, cwd := range stale {
			wg.Go(func() {
				if resolveCwd(cwd) {
					changed.Store(true)
				}
			})
		}
		wg.Wait()
		if changed.Load() {
			onChange()
		}
	}()
	return done
}

// ── placing a new worktree ────────────────────────────────────────────────────

// mainCheckout is the checkout cwd is in when it is its repo's main one, else "" (not in git, or in a linked worktree:
// herdr makes new worktrees only from the main one).
func mainCheckout(cwd string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "git", "-C", cwd, "rev-parse", "--path-format=absolute",
		"--git-dir", "--git-common-dir", "--show-toplevel").Output()
	if err != nil {
		return ""
	}
	lines := strings.Split(model.JSTrim(string(out)), "\n")
	if len(lines) < 3 || lines[0] != lines[1] {
		return ""
	}
	return lines[2]
}

// UnsafePathChars is what a branch's name loses in its worktree's dir name.
var UnsafePathChars = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

// PlaceWorktree puts a new worktree of the repo at spec["repo"] next to the repo, as `<repo>-wt-<branch>`, instead of
// herdr's worktrees dir: whatever covers the repo from a parent dir (a direnv .envrc per org dir, which may pick the
// Claude account) then covers the checkout too. A spec naming only a workspace is placed from that workspace's dir
// (looked up in workspaces) and then names just the dir, since herdr takes one or the other. A blank branch gets a
// generated name, since the path needs one. A spec with its own path, no repo at all, or a branch that isn't a string
// comes back as is (the lifecycle validates it). Anything else this can't place is refused rather than left to herdr's
// default dir.
//
// spec is a decoded JSON object (CreateWorktreeInput): an absent key is TS's undefined. It is not modified. repoOf
// nil = mainCheckout.
func PlaceWorktree(spec map[string]any, workspaces []*model.WorkspaceNode, repoOf func(cwd string) string) (map[string]any, error) {
	if repoOf == nil {
		repoOf = mainCheckout
	}
	if _, ok := spec["path"]; ok {
		return spec, nil
	}
	if repo, ok := spec["repo"]; !ok || repo == "" {
		if wsID, _ := spec["workspace"].(string); wsID != "" {
			repo := ""
			for _, w := range workspaces {
				if w.WorkspaceID == wsID {
					repo = CwdFor(w)
					break
				}
			}
			if repo == "" {
				return nil, &model.LifecycleError{Status: 400, Code: "invalid_params", Message: "workspace " + wsID + ": its directory is not known yet"}
			}
			spec = maps.Clone(spec)
			spec["repo"] = repo
			delete(spec, "workspace")
		}
	}
	repo, _ := spec["repo"].(string)
	if repo == "" {
		return spec, nil
	}
	b, hasBranch := spec["branch"]
	branch, isString := b.(string)
	if hasBranch && !isString {
		return spec, nil
	}
	root := repoOf(repo)
	if root == "" {
		return nil, &model.LifecycleError{Status: 400, Code: "invalid_params", Message: repo + ": not the main checkout of a git repository (new worktrees start from the repo itself)"}
	}
	if branch = model.JSTrim(branch); branch == "" {
		branch = "worktree/" + strconv.FormatInt(time.Now().UnixMilli(), 36)
	}
	p := path.Dir(root) + "/" + path.Base(root) + "-wt-" + UnsafePathChars.ReplaceAllString(branch, "-")
	// distinct branches can share that name (feat/x, feat-x): don't land on a taken one
	if _, err := os.Stat(p); err == nil {
		p += "-" + strconv.FormatInt(time.Now().UnixMilli(), 36)
	}
	spec = maps.Clone(spec)
	spec["branch"] = branch
	spec["path"] = p
	return spec, nil
}
