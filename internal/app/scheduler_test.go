package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/schedule"
)

// startSchedules is a headless Desk (h1, on fakeclaude) whose desk.json has the schedules given.
func startSchedules(t *testing.T, schedules string) *hlBridge {
	t.Helper()
	b := startHeadless(t, t.TempDir(), nil, nil)
	b.srv.cfg.File = filepath.Join(t.TempDir(), "config.json")
	setSchedules(t, b, schedules)
	return b
}

func setSchedules(t *testing.T, b *hlBridge, schedules string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(b.srv.headless["h1"].def.Desk, "desk.json"), []byte(`{"label": "H1", "schedules": `+schedules+`}`), 0o600); err != nil {
		t.Fatal(err)
	}
}

// schedResult is what h1's schedule id did last ("" = nothing yet; "-": not listed).
func schedResult(b *hlBridge, id string) string {
	for _, v := range b.srv.sched.Views("h1") {
		if v.ID == id && v.Last != nil {
			return v.Last.Text
		} else if v.ID == id {
			return ""
		}
	}
	return "-"
}

// The runner on a real Desk: a check (a command run) finds a new line, its wake-up waits in the Desk's queue and reaches
// its child, marked told once written; turned off, one still queued is taken back; a failing check is alerted on the
// PC; a config.json or its desk.json that doesn't parse runs none.
func TestSchedulesThroughTheDesk(t *testing.T) {
	out := filepath.Join(t.TempDir(), "out")
	on := `[{"id": "list", "every": 1, "tz": "UTC", "command": "cat ` + out + `", "wake_on": "new_lines", "prompt": "Each."}]`
	b := startSchedules(t, on)
	b.start(t)
	b.waitStatus(t, "idle")
	t0 := time.Now() // the runner marks a wake-up told at its own time: the PC's
	look := func(m int, lines string) {
		t.Helper()
		if os.Remove(out); lines != "" {
			os.WriteFile(out, []byte(lines), 0o600)
		}
		b.srv.lookSchedules(t0.Add(time.Duration(m) * time.Minute))
	}
	look(0, "a\n") // its baseline
	look(1, "a\nb\n")
	look(2, "a\nb\n") // still in the Desk's queue (its clock hasn't moved): nothing more
	if got := schedResult(b, "list"); got != "on its way to its Desk: 1 new line" || b.queuedWakes() != 1 {
		t.Fatalf("%q, %d queued", got, b.queuedWakes())
	}
	setSchedules(t, b, strings.Replace(on, `"every"`, `"enabled": false, "every"`, 1))
	look(3, "a\nb\n")
	if b.clock.Advance(wakeCoalesce); len(b.wakesWith(t, `[yoicks] schedule "`)) != 0 || schedResult(b, "list") != "" {
		t.Errorf("turned off, yet told: %q", b.wakesWith(t, `[yoicks] schedule "`))
	}
	setSchedules(t, b, on)
	look(4, "a\nb\n") // a new baseline
	look(5, "a\nb\nc\n")
	waitUntil(t, 10*time.Second, "the wake-up told", func() bool {
		b.clock.Advance(wakeCoalesce)
		return schedResult(b, "list") == "woke its Desk: 1 new line"
	})
	var got []string
	waitUntil(t, 10*time.Second, "its child reads it", func() bool { // marked told once written to the pipe: read after
		got = b.wakesWith(t, "[yoicks] > ")
		return len(got) > 0
	})
	if !slices.Equal(got, []string{"[yoicks] > c"}) {
		t.Errorf("%q", got)
	}
	look(6, "") // cat fails
	b.srv.bg.Wait()
	if !slices.ContainsFunc(b.world.Notifications(), func(n map[string]any) bool {
		return n["title"] == "H1: schedule" && strings.HasPrefix(n["body"].(string), `schedule "list": its check failed: it exited with 1: cat: `)
	}) {
		t.Errorf("%v", b.world.Notifications())
	}
	for i, broken := range []string{b.srv.cfg.File, filepath.Join(b.srv.headless["h1"].def.Desk, "desk.json")} {
		os.Remove(b.srv.cfg.File)
		os.WriteFile(broken, []byte(`{"schedules": [`), 0o600)
		if look(7+i, "a\n"); len(b.srv.sched.Views("h1")) != 0 {
			t.Errorf("%s: %+v", broken, b.srv.sched.Views("h1"))
		}
	}
	if saved, _ := os.ReadFile(b.srv.headless["h1"].def.StateFile("schedules.json")); !strings.Contains(string(saved), `"list"`) {
		t.Errorf("its records went: %s", saved) // kept while the files can't be read
	}
}

