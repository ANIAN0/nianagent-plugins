package server

import (
	"bytes"
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

const sauRevision = "ea113097bd14956975129f0008ecccd221d02218"

// Publishing uses separate SAU identities. Collection adapters have their own policies.
type sauPlatform struct {
	command        string
	headedLogin    bool
	nativeSchedule bool
}

var sauPlatforms = map[string]sauPlatform{
	"douyin": {command: "douyin", headedLogin: true, nativeSchedule: true},
	"xhs":    {command: "xiaohongshu", headedLogin: true, nativeSchedule: true},
	"wechat": {command: "wechat"},
}

var validAlias = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,47}$`)

type publicationRuntime struct {
	mu       sync.Mutex
	ctx      context.Context
	busy     map[string]bool
	messages map[string]string
	wake     chan struct{}
}

func (s *Server) sauDir() string {
	return filepath.Join(s.store.DataDir(), "publishing", "sau-"+sauRevision[:10])
}
func (s *Server) sauPython() string {
	if runtime.GOOS == "windows" {
		return filepath.Join(s.sauDir(), ".venv", "Scripts", "python.exe")
	}
	return filepath.Join(s.sauDir(), ".venv", "bin", "python")
}
func (s *Server) sauReady() bool {
	rev, err := os.ReadFile(filepath.Join(s.sauDir(), ".ready"))
	return err == nil && strings.TrimSpace(string(rev)) == sauRevision && fileExists(s.sauPython()) && fileExists(filepath.Join(s.sauDir(), "sau_cli.py"))
}

func (s *Server) installSAU(ctx context.Context) string {
	dir := s.sauDir()
	if os.MkdirAll(dir, 0700) != nil {
		return "无法创建 SAU 私有目录"
	}
	run := func(bin string, args ...string) bool {
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Dir = dir
		return cmd.Run() == nil
	}
	if !fileExists(filepath.Join(dir, ".git", "HEAD")) && !run("git", "init", "-q") {
		return "安装需要 Git，请检查 PATH"
	}
	if !run("git", "fetch", "--depth=1", "https://github.com/dreammis/social-auto-upload.git", sauRevision) || !run("git", "checkout", "--detach", sauRevision) {
		return "无法获取指定版本，请检查 Git 和 GitHub 连接"
	}
	conf, err := os.ReadFile(filepath.Join(dir, "conf.example.py"))
	if err != nil || os.WriteFile(filepath.Join(dir, "conf.py"), bytes.ReplaceAll(conf, []byte("DEBUG_MODE = True"), []byte("DEBUG_MODE = False")), 0600) != nil {
		return "初始化配置失败"
	}
	if !fileExists(s.sauPython()) && !run("uv", "venv", "--python", "3.12", ".venv") {
		return "请检查 uv 和 Python 3.12 下载环境"
	}
	if !run("uv", "pip", "install", "--python", s.sauPython(), "-e", ".") {
		return "SAU 依赖安装失败，请检查 Python 软件源"
	}
	if !run(s.sauPython(), "-m", "patchright", "install", "chromium") {
		return "Chromium 安装失败，请检查网络后重试"
	}
	if os.WriteFile(filepath.Join(dir, ".ready"), []byte(sauRevision), 0600) != nil {
		return "无法写入安装状态"
	}
	return "SAU 已安装"
}

// Never send raw process output (cookies, QR data and local paths) to the UI.
type outputTail struct {
	data []byte
	onQR func()
}

func (out *outputTail) Write(b []byte) (int, error) {
	out.data = append(out.data, b...)
	if out.onQR != nil && bytes.Contains(out.data, []byte("请用管理员微信扫描页面二维码完成验证")) {
		out.onQR()
		out.onQR = nil
	}
	if len(out.data) > 32768 {
		out.data = out.data[len(out.data)-32768:]
	}
	return len(b), nil
}
func (s *Server) runSAU(ctx context.Context, platform string, args ...string) (string, error) {
	return s.invokeSAU(ctx, platform, nil, args...)
}
func (s *Server) invokeSAU(ctx context.Context, platform string, onQR func(), args ...string) (string, error) {
	var identityTime time.Time
	if platform == "wechat" && len(args) >= 3 && (args[0] == "login" || args[0] == "check") {
		if info, e := os.Stat(strings.TrimSuffix(s.cookiePath(platform, args[2]), ".json") + ".identity.json"); e == nil {
			identityTime = info.ModTime()
		}
	}
	command := sauPlatforms[platform].command
	if command == "" {
		return "", errors.New("不支持的发布平台")
	}
	entry := []string{"-X", "utf8", "sau_cli.py", command}
	if len(args) > 0 && (strings.HasPrefix(args[0], "upload-") || platform != "wechat") {
		entry = []string{"-X", "utf8", "-c", receiptAdapter, command}
	}
	cmd := exec.CommandContext(ctx, s.sauPython(), append(entry, args...)...)
	cmd.Dir = s.sauDir()
	tail := outputTail{onQR: onQR}
	cmd.Stdout = &tail
	cmd.Stderr = &tail
	err := cmd.Run()
	if platform == "wechat" && len(args) >= 3 && (args[0] == "login" || args[0] == "check") {
		path := strings.TrimSuffix(s.cookiePath(platform, args[2]), ".json") + ".identity.json"
		if info, e := os.Stat(path); e == nil && !info.ModTime().Equal(identityTime) {
			data, e := os.ReadFile(path)
			if e == nil {
				return string(data), err
			}
		}
		return "", err
	}
	return string(tail.data), err
}

// Session generations survive restarts. Refreshing a cookie during a normal
// upload is allowed, but an explicit login invalidates previous authorizations.
func (s *Server) bindingPath(platform, alias string) string {
	return filepath.Join(s.sauDir(), "binding-"+platform+"-"+strings.ToLower(alias))
}
func (s *Server) binding(platform, alias string) string {
	b, err := os.ReadFile(s.bindingPath(platform, alias))
	if err != nil || len(b) != 32 {
		return ""
	}
	return string(b)
}
func (s *Server) cookiePath(platform, alias string) string {
	return filepath.Join(s.sauDir(), "cookies", sauPlatforms[platform].command+"_"+alias+".json")
}
func (s *Server) accountAction(ctx context.Context, platform, alias, action string) (message string) {
	// A valid SAU login can be reused without changing the identity generation.
	// Invalidating it here would break all queued deliveries for that account.
	if action == "login" && platform != "wechat" && s.binding(platform, alias) != "" {
		if out, err := s.runSAU(ctx, platform, "check", "--account", alias); err == nil {
			if s.saveVerifiedIdentity(ctx, platform, alias, out) != nil {
				return "账号身份发生变化或无法保存绑定，请重新登录"
			}
			if s.publisherProfile(platform, alias).UID == "" {
				return "登录可用，尚未取得 UID，请核对账号后投递"
			}
			return "账号已登录，切换账号请使用新别名"
		}
	}
	if action == "check" && s.binding(platform, alias) == "" {
		return "请先完成此账号的登录绑定"
	}
	var saved = false
	old := s.publisherProfile(platform, alias)
	if action == "login" {
		cookie := s.cookiePath(platform, alias)
		marker := s.bindingPath(platform, alias)
		paths := []string{cookie, strings.TrimSuffix(cookie, ".json") + ".identity.json", marker + ".profile", marker}
		previous := map[string][]byte{}
		for _, name := range paths {
			b, e := os.ReadFile(name)
			if e == nil {
				previous[name] = b
			} else if !os.IsNotExist(e) {
				return "无法备份原登录状态，操作已取消"
			}
		}
		if os.WriteFile(marker, nil, 0600) != nil {
			return "无法更新登录绑定"
		}
		defer func() {
			if saved {
				return
			}
			for _, name := range paths {
				var e error
				if b, ok := previous[name]; ok {
					e = os.WriteFile(name, b, 0600)
				} else {
					e = os.Remove(name)
					if os.IsNotExist(e) {
						e = nil
					}
				}
				if e != nil {
					message = "无法恢复原登录状态，已暂停投递，请重新登录"
					return
				}
			}
		}()
	}
	args := []string{action, "--account", alias}
	if action == "login" && sauPlatforms[platform].headedLogin {
		args = append(args, "--headed")
	}
	out, err := s.runSAU(ctx, platform, args...)
	if err != nil {
		if action == "login" && old.Generation != "" {
			return "登录未完成，原绑定已保留"
		}
		_ = s.store.SavePublisher(ctx, platform, alias, "", "auth_required")
		return "账号不可用，请检查浏览器并重新登录"
	}
	if action == "login" {
		var generation [16]byte
		if _, err := rand.Read(generation[:]); err != nil || os.WriteFile(s.bindingPath(platform, alias), []byte(hex.EncodeToString(generation[:])), 0600) != nil {
			return "无法保存账号绑定，请重新登录"
		}
	}
	if err := s.saveVerifiedIdentity(ctx, platform, alias, out); err != nil {
		return "账号身份发生变化或无法保存绑定，请重新登录"
	}
	saved = true
	current := s.publisherProfile(platform, alias)
	if action == "login" && old.Generation != "" && old.UID != "" && old.UID == current.UID {
		current.Generation = old.Generation
		if core.WriteJSONAtomic(s.bindingPath(platform, alias)+".profile", current) != nil || os.WriteFile(s.bindingPath(platform, alias), []byte(old.Generation), 0600) != nil {
			return "原计划绑定未能恢复，请重新核对排期"
		}
	}
	if current.UID == "" {
		return "登录可用，未取得当前 UID，投递前需人工核对账号"
	}
	return "账号检查通过，请核对登录身份"
}

type publisherProfile struct {
	Generation string
	UID        string
	Nickname   string
	Avatar     string
}

func (s *Server) publisherProfile(platform, alias string) publisherProfile {
	var meta publisherProfile
	data, err := os.ReadFile(s.bindingPath(platform, alias) + ".profile")
	if err != nil || json.Unmarshal(data, &meta) != nil || meta.Generation == "" || meta.Generation != s.binding(platform, alias) {
		return publisherProfile{}
	}
	return meta
}
func (s *Server) saveVerifiedIdentity(ctx context.Context, platform, alias, out string) error {
	var meta publisherProfile
	if platform == "wechat" {
		if json.Unmarshal([]byte(out), &meta) != nil {
			meta = publisherProfile{}
		}
	} else {
		for _, line := range strings.Split(out, "\n") {
			if raw, ok := strings.CutPrefix(line, "MOON_PROFILE="); ok {
				_ = json.Unmarshal([]byte(raw), &meta)
			}
		}
	}
	old := s.publisherProfile(platform, alias)
	if old.UID != "" && meta.UID != "" && old.UID != meta.UID {
		_ = os.WriteFile(s.bindingPath(platform, alias), nil, 0600)
		_ = s.store.SavePublisher(ctx, platform, alias, "", "auth_required")
		return errors.New("发布账号身份已变化，需重新绑定")
	}
	if meta.UID != "" && meta.UID == old.UID {
		if meta.Nickname == "" {
			meta.Nickname = old.Nickname
		}
		if meta.Avatar == "" {
			meta.Avatar = old.Avatar
		}
	}
	meta.Generation = s.binding(platform, alias)
	if meta.Generation == "" {
		return errors.New("登录绑定不存在")
	}
	if err := core.WriteJSONAtomic(s.bindingPath(platform, alias)+".profile", meta); err != nil {
		return err
	}
	state := "ready"
	if meta.UID == "" {
		state = "unverified"
	}
	return s.store.SavePublisher(ctx, platform, alias, meta.Nickname, state)
}

//go:embed sau_receipt.py
var receiptAdapter string

func (s *Server) submitSAU(ctx context.Context, p *core.Publication, files []string) (string, string) {
	args := []string{"upload-" + p.Kind, "--account", p.Alias, "--title=" + p.Title, "--headed"}
	switch p.Kind {
	case "note":
		args = append(args, "--note="+p.Body, "--tags="+p.Tags, "--images")
		args = append(args, files[:len(p.Files)]...)
	case "video":
		args = append(args, "--file", files[0], "--desc="+p.Body, "--tags="+p.Tags)
		if p.Cover != "" {
			args = append(args, "--thumbnail", files[1])
		}
	case "article":
		args = append(args, "--content-file", files[0], "--author="+p.Author, "--digest="+p.Digest)
		if p.Cover != "" {
			args = append(args, "--cover", files[1])
		}
		if p.Intent != "broadcast" {
			args = append(args, "--no-broadcast")
		}
		if p.Intent == "prepare" {
			args = append(args, "--prepare-only")
		}
	default:
		return "failed", "不支持该内容类型"
	}
	if p.Mode == "native" {
		if time.Until(p.PublishAt) <= nativeLead {
			return "failed", "平台预约需提前超过 2 小时，尚未提交。可改为本机定时"
		}
		args = append(args, "--schedule", p.PublishAt.Local().Format("2006-01-02 15:04"))
	}
	var qr func()
	if p.Platform == "wechat" && p.Intent != "prepare" {
		qr = func() {
			_ = s.advanceDelivery(ctx, p, "awaiting_qr", "请用管理员微信扫描公众号窗口中的二维码")
		}
	}
	out, err := s.invokeSAU(ctx, p.Platform, qr, args...)
	if p.Platform == "wechat" && strings.Contains(out, "MOON_BROADCAST_UNCONFIRMED") {
		return "needs_review", "无法确认群发开关，已停止后续点击，请核对公众号后台"
	}
	if prefix, link, ok := strings.Cut(out, "MOON_RECEIPT="); ok && p.Intent != "prepare" {
		out = prefix
		link = strings.TrimSpace(link)
		if validPublicLink(p.Platform, link) {
			p.Receipt = link
			p.Evidence = "submission"
			return scheduleVerification(p)
		}
	}
	var launch *os.PathError
	if errors.As(err, &launch) {
		return "failed", "无法启动 SAU，请检查安装目录"
	}
	if p.Platform == "wechat" {
		if strings.Contains(out, "阶段=failed_before_submit") {
			return "failed", "公众号提交前失败，请核对原稿与登录状态"
		}
		if err == nil {
			var receipt struct {
				Status  string
				Success bool
			}
			// SAU prints an indented JSON object after its progress log.
			raw := strings.TrimSpace(out)
			if i := strings.LastIndex(raw, "\n{"); i >= 0 {
				raw = raw[i+1:]
			}
			if json.Unmarshal([]byte(raw), &receipt) == nil {
				switch receipt.Status {
				case "prepared":
					return "prepared", "已完成填写检查，未点击发表"
				case "submitted":
					if p.State == "awaiting_qr" {
						return "needs_review", "已结束扫码等待，尚无可核实的发表回执，请查看公众号后台"
					}
					if receipt.Success {
						return "submitted", "已提交，请核对公众号后台发表结果"
					}
				case "awaiting_admin_qr":
					return "needs_review", "扫码未确认，请在公众号后台核对"
				}
			}
		}
	}
	if err != nil {
		return "needs_review", "执行中断或平台未确认，请核对后台，勿重复提交"
	}
	if p.Mode == "native" {
		return "needs_review", "定时命令已完成，请到创作后台核实排期"
	}
	return "needs_review", "命令已完成，请核对审核状态并回填作品链接"
}
