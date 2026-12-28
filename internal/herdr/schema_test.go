package herdr

// What the bridge sends to herdr and reads back, against herdr's own API schema
// (`herdr api schema --json`). testdata/herdr-schema/protocol-22.json is herdr
// 0.9.5's. To check another herdr, save its schema there and point schemaFile at it:
// a missing method, parameter, field or event is what would break with it.
// (internal/app's herdr_schema_test.go checks internal/worker's types and the statuses the wake-ups name.)

import (
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

var schemaFile = filepath.Join("..", "..", "testdata", "herdr-schema", "protocol-22.json")

type jsonSchema = map[string]any

func loadSchema(t *testing.T) jsonSchema {
	t.Helper()
	b, err := os.ReadFile(schemaFile)
	if err != nil {
		t.Fatal(err)
	}
	var s jsonSchema
	if err := json.Unmarshal(b, &s); err != nil {
		t.Fatal(err)
	}
	return s
}

// schemaDef is schemas.<section>.$defs.<name>, or what a "#/schemas/…" ref points at.
func schemaDef(t *testing.T, s jsonSchema, section, name string) jsonSchema {
	t.Helper()
	d, _ := dig(s, "schemas", section, "$defs", name).(jsonSchema)
	if d == nil {
		t.Fatalf("schema has no %s.%s", section, name)
	}
	return d
}

func dig(v any, path ...string) any {
	for _, p := range path {
		m, _ := v.(jsonSchema)
		v = m[p]
	}
	return v
}

func resolveRef(t *testing.T, s jsonSchema, d jsonSchema) jsonSchema {
	t.Helper()
	ref, _ := d["$ref"].(string)
	if ref == "" {
		return d
	}
	parts := strings.Split(strings.TrimPrefix(ref, "#/schemas/"), "/") // section, $defs, name
	return schemaDef(t, s, parts[0], parts[2])
}

// oneOfByConst is the oneOf variant whose property key is the constant value.
func oneOfByConst(d jsonSchema, key, value string) jsonSchema {
	variants, _ := d["oneOf"].([]any)
	for _, v := range variants {
		if vm, _ := v.(jsonSchema); dig(vm, "properties", key, "const") == value {
			return vm
		}
	}
	return nil
}

// jsonFields is a struct type's JSON field names.
func jsonFields(t reflect.Type) []string {
	var out []string
	for i := range t.NumField() {
		if name, _, _ := strings.Cut(t.Field(i).Tag.Get("json"), ","); name != "" && name != "-" {
			out = append(out, name)
		}
	}
	return out
}

func checkFields(t *testing.T, what string, fields []string, d jsonSchema) {
	t.Helper()
	props, _ := d["properties"].(jsonSchema)
	for _, f := range fields {
		if _, ok := props[f]; !ok {
			t.Errorf("%s reads %q, which the schema doesn't have", what, f)
		}
	}
}

// The answers' fields the bridge reads: the snapshot and agent.list decoded into model's types, and
// those read field by field.
func TestSchemaResponses(t *testing.T) {
	s := loadSchema(t)
	for _, c := range []struct {
		goType reflect.Type
		def    string
	}{
		{reflect.TypeFor[model.RawSnapshot](), "SessionSnapshot"},
		{reflect.TypeFor[model.RawWorkspace](), "WorkspaceInfo"},
		{reflect.TypeFor[model.RawWorktree](), "WorkspaceWorktreeInfo"},
		{reflect.TypeFor[model.RawTab](), "TabInfo"},
		{reflect.TypeFor[model.RawPane](), "PaneInfo"},
		{reflect.TypeFor[model.RawAgentSession](), "AgentSessionInfo"},
		{reflect.TypeFor[model.RawAgentSeqs](), "AgentInfo"},
		{reflect.TypeFor[PaneInfo](), "PaneInfo"},
		{reflect.TypeFor[PaneInfo]().Field(1).Type.Elem(), "PaneScrollInfo"}, // Scroll
	} {
		checkFields(t, c.goType.String(), jsonFields(c.goType), schemaDef(t, s, "success_response", c.def))
	}
	for def, fields := range map[string][]string{
		"PaneProcessInfo":        {"foreground_process_group_id", "shell_pid", "foreground_processes"}, // internal/account, internal/app's panes.go
		"PaneProcessInfoProcess": {"pid", "name", "argv"},
		"AgentInfo":              {"agent_status", "state_change_seq", "completion_seq", "cwd", "pane_id", "name"}, // agent.get, agent.wait
		"WorkspaceInfo":          {"pane_count", "worktree"},                                                       // workspace.get
	} {
		checkFields(t, def, fields, schemaDef(t, s, "success_response", def))
	}
	// internal/worker's worktree start: worktree.create's tab, layout.apply's pane
	result := schemaDef(t, s, "success_response", "ResponseResult")
	checkFields(t, "worktree_created", []string{"workspace", "worktree", "tab", "root_pane"}, oneOfByConst(result, "type", "worktree_created"))
	checkFields(t, "layout_apply", []string{"layout"}, oneOfByConst(result, "type", "layout_apply"))
	checkFields(t, "LayoutDescription", []string{"root"}, schemaDef(t, s, "success_response", "LayoutDescription"))
	checkFields(t, "LayoutNode pane", []string{"pane_id"}, oneOfByConst(schemaDef(t, s, "success_response", "LayoutNode"), "type", "pane"))
}

// Every request the bridge and CLI send: those testdata/wire recorded, per operation, and those no wire recording
// has (status's ping; a headless orchestrator's tools and wake-ups, worker.TakeUp's Enter again and clearing included; an
// answer's text pasted into a dialog; a failed start's screen; the bridge closing a finished worker's pane). The
// method exists and takes each parameter, and the values herdr enumerates are its own.
func TestSchemaRequests(t *testing.T) {
	s := loadSchema(t)
	request, _ := dig(s, "schemas", "request").(jsonSchema)
	files, err := filepath.Glob(filepath.Join("..", "..", "testdata", "wire", "*.json"))
	if err != nil || len(files) == 0 {
		t.Fatal("no wire recordings", err)
	}
	type call struct {
		Method string         `json:"method"`
		Params map[string]any `json:"params"`
	}
	var calls []call
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		var rec struct {
			Herdr []call `json:"herdr"`
		}
		if err := json.Unmarshal(b, &rec); err != nil {
			t.Fatal(f, err)
		}
		calls = append(calls, rec.Herdr...)
	}
	for method, params := range map[string][]string{
		"ping":              nil,
		"agent.get":         {"target"},
		"agent.read":        {"target", "source", "lines"},
		"agent.prompt":      {"target", "text", "wait"},
		"agent.wait":        {"target", "until", "timeout_ms"},
		"agent.send_keys":   {"target", "keys"},
		"pane.send_text":    {"pane_id", "text"},
		"pane.send_input":   {"pane_id", "text"},
		"pane.read":         {"pane_id", "source", "format"},
		"pane.get":          {"pane_id"},
		"notification.show": {"title", "body", "sound"},
		"workspace.get":     {"workspace_id"},
	} {
		c := call{Method: method, Params: map[string]any{}}
		for _, p := range params {
			c.Params[p] = nil
		}
		calls = append(calls, c)
	}
	for _, c := range calls {
		variant := oneOfByConst(request, "method", c.Method)
		if variant == nil {
			t.Errorf("method %s isn't in the schema", c.Method)
			continue
		}
		checkFields(t, c.Method, slices.Collect(maps.Keys(c.Params)), resolveRef(t, s, dig(variant, "properties", "params").(jsonSchema)))
	}
	checkFields(t, "agent.prompt wait", []string{"until", "timeout_ms"}, schemaDef(t, s, "request", "AgentPromptWaitOptions"))
	checkFields(t, "layout.apply root", []string{"type", "cwd", "env"}, oneOfByConst(schemaDef(t, s, "request", "LayoutNode"), "type", "pane"))
	sounds, _ := schemaDef(t, s, "request", "NotificationShowSound")["enum"].([]any)
	for _, sound := range []string{"done", "request"} {
		if !slices.Contains(sounds, any(sound)) {
			t.Errorf("sound %s isn't herdr's", sound)
		}
	}
}

