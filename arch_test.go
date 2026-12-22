package yoicks

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"os/exec"
	"slices"
	"strings"
	"testing"
)

const mod = "github.com/y011d4/herdr-yoicks/internal/"

// pure is the files that do no I/O: they import the standard library but its I/O, and internal/model, and never read
// the clock; the value is what else one imports (the pure parts of those packages), left to fix.
var pure = map[string][]string{
	"internal/question/keys.go": nil, "internal/question/prompt.go": nil, "internal/question/ghost.go": nil,
	"internal/transcript/normalize.go": nil, "internal/schedule/schedule.go": nil, "internal/schedule/tool.go": nil, "internal/review/messages.go": nil,
	"internal/app/headless_stream.go": {`"` + mod + `activity"`, `"` + mod + `transcript"`},
}

// The dependency rules: internal/model imports only the standard library, a pure file only model, and nothing but the
// transport (app, cli, httpapi) imports the transport.
func TestArchitecture(t *testing.T) {
	out, err := exec.Command("go", "list", "-deps", "-json=ImportPath,Deps", "./internal/...").Output()
	if err != nil {
		t.Fatal(err)
	}
	transport := []string{mod + "app", mod + "cli", mod + "httpapi"}
	for dec := json.NewDecoder(strings.NewReader(string(out))); dec.More(); {
		var p struct {
			ImportPath string
			Deps       []string
		}
		if err := dec.Decode(&p); err != nil {
			t.Fatal(err)
		}
		for _, d := range p.Deps {
			if p.ImportPath == mod+"model" && strings.Contains(strings.Split(d, "/")[0], ".") ||
				strings.HasPrefix(p.ImportPath, mod) && !slices.Contains(transport, p.ImportPath) && slices.Contains(transport, d) {
				t.Errorf("%s imports %s", p.ImportPath, d)
			}
		}
	}
	for file, also := range pure {
		f, err := parser.ParseFile(token.NewFileSet(), file, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, s := range f.Imports {
			if p := s.Path.Value; slices.Contains([]string{`"os"`, `"os/exec"`, `"os/user"`, `"net"`, `"net/http"`, `"io/fs"`, `"path/filepath"`, `"syscall"`}, p) ||
				strings.Contains(strings.Split(p, "/")[0], ".") && p != `"`+mod+`model"` && !slices.Contains(also, p) {
				t.Errorf("%s imports %s", file, p)
			}
		}
		ast.Inspect(f, func(n ast.Node) bool {
			if s, ok := n.(*ast.SelectorExpr); ok && s.Sel.Name == "Now" {
				if x, ok := s.X.(*ast.Ident); ok && x.Name == "time" {
					t.Errorf("%s reads the clock", file)
				}
			}
			return true
		})
	}
}
