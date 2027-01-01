package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Markdown remains the source of truth. The Ask v1 wire format is shared with
// the original client, including the revision embedded in each reply.
type Source struct {
	ProjectID string `json:"projectId,omitempty"`
	Topic     string `json:"topic,omitempty"`
	RequestID string `json:"requestId,omitempty"`
	Context   string `json:"context"`
}
type Question struct {
	Text        string   `json:"text"`
	Options     []string `json:"options,omitempty"`
	Recommended int      `json:"recommended,omitempty"`
	Reason      string   `json:"reason,omitempty"`
}
type Prompt struct {
	Source
	Questions []Question `json:"questions"`
}
type Decision struct {
	Source
	Question string `json:"question"`
	Decision string `json:"decision"`
	Reason   string `json:"reason,omitempty"`
}
type Answer struct {
	Question string `json:"question,omitempty"`
	Choice   int    `json:"choice,omitempty"`
	Selected string `json:"selected,omitempty"`
	Reply    string `json:"reply,omitempty"`
	Declined bool   `json:"declined,omitempty"`
	Reason   string `json:"reason,omitempty"`
}
type Entry struct {
	ID         string `json:"id"`
	Created    string `json:"createdAt"`
	Status     string `json:"status"`
	*Prompt    `json:"prompt,omitempty"`
	*Decision  `json:"record,omitempty"`
	Answers    []Answer `json:"answers,omitempty"`
	AnsweredAt string   `json:"answeredAt,omitempty"`
	revision   string
	creator    string
	visibility string
}

var (
	invalidRecord      = errors.New("记录格式或版本不符，请在 Evework 核对原文")
	idPattern          = regexp.MustCompile(`^memos/[A-Za-z0-9_-]{1,90}$`)
	keyPattern         = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)
	headerPattern      = regexp.MustCompile(`^#(Ask|判断)(?: #专题/(\S+))?(?: #项目/(\S+))?\n<!-- (ask|decide-record):v1 ([A-Za-z0-9_-]{8,64}) -->$`)
	recommendedPattern = regexp.MustCompile(`^推荐 ([1-6])(?: · (.+))?$`)
)

