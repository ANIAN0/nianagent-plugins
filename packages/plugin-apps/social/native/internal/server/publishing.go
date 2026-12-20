package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

const publishingPath = "/v1/publishing"

func (s *Server) registerPublishing(mux *http.ServeMux) {
	mux.HandleFunc("GET "+publishingPath+"/attention", s.auth(func(w http.ResponseWriter, r *http.Request) {
		count, err := s.store.PublicationAttention(r.Context())
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, 200, map[string]int{"count": count})
	}))
	mux.HandleFunc("POST "+publishingPath+"/deliveries/{id}/viewed", s.auth(func(w http.ResponseWriter, r *http.Request) {
		var in struct{ ExpectedRevision int }
		if readPublication(r, &in) != nil || in.ExpectedRevision < 1 {
			writeErr(w, badRequest("提醒版本无效"))
			return
		}
		items, err := s.store.Publications(r.Context(), r.PathValue("id"), false)
		if err != nil {
			writeErr(w, err)
			return
		}
		if len(items) != 1 || items[0].Revision != in.ExpectedRevision {
			writeErr(w, conflict("发布记录已变化，请刷新"))
			return
		}
		publishNotice(&items[0], false, true)
		writeJSON(w, 200, map[string]bool{"viewed": true})
	}))
	mux.HandleFunc("POST "+publishingPath+"/changes", s.auth(s.listPlans))
	mux.HandleFunc("GET "+publishingPath+"/plans", s.auth(s.listPlans))
	mux.HandleFunc("POST "+publishingPath+"/works", s.auth(s.saveWork))
	mux.HandleFunc("GET "+publishingPath+"/identities", s.auth(s.listPublishers))
	mux.HandleFunc("POST "+publishingPath+"/plans", s.auth(s.postPlan))
	mux.HandleFunc("POST "+publishingPath+"/preflight", s.auth(s.postPlan))
	mux.HandleFunc("GET "+publishingPath+"/files", s.auth(s.listPublishingFiles))
	mux.HandleFunc("POST "+publishingPath+"/identities", s.auth(s.managePublisher))
	mux.HandleFunc("POST "+publishingPath+"/install", s.auth(s.managePublisher))
	mux.HandleFunc("POST "+publishingPath+"/deliveries/{id}/control", s.auth(s.controlDelivery))
}

func (s *Server) listPublishingFiles(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	root, err := s.resolveRoot(r.Context(), q.Get("rootId"))
	if err != nil {
		writeErr(w, err)
		return
	}
	dir := filepath.Clean(q.Get("dir"))
	if !filepath.IsLocal(dir) || strings.Contains(dir, ":") {
		writeErr(w, badRequest("目录超出范围"))
		return
	}
	fs, err := os.OpenRoot(root.Path)
	if err != nil {
		writeErr(w, badRequest("素材目录不可用"))
		return
	}
	defer fs.Close()
	folder, err := fs.Open(dir)
	if err != nil {
		writeErr(w, badRequest("无法打开子目录"))
		return
	}
	defer folder.Close()
	entries, err := folder.ReadDir(-1)
	if err != nil {
		writeErr(w, badRequest("读取目录失败"))
		return
	}
	dirs, files := []string{}, []string{}
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") || entry.Type()&os.ModeSymlink != 0 {
			continue
		}
		if entry.IsDir() {
			dirs = append(dirs, name)
		} else if slices.Contains([]string{".jpg", ".jpeg", ".png", ".webp", ".mov", ".mp4", ".m4v", ".html", ".md", ".txt"}, strings.ToLower(filepath.Ext(name))) {
			files = append(files, name)
		}
	}
	sort.Strings(dirs)
	sort.Strings(files)
	writeJSON(w, 200, map[string]any{"dirs": dirs, "files": files})
}

func (s *Server) saveWork(w http.ResponseWriter, r *http.Request) {
	var in core.PublicationWork
	if readPublication(r, &in) != nil || !validAlias.MatchString(in.ID) || in.Revision < 0 || strings.TrimSpace(in.Name) == "" || len(in.Targets) == 0 || len(in.Targets) > 12 {
		writeErr(w, badRequest("请填写作品名称并保留 1 至 12 个目标"))
		return
	}
	for _, t := range in.Targets {
		if sauPlatforms[t.Platform].command == "" {
			writeErr(w, badRequest("未知发布平台"))
			return
		}
	}
	result, err := s.store.SaveWork(r.Context(), in)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, result)
}

