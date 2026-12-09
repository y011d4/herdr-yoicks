package model

import "syscall"

// ChildSysProcAttr puts a child process in its own process group (so a stop reaches what it started too) and kills it
// when the bridge dies without a shutdown (a crash, SIGKILL).
func ChildSysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setpgid: true, Pdeathsig: syscall.SIGKILL}
}
