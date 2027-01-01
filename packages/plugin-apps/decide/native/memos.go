package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"slices"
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
	created   *memo
	ID        string `json:"id"`
	RequestID string `json:"requestId"`
	Reused    bool   `json:"reused,omitempty"`
	Launched  bool   `json:"launched,omitempty"`
	Warning   string `json:"warning,omitempty"`
}

var (
	httpError   = regexp.MustCompile(`\bHTTP ([0-9]{3})\b`)
	uncertain   = errors.New("写入结果尚未确认")
	badResponse = errors.New("无法解析 memos-cli 返回的数据，请检查服务地址和 CLI 版本")
)

// Only memos-cli resolves the active instance and credentials. Never include
// command lines, service bodies or raw stderr in errors returned to agents.
func call(ctx context.Context, dest any, resource string, args ...string) error {
	// memos-cli retries reads after 2 s. Leave room for two 15 s attempts
	// instead of killing it just as it starts the second one.
	writing := len(args) > 0 && args[0] == "create"
	limit := 35 * time.Second
	if writing {
		limit = 20 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	cmd := exec.CommandContext(ctx, "memos-cli", append([]string{"--json", "--timeout=15", resource}, args...)...)
	cmd.SysProcAttr = hiddenConsole()
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		if errors.Is(err, exec.ErrNotFound) {
			return errors.New("找不到 memos-cli。请安装支持评论可见性的版本并加入 PATH，再重新打开 Decide")
		}
		if errors.Is(err, windows.ERROR_FILENAME_EXCED_RANGE) {
			return errors.New("输入超出 Windows 命令长度限制，请缩短正文")
		}
		if ctx.Err() != nil {
			if writing {
				return uncertain
			}
			return errors.New("读取 Evework 超时，请重试")
		}
		var exit *exec.ExitError
		if !errors.As(err, &exit) {
			return errors.New("无法启动 memos-cli，请检查程序和执行权限")
		}
		if exit.ExitCode() == 4 {
			return errors.New("无法读取 Memos 配置，请检查服务地址和访问令牌")
		}
		message := stderr.String()
		if resource == "comment" && writing && strings.Contains(message, "unknown flag: --visibility") {
			return errors.New("当前 memos-cli 不支持设置评论可见性，请升级后重新提交。回答未写入")
		}
		if parts := httpError.FindStringSubmatch(message); len(parts) == 2 {
			switch parts[1] {
			case "401", "403":
				return fmt.Errorf("Evework 拒绝访问（HTTP %s），请检查 Memos 账号和权限", parts[1])
			case "404":
				return errors.New("找不到记录或服务地址，请核对 Memos 连接")
			case "429":
				return errors.New("请求过于频繁，请稍后重试")
			default:
				if parts[1][0] == '4' || !writing {
					return fmt.Errorf("Evework 请求失败（HTTP %s），请稍后重试", parts[1])
				}
			}
		}
		// A write can succeed even if the response never reaches us.
		if writing {
			return uncertain
		}
		switch {
		case strings.Contains(message, "deadline exceeded"), strings.Contains(message, "timeout"):
			return errors.New("连接 Evework 超时，请检查网络后重试")
		case exit.ExitCode() == 3:
			return errors.New("无法连接 Evework，请检查网络和 Memos 服务地址")
		case exit.ExitCode() == 2:
			return errors.New("Evework 服务暂时不可用，请稍后重试")
		case strings.Contains(message, "decode "):
			return badResponse
		default:
			return fmt.Errorf("memos-cli 读取失败（退出码 %d），请检查配置和版本", exit.ExitCode())
		}
	}
	if len(out) > 8<<20 || !bytes.HasPrefix(bytes.TrimSpace(out), []byte("{")) || json.Unmarshal(out, dest) != nil {
		if writing {
			return uncertain
		}
		return badResponse
	}
	return nil
}

