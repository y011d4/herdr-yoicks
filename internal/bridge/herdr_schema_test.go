package bridge

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/worker"
)

// What this package and internal/worker decode from herdr and wait for, against herdr's schema (internal/herdr's
// schema_test.go has the rest and says how to check another herdr).
func TestHerdrSchemaBridgeTypes(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "testdata", "herdr-schema", "protocol-22.json"))
	if err != nil {
		t.Fatal(err)
	}
	type defs map[string]struct {
		Properties map[string]any `json:"properties"`
		Enum       []any          `json:"enum"`
	}
	var s struct {
		Schemas struct {
			Request struct {
				Defs defs `json:"$defs"`
			} `json:"request"`
			Response struct {
				Defs defs `json:"$defs"`
			} `json:"success_response"`
		} `json:"schemas"`
	}
	if err := json.Unmarshal(b, &s); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		typ reflect.Type
		def string
	}{
		{reflect.TypeFor[worker.OverviewAgent](), "AgentInfo"},
		{reflect.TypeFor[worker.OverviewSnapshot](), "SessionSnapshot"},
		{reflect.TypeFor[rawPaneInfo](), "PaneInfo"},
		{reflect.TypeFor[rawPaneInfo]().Field(1).Type.Elem(), "PaneScrollInfo"}, // Scroll
	} {
		props := s.Schemas.Response.Defs[c.def].Properties
		if props == nil {
			t.Fatalf("schema has no success_response.%s", c.def)
		}
		for i := range c.typ.NumField() {
			name, _, _ := strings.Cut(c.typ.Field(i).Tag.Get("json"), ",")
			if _, ok := props[name]; name != "" && name != "-" && !ok {
				t.Errorf("%s reads %q, which the schema's %s doesn't have", c.typ, name, c.def)
			}
		}
	}
	statuses := s.Schemas.Request.Defs["AgentStatus"].Enum
	for _, st := range slices.Concat(worker.UntilSettled, untilMoved) {
		if !slices.Contains(statuses, any(st)) {
			t.Errorf("status %s isn't herdr's", st)
		}
	}
}
