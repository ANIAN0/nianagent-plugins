// Decide is a console program. Only its detached --window invocation starts MyGo.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"golang.org/x/sys/windows"
)

func installSource(exe string) (io.ReadCloser, error) { return os.Open(exe) }

const help = `Decide · 决策助手
  decide ask --stdin       保存问题，弹窗后立即返回 ID
  decide get memos/ID      查询问题、状态和本人提交的结果
  decide record --stdin    记录本人明确表达的判断，不弹窗
  decide search [关键词]   查找当前账号的记录，--stdin 支持项目、专题和翻页
  decide open              打开最近记录
  decide popup memos/ID    重新打开已有记录
  decide install | upgrade | uninstall | status
  decide version --json

ask / record 可传入一个 JSON 参数，也可从标准输入读取 UTF-8 JSON。
ask     {"context":"当前背景","questions":[{"text":"具体问题","options":["A","B"]}]}
record  {"context":"当前背景","question":"具体问题","decision":"本人原话"}
search  {"projectId":"toolwork","topic":"Agent协作","query":"关键词","pageToken":""}
提问与记录可选 projectId、topic 和 requestId。重试同一次写入时沿用 requestId 和原文。
新问题、回答和判断对 Evework 本站登录用户可见。回答沿用原问题的可见性。
每题可省略 options，或提供 2–6 个选项。recommended 从 1 开始，reason 为推荐理由。
方案清晰时不提问。拒绝不代表同意，不将其作为选择复用。连接由 memos-cli 管理。`

func hiddenConsole() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW}
}
func launch(id string, created *memo) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	args := []string{"--window"}
	if created != nil {
		args[0] = "--created"
	}
	if id != "" {
		args = append(args, id)
	}
	child := exec.Command(exe, args...)
	child.SysProcAttr = hiddenConsole()
	// Pass a fresh server response through a private pipe, never in argv.
	// Standard output and error stay detached from the calling agent.
	var input io.WriteCloser
	if created != nil {
		input, err = child.StdinPipe()
		if err != nil {
			return errors.New("无法连接 Decide 窗口")
		}
		defer input.Close()
	}
	if err = child.Start(); err != nil {
		return errors.New("无法启动 Decide 窗口")
	}
	if created != nil {
		// The child falls back to fetching by ID if the transfer is incomplete.
		_ = json.NewEncoder(input).Encode(created)
	}
	_ = child.Process.Release()
	return nil
}

type lookup struct {
	ID string `json:"id"`
}

func decode(args []string, dest any) error {
	var raw []byte
	switch {
	case len(args) == 1 && args[0] == "--stdin":
		const bound = 128 << 10
		b, err := io.ReadAll(io.LimitReader(os.Stdin, bound+1))
		if err != nil || len(b) > bound {
			return errors.New("无法读取输入或超过 128 KiB")
		}
		raw = b
	case len(args) == 1:
		raw = []byte(args[0])
	default:
		return errors.New("请传入一个 JSON 对象或使用 --stdin")
	}
	raw = bytes.TrimSpace(bytes.TrimPrefix(raw, []byte{0xef, 0xbb, 0xbf}))
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if !bytes.HasPrefix(raw, []byte("{")) || !utf8.Valid(raw) || dec.Decode(dest) != nil || dec.Decode(&struct{}{}) != io.EOF {
		return errors.New("输入必须是符合命令格式的 UTF-8 JSON 对象，详见 decide --help")
	}
	return nil
}
func dispatch(ctx context.Context, command string, args []string) (any, error) {
	switch command {
	case "ask":
		var p Prompt
		if err := decode(args, &p); err != nil {
			return nil, err
		}
		result, err := create(ctx, "ask", &p.Source, func() (string, error) { return p.content() })
		if err != nil || result.Reused {
			return result, err
		}
		if err = launch(result.ID, result.created); err != nil {
			result.Warning = "问题已保存，弹窗启动失败。可用 decide popup " + result.ID + " 重新打开"
		} else {
			result.Launched = true
		}
		return result, nil
	case "record":
		var d Decision
		if err := decode(args, &d); err != nil {
			return nil, err
		}
		return create(ctx, "decide-record", &d.Source, func() (string, error) { return d.content() })
	case "popup", "get":
		var in lookup
		if len(args) == 1 && idPattern.MatchString(args[0]) {
			in.ID = args[0]
		} else if len(args) == 1 {
			if err := decode(args, &in); err != nil {
				return nil, err
			}
		}
		if !idPattern.MatchString(in.ID) {
			return nil, errors.New("请提供 memos/… 格式的记录 ID")
		}
		if command == "get" {
			return get(ctx, in.ID)
		}
		return map[string]any{"id": in.ID, "launched": true}, launch(in.ID, nil)
	case "search":
		var q Search
		if len(args) == 1 && args[0] != "--stdin" && !strings.HasPrefix(strings.TrimSpace(args[0]), "{") {
			q.Query = args[0]
		} else if len(args) > 0 {
			if err := decode(args, &q); err != nil {
				return nil, err
			}
		}
		return search(ctx, q)
	}
	if len(args) != 0 {
		return nil, errors.New("命令参数错误，请查看 decide --help")
	}
	switch command {
	case "open":
		return map[string]bool{"launched": true}, launch("", nil)
	case "version":
		return map[string]any{"appVersion": version, "protocolVersion": 1, "capabilities": []string{"ask", "get", "record", "search", "open", "popup"}}, nil
	case "install", "upgrade", "uninstall", "status":
		return manage(command)
	default:
		return nil, errors.New("不支持的命令，请查看 decide --help")
	}
}

func main() {
	args := os.Args[1:]
	if len(args) == 0 {
		args = []string{"open"}
	}
	command := args[0]
	args = args[1:]
	if command == "--window" || command == "--created" {
		id := ""
		if len(args) > 1 || (len(args) == 1 && !idPattern.MatchString(args[0])) {
			os.Exit(2)
		}
		if len(args) > 0 {
			id = args[0]
		}
		initial := Entry{ID: id}
		if command == "--created" && id != "" {
			var m memo
			if json.NewDecoder(io.LimitReader(os.Stdin, 128<<10)).Decode(&m) == nil && m.Name == id {
				if e, err := parse(m); err == nil && e.Prompt != nil {
					initial = e
				}
			}
		}
		if err := runWindow(initial); err != nil {
			os.Exit(1)
		}
		return
	}
	if command == "--help" || command == "help" || command == "-h" {
		fmt.Println(help)
		return
	}
	if command == "--version" {
		command = "version"
	}
	if len(args) > 0 && args[len(args)-1] == "--json" {
		args = args[:len(args)-1]
	}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Second)
	data, err := dispatch(ctx, command, args)
	cancel()
	writeResult(command, data, err)
}
