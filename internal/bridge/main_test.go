package bridge

import (
	"bytes"
	"io"
	"log"
	"os"
	"sync"
	"testing"
)

// testLog is where logf goes in tests, and logf is never assigned again after TestMain: a goroutine
// still logging as a test ends (an agent.list in flight when the fake herdr closes) would race the
// swap and its restore. A test reads the log with captureLog, whose SetOutput is synchronized with
// the logging.
var testLog = log.New(io.Discard, "", 0)

type logCapture struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (c *logCapture) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.buf.Write(p)
}

// String is the log so far, a line to each message.
func (c *logCapture) String() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.buf.String()
}

// captureLog collects the log until the test ends.
func captureLog(t *testing.T) *logCapture {
	t.Helper()
	c := &logCapture{}
	testLog.SetOutput(c)
	t.Cleanup(func() { testLog.SetOutput(io.Discard) })
	return c
}

func TestMain(m *testing.M) {
	logf = testLog.Printf
	log.SetOutput(io.Discard) // the herdr client's (internal/herdr) log, which went to logf before it moved there
	code := m.Run()
	if fakeClaudeDir != "" {
		os.RemoveAll(fakeClaudeDir)
	}
	os.Exit(code)
}