func (s *Server) listPublishers(w http.ResponseWriter, r *http.Request) {
	s.publicationPage(w, r, false)
}
func (s *Server) listPlans(w http.ResponseWriter, r *http.Request) {
	s.publicationPage(w, r, true)
}
func (s *Server) publicationPage(w http.ResponseWriter, r *http.Request, full bool) {
	identities, err := s.store.Publishers(r.Context())
	if err != nil {
		writeErr(w, err)
		return
	}
	for i, a := range identities {
		profile := s.publisherProfile(a.Platform, a.Alias)
		identities[i].UID = profile.UID
		identities[i].Avatar = profile.Avatar
		if profile.UID == "" {
			identities[i].Nickname = profile.Nickname
			if a.State == "ready" {
				identities[i].State = "unverified"
			}
		}
		if a.State == "ready" && s.binding(a.Platform, a.Alias) == "" {
			identities[i].State = "auth_required"
		}
	}
	affected, e := s.store.PendingPublisherPlans(r.Context())
	if e != nil {
		writeErr(w, e)
		return
	}
	response := map[string]any{"affected": affected, "identities": identities, "installed": s.sauReady()}
	if full && r.Method == http.MethodPost {
		var known struct {
			Items, Works map[string]int
			PID          int
		}
		if err := readPublication(r, &known); err != nil {
			writeErr(w, err)
			return
		}
		if known.PID != os.Getpid() {
			known.Items = nil
			known.Works = nil
		}
		items, e := s.store.PublicationChanges(r.Context(), false, known.Items)
		if e != nil {
			writeErr(w, e)
			return
		}
		works, e := s.store.PublicationChanges(r.Context(), true, known.Works)
		if e != nil {
			writeErr(w, e)
			return
		}
		response["items"] = items[:min(len(items), 40)]
		response["works"] = works[:min(len(works), 40)]
		response["more"] = len(items) > 40 || len(works) > 40
		response["pid"] = os.Getpid()
	} else if full {
		items, err := s.store.Publications(r.Context(), "", false)
		if err != nil {
			writeErr(w, err)
			return
		}
		works, err := s.store.ListWorks(r.Context())
		if err != nil {
			writeErr(w, err)
			return
		}
		for i := range items {
			items[i].LoginDigest = ""
			items[i].Session = ""
		}
		response["items"] = items
		response["works"] = works
	}
	rt := &s.publishing
	rt.mu.Lock()
	busy, messages := maps.Clone(rt.busy), maps.Clone(rt.messages)
	rt.mu.Unlock()
	response["busy"], response["messages"] = busy, messages
	writeJSON(w, 200, response)
}

func readPublication(r *http.Request, v any) error {
	dec := json.NewDecoder(io.LimitReader(r.Body, 2<<20))
	dec.DisallowUnknownFields()
	if dec.Decode(v) != nil || dec.Decode(new(any)) != io.EOF {
		return badRequest("发布参数格式错误")
	}
	return nil
}

func (s *Server) managePublisher(w http.ResponseWriter, r *http.Request) {
	key := "install"
	run := s.installSAU
	if strings.HasSuffix(r.URL.Path, "/identities") {
		var in struct{ Platform, Alias, Action string }
		if readPublication(r, &in) != nil || !validAlias.MatchString(in.Alias) || sauPlatforms[in.Platform].command == "" || !slices.Contains([]string{"login", "check", "default"}, in.Action) {
			writeErr(w, badRequest("请选择平台并填写英文、数字或下划线账号别名"))
			return
		}
		if !s.sauReady() {
			writeErr(w, missingSAU())
			return
		}
		if in.Action == "default" {
			if err := s.store.PreferPublisher(r.Context(), in.Platform, in.Alias); err != nil {
				writeErr(w, err)
				return
			}
			writeJSON(w, 200, map[string]bool{"ok": true})
			return
		}
		key = publisherKey(in.Platform, in.Alias)
		run = func(ctx context.Context) string { return s.accountAction(ctx, in.Platform, in.Alias, in.Action) }
	} else if s.sauReady() {
		writeErr(w, conflict("发布引擎已安装"))
		return
	}
	if !s.startPublisherJob(key, run) {
		writeErr(w, conflict("该操作正在执行"))
		return
	}
	writeJSON(w, 202, map[string]string{"key": key})
}

func missingSAU() error {
	return core.NewError(core.ErrCodeDependencyMissing, 503, false, "publishing", "install", "请先安装 SAU 发布引擎", nil)
}

