//go:build !windows && !linux

package main

// Unknown birth time is never substituted with a modification time.
func created(string) int64 { return 0 }
