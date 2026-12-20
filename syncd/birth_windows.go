package main

import (
	"os"
	"syscall"
)

func created(path string) int64 {
	s, err := os.Lstat(path)
	if err != nil || !s.IsDir() {
		return 0
	}
	f, ok := s.Sys().(*syscall.Win32FileAttributeData)
	if !ok || f.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return 0
	}
	return f.CreationTime.Nanoseconds() / 1e6
}
