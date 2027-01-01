package main

import (
	"bytes"
	"crypto/sha256"
	"debug/buildinfo"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var version = "0.1.1"

func writeResult(command string, data any, err error) {
	out := map[string]any{"schemaVersion": 1, "command": command, "ok": err == nil}
	if err != nil {
		out["error"] = map[string]string{"message": err.Error()}
	} else {
		out["data"] = data
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	if enc.Encode(out) != nil || err != nil {
		os.Exit(1)
	}
}

// A named kernel object serializes local writers without a database or stale lock files.
func lockID(key string) (func(), error) {
	name, _ := windows.UTF16PtrFromString(fmt.Sprintf("Local\\Decide-%x", sha256.Sum256([]byte(key))))
	handle, err := windows.CreateMutex(nil, false, name)
	if err != nil {
		if handle != 0 {
			windows.CloseHandle(handle)
		}
		return nil, errors.New("该记录正在处理，请稍后再查")
	}
	return func() { windows.CloseHandle(handle) }, nil
}

// One receipt identifies our own files and whether we added the user PATH entry.
// It contains no service configuration or decision data.
type receipt struct {
	Version   string `json:"version"`
	AddedPath bool   `json:"addedPath"`
}
type installation struct {
	Path      string `json:"path"`
	Installed bool   `json:"installed"`
	Version   string `json:"version,omitempty"`
	OnPath    bool   `json:"onPath"`
}

func includesPath(raw, dir string) bool {
	for _, s := range strings.Split(raw, ";") {
		expanded, err := registry.ExpandString(strings.Trim(strings.TrimSpace(s), `"`))
		if err == nil && strings.EqualFold(filepath.Clean(expanded), dir) {
			return true
		}
	}
	return false
}
func writePath(k registry.Key, kind uint32, path string) error {
	var err error
	if kind == registry.EXPAND_SZ {
		err = k.SetExpandStringValue("Path", path)
	} else {
		err = k.SetStringValue("Path", path)
	}
	if err != nil {
		return err
	}
	// Notify Explorer. Running shells keep their existing environment.
	env, _ := windows.UTF16PtrFromString("Environment")
	send := windows.NewLazySystemDLL("user32.dll").NewProc("SendMessageTimeoutW")
	_, _, _ = send.Call(0xffff, 0x1a, 0, uintptr(unsafe.Pointer(env)), 2, 1000, 0)
	return nil
}
func replaceFile(dir, dest string, input io.Reader) error {
	temp, err := os.CreateTemp(dir, ".decide-*")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	_, err = io.Copy(temp, input)
	closed := temp.Close()
	if err != nil {
		return err
	}
	if closed != nil {
		return closed
	}
	return os.Rename(temp.Name(), dest)
}
func releaseNumber(v string) ([3]int, error) {
	var n [3]int
	if _, err := fmt.Sscanf(v, "%d.%d.%d", &n[0], &n[1], &n[2]); err != nil || fmt.Sprintf("%d.%d.%d", n[0], n[1], n[2]) != v {
		return n, errors.New("无法识别 Decide 版本")
	}
	return n, nil
}

func manage(command string) (installation, error) {
	var result installation
	unlock, err := lockID("install")
	if err != nil {
		return result, err
	}
	defer unlock()
	local, err := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
	if err != nil {
		return result, err
	}
	dir := filepath.Join(local, "Programs", "Decide")
	dest := filepath.Join(dir, "decide.exe")
	stamp := filepath.Join(dir, ".decide-install.json")
	result.Path = dest
	if info, err := os.Lstat(dir); err == nil {
		if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return result, errors.New("安装目录异常，未做更改")
		}
	} else if !os.IsNotExist(err) {
		return result, err
	}
	k, err := registry.OpenKey(registry.CURRENT_USER, "Environment", registry.QUERY_VALUE)
	if err != nil {
		return result, err
	}
	raw, kind, err := k.GetStringValue("Path")
	k.Close()
	if errors.Is(err, registry.ErrNotExist) {
		kind = registry.EXPAND_SZ
	} else if err != nil {
		return result, err
	}
	machine, err := registry.OpenKey(registry.LOCAL_MACHINE, `SYSTEM\CurrentControlSet\Control\Session Manager\Environment`, registry.QUERY_VALUE)
	if err != nil {
		return result, err
	}
	system, _, err := machine.GetStringValue("Path")
	machine.Close()
	if err != nil && !errors.Is(err, registry.ErrNotExist) {
		return result, err
	}
	result.OnPath = includesPath(raw, dir) || includesPath(system, dir)
	var state receipt
	if info, err := os.Lstat(stamp); err == nil && !info.Mode().IsRegular() {
		return result, errors.New("安装记录路径异常，未做更改")
	}
	data, err := os.ReadFile(stamp)
	if err == nil {
		if json.Unmarshal(data, &state) != nil || state.Version == "" {
			return result, errors.New("无法识别安装记录，未做更改")
		}
	} else if !os.IsNotExist(err) {
		return result, err
	}
	if info, err := os.Lstat(dest); err == nil {
		if !info.Mode().IsRegular() || state.Version == "" {
			return result, errors.New("安装位置已有其他程序，未做更改")
		}
		meta, err := buildinfo.ReadFile(dest)
		if err != nil || meta.Path != "github.com/ANIAN0/nianagent-plugins/decide" {
			return result, errors.New("无法识别安装位置的程序，未做更改")
		}
		result.Installed = true
		result.Version = state.Version
	} else if !os.IsNotExist(err) {
		return result, err
	}
	if command == "open" && result.Installed {
		current, err := releaseNumber(result.Version)
		if err != nil {
			return result, err
		}
		packaged, err := releaseNumber(version)
		if err != nil {
			return result, err
		}
		// Opening an older plugin must never downgrade a newer standalone app.
		if slices.Compare(current[:], packaged[:]) >= 0 {
			return result, nil
		}
	}
	if command == "status" {
		return result, nil
	}
	exe, err := os.Executable()
	if err != nil {
		return result, err
	}
	k, err = registry.OpenKey(registry.CURRENT_USER, "Environment", registry.QUERY_VALUE|registry.SET_VALUE)
	if err != nil {
		return result, err
	}
	defer k.Close()
	setPath := func(value string) error {
		current, _, err := k.GetStringValue("Path")
		if err != nil && !errors.Is(err, registry.ErrNotExist) {
			return err
		}
		if current != raw {
			return errors.New("用户 PATH 已变化，请重新执行")
		}
		return writePath(k, kind, value)
	}
	if command == "uninstall" {
		if result.Installed {
			if strings.EqualFold(exe, dest) {
				return result, errors.New("请关闭 Decide 窗口，从原下载目录运行 .\\decide.exe uninstall")
			}
			if err := os.Remove(dest); err != nil {
				return result, errors.New("无法移除程序，请关闭所有 Decide 窗口后重试")
			}
		}
		if state.AddedPath {
			entries := strings.Split(raw, ";")
			for i := len(entries) - 1; i >= 0; i-- {
				if entries[i] == dir {
					value := strings.Join(slices.Delete(entries, i, i+1), ";")
					if err := setPath(value); err != nil {
						return result, err
					}
					result.OnPath = includesPath(value, dir) || includesPath(system, dir)
					break
				}
			}
		}
		if state.Version != "" {
			if err := os.Remove(stamp); err != nil {
				return result, err
			}
			_ = os.Remove(dir) // Only succeeds when the directory is empty.
		}
		result.Installed = false
		result.Version = ""
		return result, nil
	}
	next, err := releaseNumber(version)
	if err != nil {
		return result, err
	}
	if result.Installed {
		current, err := releaseNumber(state.Version)
		if err != nil {
			return result, err
		}
		if slices.Compare(next[:], current[:]) < 0 {
			return result, errors.New("已安装较新版本，取消降级")
		}
	}
	if !result.Installed || state.Version != version {
		if err := os.MkdirAll(dir, 0755); err != nil {
			return result, err
		}
		input, err := installSource(exe)
		if err != nil {
			return result, err
		}
		defer input.Close()
		if err := replaceFile(dir, dest, input); err != nil {
			return result, fmt.Errorf("安装失败，请关闭 Decide 窗口后重试：%w", err)
		}
	}
	previous := state
	state.Version = version
	if !result.OnPath {
		state.AddedPath = true
	}
	if state != previous {
		data, _ = json.Marshal(state)
		if err := replaceFile(dir, stamp, bytes.NewReader(data)); err != nil {
			if !result.Installed {
				_ = os.Remove(dest)
			}
			return result, err
		}
	}
	if !result.OnPath {
		value := dir
		if raw != "" {
			value = raw + ";" + dir
		}
		if err := setPath(value); err != nil {
			state.AddedPath = previous.AddedPath
			data, _ = json.Marshal(state)
			_ = replaceFile(dir, stamp, bytes.NewReader(data))
			return result, err
		}
	}
	result.Installed = true
	result.OnPath = true
	result.Version = version
	return result, nil
}