type publishPlan struct {
	ConfirmIdentity bool                 `json:"confirmIdentity"`
	ConfirmRepeat   bool                 `json:"confirmRepeat"`
	WorkID          string               `json:"workId"`
	WorkRevision    int                  `json:"workRevision"`
	Name            string               `json:"name"`
	Targets         []core.PublishTarget `json:"targets"`
	RequestID       string               `json:"requestId"`
	PreflightDigest string               `json:"preflightDigest"`
}

func (s *Server) postPlan(w http.ResponseWriter, r *http.Request) {
	var plan publishPlan
	if err := readPublication(r, &plan); err != nil {
		writeErr(w, err)
		return
	}
	if !validAlias.MatchString(plan.RequestID) || strings.TrimSpace(plan.Name) == "" || len(plan.Targets) == 0 || len(plan.Targets) > 12 {
		writeErr(w, badRequest("请填写作品名称并选择发布目标"))
		return
	}
	items := []core.Publication{}
	if strings.HasSuffix(r.URL.Path, "/plans") {
		exists, err := s.store.ExistingPlan(r.Context(), plan.RequestID, plan.PreflightDigest)
		if err != nil {
			writeErr(w, err)
			return
		}
		if exists {
			writeJSON(w, 200, map[string]string{"planId": plan.RequestID})
			return
		}
	}
	unverified := []string{}
	seen := map[string]bool{}
	for i, t := range plan.Targets {
		if t.Mode == "auto" {
			t.Mode = "local"
			if !t.Immediate && sauPlatforms[t.Platform].nativeSchedule && t.PublishAt.After(time.Now().Add(nativeLead+earlyCheck)) {
				t.Mode = "native"
			}
			plan.Targets[i] = t
		}
		key := publisherKey(t.Platform, t.Alias)
		if seen[key] {
			writeErr(w, badRequest("同一计划中账号不能重复"))
			return
		}
		seen[key] = true
		if err := s.validateTarget(t); err != nil {
			writeErr(w, err)
			return
		}
		_, fingerprint, err := s.publicationFiles(r.Context(), t)
		if err != nil {
			writeErr(w, err)
			return
		}
		t.PublishAt = t.PublishAt.UTC()
		items = append(items, core.Publication{PublishTarget: t, Name: plan.Name, ID: fmt.Sprintf("%s.%d", plan.RequestID, i), PlanID: plan.RequestID, Fingerprint: fingerprint})
		items[i].WorkID, items[i].WorkRevision = plan.WorkID, plan.WorkRevision
		if t.Mode != "manual" {
			s.publishing.mu.Lock()
			busy := s.publishing.busy[key]
			s.publishing.mu.Unlock()
			if busy {
				writeErr(w, conflict("账号正在执行登录、检查或投递，请稍后重试"))
				return
			}
			items[i].Session = s.binding(t.Platform, t.Alias)
			items[i].PublisherUID = s.publisherProfile(t.Platform, t.Alias).UID
			if items[i].PublisherUID == "" {
				unverified = append(unverified, key)
				login, e := core.HashFileSHA256(s.cookiePath(t.Platform, t.Alias))
				if e != nil {
					writeErr(w, conflict("请重新登录账号"))
					return
				}
				items[i].LoginDigest = login
			}
			if items[i].Session == "" {
				writeErr(w, conflict("请完成扫码登录后再预检"))
				return
			}
		}
	}
	prior, err := s.store.PriorDeliveries(r.Context(), plan.WorkID, items)
	if err != nil {
		writeErr(w, err)
		return
	}
	b, _ := json.Marshal([]any{items, prior})
	digest := fmt.Sprintf("%x", sha256.Sum256(b))
	if strings.HasSuffix(r.URL.Path, "/preflight") {
		writeJSON(w, 200, map[string]any{"digest": digest, "targets": plan.Targets, "previous": len(prior), "unverified": unverified})
		return
	}
	if plan.PreflightDigest != digest {
		writeErr(w, conflict("成稿、素材、账号或已有投递已变化，请重新预检"))
		return
	}
	if len(unverified) > 0 && !plan.ConfirmIdentity {
		writeErr(w, conflict("当前账号无法自动核实，请先人工核对登录身份"))
		return
	}
	if len(prior) > 0 && !plan.ConfirmRepeat {
		writeErr(w, conflict("该作品在所选账号上已有投递，请先核对以免重复发布"))
		return
	}
	for i := range items {
		if items[i].Immediate {
			items[i].PublishAt = time.Now().UTC()
		}
		items[i].Transition("queued", "已确认计划")
	}
	if err := s.store.CreatePublications(r.Context(), plan.RequestID, plan.Name, digest, items, prior); err != nil {
		writeErr(w, err)
		return
	}
	s.wakePublishing()
	writeJSON(w, 201, map[string]string{"planId": plan.RequestID})
}

