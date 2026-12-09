//go:build !linux

package model

import "syscall"

// ChildSysProcAttr: no Pdeathsig outside Linux, so only the shutdown ends a child.
func ChildSysProcAttr() *syscall.SysProcAttr { return &syscall.SysProcAttr{Setpgid: true} }
