//go:build !linux

package updater

import (
	"errors"
	"os"
)

// DetectStorageType defaults to "ssd" on non-Linux platforms.
func DetectStorageType(dir string) string {
	return "ssd"
}

func preallocateFile(f *os.File, size int64) {}

func syncFileData(f *os.File) error {
	return f.Sync()
}

// SupportsHotRestart reports whether the backend can exec into an updated binary in-place.
func SupportsHotRestart() bool {
	return false
}

// ExecSelf is unsupported on non-Linux platforms.
func ExecSelf(binPath string) error {
	return errors.New("in-place restart is not supported on this platform")
}
