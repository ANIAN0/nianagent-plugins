package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/sys/windows"
)

type memo struct {
	Name       string `json:"name"`
	Parent     string `json:"parent"`
	Creator    string `json:"creator"`
	Content    string `json:"content"`
	Visibility string `json:"visibility"`
	Created    string `json:"createTime"`
}
type page struct {
	Items []memo `json:"items"`
	Next  string `json:"nextPageToken"`
}
type Search struct {
	Query     string `json:"query,omitempty"`
	Topic     string `json:"topic,omitempty"`
	ProjectID string `json:"projectId,omitempty"`
	PageToken string `json:"pageToken,omitempty"`
}
type Results struct {
	Items   []Entry `json:"items"`
	Next    string  `json:"nextPageToken,omitempty"`
	Skipped int     `json:"skipped,omitempty"`
}
type Created struct {
	ID        string `json:"id"`
	RequestID string `json:"requestId"`
	Reused    bool   `json:"reused,omitempty"`
	Launched  bool   `json:"launched,omitempty"`
	Warning   string `json:"warning,omitempty"`
}

var (
	httpError = regexp.MustCompile(`\bHTTP ([0-9]{3})\b`)
	uncertain = errors.New("未能确认 Evework 的响应，请核对连接和操作结果")
)

// Only memos-cli resolves the active instance and credentials. Never include
// command lines, service bodies or raw stderr in errors returned to agents.
func call(ctx context.Context, dest any, args ...string) error {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "memos-cli", append([]string{"--json", "--timeout=15"}, args...)...)
	cmd.SysProcAttr = hiddenConsole()
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		if errors.Is(err, exec.ErrNotFound) {
			return errors.New("请安装 memos-cli v1.1.0，配置 Evework 并确保命令在 PATH 中")
		}
		if errors.Is(err, windows.ERROR_FILENAME_EXCED_RANGE) {
			return errors.New("输入超出 Windows 命令长度限制，请缩短正文")
		}
		if parts := httpError.FindStringSubmatch(stderr.String()); len(parts) == 2 {
			switch parts[1] {
			case "401", "403":
				return fmt.Errorf("Evework 访问被拒绝（HTTP %s），请核对 Memos 账号和权限", parts[1])
			case "404":
				return errors.New("记录不存在或当前账号不可见")
			default:
				if parts[1][0] == '4' {
					return fmt.Errorf("Evework 拒绝请求（HTTP %s）", parts[1])
				}
			}
		}
		return uncertain
	}
	if len(out) > 8<<20 || !bytes.HasPrefix(bytes.TrimSpace(out), []byte("{")) || json.Unmarshal(out, dest) != nil {
		return uncertain
	}
	return nil
}

func fetchPage(ctx context.Context, token string, size int, args ...string) (page, error) {
	args = append(args, "--page-size="+strconv.Itoa(size))
	if token != "" {
		args = append(args, "--page-token="+token)
	}
	var p page
	if err := call(ctx, &p, args...); err != nil {
		return page{}, err
	}
	if p.Items == nil {
		return page{}, uncertain
	}
	return p, nil
}