// A check's lines stay told once the turn given them ended well, or the user stopped it; its turn failed, or claude ended
// first, they are told again. first is written with them (fakeclaude's script for their turn); busy: into a turn that runs.
func TestScheduleToldAgain(t *testing.T) {
	status := func(s string) func(*testing.T, *hlBridge) {
		return func(t *testing.T, b *hlBridge) { b.waitStatus(t, s) }
	}
	for _, c := range []struct {
		name, first string
		busy, again bool
		end         func(*testing.T, *hlBridge)
	}{
		{"ends well", "fine", false, false, status("done")},
		{"fails", "fail now", false, true, status("error")},
		{"fails, the turn before it well", "fail now", true, true, func(t *testing.T, b *hlBridge) { b.release(t); b.waitStatus(t, "error") }},
		{"claude dies", "crash now", false, true, func(t *testing.T, b *hlBridge) { waitUntil(t, 10*time.Second, "the restart", b.restartDue) }},
		{"a Stop", "hang now", false, true, func(t *testing.T, b *hlBridge) { b.ok(t, "stop", ""); b.start(t) }},
		{"■", "hang now", false, false, func(t *testing.T, b *hlBridge) { b.ok(t, "interrupt", "{}"); b.waitStatus(t, "idle") }},
		{"■ unanswered", "hang now", false, false, func(t *testing.T, b *hlBridge) {
			b.send(t, "deaf")
			b.waitStdin(t, `"content":"deaf"`)
			go b.post(t, "interrupt", "{}")
			waitUntil(t, 10*time.Second, "claude started again", func() bool {
				b.clock.Advance(2 * time.Second)
				runs, _ := b.runs(t)
				return len(runs) == 2
			})
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			out := filepath.Join(t.TempDir(), "out")
			b := startSchedules(t, `[{"id": "list", "every": 1, "tz": "UTC", "command": "cat `+out+`", "wake_on": "new_lines", "prompt": "Each."}]`)
			b.start(t)
			b.waitStatus(t, "idle")
			if c.busy {
				b.queue(t, "hang:taken", "hang")
			}
			t0 := time.Now()
			os.WriteFile(out, []byte("a\n"), 0o600)
			b.srv.lookSchedules(t0) // its baseline
			os.WriteFile(out, []byte("a\nb\n"), 0o600)
			b.srv.headless["h1"].queueSchedule(c.first)
			b.srv.lookSchedules(t0.Add(time.Minute))
			b.clock.Advance(wakeCoalesce)
			b.waitStdin(t, `"content":"`+c.first+`\n[yoicks] schedule `)
			c.end(t, b)
			b.srv.lookSchedules(t0.Add(20 * time.Minute))
			if got := schedResult(b, "list"); (got == "on its way to its Desk: 1 new line") != c.again {
				t.Errorf("told again %v: %q", !c.again, got)
			}
		})
	}
}