func clean(s string) string {
	return strings.TrimSpace(strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(s))
}
func quote(s string) string   { return "> " + strings.ReplaceAll(clean(s), "\n", "\n> ") }
func unquote(s string) string { return strings.ReplaceAll(strings.TrimPrefix(s, "> "), "\n> ", "\n") }
func textOK(s string, max int) bool {
	return strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= max && !strings.ContainsRune(s, 0)
}
func lineOK(s string, max int) bool { return textOK(s, max) && !strings.ContainsAny(s, "\r\n") }
func tagOK(s string) bool {
	if s == "" {
		return true
	}
	if utf8.RuneCountInString(s) > 80 || strings.Contains(s, "#") || strings.IndexFunc(s, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) >= 0 {
		return false
	}
	for _, part := range strings.Split(s, "/") {
		if part == "" {
			return false
		}
	}
	return true
}
func marker(kind, key string) string { return "<!-- " + kind + ":v1 " + key + " -->" }
func (s Source) head(kind string) (string, error) {
	if !keyPattern.MatchString(s.RequestID) || !tagOK(s.Topic) || !tagOK(s.ProjectID) || !textOK(s.Context, 1600) {
		return "", errors.New("请提供背景（最多 1600 字），标签不含空格或 #，requestId 为 8–64 位字母、数字、下划线或短横线")
	}
	tag := "#Ask"
	if kind == "decide-record" {
		tag = "#判断"
	}
	if s.Topic != "" {
		tag += " #专题/" + s.Topic
	}
	if s.ProjectID != "" {
		tag += " #项目/" + s.ProjectID
	}
	return tag + "\n" + marker(kind, s.RequestID) + "\n\n" + quote(s.Context), nil
}
func (p Prompt) content() (string, error) {
	head, err := p.head("ask")
	if err != nil {
		return "", err
	}
	if len(p.Questions) < 1 || len(p.Questions) > 3 {
		return "", errors.New("一次只能提 1–3 个问题")
	}
	sections := []string{head}
	seen := map[string]bool{}
	for i, q := range p.Questions {
		title := strings.TrimSpace(q.Text)
		if !lineOK(q.Text, 300) || seen[title] {
			return "", errors.New("问题须为不重复的单行文本，最多 300 字")
		}
		seen[title] = true
		if q.Options != nil && (len(q.Options) < 2 || len(q.Options) > 6) {
			return "", errors.New("每题提供 2–6 个选项，或省略 options")
		}
		if q.Recommended < 0 || q.Recommended > len(q.Options) || (q.Reason != "" && (q.Recommended == 0 || !lineOK(q.Reason, 300))) {
			return "", errors.New("推荐选项从 1 开始，推荐理由需要对应有效选项")
		}
		lines := []string{fmt.Sprintf("## %d. %s", i+1, title)}
		choices := map[string]bool{}
		for j, v := range q.Options {
			option := strings.TrimSpace(v)
			if !lineOK(v, 240) || choices[option] {
				return "", errors.New("选项须为不重复的单行文本，最多 240 字")
			}
			choices[option] = true
			lines = append(lines, fmt.Sprintf("- %d. %s", j+1, option))
		}
		if q.Recommended > 0 {
			line := fmt.Sprintf("推荐 %d", q.Recommended)
			if q.Reason != "" {
				line += " · " + strings.TrimSpace(q.Reason)
			}
			lines = append(lines, line)
		}
		sections = append(sections, strings.Join(lines, "\n"))
	}
	return strings.Join(sections, "\n\n"), nil
}
func (d Decision) content() (string, error) {
	head, err := d.head("decide-record")
	if err != nil {
		return "", err
	}
	if !lineOK(d.Question, 300) || !textOK(d.Decision, 2000) || (d.Reason != "" && !textOK(d.Reason, 2000)) {
		return "", errors.New("请提供具体问题（单行，最多 300 字）和本人已明确表达的判断（最多 2000 字）")
	}
	body := head + "\n\n## " + clean(d.Question) + "\n\n" + quote(d.Decision)
	if d.Reason != "" {
		body += "\n\n## 原因\n" + quote(d.Reason)
	}
	return body, nil
}

// Match JSON.stringify([name, creator, createTime, content]), including literal
// HTML characters and U+2028/U+2029. strconv.Quote uses incompatible escapes.
func revision(m memo) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode([]string{m.Name, m.Creator, m.Created, m.Content})
	raw := bytes.TrimSuffix(buf.Bytes(), []byte{'\n'})
	var js bytes.Buffer
	for len(raw) > 0 {
		if bytes.HasPrefix(raw, []byte(`\u2028`)) || bytes.HasPrefix(raw, []byte(`\u2029`)) {
			js.WriteRune('\u2028' + rune(raw[5]-'8'))
			raw = raw[6:]
			continue
		}
		if raw[0] == '\\' && len(raw) > 1 {
			js.WriteByte(raw[0])
			raw = raw[1:]
		}
		js.WriteByte(raw[0])
		raw = raw[1:]
	}
	return fmt.Sprintf("%x", sha256.Sum256(js.Bytes()))
}
func parse(m memo) (Entry, error) {
	blocks := strings.Split(m.Content, "\n\n")
	if (m.Visibility != "PROTECTED" && m.Visibility != "PRIVATE") || m.Parent != "" || m.Creator == "" || m.Created == "" || !idPattern.MatchString(m.Name) || len(blocks) < 3 || len(blocks) > 5 {
		return Entry{}, invalidRecord
	}
	h := headerPattern.FindStringSubmatch(blocks[0])
	if h == nil {
		return Entry{}, invalidRecord
	}
	src := Source{Topic: h[2], ProjectID: h[3], RequestID: h[5], Context: unquote(blocks[1])}
	e := Entry{ID: m.Name, Created: m.Created, creator: m.Creator, visibility: m.Visibility, revision: revision(m)}
	if h[1] == "判断" {
		if len(blocks) < 4 {
			return Entry{}, invalidRecord
		}
		d := &Decision{Source: src, Question: strings.TrimPrefix(blocks[2], "## "), Decision: unquote(blocks[3])}
		if len(blocks) == 5 {
			d.Reason = unquote(strings.TrimPrefix(blocks[4], "## 原因\n"))
		}
		if body, err := d.content(); err != nil || body != m.Content {
			return Entry{}, invalidRecord
		}
		e.Decision = d
		e.Status = "recorded"
		return e, nil
	}
	p := &Prompt{Source: src}
	for i, block := range blocks[2:] {
		lines := strings.Split(block, "\n")
		q := Question{Text: strings.TrimPrefix(lines[0], fmt.Sprintf("## %d. ", i+1))}
		rows := lines[1:]
		if len(rows) > 0 {
			if match := recommendedPattern.FindStringSubmatch(rows[len(rows)-1]); match != nil {
				q.Recommended = int(match[1][0] - '0')
				q.Reason = match[2]
				rows = rows[:len(rows)-1]
			}
		}
		for j, row := range rows {
			q.Options = append(q.Options, strings.TrimPrefix(row, fmt.Sprintf("- %d. ", j+1)))
		}
		p.Questions = append(p.Questions, q)
	}
	if body, err := p.content(); err != nil || body != m.Content {
		return Entry{}, invalidRecord
	}
	e.Prompt = p
	e.Status = "pending"
	return e, nil
}