func resolve(ctx context.Context, m memo) (Entry, error) {
	e, err := parse(m)
	if err != nil || e.Prompt == nil {
		return e, err
	}
	seen := make(map[string]bool)
	for token := ""; ; {
		if seen[token] {
			return Entry{}, errors.New("评论分页异常，请在 Evework 核对")
		}
		seen[token] = true
		p, err := fetchPage(ctx, token, 100, "comment", "list", e.ID)
		if err != nil {
			return Entry{}, err
		}
		for _, c := range p.Items {
			if err := e.applyComment(c); err != nil {
				return Entry{}, err
			}
		}
		if p.Next == "" {
			return e, nil
		}
		token = p.Next
	}
}
func get(ctx context.Context, id string) (Entry, error) {
	if !idPattern.MatchString(id) {
		return Entry{}, errors.New("请提供 memos/… 格式的 ID")
	}
	var m memo
	if err := call(ctx, &m, "memo", "get", id); err != nil {
		return Entry{}, err
	}
	if m.Name != id {
		return Entry{}, invalidRecord
	}
	return resolve(ctx, m)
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
func literal(s string) string {
	var b strings.Builder
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s)
	return strings.TrimSuffix(b.String(), "\n")
}
func findRequest(ctx context.Context, kind, key, body string) (string, error) {
	tag := "Ask"
	if kind == "decide-record" {
		tag = "判断"
	}
	filter := literal(tag) + ` in tags && visibility == "PRIVATE" && content.contains(` + literal(marker(kind, key)) + ")"
	p, err := fetchPage(ctx, "", 2, "memo", "list", "--filter="+filter)
	if err != nil {
		return "", err
	}
	if len(p.Items) == 0 && p.Next == "" {
		return "", nil
	}
	if len(p.Items) != 1 || p.Next != "" || p.Items[0].Content != body {
		return "", errors.New("requestId 已用于其他内容或匹配多条记录，请核对")
	}
	e, err := parse(p.Items[0])
	return e.ID, err
}
func create(ctx context.Context, kind string, src *Source, encode func() (string, error)) (Created, error) {
	explicit := src.RequestID != ""
	if !explicit {
		src.RequestID = rand.Text()
	}
	body, err := encode()
	if err != nil {
		return Created{}, err
	}
	key := src.RequestID
	unlock, err := lockID("create:" + key)
	if err != nil {
		return Created{}, err
	}
	defer unlock()
	if explicit {
		id, err := findRequest(ctx, kind, key, body)
		if err != nil {
			return Created{}, err
		}
		if id != "" {
			return Created{ID: id, RequestID: key, Reused: true}, nil
		}
	}
	var m memo
	err = call(ctx, &m, "memo", "create", "--visibility=PRIVATE", "--content="+body)
	if err != nil && !errors.Is(err, uncertain) {
		return Created{}, err
	}
	saved, parseErr := parse(m)
	if err != nil || parseErr != nil || m.Content != body {
		id, lookupErr := findRequest(ctx, kind, key, body)
		if lookupErr != nil || id == "" {
			return Created{}, fmt.Errorf("保存结果未知，请先核对 Evework，重试沿用 requestId %s", key)
		}
		return Created{ID: id, RequestID: key}, nil
	}
	return Created{ID: saved.ID, RequestID: key}, nil
}
func submit(ctx context.Context, original Entry, answers []Answer) error {
	unlock, err := lockID(original.ID)
	if err != nil {
		return err
	}
	defer unlock()
	body, err := original.answerText(answers)
	if err != nil {
		return err
	}
	current, err := get(ctx, original.ID)
	if err != nil {
		return err
	}
	if current.revision != original.revision {
		return errors.New("原问题已更改，请重新打开核对")
	}
	confirm := func(saved Entry) error {
		if saved.revision != original.revision || saved.Status == "pending" {
			return errors.New("提交结果尚未确认，请核对后重试")
		}
		text, err := saved.answerText(saved.Answers)
		if err != nil || text != body {
			return errors.New("其他窗口已提交不同结果，请重新打开核对")
		}
		return nil
	}
	if current.Status != "pending" {
		return confirm(current)
	}
	var response memo
	if err = call(ctx, &response, "comment", "create", current.ID, "--content="+body); err != nil && !errors.Is(err, uncertain) {
		return err
	}
	// A timeout may follow a committed write. Read back before considering a retry.
	saved, err := get(ctx, current.ID)
	if err != nil {
		return errors.New("提交结果未知，请在 Evework 核对或保留原输入重试")
	}
	return confirm(saved)
}

// Search uses the private parent records. Resolve comments only for the current page.
// Decisions typed directly are searchable alongside the original Ask prompts.
func search(ctx context.Context, q Search) (Results, error) {
	result := Results{Items: []Entry{}}
	if !tagOK(q.Topic) || !tagOK(q.ProjectID) || utf8.RuneCountInString(q.Query) > 300 || len(q.PageToken) > 2048 || strings.ContainsAny(q.Query+q.PageToken, "\x00\r\n") {
		return result, errors.New("请检查专题、项目、检索词和翻页参数")
	}
	filter := `visibility == "PRIVATE" && (("Ask" in tags && content.contains("<!-- ask:v1 ")) || ("判断" in tags && content.contains("<!-- decide-record:v1 ")))`
	if q.Topic != "" {
		filter += " && " + literal("专题/"+q.Topic) + " in tags"
	}
	if q.ProjectID != "" {
		filter += " && " + literal("项目/"+q.ProjectID) + " in tags"
	}
	if query := strings.TrimSpace(q.Query); query != "" {
		filter += " && content.contains(" + literal(query) + ")"
	}
	p, err := fetchPage(ctx, q.PageToken, 9, "memo", "list", "--filter="+filter)
	if err != nil {
		return result, err
	}
	result.Next = p.Next
	type item struct {
		entry Entry
		err   error
	}
	items := make([]item, len(p.Items))
	// Limit simultaneous CLI invocations. Preserve the service's ordering.
	for first := 0; first < len(items); first += 3 {
		end := min(first+3, len(items))
		done := make(chan struct{}, 3)
		for i := first; i < end; i++ {
			go func() { items[i].entry, items[i].err = resolve(ctx, p.Items[i]); done <- struct{}{} }()
		}
		for i := first; i < end; i++ {
			<-done
		}
		for _, row := range items[first:end] {
			if errors.Is(row.err, invalidRecord) {
				result.Skipped++
				continue
			}
			if row.err != nil {
				return Results{}, row.err
			}
			result.Items = append(result.Items, row.entry)
		}
	}
	return result, nil
}