// Run now's route: 404 for a Desk or a schedule not there (or a GET), the runner's refusals as theirs, its result once
// the run is done; a config.json that doesn't parse refuses it.
func TestScheduleRunNowRoute(t *testing.T) {
	b := startSchedules(t, `[{"id": "digest", "at": "09:00", "prompt": "Sum up."}, {"id": "off", "at": "09:00", "enabled": false, "prompt": "x"}]`)
	run := func(method, desk, id string) (int, string) {
		status, body, _ := b.do(t, method, "/api/orchestrators/"+desk+"/schedules/"+id+"/run", b.token, nil)
		return status, body
	}
	for _, c := range []struct {
		method, desk, id string
		status           int
		code             string
	}{{"POST", "h1", "digest", 409, "not_running"}, {"POST", "nope", "digest", 404, "not_found"}, {"GET", "h1", "digest", 404, "not_found"}} {
		if status, body := run(c.method, c.desk, c.id); status != c.status || !strings.Contains(body, `"`+c.code+`"`) {
			t.Errorf("%v: %d %s", c, status, body)
		}
	}
	b.start(t)
	b.waitStatus(t, "idle")
	if status, body := run("POST", "h1", "digest"); status != 200 ||
		!regexp.MustCompile(`^\{"ok":true,"result":\{"at":\d+,"ok":true,"text":"on its way to its Desk: its instruction"\}\}$`).MatchString(body) || b.queuedWakes() != 1 {
		t.Errorf("%d %s", status, body)
	}
	os.WriteFile(b.srv.cfg.File, []byte(`{"orchestrators": [`), 0o600)
	if status, body := run("POST", "h1", "digest"); status != 409 || !strings.Contains(body, `"config_unreadable"`) {
		t.Errorf("%d %s", status, body)
	}
}

// A deploy that failed after redeploy.sh stopped the bridge left a line in its state dir: the bridge, started on its
// previous build, wakes its first running Desk with it, once (none running: nobody, the line taken all the same).
func TestDeployFailedWakesADesk(t *testing.T) {
	state := t.TempDir()
	b := startHeadless(t, state, nil, nil)
	file := filepath.Join(state, "deploy-failed")
	line := "deploy of abc1234 (main) failed after the bridge was stopped: no healthz; the bridge was started on its previous build again"
	os.WriteFile(file, []byte(line+"\n"), 0o600)
	b.srv.deployFailed() // its Desk stopped
	if _, err := os.Stat(file); err == nil || b.queuedWakes() != 0 {
		t.Fatalf("a stopped Desk: file kept %v, %d queued", err == nil, b.queuedWakes())
	}
	os.WriteFile(file, []byte(line+"\n"), 0o600)
	b.start(t)
	b.waitStatus(t, "idle")
	b.srv.deployFailed()
	b.srv.deployFailed() // taken already
	var got []string
	waitUntil(t, 10*time.Second, "the wake-up", func() bool {
		b.clock.Advance(wakeCoalesce)
		got = b.wakesWith(t, "[yoicks] deploy of ")
		return len(got) > 0
	})
	if _, err := os.Stat(file); err == nil || !slices.Equal(got, []string{"[yoicks] " + line}) || b.queuedWakes() != 0 {
		t.Errorf("file kept %v, %q, %d queued", err == nil, got, b.queuedWakes())
	}
}

// The app sends a Desk's whole list with each save (a switch too): ten schedules at every limit fit in one PATCH.
func TestSchedulesPatchLargestList(t *testing.T) {
	b, _ := configBridge(t, "", `personal|{}|`)
	v, _ := b.configOf(t)
	list := make([]schedule.Fields, schedule.MaxPerDesk)
	for i := range list {
		list[i] = schedule.Fields{ID: fmt.Sprintf("s%d", i), Label: strings.Repeat("😀", schedule.MaxLabel), Enabled: true, Every: 5,
			Days: []string{"mon", "tue"}, Between: []string{"09:00", "19:00"}, TZ: "Asia/Tokyo", WakeOn: "new_lines",
			Command: strings.Repeat(`"`, schedule.MaxCommand), Prompt: strings.Repeat("😀", schedule.MaxPrompt)}
	}
	body, _ := json.Marshal(map[string]any{"baseRev": v.Rev, "schedules": desk.SchedulesEdit{Desk: "personal", List: list}})
	if len(body) <= httpapi.BodyLimit {
		t.Fatalf("only %d bytes", len(body))
	}
	if status, out := b.patchConfig(t, string(body)); status != 200 {
		t.Fatalf("%d bytes: %d %s", len(body), status, out)
	}
}