func (s *Server) validateTarget(t core.PublishTarget) error {
	if !validAlias.MatchString(t.Alias) || strings.TrimSpace(t.Title) == "" || t.PublishAt.IsZero() {
		return badRequest("请填写标题、账号别名和发布时间")
	}
	if !t.Immediate && !t.PublishAt.After(time.Now()) {
		return badRequest("发布时间已过，请重新选择")
	}
	if t.Mode != "manual" && t.Mode != "local" && t.Mode != "native" {
		return badRequest("不支持的投递方式")
	}
	platform := sauPlatforms[t.Platform]
	if t.Mode == "native" && !platform.nativeSchedule {
		return badRequest("该平台不支持平台定时，请选择本机执行或人工提醒")
	}
	if t.Mode == "native" && (t.Immediate || t.PublishAt.Second() != 0 || t.PublishAt.Nanosecond() != 0 || !t.PublishAt.After(time.Now().Add(nativeLead))) {
		return badRequest("SAU 平台定时需提前超过 2 小时且为整分钟，请改选自动或本机执行")
	}
	switch t.Platform {
	case "douyin", "xhs":
		if t.Intent != "publish" || (t.Kind != "note" && t.Kind != "video") || t.Kind == "note" && t.Cover != "" {
			return badRequest("请选择图文或视频，图文首图用作封面")
		}
	case "wechat":
		if t.Kind != "article" || !slices.Contains([]string{"prepare", "publish", "broadcast"}, t.Intent) {
			return badRequest("请选择公众号文章及发表方式")
		}
	default:
		return badRequest("不支持该平台")
	}
	if len(t.Files) < 1 || t.Kind != "note" && len(t.Files) != 1 {
		return badRequest("请按顺序选择图片，视频或文章限一个文件")
	}
	if t.Mode != "manual" {
		if t.Platform == "douyin" && t.Kind == "note" && (len(t.Files) > 35 || utf8.RuneCountInString(t.Title) > 20 || utf8.RuneCountInString(t.Body) > 1000) {
			return badRequest("抖音图文最多 35 张图片，标题不超过 20 字，正文不超过 1000 字")
		}
		if t.Platform == "wechat" && (utf8.RuneCountInString(t.Title) > 64 || utf8.RuneCountInString(t.Author) > 8 || utf8.RuneCountInString(t.Digest) > 120) {
			return badRequest("公众号标题、作者和摘要分别不能超过 64、8 和 120 字")
		}
		if !s.sauReady() {
			return missingSAU()
		}
		if !fileExists(filepath.Join(s.sauDir(), "cookies", platform.command+"_"+t.Alias+".json")) {
			return badRequest("请先登录对应 SAU 账号")
		}
	}
	return nil
}