func fetchPage(ctx context.Context, token string, size int, resource string, args ...string) (page, error) {
	args = append(args, "--page-size="+strconv.Itoa(size))
	if token != "" {
		args = append(args, "--page-token="+token)
	}
	var p page
	if err := call(ctx, &p, resource, append([]string{"list"}, args...)...); err != nil {
		return page{}, err
	}
	if p.Items == nil {
		return page{}, badResponse
	}
	return p, nil
}

func resolve(ctx context.Context, m memo) (Entry, error) {
	e, err := parse(m)
	if err != nil || e.Prompt == nil {
		return e, err
	}
	return withReplies(ctx, e)
}

func withReplies(ctx context.Context, e Entry) (Entry, error) {
	seen := make(map[string]bool)
	for token := ""; ; {
		if seen[token] {
			return Entry{}, errors.New("评论分页异常，请在 Evework 核对")
		}
		seen[token] = true
		p, err := fetchPage(ctx, token, 100, "comment", e.ID)
		if err != nil {
			return Entry{}, fmt.Errorf("读取回答失败。%w", err)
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

// A readable memo from another account is not this user's decision.
func currentCreator(ctx context.Context) (string, error) {
	var account struct {
		Username string `json:"username"`
	}
	if err := call(ctx, &account, "whoami"); err != nil {
		return "", err
	}
	if account.Username == "" {
		return "", badResponse
	}
	return "users/" + account.Username, nil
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
	creator, err := currentCreator(ctx)
	if err != nil {
		return Entry{}, err
	}
	if m.Creator != creator {
		return Entry{}, errors.New("这条记录不属于当前 Memos 账号")
	}
	return resolve(ctx, m)
}

func literal(s string) string {
	var b strings.Builder
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s)
	return strings.TrimSuffix(b.String(), "\n")
}
func ownRecords(ctx context.Context, token string, size int, filter string) (page, error) {
	creator, err := currentCreator(ctx)
	if err != nil {
		return page{}, err
	}
	filter = "creator == " + literal(creator) + ` && (visibility == "PROTECTED" || visibility == "PRIVATE") && ` + filter
	return fetchPage(ctx, token, size, "memo", "--filter="+filter)
}

func findRequest(ctx context.Context, kind, key, body string) (string, error) {
	tag := "Ask"
	if kind == "decide-record" {
		tag = "判断"
	}
	filter := literal(tag) + ` in tags && content.contains(` + literal(marker(kind, key)) + ")"
	p, err := ownRecords(ctx, "", 2, filter)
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
	err = call(ctx, &m, "memo", "create", "--visibility=PROTECTED", "--content="+body)
	if err != nil && !errors.Is(err, uncertain) {
		return Created{}, err
	}
	saved, parseErr := parse(m)
	if err == nil && parseErr == nil && m.Visibility != "PROTECTED" {
		return Created{}, fmt.Errorf("记录 %s 的可见性与请求不符，请在 Evework 核对", m.Name)
	}
	if err != nil || parseErr != nil || m.Content != body {
		id, lookupErr := findRequest(ctx, kind, key, body)
		if lookupErr != nil || id == "" {
			return Created{}, fmt.Errorf("保存结果未知，请先核对 Evework，重试沿用 requestId %s", key)
		}
		return Created{ID: id, RequestID: key}, nil
	}
	return Created{ID: saved.ID, RequestID: key, created: &m}, nil
}
func submit(ctx context.Context, original Entry, answers []Answer) (Entry, error) {
	unlock, err := lockID(original.ID)
	if err != nil {
		return Entry{}, err
	}
	defer unlock()
	body, err := original.answerText(answers)
	if err != nil {
		return Entry{}, err
	}
	current, err := get(ctx, original.ID)
	if err != nil {
		return Entry{}, err
	}
	if current.revision != original.revision || current.visibility != original.visibility {
		return current, errors.New("问题已更改，请核对最新内容后再回答")
	}
	confirm := func(saved Entry) error {
		if saved.revision != original.revision || saved.visibility != original.visibility {
			return errors.New("问题已更改，请核对最新内容后再回答")
		}
		if saved.Status == "pending" {
			return errors.New("尚未查到这次回答。输入已保留，重试前会再次核对")
		}
		text, err := saved.answerText(saved.Answers)
		if err != nil || text != body {
			return errors.New("其他窗口已提交回答，已显示保存的结果")
		}
		return nil
	}
	if current.Status != "pending" {
		return current, confirm(current)
	}
	var response memo
	if err = call(ctx, &response, "comment", "create", current.ID, "--visibility="+current.visibility, "--content="+body); err != nil && !errors.Is(err, uncertain) {
		return Entry{}, err
	}
	// The server returns the created comment. Accept only an exact match
	// for the parent, author, revision, visibility and submitted answers.
	if err == nil && idPattern.MatchString(response.Name) && response.Created != "" && response.Content == body {
		if current.applyComment(response) == nil && confirm(current) == nil {
			return current, nil
		}
	}
	// A timeout may follow a committed write. Read back before considering a retry.
	saved, err := get(ctx, current.ID)
	if err != nil {
		return Entry{}, errors.New("提交结果未知，请在 Evework 核对或保留原输入重试")
	}
	return saved, confirm(saved)
}

// Search uses the account's parent records. Resolve comments only for the current page.
// Decisions typed directly are searchable alongside the original Ask prompts.
func listEntries(ctx context.Context, q Search) (Results, error) {
	result := Results{Items: []Entry{}}
	if !tagOK(q.Topic) || !tagOK(q.ProjectID) || utf8.RuneCountInString(q.Query) > 300 || len(q.PageToken) > 2048 || strings.ContainsAny(q.Query+q.PageToken, "\x00\r\n") {
		return result, errors.New("请检查专题、项目、检索词和翻页参数")
	}
	filter := `(("Ask" in tags && content.contains("<!-- ask:v1 ")) || ("判断" in tags && content.contains("<!-- decide-record:v1 ")))`
	if q.Topic != "" {
		filter += " && " + literal("专题/"+q.Topic) + " in tags"
	}
	if q.ProjectID != "" {
		filter += " && " + literal("项目/"+q.ProjectID) + " in tags"
	}
	if query := strings.TrimSpace(q.Query); query != "" {
		filter += " && content.contains(" + literal(query) + ")"
	}
	p, err := ownRecords(ctx, q.PageToken, 9, filter)
	if err != nil {
		return result, err
	}
	result.Next = p.Next
	for _, m := range p.Items {
		e, err := parse(m)
		if err != nil {
			result.Skipped++
			continue
		}
		result.Items = append(result.Items, e)
	}
	return result, nil
}

// Fetch at most three threads at once. The UI displays the parent before
// replies arrive, while CLI consumers only get verified statuses.
func readReplies(ctx context.Context, entries []Entry, done func(int, Entry, error)) {
	type reply struct {
		index int
		entry Entry
		err   error
	}
	results := make(chan reply, 3)
	active := 0
	receive := func() {
		r := <-results
		active--
		done(r.index, r.entry, r.err)
	}
	for i, e := range entries {
		if e.Prompt == nil {
			continue
		}
		if active == cap(results) {
			receive()
		}
		active++
		go func() {
			full, err := withReplies(ctx, e)
			results <- reply{i, full, err}
		}()
	}
	for active > 0 {
		receive()
	}
}

func search(ctx context.Context, q Search) (Results, error) {
	result, err := listEntries(ctx, q)
	if err != nil {
		return result, err
	}
	readReplies(ctx, result.Items, func(i int, full Entry, problem error) {
		if errors.Is(problem, invalidRecord) {
			result.Items[i] = Entry{}
			result.Skipped++
		} else if problem != nil {
			err = problem
		} else {
			result.Items[i] = full
		}
	})
	if err != nil {
		return Results{}, err
	}
	result.Items = slices.DeleteFunc(result.Items, func(e Entry) bool { return e.ID == "" })
	return result, nil
}
