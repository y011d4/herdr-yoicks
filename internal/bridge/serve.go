package bridge

// The bridge process.

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/gitx"
	"github.com/y011d4/herdr-yoicks/internal/herdr"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

var logf = log.Printf

// verifiedProtocol is the herdr socket protocol the bridge was verified against
// (herdr 0.9.5). Another one may well work; nobody has checked it.
const verifiedProtocol = 22

// herdrVersionText names a herdr and warns when its protocol isn't verifiedProtocol.
func herdrVersionText(version string, protocol int) string {
	text := fmt.Sprintf("herdr %s, protocol %d", model.FirstNonEmpty(version, "(unknown version)"), protocol)
	if protocol != verifiedProtocol {
		text += fmt.Sprintf(" (warning: only protocol %d is verified; if something fails, report it with the output of `herdr api schema --json`)", verifiedProtocol)
	}
	return text
}

// Serve runs the bridge until SIGINT or SIGTERM: it writes the orchestrators'
// dirs, reads (or makes) the token, serves HTTP + WS on the configured address and
// keeps a herdr connection. web is the built web UI, rules the bundled
// orchestrator/rules.md.
func Serve(web fs.FS, rules string) error {
	// a binary built before the web UI has only embed.go's placeholder: fail its
	// start (and with it a redeploy) instead of serving a phone nothing
	if _, err := fs.Stat(web, "index.html"); err != nil {
		if dir := os.Getenv("YOICKS_WEB_DIR"); dir != "" { // main.go's: the web UI comes from there
			return fmt.Errorf("no web UI in YOICKS_WEB_DIR (%s): it has no index.html (pnpm run build:web)", dir)
		}
		return errors.New("this binary has no web UI: build it first (pnpm run build:web), then go build ./cmd/yoicks; or set YOICKS_WEB_DIR")
	}
	log.SetFlags(0) // the lines go to bridge.log as they are
	// the default Desk, where there is none, before anything reads one
	if err := desk.Prepare(desk.DataDir(account.Home())); err != nil {
		return err
	}
	cfg := desk.Load()
	desk.Tighten(cfg.File, cfg.DataDir)

	// the orchestrators' dirs exist from the start, so their local.md can be
	// edited before the first start (each start writes them again)
	for _, def := range cfg.Orchestrators {
		if err := desk.EnsureDir(def, rules); err != nil {
			log.Printf("orchestrator %s: could not write %s: %s", def.Name, def.Dir, err)
		}
	}
	if _, err := initAuth(cfg.StateDir); err != nil {
		return err
	}

	var srv *server // set before the client starts, which is when callbacks begin
	lastHerdr := "" // OnState runs on the client's one goroutine
	client := herdr.NewClient(cfg.SocketPath, withWorktrees(herdr.Callbacks{
		OnState: func(st *model.State) {
			// herdr's version on connect, and again when it changes (herdr updated)
			if p := st.Herdr.Protocol; p != nil {
				version := ""
				if st.Herdr.Version != nil {
					version = *st.Herdr.Version
				}
				if line := herdrVersionText(version, *p); line != lastHerdr {
					fmt.Println("[herdr] " + line)
					lastHerdr = line
				}
			}
			srv.broadcastState()
		},
		OnAgentStatus: func(change model.StatusChange, st *model.State) {
			srv.broadcastAgentStatus(change, st)
			go sendNtfyNotification(change, st, cfg.NotifyURL)
		},
		OnConnectionChange: func(connected bool) {
			fmt.Printf("[herdr] %s\n", map[bool]string{true: "connected", false: "disconnected"}[connected])
		},
	}))
	srv = newServer(cfg, client, web, rules)
	defer srv.close()
	srv.activity.Started(buildOf(web)) // each Desk's activity log: deployed, or restarted
	srv.deployFailed()
	// asked from the app (POST /api/bridge/restart): it ends as on a SIGTERM, then runs itself again
	restart := make(chan struct{}, 1)
	srv.restart = func() {
		select {
		case restart <- struct{}{}:
		default:
		}
	}

	ln, err := net.Listen("tcp", net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port)))
	if err != nil {
		client.Destroy()
		return err
	}
	base := fmt.Sprintf("http://%s:%d", cfg.Host, cfg.Port)
	fmt.Printf("yoicks %s listening on %s\n", Version, base)
	// never the token: this goes to the run pane and bridge.log, which workers read
	fmt.Printf("connect: %s (the link with its token: %s)\n", base, connectHint)
	// direnv picks the accounts of dirs (account.OfDir): without it, a dir's account is unknown
	if p, err := exec.LookPath("direnv"); err == nil {
		fmt.Println("[yoicks] direnv: " + p)
	} else {
		fmt.Println("[yoicks] direnv: not found (dirs' Claude accounts can't be read)")
	}
	client.Start()
	srv.startHeadless()

	hs := &http.Server{
		Handler: srv,
		// The 5 min request timeout is set per request in ServeHTTP. WS connections are
		// hijacked, so none of these apply to them.
		ReadHeaderTimeout: 60 * time.Second,
		IdleTimeout:       5 * time.Second,
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	served := make(chan error, 1)
	go func() { served <- hs.Serve(ln) }()
	again := false
	select {
	case err := <-served:
		srv.shutdownHeadless()
		client.Destroy()
		return err
	case <-ctx.Done():
	case <-restart:
		again = true
	}
	fmt.Println("[yoicks] shutting down")
	// all within yoicks stop's 5 s: the headless children (≤2 s, in parallel), then the rest
	began := time.Now()
	critsDone := srv.crits.StopAll() // in parallel with the headless children's
	srv.shutdownHeadless()
	critsDone()
	client.Destroy()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), max(500*time.Millisecond, 3*time.Second-time.Since(began)))
	defer cancel()
	_ = hs.Shutdown(shutdownCtx) // whatever is still open then is cut off
	// a stop asked for while it was ending for the restart (yoicks stop, right after) wins: the
	// signal went to this image, and the next one would know nothing of it
	if again && ctx.Err() != nil {
		fmt.Println("[yoicks] stopped instead of restarting: a stop was asked for meanwhile")
		return nil
	}
	if again {
		// in the same process: its pid (the pid file's), its log and its environment (herdr's
		// plugin dirs among it) stay. The orchestrators that ran are resumed, as after any restart.
		fmt.Println("[yoicks] restarting: " + selfExe + " serve")
		return syscall.Exec(selfExe, []string{selfExe, "serve"}, os.Environ())
	}
	return nil
}

// selfExe is this binary's path as the process began: what a restart runs again (by then the
// file there may be a newer build, as for a stop and a start).
var selfExe, _ = os.Executable()

// withWorktrees gives the herdr client's states the git context its snapshots lack: gitx.Enrich on each, gitx.Refresh
// for its workspaces' paths.
func withWorktrees(cb herdr.Callbacks) herdr.Callbacks {
	cb.Enrich = func(s *model.State) *model.State { return gitx.Enrich(s, nil) }
	cb.Resolve = func(s *model.State, changed func()) {
		var cwds []string
		for _, ws := range s.Workspaces {
			if cwd := gitx.CwdFor(ws); cwd != "" {
				cwds = append(cwds, cwd)
			}
		}
		gitx.Refresh(cwds, changed)
	}
	return cb
}