func (s *Server) publicationFiles(ctx context.Context, t core.PublishTarget, stage ...string) ([]string, string, error) {
	root, err := s.resolveRoot(ctx, t.RootID)
	if err != nil {
		return nil, "", err
	}
	base, err := filepath.EvalSymlinks(root.Path)
	if err != nil || !filepath.IsAbs(base) {
		return nil, "", badRequest("素材目录不可用")
	}
	names := slices.Clone(t.Files)
	if t.Cover != "" {
		names = append(names, t.Cover)
	}
	files := []string{}
	hash := sha256.New()
	for i := 0; i < len(names); i++ {
		if ctx.Err() != nil {
			return nil, "", ctx.Err()
		}
		name := names[i]
		if !filepath.IsLocal(name) || strings.Contains(name, ":") {
			return nil, "", badRequest("请填写登记目录内的相对路径")
		}
		path, err := filepath.EvalSymlinks(filepath.Join(base, name))
		rel, relErr := filepath.Rel(base, path)
		if err != nil || relErr != nil || !filepath.IsLocal(rel) {
			return nil, "", badRequest("文件不存在或超出目录范围：" + name)
		}
		allowed := []string{".jpg", ".jpeg", ".png", ".webp"}
		if i == 0 && t.Kind == "article" {
			allowed = []string{".md", ".html", ".txt"}
		}
		if i == 0 && t.Kind == "video" {
			allowed = []string{".mp4", ".mov", ".m4v"}
		}
		if !slices.Contains(allowed, strings.ToLower(filepath.Ext(path))) {
			return nil, "", badRequest("文件类型不匹配：" + name)
		}
		f, err := os.Open(path)
		if err != nil {
			return nil, "", badRequest("无法读取：" + name)
		}
		info, err := f.Stat()
		if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
			f.Close()
			return nil, "", badRequest("文件无效：" + name)
		}
		fmt.Fprintf(hash, "%q:%d:", path, info.Size())
		var output io.Writer = hash
		var copied *os.File
		if len(stage) > 0 {
			dest := filepath.Join(stage[0], name)
			if err = os.MkdirAll(filepath.Dir(dest), 0700); err == nil {
				copied, err = os.Create(dest)
			}
			if err != nil {
				f.Close()
				return nil, "", err
			}
			output = io.MultiWriter(hash, copied)
			path = dest
		}
		_, err = io.Copy(output, f)
		f.Close()
		if copied != nil {
			if e := copied.Close(); err == nil {
				err = e
			}
		}
		if err != nil {
			return nil, "", badRequest("读取失败：" + name)
		}
		files = append(files, path)
		// Use the pinned renderer to identify exactly the inline files SAU will upload.
		if i == 0 && t.Kind == "article" && t.Mode != "manual" {
			cmd := exec.CommandContext(ctx, s.sauPython(), "-X", "utf8", "-c", `import json,sys
from pathlib import Path
from utils.article_render import load_article
print(json.dumps([str(p.resolve()) for p in load_article(Path(sys.argv[1])).images]))`, filepath.Join(base, name))
			cmd.Dir = s.sauDir()
			out, err := cmd.Output()
			var refs []string
			if err != nil || json.Unmarshal(out, &refs) != nil {
				return nil, "", badRequest("公众号原稿解析失败，请检查 Node.js 和正文配图")
			}
			for _, ref := range refs {
				sub, err := filepath.Rel(base, ref)
				if err != nil || !filepath.IsLocal(sub) {
					return nil, "", badRequest("正文配图必须位于素材目录内")
				}
				names = append(names, sub)
			}
		}
	}
	if len(stage) > 0 && t.Kind == "article" {
		// Preserve inline absolute paths by rebasing only image references in
		// the private copy. Require the renderer to resolve exactly the staged images.
		script := `import json,sys,re
from pathlib import Path
from utils.article_render import load_article
article=Path(sys.argv[1])
root=Path(sys.argv[2]).resolve()
base=Path(sys.argv[3]).resolve()
expected=[Path(p).resolve() for p in json.load(sys.stdin)]
if expected:
    text=article.read_text(encoding="utf-8")
    def rebase(m):
        value=m[2]
        p=Path(value)
        if not p.is_absolute():
            return m[0]
        dest=(root / p.resolve().relative_to(base)).resolve()
        if dest not in expected:
            raise ValueError("Unexpected external image")
        return m[1]+dest.as_posix()
    updated=re.sub(r"""(?i)(<img\b[^>]*?\bsrc\s*=\s*["']|!\[[^\]]*\]\(\s*<?)([^"'<>)\n]+)""",rebase,text)
    if updated!=text:
        article.write_text(updated,encoding="utf-8")
refs=[p.resolve() for p in load_article(article).images]
if refs!=expected or any(not p.is_relative_to(root) for p in refs):
    raise ValueError("Image snapshot mismatch")`
		start := len(t.Files)
		if t.Cover != "" {
			start++
		}
		refs, e := json.Marshal(files[start:])
		if e != nil {
			return nil, "", e
		}
		cmd := exec.CommandContext(ctx, s.sauPython(), "-X", "utf8", "-c", script, files[0], stage[0], base)
		cmd.Stdin = strings.NewReader(string(refs))
		cmd.Dir = s.sauDir()
		if cmd.Run() != nil {
			return nil, "", badRequest("文章配图无法随稿件保存，请使用目录内相对路径")
		}
	}
	return files, fmt.Sprintf("%x", hash.Sum(nil)), nil
}

