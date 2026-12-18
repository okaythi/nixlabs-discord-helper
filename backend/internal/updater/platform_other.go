//go:build !linux

package updater

import "os"

// DetectStorageType defaults to "ssd" on non-Linux platforms.
func DetectStorageType(dir string) string {
	return "ssd"
}

func preallocateFile(f *os.File, size int64) {}

func syncFileData(f *os.File) error {
	return f.Sync()
}
