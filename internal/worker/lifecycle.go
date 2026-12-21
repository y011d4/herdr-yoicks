// Package worker is the agents in herdr's panes, over an injected herdr Rpc: an agent started, renamed, cleared or
// stopped, a worktree created for it (lifecycle.go), a task delivered to it (deliver.go), the same confined to one
// Claude account for an orchestrator and the CLI (own.go), the overview of an account's agents (overview.go), what
// each worker is for (PurposeStore), the profile a pane was started with (PaneProfileStore), a finished worker's pane
// closed (exit.go), and Claude Code's prompt suggestions kept out of both (suggestions.go).
//
// herdr's agent.start spawns no pane: it launches an agent kind into an existing idle shell pane, so that pane is
// opened first, its shell with the env the agent gets (tab.create / pane.split / layout.apply over worktree.create's
// first tab, as worktree.create takes no env):
//   - tab.create  { cwd?, workspace_id?, label?, focus, env } → { root_pane: { pane_id } }
//   - pane.split  { target_pane_id, direction, cwd?, focus, env } → { pane: { pane_id } }
//   - layout.apply{ tab_id, focus, root: { type: "pane", cwd, env } } → { layout: { root: { pane_id } } }
//     (the tab replaced by a new one, opened before the old one closes)
//   - agent.start { name, kind, pane_id, args? } → { agent: { pane_id, ... } }
//     (agent_pane_busy while the new pane's shell is still starting)
//   - pane.close  { pane_id }
//   - agent.rename{ target, name }
//   - agent.get   { target } → { agent: { pane_id, agent, cwd, interactive_ready, ... } }
//   - agent.prompt{ target, text }  (agent_not_ready until the agent is interactive)
//
// Agent names must match herdr's ^[a-z][a-z0-9_-]{0,31}$.
//
// Security: agents are launched only from a fixed profile allowlist; a caller never supplies raw argv. (The bearer
// token already grants full pane input ≈ a shell, so cwd is not a new privilege, but arbitrary argv would let a
// caller pick the program.)
//
// Inputs that arrive as decoded JSON are `any`, nil meaning absent (undefined) and a JSON null model.JSField's, and
// are type-checked at runtime.
package worker