func (e Entry) answerText(answers []Answer) (string, error) {
	if e.Prompt == nil || len(answers) != len(e.Questions) {
		return "", errors.New("请逐题回答或拒绝")
	}
	sections := []string{"#Ask/回答\n" + marker("ask-answer", e.revision)}
	for i, a := range answers {
		part := fmt.Sprintf("## %d. ", i+1)
		if a.Declined {
			if a.Choice != 0 || a.Reply != "" || (a.Reason != "" && !textOK(a.Reason, 2000)) {
				return "", invalidRecord
			}
			part += "拒绝回答"
			if a.Reason != "" {
				part += "\n" + quote(a.Reason)
			}
		} else {
			if a.Reason != "" || (a.Choice == 0 && a.Reply == "") || a.Choice < 0 || a.Choice > len(e.Questions[i].Options) || (a.Reply != "" && !textOK(a.Reply, 2000)) {
				return "", errors.New("请选择一个有效选项、输入回复或拒绝回答")
			}
			part += "回答"
			if a.Choice > 0 {
				part += fmt.Sprintf("\n选择 %d · %s", a.Choice, e.Questions[i].Options[a.Choice-1])
			}
			if a.Reply != "" {
				part += "\n" + quote(a.Reply)
			}
		}
		sections = append(sections, part)
	}
	return strings.Join(sections, "\n\n"), nil
}
func (e *Entry) applyComment(m memo) error {
	if m.Parent != e.ID || m.Creator != e.creator || !strings.HasPrefix(m.Content, "#Ask/回答\n<!-- ask-answer:v1 ") {
		return nil
	}
	if e.Status != "pending" {
		return errors.New("发现多份回答，请在 Evework 核对")
	}
	parts := strings.Split(m.Content, "\n\n")
	if m.Visibility != e.visibility || len(parts) != len(e.Questions)+1 || parts[0] != "#Ask/回答\n"+marker("ask-answer", e.revision) {
		return invalidRecord
	}
	status := "declined"
	var answers []Answer
	for i, part := range parts[1:] {
		heading, body, _ := strings.Cut(part, "\n")
		a := Answer{Question: e.Questions[i].Text}
		if heading == fmt.Sprintf("## %d. 拒绝回答", i+1) {
			a.Declined = true
			a.Reason = unquote(body)
		} else {
			status = "answered"
			if strings.HasPrefix(body, "选择 ") {
				first, rest, _ := strings.Cut(body, "\n")
				for n, option := range e.Questions[i].Options {
					if first == fmt.Sprintf("选择 %d · %s", n+1, option) {
						a.Choice = n + 1
						a.Selected = option
						break
					}
				}
				body = rest
			}
			a.Reply = unquote(body)
		}
		answers = append(answers, a)
	}
	if text, err := e.answerText(answers); err != nil || text != m.Content {
		return invalidRecord
	}
	e.Answers = answers
	e.AnsweredAt = m.Created
	e.Status = status
	return nil
}
