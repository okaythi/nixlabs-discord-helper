//go:build linux

package updater

import (
	"fmt"
	"os"
	"strings"
	"syscall"
)

// DetectStorageType inspects Linux sysfs rotational flag for the block device
// backing dir, returning "hdd" for rotational media or "ssd" otherwise.
func DetectStorageType(dir string) string {
	info, err := os.Stat(dir)
	if err != nil {
		return "ssd"
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return "ssd"
	}
	dev := uint64(stat.Dev)
	major := ((dev >> 8) & 0xfff) | ((dev >> 32) & ^uint64(0xfff))
	minor := (dev & 0xff) | ((dev >> 12) & 0xffffff00)

	candidates := []string{
		fmt.Sprintf("/sys/dev/block/%d:%d/queue/rotational", major, minor),
		fmt.Sprintf("/sys/dev/block/%d:%d/../queue/rotational", major, minor),
	}
	for _, p := range candidates {
		data, err := os.ReadFile(p)
		if err == nil {
			val := strings.TrimSpace(string(data))
			if val == "1" {
				return "hdd"
			}
			if val == "0" {
				return "ssd"
			}
		}
	}
	return "ssd"
}

func preallocateFile(f *os.File, size int64) {
	if size > 0 {
		_ = syscall.Fallocate(int(f.Fd()), 0, 0, size)
	}
}

func syncFileData(f *os.File) error {
	if err := syscall.Fdatasync(int(f.Fd())); err != nil {
		return f.Sync()
	}
	return nil
}

// SupportsHotRestart reports whether the backend can exec into an updated binary in-place.
func SupportsHotRestart() bool {
	return true
}

// ExecSelf replaces the current backend process image in-place with binPath,
// preserving PID and CLI flags (including -port) so the desktop window stays attached.
func ExecSelf(binPath string) error {
	args := append([]string{binPath}, os.Args[1:]...)
	return syscall.Exec(binPath, args, os.Environ())
}