// The State has the Desks' schedules from the bridge's start, as their desk.json has them, not only from the minute's
// first look (Settings' Schedules row said "none" for that minute after each restart): one on (no "enabled": on), one off.
func TestScheduleViewsFromTheStart(t *testing.T) {
	data := t.TempDir()
	def := desk.OrchestratorDef{Name: "h1", Label: "H1"}.In(data)
	os.MkdirAll(def.Desk, 0o700)
	if err := os.WriteFile(filepath.Join(def.Desk, "desk.json"), []byte(`{"label": "H1", "schedules": [
	  {"id": "on", "at": "09:00", "tz": "UTC", "prompt": "x"},
	  {"id": "off", "enabled": false, "at": "09:00", "tz": "UTC", "prompt": "x"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	b := startBridge(t, desk.Config{StateDir: data, DataDir: data, Orchestrators: []desk.OrchestratorDef{def}}, nil, nil)
	code, body, _ := b.do(t, "GET", "/api/state", b.token, nil)
	var st model.ClientState
	if err := json.Unmarshal([]byte(body), &st); code != 200 || err != nil || len(st.Orchestrators) != 1 {
		t.Fatalf("%d %s", code, body)
	}
	var on []string
	for _, v := range st.Orchestrators[0].Schedules {
		if v.Enabled {
			on = append(on, v.ID)
		}
	}
	if got := st.Orchestrators[0].Schedules; len(got) != 2 || !slices.Equal(on, []string{"on"}) { // "1 of 2"
		t.Errorf("%+v", got)
	}
}

// A Desk's schedule tool: it lists and changes its own schedules through the app's save, each change told on the PC
// as the Desk's; a command it sets or changes waits for the user's approval and runs nothing till then. Only the app's
// PATCH /api/config approves, for the very command it names: never the tool, nor the Desk's bearer on either listener.
func TestDeskScheduleTool(t *testing.T) {
	b := startSchedules(t, `[{"id": "news", "at": "09:00", "prompt": "Sum up."}]`)
	b.start(t)
	b.waitStatus(t, "idle")
	h := b.srv.headless["h1"]
	cs, err := mcpClient(t, h.mcpURL, bearer(h))
	if err != nil {
		t.Fatal(err)
	}
	call := func(args map[string]any) (string, bool) {
		t.Helper()
		res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "schedule", Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		return res.Content[0].(*mcp.TextContent).Text, res.IsError
	}
	pending := func() string {
		t.Helper()
		v, _ := b.configOf(t)
		for _, c := range v.Orchestrators[0].Schedules {
			if c.ID == "prs" {
				return c.Pending
			}
		}
		return "-"
	}
	if text, isErr := call(map[string]any{}); isErr || !strings.HasPrefix(text, `- news: on, at 09:00, next `) || !strings.HasSuffix(text, `, not run yet, no check, "Sum up."`) {
		t.Fatalf("%v %q", isErr, text)
	}
	text, isErr := call(map[string]any{"add": []any{map[string]any{"id": "prs", "every": 60, "command": "echo a", "prompt": "Tell me."}}})
	if isErr || !strings.Contains(text, "- prs: on, every 60 min, not run yet, check waiting for the user's approval") || !strings.Contains(text, "add a to-do item") ||
		pending() != schedule.CommandHash("echo a") {
		t.Fatalf("%v %q", isErr, text)
	}
	b.srv.bg.Wait()
	if !slices.ContainsFunc(b.world.Notifications(), func(n map[string]any) bool {
		return n["title"] == "yoicks: h1 changed its schedules" &&
			strings.HasPrefix(n["body"].(string), "schedules (h1's schedules: news, prs (its command set, waiting for the user's approval))")
	}) {
		t.Errorf("%v", b.world.Notifications())
	}
	for _, args := range []map[string]any{
		{"add": []any{map[string]any{"id": "fast", "every": 30, "prompt": "Look."}}}, // hourly at most
		{"approve": []any{schedule.CommandHash("echo a")}},                           // no such input
		{"edit": []any{map[string]any{"id": "prs", "pending": ""}}},
	} {
		if text, isErr := call(args); !isErr {
			t.Errorf("%v: %q", args, text)
		}
	}
	if call(map[string]any{"edit": []any{map[string]any{"id": "prs", "command": "echo a", "enabled": true}}}); pending() == "" {
		t.Fatal("approved by the Desk")
	}
	// the Desk's bearer reaches no config save: the bridge's API refuses it, its MCP listener serves only MCP
	approve, _ := json.Marshal(map[string]any{"baseRev": "", "schedules": map[string]any{"desk": "h1", "list": []any{}, "approve": map[string]string{"prs": pending()}}})
	if status, _, _ := b.do(t, "PATCH", "/api/config", bearer(h), approve); status != 401 {
		t.Errorf("the Desk's bearer on the API: %d", status)
	}
	req, _ := http.NewRequest("PATCH", strings.TrimSuffix(h.mcpURL, "/mcp")+"/api/config", strings.NewReader(string(approve)))
	req.Header.Set("Authorization", "Bearer "+bearer(h))
	if res, err := http.DefaultClient.Do(req); err == nil {
		res.Body.Close()
	}
	// waiting, it runs nothing: no look, no Run now
	b.srv.lookSchedules(time.Now().Add(2 * time.Hour))
	if got := schedResult(b, "prs"); got != "" || pending() == "" {
		t.Fatalf("%q", got)
	}
	if status, body, _ := b.do(t, "POST", "/api/orchestrators/h1/schedules/prs/run", b.token, nil); status != 409 || !strings.Contains(body, "waits for your approval") {
		t.Errorf("%d %s", status, body)
	}
	// the user approves it, as GET /api/config showed it
	userSave := func(approve map[string]string) (int, string) { // approve: by id, as Approve sends it
		t.Helper()
		v, _ := b.configOf(t)
		var list []schedule.Fields
		for _, c := range v.Orchestrators[0].Schedules {
			list = append(list, c.Fields)
		}
		body, _ := json.Marshal(map[string]any{"baseRev": v.Rev, "schedules": desk.SchedulesEdit{Desk: "h1", List: list, Approve: approve}})
		return b.patchConfig(t, string(body))
	}
	if status, body := userSave(nil); status != 200 || pending() == "" {
		t.Fatalf("approved unasked: %d %s", status, body)
	}
	if status, body := userSave(map[string]string{"news": pending()}); status != 409 || pending() == "" { // named for another one
		t.Fatalf("approved for another schedule: %d %s", status, body)
	}
	if status, body := userSave(map[string]string{"prs": pending()}); status != 200 || pending() != "" {
		t.Fatalf("%d %s", status, body)
	}
	waitUntil(t, 10*time.Second, "its first run, approved", func() bool { // (the save's own look may run it first)
		b.srv.lookSchedules(time.Now().Add(3 * time.Hour))
		return schedResult(b, "prs") != "" // its check ran
	})
	// approved: the Desk turns it off but can't remove it; a change of its command waits again
	if text, isErr := call(map[string]any{"remove": []any{"prs"}}); !isErr || !strings.Contains(text, "turn it off instead") {
		t.Errorf("%v %q", isErr, text)
	}
	if text, isErr := call(map[string]any{"edit": []any{map[string]any{"id": "prs", "enabled": false}}}); isErr || !strings.Contains(text, "- prs: off,") {
		t.Errorf("%v %q", isErr, text)
	}
	if call(map[string]any{"edit": []any{map[string]any{"id": "prs", "command": "echo b"}}}); pending() != schedule.CommandHash("echo b") {
		t.Errorf("changed, yet %q", pending())
	}
	// still the user's to remove, its command having been theirs (approved) before the Desk changed it
	if text, isErr := call(map[string]any{"remove": []any{"prs"}}); !isErr || !strings.Contains(text, "turn it off instead") {
		t.Errorf("removed once changed: %v %q", isErr, text)
	}
	// a prompt-only one goes, its contents in the answer
	if text, isErr := call(map[string]any{"remove": []any{"news"}}); isErr || !strings.Contains(text, `removed news, to add again: {"id":"news","prompt":"Sum up.","at":"09:00"}`) {
		t.Errorf("%v %q", isErr, text)
	}
	// through Claude Code (fakeclaude): the call and its answer in the transcript
	b.send(t, `call schedule {}`)
	b.waitStatus(t, "done")
	if _, tr, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil); !strings.Contains(tr, `tool: - prs: off, every 60 min`) {
		t.Errorf("transcript %s", tr)
	}
}
