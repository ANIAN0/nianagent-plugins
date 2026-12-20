package core

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

// ActiveRuntime describes the currently running loopback social.exe engine instance.
type ActiveRuntime struct {
	State   string `json:"state"`
	DataDir string `json:"dataDir"`
	URL     string `json:"url"`
	Port    int    `json:"port"`
	Token   string `json:"token"`
	PID     int    `json:"pid"`
}

// ActivePointerPath returns the discovery path for standalone CLI sessions.
// Windows: %LOCALAPPDATA%\MoonSocial\active.json (fallback os.UserCacheDir()/MoonSocial/active.json).
func ActivePointerPath() string {
	if local := strings.TrimSpace(os.Getenv("LOCALAPPDATA")); local != "" {
		return filepath.Join(local, "MoonSocial", "active.json")
	}
	base, err := os.UserCacheDir()
	if err != nil || strings.TrimSpace(base) == "" {
		base = os.TempDir()
	}
	return filepath.Join(base, "MoonSocial", "active.json")
}

// WriteJSONAtomic writes JSON atomically via a same-directory temp file.
func WriteJSONAtomic(dst string, v any) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	tmp := dst + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, dst); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

// RemoveActivePointerIfOwned removes active.json only if its stored PID matches pid.
func RemoveActivePointerIfOwned(path string, pid int) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var rt ActiveRuntime
	if err := json.Unmarshal(raw, &rt); err != nil {
		return
	}
	if rt.PID == pid {
		_ = os.Remove(path)
	}
}
