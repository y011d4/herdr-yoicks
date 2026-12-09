package schedule

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

const (
	checkTimeout   = 30 * time.Second
	checkOutputMax = 64 << 10 // what of a check's output is read
)

// self is the bridge's own binary, a check's $YOICKS_BIN: `"$YOICKS_BIN" todo-status <desk>`.
var self, _ = os.Executable()

// checkError is a check that didn't give an answer: what went wrong, and (detail, the app's only: the command's own
// words may hold anything) what it said.
type checkError struct{ what, detail string }

func (e checkError) Error() string {
	if e.detail == "" {
		return e.what
	}
	return e.what + ": " + e.detail
}

// headBuffer keeps the first max bytes written, taking the rest without keeping it (model.CappedBuffer's failed write
// would end the command early).
type headBuffer struct {
	b   []byte
	max int
}

func (c *headBuffer) Write(p []byte) (int, error) {
	if room := c.max - len(c.b); room > 0 {
		c.b = append(c.b, p[:min(room, len(p))]...)
	}
	return len(p), nil
}

// runCheck runs a check's command, one line or a script, with /bin/sh -c, the command alone (nothing of the schedule is
// put into it); one starting with #! on that line's interpreter (checkScript). As the bridge's user, with its
// environment, in the home dir, no input; in a process group of its own, killed whole at checkTimeout and once the
// command is done (what it left running in the background goes with it), and, on Linux, when the bridge ends. The answer
// is its output (the first checkOutputMax bytes) when it exits 0.
func runCheck(ctx context.Context, command string) ([]byte, error) {
	argv, file := []string{"/bin/sh", "-c", command}, ""
	if strings.HasPrefix(command, "#!") {
		var err error
		if file, err = checkScript(command); err != nil {
			return nil, checkError{"it could not run", err.Error()}
		}
		defer os.Remove(file)
		// as Linux reads a #! line: the interpreter, the rest of the line as one argument, then the script's file (so the
		// file needs no exec bit, nor a temp dir that allows one)
		line, _, _ := strings.Cut(command[2:], "\n")
		line = strings.TrimSpace(line)
		argv = []string{line, file}
		if i := strings.IndexAny(line, " \t"); i >= 0 {
			argv = []string{line[:i], strings.TrimSpace(line[i:]), file}
		}
	}
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Dir = account.Home()
	cmd.Env = append(cmd.Environ(), "YOICKS_BIN="+self) // Environ: with PWD, as Dir
	cmd.SysProcAttr = model.ChildSysProcAttr()
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = time.Second
	out, stderr := &headBuffer{max: checkOutputMax}, &model.TailWriter{}
	cmd.Stdout, cmd.Stderr = out, stderr
	// Pdeathsig fires when the thread that started the command ends: this one is kept until it has
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	err := cmd.Run()
	if cmd.Process != nil {
		syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	var ee *exec.ExitError
	switch {
	case ctx.Err() != nil:
		return nil, checkError{fmt.Sprintf("no answer within %s", checkTimeout), ""}
	case errors.As(err, &ee):
		lines := checkLines([]byte(stderr.String()))
		detail := ""
		if len(lines) > 0 {
			detail = lines[len(lines)-1]
			if file != "" { // its interpreter may name the file, a new one each run: the same failure reads the same (one alert)
				detail = strings.ReplaceAll(detail, file, "script")
			}
			if r := []rune(detail); len(r) > 200 {
				detail = string(r[:200]) + "…"
			}
		}
		return nil, checkError{fmt.Sprintf("it exited with %d", ee.ExitCode()), detail}
	case err != nil:
		return nil, checkError{"it could not run", err.Error()}
	}
	return out.b, nil
}

// checkScript writes a #! check to a temp file of its own (0600, the bridge's TMPDIR), its last line ended, for its
// interpreter to read; the caller removes it.
func checkScript(command string) (string, error) {
	f, err := os.CreateTemp("", "yoicks-check-*")
	if err != nil {
		return "", err
	}
	_, err = f.WriteString(command + "\n")
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(f.Name())
		return "", err
	}
	return f.Name(), nil
}