// events.subscribe: each subscription type exists and takes its fields.
func TestSchemaSubscriptions(t *testing.T) {
	s := loadSchema(t)
	sub := schemaDef(t, s, "request", "Subscription")
	for _, want := range buildSubscriptions([]string{"p1"}) {
		variant := oneOfByConst(sub, "type", want["type"])
		if variant == nil {
			t.Errorf("subscription %s isn't in the schema", want["type"])
			continue
		}
		checkFields(t, "subscription "+want["type"], slices.Collect(maps.Keys(want)), variant)
	}
}

// The event data fields model.ApplyEvent and the client read; keep in step with them.
func TestSchemaEvents(t *testing.T) {
	s := loadSchema(t)
	checkFields(t, "pane.agent_status_changed",
		[]string{"pane_id", "agent_status", "agent", "display_agent", "title"},
		schemaDef(t, s, "subscription_event", "PaneAgentStatusChangedEvent"))
	data := schemaDef(t, s, "event", "EventData")
	for event, fields := range map[string][]string{
		"workspace_focused": {"workspace_id"},
		"tab_focused":       {"tab_id"},
		"pane_focused":      {"pane_id"},
		"workspace_renamed": {"workspace_id", "label"},
		"tab_renamed":       {"tab_id", "label"},
	} {
		variant := oneOfByConst(data, "type", event)
		if variant == nil {
			t.Errorf("event %s isn't in the schema", event)
			continue
		}
		checkFields(t, event, fields, variant)
	}
}