import (
	"encoding/json"
	"fmt"
	"maps"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

// how long to retry agent.start while a just-opened pane's shell is still starting
const shellReadyTimeout = 10 * time.Second

const nameRule = "name must contain a letter a-z (agent names use a-z, 0-9, - and _)"

func badRequest(message string) *model.LifecycleError {
	return &model.LifecycleError{Status: 400, Code: "invalid_params", Message: message}
}

// jsLower is s.toLowerCase(): Go lowercases İ to a plain i, JavaScript to i plus a
// combining dot.
func jsLower(s string) string { return strings.ToLower(strings.ReplaceAll(s, "\u0130", "i\u0307")) }

// ── names ────────────────────────────────────────────────────────────────────

var (
	nonNameChars      = regexp.MustCompile(`[^a-z0-9_-]+`)
	leadingNonLetters = regexp.MustCompile(`^[^a-z]+`)
)

// agentName fits a name to herdr's agent-name rule (^[a-z][a-z0-9_-]{0,31}$):
// lowercase it, join words with "-", drop leading non-letters, cap at 32. It
// returns "" when nothing usable is left (e.g. no a-z at all).
func agentName(value any) string {
	s, ok := value.(string)
	if !ok {
		return ""
	}
	name := leadingNonLetters.ReplaceAllString(nonNameChars.ReplaceAllString(jsLower(s), "-"), "")
	if len(name) > 32 { // ASCII by now
		name = name[:32]
	}
	return strings.TrimRight(name, "-")
}

// autoName is `<profile>-<base36 time>`, trimming the profile part (never the
// unique timestamp) to fit herdr's 32-char limit, so two auto names from a long
// profile key can't collide.
func autoName(profile string) string {
	ts := strconv.FormatInt(time.Now().UnixMilli(), 36)
	base := agentName(profile)
	if base == "" {
		base = "agent"
	}
	if n := 31 - len(ts); len(base) > n {
		base = base[:n]
	}
	return strings.TrimRight(base, "-") + "-" + ts
}

// ── herdr calls ──────────────────────────────────────────────────────────────

// Claude Code's switch for its session survey ("How is Claude doing this session?"): "1" turns it off
// (code.claude.com/docs/en/env-vars). It waits in the pane for an answer that nobody watching a worker from a phone gives.
const feedbackSurveyVar = "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY"

// Claude Code's switch for its auto memory (notes it writes and loads under <config dir>/projects/<project>/memory):
// "1" turns it off, "0" forces it on over its autoMemoryEnabled setting; CLAUDE.md still loads
// (code.claude.com/docs/en/env-vars, code.claude.com/docs/en/memory). Only the workers have it off: a Desk's
// headless claude doesn't, as the switch also stops what memory it loads.
const autoMemoryVar = "CLAUDE_CODE_DISABLE_AUTO_MEMORY"

// launchEnv is env over what every shell the bridge opens for an agent gets (Start's tab, workspace or worktree tab,
// Clear's split): Claude Code's prompt suggestions (suggestions.go), its session survey and its auto memory off. env's
// own values win.
func launchEnv(env map[string]string) map[string]string {
	out := map[string]string{promptSuggestionVar: "false", feedbackSurveyVar: "1", autoMemoryVar: "1"}
	maps.Copy(out, env)
	return out
}

// launchInPane launches profile into the idle shell pane paneID (agent.start). A
// pane we just opened reports agent_pane_busy until its shell is up, so retry that
// briefly, as `herdr agent start` does.
func launchInPane(rpc model.Rpc, paneID string, profile desk.LaunchProfile, name string) (map[string]any, error) {
	deadline := time.Now().Add(shellReadyTimeout)
	for {
		raw, err := rpc("agent.start", map[string]any{"name": name, "kind": profile.Argv[0], "pane_id": paneID, "args": profile.Argv[1:]})
		if err == nil {
			return model.AgentFromResult(raw), nil
		}
		if model.HerdrCode(err) != "agent_pane_busy" || !time.Now().Before(deadline) {
			return nil, err
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// stopStarted stops a launched agent by closing its pane, and says how that went: a
// failed close must be told, since the agent may then still be running.
func stopStarted(rpc model.Rpc, paneID string) string {
	if _, err := rpc("pane.close", map[string]any{"pane_id": paneID}); err != nil {
		return fmt.Sprintf("its pane %s could not be closed (%s), so it may still be running", paneID, err.Error())
	}
	return "it was stopped"
}

// WaitForDetected waits until herdr detects the agent in paneID. agent.start
// answers once the command is typed into the shell, so until then the pane's
// foreground is still the shell (or its fork) and its environment not yet the agent's.
func WaitForDetected(rpc model.Rpc, paneID string) error {
	end := time.Now().Add(ReadyTimeout)
	for {
		raw, err := rpc("agent.get", map[string]any{"target": paneID})
		if detected, _ := model.Str(model.AgentFromResult(raw), "agent"); err == nil && detected != "" {
			return nil
		}
		if time.Now().After(end) {
			return &model.LifecycleError{Status: 504, Code: "not_detected",
				Message: fmt.Sprintf("the agent did not come up within %vs", ReadyTimeout.Seconds())}
		}
		time.Sleep(250 * time.Millisecond)
	}
}

// closeQuietly closes a pane we opened (rollback); it never fails, so it can't mask
// the error the caller is about to see.
func closeQuietly(rpc model.Rpc, paneID string) {
	if paneID != "" {
		rpc("pane.close", map[string]any{"pane_id": paneID})
	}
}

// ── start ────────────────────────────────────────────────────────────────────

// StartInput is what to start. Profile, Cwd, Name, Workspace and Task are
// decoded JSON (nil = absent).
type StartInput struct {
	Profile, Cwd, Name, Workspace, Task any
	// create a worktree first and launch the agent inside it (rolled back if the agent
	// fails to start, so the client never sees a dangling worktree)
	Worktree *CreateWorktreeInput
	// open a new workspace at cwd instead of a tab in Workspace (or the focused one)
	NewWorkspace bool
	// environment for the new tab/workspace/worktree's shell, and so the agent, over
	// launchEnv's
	Env map[string]string
}

type StartOptions struct {
	// runs once the agent is up; an error stops it (closes its pane) and is returned.
	// A new worktree is kept then: the agent may already have written to it.
	Verify func(paneID string) error
}

type StartResult struct {
	PaneID string  `json:"paneId"`
	Name   string  `json:"name"`
	Agent  *string `json:"agent"`
	// present only when a task field was supplied
	TaskDelivered *bool `json:"taskDelivered,omitempty"`
}

func Start(rpc model.Rpc, profiles map[string]desk.LaunchProfile, in StartInput, opts StartOptions) (StartResult, error) {
	key, isString := in.Profile.(string)
	profile, known := profiles[key]
	if !isString || !known {
		return StartResult{}, badRequest("unknown profile: " + model.JSString(in.Profile))
	}
	if _, ok := in.Name.(string); in.Name != nil && !ok {
		return StartResult{}, badRequest("name must be a string")
	}
	if s, ok := in.Cwd.(string); in.Cwd != nil && (!ok || s == "") {
		return StartResult{}, badRequest("cwd must be a non-empty string")
	}
	if _, ok := in.Workspace.(string); in.Workspace != nil && !ok {
		return StartResult{}, badRequest("workspace must be a string")
	}
	if _, ok := in.Task.(string); in.Task != nil && !ok {
		return StartResult{}, badRequest("task must be a string")
	}

	name := ""
	if s, _ := in.Name.(string); model.JSTrim(s) != "" {
		if name = agentName(s); name == "" {
			return StartResult{}, badRequest(nameRule)
		}
	}
	if name == "" {
		name = autoName(key)
	}

	// If the agent then fails to start what was opened for it is undone (best-effort), so
	// the caller never has to clean up a dangling tab or worktree, or hit "branch already
	// exists" on retry.
	var paneID string
	// undoes what was opened; once the agent was launched (a failed verify) it says
	// what became of the agent and what was left behind, for the error ("" = nothing)
	var rollback func(launched bool) string
	if in.Worktree != nil {
		wt, err := CreateWorktree(rpc, *in.Worktree)
		if err != nil {
			return StartResult{}, err
		}
		if paneID, err = envTab(rpc, wt, launchEnv(in.Env)); err != nil {
			rollbackWorktree(rpc, wt.WorkspaceID)
			return StartResult{}, err
		}
		rollback = func(launched bool) string {
			if !launched {
				rollbackWorktree(rpc, wt.WorkspaceID)
				return ""
			}
			// the agent has run and may have written files (it could still be writing
			// during any cleanliness check), so stop it and keep the checkout
			return stopStarted(rpc, paneID) + "; its worktree " + wt.CheckoutPath + " was kept"
		}
	} else {
		params := map[string]any{"label": name, "focus": false, "env": launchEnv(in.Env)}
		if cwd, ok := in.Cwd.(string); ok {
			params["cwd"] = cwd
		}
		var raw json.RawMessage
		var err error
		if workspace, _ := in.Workspace.(string); in.NewWorkspace {
			// herdr labels a new workspace after its dir
			wsParams := map[string]any{"focus": false}
			for _, k := range []string{"cwd", "env"} {
				if v, ok := params[k]; ok {
					wsParams[k] = v
				}
			}
			raw, err = rpc("workspace.create", wsParams)
		} else if workspace != "" {
			params["workspace_id"] = workspace
			raw, err = rpc("tab.create", params)
		} else {
			raw, err = rpc("tab.create", params)
			// herdr has no workspace to put the tab in (all closed): open a workspace instead
			if model.HerdrCode(err) == "workspace_not_found" {
				raw, err = rpc("workspace.create", params)
			}
		}
		if err != nil {
			return StartResult{}, err
		}
		var opened struct {
			RootPane struct {
				PaneID string `json:"pane_id"`
			} `json:"root_pane"`
		}
		json.Unmarshal(raw, &opened)
		paneID = opened.RootPane.PaneID
		rollback = func(launched bool) string {
			if launched {
				return stopStarted(rpc, paneID)
			}
			closeQuietly(rpc, paneID)
			return ""
		}
	}

	var started map[string]any
	launched := false
	err := func() (err error) {
		if paneID == "" {
			return &model.LifecycleError{Status: 502, Code: "error", Message: "herdr returned no pane to start the agent in"}
		}
		if started, err = launchInPane(rpc, paneID, profile, name); err != nil {
			return err
		}
		launched = true
		if opts.Verify != nil {
			return opts.Verify(paneID)
		}
		return nil
	}()
	if err != nil {
		if undone := rollback(launched); undone != "" {
			return StartResult{}, &model.LifecycleError{Status: 409, Code: "start_undone", Message: err.Error() + ": " + undone}
		}
		return StartResult{}, err
	}

	result := StartResult{PaneID: paneID, Name: name}
	if agent, ok := model.Str(started, "agent"); ok {
		result.Agent = &agent
	}

	// Sent to the pane id (unambiguous) rather than the name. A failed delivery must not
	// fail the (successful) start. When a task field was supplied, TaskDelivered always
	// reports the outcome (false for an empty task that was skipped), so the client can
	// tell it apart from "no task".
	if task, ok := in.Task.(string); ok {
		delivered := task != "" && deliverTask(rpc, paneID, task)
		result.TaskDelivered = &delivered
	}
	return result, nil
}

// ── stop ─────────────────────────────────────────────────────────────────────

type StopResult struct {
	PaneID string `json:"paneId"`
}

func Stop(rpc model.Rpc, paneID string) (StopResult, error) {
	if _, err := rpc("pane.close", map[string]any{"pane_id": paneID}); err != nil {
		return StopResult{}, err
	}
	return StopResult{PaneID: paneID}, nil
}

// ── rename ───────────────────────────────────────────────────────────────────

type RenameResult struct {
	Name string `json:"name"`
}

func Rename(rpc model.Rpc, target string, name any) (RenameResult, error) {
	clean := agentName(name)
	if clean == "" {
		return RenameResult{}, badRequest(nameRule)
	}
	if _, err := rpc("agent.rename", map[string]any{"target": target, "name": clean}); err != nil {
		return RenameResult{}, err
	}
	return RenameResult{Name: clean}, nil
}

// ── clear (fresh session = launch a replacement, then close the old pane) ─────

type ClearResult struct {
	PaneID    string `json:"paneId"`
	Name      string `json:"name"`
	ClosedOld bool   `json:"closedOld"`
	// the launch profile the replacement was started with (for the bridge to re-record)
	Profile string `json:"profile"`
	// the pane id resolved from the target and closed (the store-cleanup key)
	OldPaneID string `json:"oldPaneId"`
}

type ClearOptions struct {
	// the environment the replacement needs to stay what the old agent was (its
	// Claude account, say); an error refuses the clear before anything is opened
	EnvFor func(oldPaneID string) (map[string]string, error)
	// runs once the replacement is up; an error closes it and keeps the old agent
	Verify func(paneID string) error
}

// profileForAgentType finds the profile whose command matches a herdr-detected agent
// type ("" = none). The fallback scan takes the first match: the defaults first, then
// the rest sorted.
func profileForAgentType(profiles map[string]desk.LaunchProfile, detected string) string {
	if detected == "" {
		return ""
	}
	if _, ok := profiles[detected]; ok {
		return detected
	}
	var keys, rest []string
	for _, k := range desk.ProfileOrder {
		if _, ok := profiles[k]; ok {
			keys = append(keys, k)
		}
	}
	for k := range profiles {
		if _, isDefault := desk.DefaultProfiles[k]; !isDefault {
			rest = append(rest, k)
		}
	}
	sort.Strings(rest)
	lower := jsLower(detected)
	for _, key := range append(keys, rest...) {
		k := jsLower(key)
		if strings.Contains(lower, k) || strings.Contains(k, lower) {
			return key
		}
	}
	return ""
}

// Clear replaces the agent target with a fresh one of the same profile, in the
// same place. lookupProfile (may be nil) gives the profile the bridge started a pane
// with ("" = unknown).
func Clear(rpc model.Rpc, profiles map[string]desk.LaunchProfile, target string, lookupProfile func(paneID string) string, opts ClearOptions) (ClearResult, error) {
	raw, err := rpc("agent.get", map[string]any{"target": target})
	if err != nil {
		return ClearResult{}, err
	}
	agent := model.AgentFromResult(raw)
	if agent == nil {
		return ClearResult{}, &model.LifecycleError{Status: 404, Code: "not_found", Message: "agent not found"}
	}

	// target may be an agent name, not a pane id: resolve to the pane id herdr reports
	// so the profile lookup and later store cleanup key by the right thing
	oldPaneID, _ := model.Str(agent, "pane_id")
	if oldPaneID == "" {
		return ClearResult{}, &model.LifecycleError{Status: 502, Code: "error", Message: "agent has no pane id"}
	}

	// Prefer the profile this agent was actually started with: inferring from herdr's
	// detected type collapses a custom variant (e.g. "claude-yolo") back onto the base
	// "claude" profile and drops its argv. Fall back to inference for agents the
	// bridge didn't start.
	key := ""
	if lookupProfile != nil {
		key = lookupProfile(oldPaneID)
	}
	if _, ok := profiles[key]; key == "" || !ok {
		detected, _ := model.Str(agent, "agent")
		if key = profileForAgentType(profiles, detected); key == "" {
			v, present := agent["agent"]
			desc := model.JSString(v)
			if present && v == nil {
				desc = "null"
			}
			return ClearResult{}, &model.LifecycleError{Status: 422, Code: "no_profile", Message: "no launch profile matches agent type: " + desc}
		}
	}

	// Relaunch where the agent was launched (the shell's cwd), not where its
	// foreground process wandered: the same dir keeps its identity (e.g. the
	// orchestrator, recognized by its launch dir) and its project context.
	launchCwd, _ := model.Str(agent, "cwd")
	foregroundCwd, _ := model.Str(agent, "foreground_cwd")
	cwd := model.FirstNonEmpty(launchCwd, foregroundCwd)

	// a split of the old pane, so the replacement stays in the old agent's tab/workspace
	// and takes over its slot once the old pane closes
	splitParams := map[string]any{"target_pane_id": oldPaneID, "direction": "right", "focus": false}
	if cwd != "" {
		splitParams["cwd"] = cwd
	}
	var env map[string]string
	if opts.EnvFor != nil {
		if env, err = opts.EnvFor(oldPaneID); err != nil {
			return ClearResult{}, err
		}
	}
	splitParams["env"] = launchEnv(env)
	raw, err = rpc("pane.split", splitParams)
	if err != nil {
		return ClearResult{}, err
	}
	var split struct {
		Pane struct {
			PaneID string `json:"pane_id"`
		} `json:"pane"`
	}
	json.Unmarshal(raw, &split)
	paneID := split.Pane.PaneID
	name := autoName(key)
	launched := false
	err = func() error {
		if paneID == "" {
			return &model.LifecycleError{Status: 502, Code: "error", Message: "herdr returned no pane to start the replacement in"}
		}
		if _, err := launchInPane(rpc, paneID, profiles[key], name); err != nil {
			return err
		}
		launched = true
		if opts.Verify != nil {
			return opts.Verify(paneID)
		}
		return nil
	}()
	if err != nil {
		if !launched {
			closeQuietly(rpc, paneID)
			return ClearResult{}, err
		}
		// a failed verify: say whether the replacement could be stopped (it may still run)
		return ClearResult{}, &model.LifecycleError{Status: 409, Code: "start_undone",
			Message: err.Error() + "; the old agent was kept (the new one: " + stopStarted(rpc, paneID) + ")"}
	}

	// A close failure just leaves the old pane around (reported), rather than failing an
	// otherwise-successful clear.
	_, err = rpc("pane.close", map[string]any{"pane_id": oldPaneID})
	return ClearResult{PaneID: paneID, Name: name, ClosedOld: err == nil, Profile: key, OldPaneID: oldPaneID}, nil
}

// ── create a git worktree (herdr worktree.create) ─────────────────────────────

// CreateWorktreeInput is a worktree to create; every field is decoded JSON (nil =
// absent).
type CreateWorktreeInput struct {
	// the repo to branch from: a cwd inside it (herdr resolves the repo root)
	Repo any
	// or an existing workspace in that repo
	Workspace any
	// new branch name; herdr auto-generates a `worktree/…` name when blank
	Branch any
	// base ref for the new branch (e.g. "origin/main"); herdr's default when blank
	Base any
	// checkout dir for the worktree; herdr's worktrees dir when absent
	Path any
}

// WorktreeInput is a placed worktree spec (decoded JSON, gitx.PlaceWorktree's) as CreateWorktree's input.
func WorktreeInput(m map[string]any) CreateWorktreeInput {
	return CreateWorktreeInput{Repo: model.JSField(m, "repo"), Workspace: model.JSField(m, "workspace"),
		Branch: model.JSField(m, "branch"), Base: model.JSField(m, "base"), Path: model.JSField(m, "path")}
}

type CreateWorktreeResult struct {
	WorkspaceID  *string `json:"workspaceId"`
	CheckoutPath string  `json:"checkoutPath"`
	Branch       *string `json:"branch"`
	// the worktree's root shell pane
	PaneID *string `json:"paneId"`
	// the tab it is in ("": herdr said none)
	tabID string
}

func CreateWorktree(rpc model.Rpc, in CreateWorktreeInput) (CreateWorktreeResult, error) {
	for _, f := range []struct {
		name string
		v    any
	}{{"repo", in.Repo}, {"workspace", in.Workspace}, {"branch", in.Branch}, {"base", in.Base}} {
		if _, ok := f.v.(string); f.v != nil && !ok {
			return CreateWorktreeResult{}, badRequest(f.name + " must be a string")
		}
	}
	if s, ok := in.Path.(string); in.Path != nil && (!ok || s == "") {
		return CreateWorktreeResult{}, badRequest("path must be a non-empty string")
	}
	repo, _ := in.Repo.(string)
	workspace, _ := in.Workspace.(string)
	if repo == "" && workspace == "" {
		return CreateWorktreeResult{}, badRequest("repo (a cwd in the repo) or workspace is required")
	}

	params := map[string]any{"focus": false}
	if repo != "" {
		params["cwd"] = repo
	}
	if workspace != "" {
		params["workspace_id"] = workspace
	}
	branch, _ := in.Branch.(string)
	if branch = model.JSTrim(branch); branch != "" {
		params["branch"] = branch
	}
	base, _ := in.Base.(string)
	if base = model.JSTrim(base); base != "" {
		params["base"] = base
	}
	if path, ok := in.Path.(string); ok {
		params["path"] = path
	}

	// herdr's worktree_created result carries the git-worktree object as `worktree`
	// (its checkout dir is `path`, NOT `checkout_path`) and the opened workspace as
	// `workspace` (whose own `worktree.checkout_path` is the same dir) + a `root_pane`.
	raw, err := rpc("worktree.create", params)
	if err != nil {
		return CreateWorktreeResult{}, err
	}
	var res struct {
		Worktree struct {
			Path            string  `json:"path"`
			Branch          *string `json:"branch"`
			OpenWorkspaceID *string `json:"open_workspace_id"`
		} `json:"worktree"`
		Workspace struct {
			WorkspaceID *string `json:"workspace_id"`
			Worktree    struct {
				CheckoutPath string `json:"checkout_path"`
			} `json:"worktree"`
		} `json:"workspace"`
		Tab struct {
			TabID string `json:"tab_id"`
		} `json:"tab"`
		RootPane struct {
			PaneID *string `json:"pane_id"`
		} `json:"root_pane"`
	}
	json.Unmarshal(raw, &res)
	checkoutPath := model.FirstNonEmpty(res.Worktree.Path, res.Workspace.Worktree.CheckoutPath)
	if checkoutPath == "" {
		return CreateWorktreeResult{}, &model.LifecycleError{Status: 502, Code: "error", Message: "worktree created but herdr returned no checkout path"}
	}
	out := CreateWorktreeResult{WorkspaceID: res.Workspace.WorkspaceID, CheckoutPath: checkoutPath, Branch: res.Worktree.Branch,
		PaneID: res.RootPane.PaneID, tabID: res.Tab.TabID}
	if out.WorkspaceID == nil {
		out.WorkspaceID = res.Worktree.OpenWorkspaceID
	}
	if out.Branch == nil {
		out.Branch = model.Strp(branch)
	}
	return out, nil
}

// envTab replaces a new worktree's first tab, whose shell herdr opened with no env (worktree.create takes none), with
// one at its checkout whose shell has env (layout.apply opens it before it closes the old one, so the workspace never
// empties), and is that tab's pane ("": herdr said none).
func envTab(rpc model.Rpc, wt CreateWorktreeResult, env map[string]string) (string, error) {
	if wt.tabID == "" {
		return "", &model.LifecycleError{Status: 502, Code: "error", Message: "worktree created but herdr returned no tab"}
	}
	raw, err := rpc("layout.apply", map[string]any{"tab_id": wt.tabID, "focus": false,
		"root": map[string]any{"type": "pane", "cwd": wt.CheckoutPath, "env": env}})
	if err != nil {
		return "", err
	}
	var res struct {
		Layout struct {
			Root struct {
				PaneID string `json:"pane_id"`
			} `json:"root"`
		} `json:"layout"`
	}
	json.Unmarshal(raw, &res)
	return res.Layout.Root.PaneID, nil
}

// rollbackWorktree removes a worktree we just created (rollback). It never fails: a
// failed rollback leaves a worktree behind, but must not mask the original
// agent-start error the caller is about to see.
func rollbackWorktree(rpc model.Rpc, workspaceID *string) {
	if workspaceID != nil && *workspaceID != "" {
		rpc("worktree.remove", map[string]any{"workspace_id": *workspaceID, "force": true})
	}
}

// checkoutInUse is whether an agent works in a checkout: one in its workspace, or
// one launched in or moved into dir from any other workspace. Removing the checkout
// would pull its working directory away.
func checkoutInUse(panes []model.RawPane, workspaceID, dir string) bool {
	inDir := func(c string) bool { return c != "" && (c == dir || strings.HasPrefix(c, dir+"/")) }
	for _, p := range panes {
		if p.Agent != "" && (p.WorkspaceID == workspaceID || inDir(p.Cwd) || inDir(p.ForegroundCwd)) {
			return true
		}
	}
	return false
}
