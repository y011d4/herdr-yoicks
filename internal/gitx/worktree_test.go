package gitx

import (
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// gitT runs git for a test fixture, independent of the machine's git config.
func gitT(t *testing.T, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Env = append(os.Environ(), "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return string(out)
}

// checkout is a plain checkout's info, on branch ("" = detached).
func checkout(branch string) *model.WorktreeInfo {
	w := &model.WorktreeInfo{RepoKey: "/home/u/repo/.git", RepoName: "repo", RepoRoot: "/home/u/repo", CheckoutPath: "/home/u/repo"}
	if branch != "" {
		w.Branch = model.Strp(branch)
	}
	return w
}

func TestEnrich(t *testing.T) {
	tagged := checkout("") // herdr's tag: its identity, no branch
	tagged.RepoName = "herdr-name"
	taggedOn := func(branch string) *model.WorktreeInfo { w := *tagged; w.Branch = model.Strp(branch); return &w }
	other := &model.WorktreeInfo{RepoKey: "/other/.git", RepoName: "other", Branch: model.Strp("wrong")}
	for _, c := range []struct {
		name     string
		cwd      string                         // "": none
		worktree *model.WorktreeInfo            // herdr's
		git      map[string]*model.WorktreeInfo // a cwd's answer; one not there isn't resolved yet
		want     *model.WorktreeInfo
		same     bool // the state itself comes back
	}{
		{"an untagged cwd takes git's info", "/home/u/repo", nil, map[string]*model.WorktreeInfo{"/home/u/repo": checkout("main")}, checkout("main"), false},
		{"a tagged worktree keeps herdr's identity and takes git's branch", "/home/u/repo", tagged, map[string]*model.WorktreeInfo{"/home/u/repo": checkout("main")}, taggedOn("main"), false},
		{"a tagged worktree is looked up by its checkout path, not its moved cwd", "/somewhere/else", tagged,
			map[string]*model.WorktreeInfo{"/home/u/repo": checkout("main"), "/somewhere/else": other}, taggedOn("main"), false},
		{"a detached HEAD takes the branch off", "/home/u/repo", taggedOn("main"), map[string]*model.WorktreeInfo{"/home/u/repo": checkout("")}, tagged, false},
		{"no repo any more: a tagged worktree stays", "/home/u/repo", taggedOn("main"), map[string]*model.WorktreeInfo{"/home/u/repo": nil}, taggedOn("main"), true},
		{"no repo: an untagged one has none", "/home/u/plain", nil, map[string]*model.WorktreeInfo{"/home/u/plain": nil}, nil, true},
		{"not resolved yet: herdr's stays", "/home/u/repo", tagged, nil, tagged, true},
		{"no cwd: nothing looked up", "", nil, map[string]*model.WorktreeInfo{"": checkout("main")}, nil, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			ws := &model.WorkspaceNode{WorkspaceID: "w1", Worktree: c.worktree, Tabs: []*model.TabNode{}}
			if c.cwd != "" {
				ws.Cwd = model.Strp(c.cwd)
			}
			state := &model.State{Connected: true, Workspaces: []*model.WorkspaceNode{ws}}
			before, _ := json.Marshal(state)
			next := Enrich(state, func(cwd string) (*model.WorktreeInfo, bool) { info, ok := c.git[cwd]; return info, ok })
			if got := next.Workspaces[0].Worktree; !reflect.DeepEqual(got, c.want) || (next == state) != c.same {
				t.Errorf("got %+v (the same state: %v)", got, next == state)
			}
			if after, _ := json.Marshal(state); string(after) != string(before) {
				t.Errorf("the state given changed: %s", after)
			}
		})
	}
}

func TestResolveOutcome(t *testing.T) {
	a, b := checkout("a"), checkout("b")
	for _, c := range []struct {
		name              string
		prev              *model.WorktreeInfo
		prevKnown, failed bool
		parsed            *model.WorktreeInfo
		notARepo          bool
		want              *model.WorktreeInfo
		wantKnown         bool
	}{
		{"a success: the parsed info", a, true, false, b, false, b, true},
		{"a success git's output can't be read for: the last known", a, true, false, nil, false, a, true},
		{"not a repo: nil, known", a, true, true, nil, true, nil, true},
		{"a transient failure: the last known (a branch survives a hiccup)", a, true, true, nil, false, a, true},
		{"a transient failure with nothing resolved yet: unknown", nil, false, true, nil, false, nil, false},
	} {
		if info, known := resolveOutcome(c.prev, c.prevKnown, c.failed, c.parsed, c.notARepo); info != c.want || known != c.wantKnown {
			t.Errorf("%s: got (%+v, %v)", c.name, info, known)
		}
	}
}

func TestParseGit(t *testing.T) {
	for _, c := range []struct {
		name, out    string
		linked       bool
		repo, branch string // repo "": nil
		root         string
	}{
		// a linked worktree is named by its main repo, not its checkout dir
		{"a linked worktree", "/home/u/repo/.git\n/home/u/repo/.git/worktrees/feat-x\n/home/u/.wt/repo/feat-x\nfeat/x", true, "repo", "feat/x", "/home/u/repo"},
		// git knows no other main checkout for it (`git worktree list` names the common dir)
		{"a submodule's linked worktree, by the submodule", "/super/.git/modules/sub\n/super/.git/modules/sub/worktrees/wt\n/home/u/.wt/sub-wt\nfeat/y", true, "sub", "feat/y", "/super/.git/modules/sub"},
		{"a main checkout, by its working tree", "/home/u/repo/.git\n/home/u/repo/.git\n/home/u/repo\nmain", false, "repo", "main", "/home/u/repo"},
		{"a --separate-git-dir checkout", "/g/repo.git\n/g/repo.git\n/home/u/repo\nmain", false, "repo", "main", "/home/u/repo"},
		{"a submodule's checkout", "/super/.git/modules/sub\n/super/.git/modules/sub\n/super/sub\nmain", false, "sub", "main", "/super/sub"},
		{"a detached HEAD", "/home/u/repo/.git\n/home/u/repo/.git\n/home/u/repo\nHEAD", false, "repo", "", "/home/u/repo"},
		{"too few lines", "/home/u/repo/.git\n", false, "", "", ""},
	} {
		info := parseGit(c.out)
		if c.repo == "" {
			if info != nil {
				t.Errorf("%s: %+v", c.name, info)
			}
			continue
		}
		if info == nil || info.IsLinkedWorktree != c.linked || info.RepoName != c.repo || info.RepoRoot != c.root || (info.Branch == nil) != (c.branch == "") ||
			info.Branch != nil && *info.Branch != c.branch || info.RepoKey != strings.Split(c.out, "\n")[0] {
			t.Errorf("%s: %+v", c.name, info)
		}
	}
}

// Only git's own "not a git repository" line, with 128, says no repo; anything else is transient.
func TestIsNotARepo(t *testing.T) {
	for _, c := range []struct {
		code   int
		stderr string
		want   bool
	}{
		{128, "fatal: not a git repository (or any parent up to /)", true},
		{128, "fatal: cannot open '/tmp/not a git repository/x'", false}, // mid-line, in a path
		{128, "fatal: detected dubious ownership in repository at ...", false},
		{128, "fatal: could not read Permission denied", false},
		{-1, "", false}, // a missing git, a timeout
		{1, "some error", false},
	} {
		if got := isNotARepo(c.code, c.stderr); got != c.want {
			t.Errorf("isNotARepo(%d, %q) = %v", c.code, c.stderr, got)
		}
	}
	t.Setenv("PATH", t.TempDir()) // no git
	if r := defaultRunGit("/"); r.code != -1 {
		t.Errorf("missing git: %+v", r)
	}
}

// Overlapping refreshes of disjoint cwds run git at most maxGitConcurrency at a time.
func TestGitConcurrencyLimit(t *testing.T) {
	var mu sync.Mutex
	active, peak := 0, 0
	runGit = func(string) gitResult {
		mu.Lock()
		active++
		peak = max(peak, active)
		mu.Unlock()
		time.Sleep(15 * time.Millisecond)
		mu.Lock()
		active--
		mu.Unlock()
		return gitResult{0, "/r/.git\n/r/.git\n/r\nmain\n", ""}
	}
	t.Cleanup(func() { runGit = defaultRunGit })
	dir := t.TempDir() // fresh cache keys, so a rerun (-count) resolves again
	var setA, setB []string
	for i, x := range "abcdefghij" {
		if i < 5 {
			setA = append(setA, dir+"/"+string(x))
		} else {
			setB = append(setB, dir+"/"+string(x))
		}
	}
	a, b := Refresh(setA, func() {}), Refresh(setB, func() {})
	<-a
	<-b
	if peak <= 0 || peak > maxGitConcurrency {
		t.Errorf("peak concurrency %d", peak)
	}
}

func TestRefreshRealGit(t *testing.T) {
	repoRoot := filepath.Join(t.TempDir(), "repo") // fresh cache keys on every run
	gitT(t, "init", "-q", repoRoot)
	gitT(t, "-C", repoRoot, "commit", "-q", "--allow-empty", "-m", "i")
	for _, d := range []string{"bin", "server"} {
		if err := os.Mkdir(filepath.Join(repoRoot, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}

	t.Run("resolves a repo into the cache as git has it, and calls onChange", func(t *testing.T) {
		changed := false
		<-Refresh([]string{repoRoot}, func() { changed = true })
		info, _ := worktreeForCwd(repoRoot)
		out := strings.Split(strings.TrimSpace(gitT(t, "-C", repoRoot, "rev-parse", "--path-format=absolute",
			"--git-common-dir", "--git-dir", "--abbrev-ref", "HEAD")), "\n")
		if !changed || info == nil || info.IsLinkedWorktree != (out[1] != out[0]) || info.RepoKey != out[0] || info.Branch == nil || *info.Branch != out[2] {
			t.Errorf("changed %v, info %+v; git: %q", changed, info, out)
		}
		st := Enrich(&model.State{Workspaces: []*model.WorkspaceNode{{WorkspaceID: "w1", Cwd: model.Strp(repoRoot)}}}, nil) // from the cache
		if !reflect.DeepEqual(st.Workspaces[0].Worktree, info) {
			t.Errorf("enriched from the cache: %+v", st.Workspaces[0].Worktree)
		}
	})

	t.Run("does not resolve again or call onChange within the TTL", func(t *testing.T) {
		cwd := filepath.Join(repoRoot, "bin")
		<-Refresh([]string{cwd}, func() {})
		changed := false
		<-Refresh([]string{cwd}, func() { changed = true })
		if changed {
			t.Error("onChange within the TTL")
		}
	})

	t.Run("caches nil for a path outside any repo", func(t *testing.T) {
		<-Refresh([]string{"/"}, func() {})
		if info, known := worktreeForCwd("/"); info != nil || !known {
			t.Errorf("got (%+v, %v), want (nil, true)", info, known)
		}
	})

	t.Run("resolves a cwd two refreshes ask for at once only once (reserved before going async)", func(t *testing.T) {
		cwd := filepath.Join(repoRoot, "server")
		var fires atomic.Int32
		a := Refresh([]string{cwd}, func() { fires.Add(1) })
		b := Refresh([]string{cwd}, func() { fires.Add(1) })
		<-a
		<-b
		if info, _ := worktreeForCwd(cwd); fires.Load() != 1 || info == nil {
			t.Errorf("onChange %d times, info %+v", fires.Load(), info)
		}
	})
}

func wantInvalidParams(t *testing.T, err error, re string) {
	t.Helper()
	var le *model.LifecycleError
	if !errors.As(err, &le) || le.Status != 400 || le.Code != "invalid_params" || !regexp.MustCompile(re).MatchString(le.Message) {
		t.Errorf("err = %v, want a 400 invalid_params matching %q", err, re)
	}
}

func TestPlaceWorktree(t *testing.T) {
	top := func(root string) func(string) string { return func(string) string { return root } }

	t.Run("puts the checkout next to the repo as <repo>-wt-<branch>, with a filesystem-safe branch", func(t *testing.T) {
		spec, err := PlaceWorktree(map[string]any{"repo": "/src/org/repo/sub", "branch": " feat/x y ", "base": "origin/main"}, nil, top("/src/org/repo"))
		want := map[string]any{"repo": "/src/org/repo/sub", "branch": "feat/x y", "base": "origin/main", "path": "/src/org/repo-wt-feat-x-y"}
		if err != nil || !reflect.DeepEqual(spec, want) {
			t.Errorf("got %v, %v", spec, err)
		}
	})

	t.Run("names a blank or missing branch itself, since the path needs one", func(t *testing.T) {
		for _, spec := range []map[string]any{{"repo": "/r/repo", "branch": "  "}, {"repo": "/r/repo"}} {
			got, err := PlaceWorktree(spec, nil, top("/r/repo"))
			branch, _ := got["branch"].(string)
			if err != nil || !regexp.MustCompile(`^worktree/[0-9a-z]+$`).MatchString(branch) || got["path"] != "/r/repo-wt-"+strings.Replace(branch, "/", "-", 1) {
				t.Errorf("%v: got %v, %v", spec, got, err)
			}
		}
	})

	t.Run("leaves alone a spec with its own path, no repo at all, or a non-string branch", func(t *testing.T) {
		for _, spec := range []map[string]any{{"repo": "/r", "path": "/elsewhere"}, {"branch": "b"}, {"repo": "/r", "branch": 7}} {
			if got, err := PlaceWorktree(spec, nil, top("/r")); err != nil || !reflect.DeepEqual(got, spec) {
				t.Errorf("%v → %v, %v", spec, got, err)
			}
		}
	})

	t.Run("refuses when git cannot place it, rather than fall back to herdr's dir", func(t *testing.T) {
		_, err := PlaceWorktree(map[string]any{"repo": "/tmp/x", "branch": "b"}, nil, top(""))
		wantInvalidParams(t, err, `not the main checkout`)
	})

	t.Run("does not land on a taken dir (feat/x and feat-x share a name)", func(t *testing.T) {
		base := t.TempDir()
		if err := os.Mkdir(filepath.Join(base, "repo-wt-feat-x"), 0o755); err != nil {
			t.Fatal(err)
		}
		repo := filepath.Join(base, "repo")
		spec, err := PlaceWorktree(map[string]any{"repo": repo, "branch": "feat/x"}, nil, top(repo))
		p, _ := spec["path"].(string)
		if err != nil || !regexp.MustCompile(`^`+regexp.QuoteMeta(base)+`/repo-wt-feat-x-[0-9a-z]+$`).MatchString(p) {
			t.Errorf("got %v, %v", spec, err)
		}
	})

	t.Run("places from the main checkout (from a subdir too, or with a separate git dir) and refuses a linked worktree (real git)", func(t *testing.T) {
		base := t.TempDir()
		realBase, err := filepath.EvalSymlinks(base)
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range []struct {
			repo string
			sep  bool
		}{{"main", false}, {"sep", true}} {
			repo := filepath.Join(base, c.repo)
			if c.sep {
				gitT(t, "init", "-q", "--separate-git-dir", filepath.Join(base, "gitdir"), repo)
			} else {
				gitT(t, "init", "-q", repo)
			}
			gitT(t, "-C", repo, "commit", "-q", "--allow-empty", "-m", "i")
			gitT(t, "-C", repo, "worktree", "add", "-q", filepath.Join(base, "elsewhere", c.repo), "-b", "w")
			if err := os.Mkdir(filepath.Join(repo, "sub"), 0o755); err != nil {
				t.Fatal(err)
			}
			spec, err := PlaceWorktree(map[string]any{"repo": filepath.Join(repo, "sub"), "branch": "next"}, nil, nil)
			if want := realBase + "/" + c.repo + "-wt-next"; err != nil || spec["path"] != want {
				t.Errorf("%s: got %v, %v; want path %s", c.repo, spec, err, want)
			}
			_, err = PlaceWorktree(map[string]any{"repo": filepath.Join(base, "elsewhere", c.repo), "branch": "next"}, nil, nil)
			wantInvalidParams(t, err, `not the main checkout`)
		}
		_, err = PlaceWorktree(map[string]any{"repo": base, "branch": "next"}, nil, nil) // outside git
		wantInvalidParams(t, err, `not the main checkout`)
	})

	t.Run("places a workspace-only spec from that workspace's dir, then names just the dir; refuses an unknown workspace", func(t *testing.T) {
		ws := []*model.WorkspaceNode{
			{WorkspaceID: "w1", Cwd: model.Strp("/src/org/repo/sub")},
			{WorkspaceID: "w2", Cwd: model.Strp("/moved"), Worktree: &model.WorktreeInfo{CheckoutPath: "/src/org/other"}},
		}
		spec, err := PlaceWorktree(map[string]any{"workspace": "w1", "branch": "b"}, ws, top("/src/org/repo"))
		want := map[string]any{"repo": "/src/org/repo/sub", "branch": "b", "path": "/src/org/repo-wt-b"}
		if err != nil || !reflect.DeepEqual(spec, want) {
			t.Errorf("got %v, %v", spec, err)
		}
		asked := ""
		PlaceWorktree(map[string]any{"workspace": "w2", "branch": "b"}, ws, func(cwd string) string { asked = cwd; return "/src/org/other" })
		if asked != "/src/org/other" { // a worktree workspace by its checkout, not its moved cwd
			t.Errorf("asked %q", asked)
		}
		_, err = PlaceWorktree(map[string]any{"workspace": "gone", "branch": "b"}, ws, top("/x"))
		wantInvalidParams(t, err, `workspace gone: its directory is not known yet`)
	})
}
