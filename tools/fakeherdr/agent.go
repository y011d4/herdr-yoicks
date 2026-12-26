package fakeherdr

import (
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

// StartAgent starts cmd, a stand-in for a pane's agent, and returns once /proc has its command line and environment.
// Start alone returns in the middle of the exec: for a moment more they are its parent's, then empty.
func StartAgent(cmd *exec.Cmd) error {
	if err := cmd.Start(); err != nil || runtime.GOOS != "linux" {
		return err
	}
	has := func(file string, want []string) bool {
		got, _ := os.ReadFile(fmt.Sprintf("/proc/%d/%s", cmd.Process.Pid, file))
		return string(got) == strings.Join(append(want, ""), "\x00")
	}
	for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(time.Millisecond) {
		// the command line first: its environment may be its parent's very own
		if has("cmdline", cmd.Args) && has("environ", cmd.Environ()) {
			return nil
		}
	}
	cmd.Process.Kill()
	cmd.Wait()
	return fmt.Errorf("%s: not running its own code after 10 s", cmd.Path)
}
