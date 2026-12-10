package app

// The Claude Code versions yoicks supports (claude-versions.txt, the matrix's list) and the warnings for one outside
// them: a Desk's own claude (versionWarning) and its account's workers (workerVersionWarning). Pure; nothing is refused.

import (
	_ "embed"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

//go:embed claude-versions.txt
var claudeVersionsFile string

// supportedVersions is claude-versions.txt's list, oldest first (a test may swap it).
var supportedVersions = mustVersions(claudeVersionsFile)

var versionRe = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`)

// parseVersions reads a versions file: a version per line, blank lines and whole-line # comments skipped, anything
// else an error (the workflow and the canary script read it with grep: no spaces, no trailing comments). Oldest first.
func parseVersions(text string) ([]string, error) {
	var list []string
	for i, line := range strings.Split(text, "\n") {
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if !versionRe.MatchString(line) {
			return nil, fmt.Errorf("line %d: %q is not a version", i+1, line)
		}
		list = append(list, line)
	}
	if len(list) == 0 {
		return nil, errors.New("no version listed")
	}
	slices.SortFunc(list, func(a, b string) int {
		if a == b {
			return 0
		} else if atLeast(a, b) {
			return 1
		}
		return -1
	})
	return slices.Compact(list), nil
}

func mustVersions(text string) []string {
	list, err := parseVersions(text)
	if err != nil {
		panic("claude-versions.txt: " + err.Error())
	}
	return list
}

// versionStanding is Claude Code version v against list (oldest first): "" listed, "newer" than every listed one (not
// tested yet, or it failed), "older" than every one (no longer supported), else "unlisted" (one between them the matrix
// didn't pass, or not a version number).
func versionStanding(v string, list []string) string {
	switch {
	case slices.Contains(list, v):
		return ""
	case !versionRe.MatchString(v):
		return "unlisted"
	case atLeast(v, list[len(list)-1]):
		return "newer"
	case !atLeast(v, list[0]):
		return "older"
	}
	return "unlisted"
}

// supportedRange is the list as the warnings name it: "2.1.331–2.1.341".
func supportedRange() string {
	return supportedVersions[0] + "–" + supportedVersions[len(supportedVersions)-1]
}

// versionWarning is the warning for a Desk's Claude Code version outside the list ("" for a listed one), with the last
// check's result (check nil: none has run).
func versionWarning(version string, check *model.ClaudeCheck) string {
	var what string
	switch versionStanding(version, supportedVersions) {
	case "":
		return ""
	case "newer":
		what = " is newer than the supported versions (" + supportedRange() + "): not in the list yet"
	case "older":
		what = " is older than the supported versions (" + supportedRange() + "): update it"
	default:
		what = " isn't among the supported versions (" + supportedRange() + ")"
	}
	last := "no check has run (scripts/claude-canary.sh)"
	if check != nil {
		last = "the last check " + describeCheck(check)
	}
	return "Claude Code " + version + what + "; it keeps running; " + last
}

// workerVersionWarning is the warning for the workers (name, version) running a Claude Code version outside the list
// ("" for none).
func workerVersionWarning(workers [][2]string) string {
	var off []string
	for _, w := range workers {
		switch versionStanding(w[1], supportedVersions) {
		case "newer":
			off = append(off, w[0]+" "+w[1]+" (newer: not in the list yet)")
		case "older":
			off = append(off, w[0]+" "+w[1]+" (older: update it)")
		case "unlisted":
			off = append(off, w[0]+" "+w[1]+" (not among them)")
		}
	}
	if len(off) == 0 {
		return ""
	}
	return "Workers on Claude Code outside the supported versions (" + supportedRange() + "): " + strings.Join(off, ", ") + "; they keep running"
}
