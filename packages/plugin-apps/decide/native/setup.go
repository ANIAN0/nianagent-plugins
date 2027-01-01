//go:build ignore

// The native Moon entry is built from setup.go and install.go only. It has
// no window, Memos client or decision logic. CLI and UI run in the installed app.
package main

import (
	"bytes"
	"compress/gzip"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
)

func installSource(exe string) (io.ReadCloser, error) {
	data, err := os.ReadFile(filepath.Join(filepath.Dir(exe), "decide.gz"))
	if err != nil {
		return nil, errors.New("缺少 Decide 安装包，请重新安装插件")
	}
	return gzip.NewReader(bytes.NewReader(data))
}

func main() {
	args := os.Args[1:]
	if len(args) == 0 {
		args = []string{"open"}
	}
	command := args[0]
	switch command {
	case "install", "upgrade", "uninstall", "status":
		if len(args) > 2 || (len(args) == 2 && args[1] != "--json") {
			writeResult(command, nil, errors.New("无效的管理参数"))
			return
		}
		state, err := manage(command)
		writeResult(command, state, err)
		return
	}
	// Only an explicit local open or install can install/update the application.
	// Reads, discovery and Agent calls must never create a second installation.
	action := "status"
	if command == "open" {
		action = "open"
	}
	state, err := manage(action)
	if err == nil && !state.Installed {
		err = errors.New("尚未安装 Decide，请先在 Moon 打开决策助手")
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		writeResult(command, nil, err)
		return
	}
	child := exec.Command(state.Path, args...)
	child.Stdin, child.Stdout, child.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := child.Run(); err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			os.Exit(exit.ExitCode())
		}
		writeResult(command, nil, errors.New("无法启动已安装的 Decide，请检查安装状态"))
	}
}