func (s *Server) controlDelivery(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Action, Link     string
		ExpectedRevision int
		PublishedAt      time.Time
		PublishAt        time.Time
	}
	if err := readPublication(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	items, err := s.store.Publications(r.Context(), r.PathValue("id"), false)
	if err != nil {
		writeErr(w, err)
		return
	}
	if len(items) == 0 {
		writeErr(w, core.NewError(core.ErrCodeNotFound, 404, false, "publishing", "refresh", "未找到投递记录", nil))
		return
	}
	p := items[0]
	if p.Revision != in.ExpectedRevision {
		writeErr(w, conflict("记录已变更，请刷新"))
		return
	}
	state, msg := "", ""
	switch in.Action {
	case "reschedule":
		if slices.Contains([]string{"queued", "ready", "preparing", "missed", "failed"}, p.State) && (p.Mode != "native" || p.State == "failed" || p.State == "missed") {
			if !in.PublishAt.After(time.Now()) {
				writeErr(w, badRequest("请选择未来的时间"))
				return
			}
			p.PublishAt = in.PublishAt.UTC()
			if p.Mode == "native" {
				p.Mode = "local"
			}
			if err := s.validateTarget(p.PublishTarget); err != nil {
				writeErr(w, err)
				return
			}
			if p.Mode != "manual" && (p.Session == "" || s.binding(p.Platform, p.Alias) != p.Session) {
				writeErr(w, conflict("账号已重新绑定，请核对后从作品库重新排期"))
				return
			}
			p.StartedAt = nil
			p.Immediate = false
			state, msg = "queued", "已调整发布时间至 "+iso(p.PublishAt)
		}
	case "cancel":
		if slices.Contains([]string{"queued", "ready", "preparing", "manual", "missed", "failed"}, p.State) {
			state, msg = "cancelled", "已取消本地任务"
		}
	case "retry":
		if p.State == "failed" || p.State == "missed" {
			if p.Mode != "native" && !p.PublishAt.After(time.Now()) {
				p.PublishAt = time.Now().UTC()
				p.Immediate = true
			}
			p.StartedAt = nil
			if err := s.validateTarget(p.PublishTarget); err != nil {
				writeErr(w, err)
				return
			}
			if p.Session == "" || p.Session != s.binding(p.Platform, p.Alias) {
				writeErr(w, conflict("登录绑定已变化，请从作品库核对账号后重新投递"))
				return
			}
			state, msg = "queued", "已确认当前账号并重试"
		}
	case "scheduled":
		if p.State == "needs_review" && p.Mode == "native" && p.PublishAt.After(time.Now()) {
			state, msg = "scheduled_remote", "已人工核对平台排期"
			p.CheckAt = &p.PublishAt
		}
	case "reconcile":
		if slices.Contains([]string{"submitted", "needs_review", "scheduled_remote"}, p.State) && !p.PublishAt.After(time.Now()) {
			if p.Receipt == "" || (p.Evidence == "user_link" && in.Link != "") {
				link, _, _ := strings.Cut(strings.TrimSpace(in.Link), "?")
				link = strings.TrimSuffix(link, "/")
				if !validPublicLink(p.Platform, link) {
					writeErr(w, badRequest("请提供对应平台的公开作品直链，不含分享参数"))
					return
				}
				p.Receipt = link
				p.Evidence = "user_link"
			}
			now := time.Now().UTC()
			p.CheckAt = &now
			p.Checks = 0
			state, msg = "verifying", "正在重新核对作品，仅查询不投递"
		}
	case "rejected":
		if slices.Contains([]string{"submitted", "needs_review", "scheduled_remote", "verifying"}, p.State) {
			state, msg = "rejected", "已人工核对，平台未通过或已撤销"
		}
	case "finish_check":
		if p.State == "prepared" && p.Intent == "prepare" {
			state, msg = "checked", "填写检查已结束，未发表"
		}
	case "record":
		if slices.Contains([]string{"manual", "submitted", "needs_review", "scheduled_remote", "prepared", "checked", "missed", "verifying"}, p.State) {
			u, e := url.Parse(in.Link)
			if e != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || in.PublishedAt.IsZero() || in.PublishedAt.After(time.Now()) {
				writeErr(w, badRequest("请提供 HTTPS 作品链接及实际发布时间"))
				return
			}
			p.Link = in.Link
			p.Evidence = "manual"
			at := in.PublishedAt.UTC()
			p.PublishedAt = &at
			state, msg = "published", "已人工确认发布"
		}
	}
	if state == "" {
		writeErr(w, conflict("当前状态不支持该操作"))
		return
	}
	if err := s.advanceDelivery(r.Context(), &p, state, msg); err != nil {
		writeErr(w, err)
		return
	}
	s.wakePublishing()
	p.LoginDigest = ""
	p.Session = ""
	writeJSON(w, 200, p)
}
