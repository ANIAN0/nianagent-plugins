package platforms

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

var weiboUIDRe = regexp.MustCompile(`^\d{5,20}$`)
var weiboPathUIDRe = regexp.MustCompile(`/(?:u|profile)/(\d{5,20})`)

const weiboUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36"

// ResolveGalleryDLPath resolves an explicit gallery-dl path or locates it on PATH.
func ResolveGalleryDLPath(explicit string) string {
	explicit = strings.TrimSpace(explicit)
	if explicit != "" {
		if info, err := os.Stat(explicit); err == nil && !info.IsDir() {
			return explicit
		}
	}
	for _, candidate := range []string{"gallery-dl.exe", "gallery-dl"} {
		if p, err := exec.LookPath(candidate); err == nil {
			return p
		}
	}
	return explicit
}

// WeiboAdapter implements Phase 1 Weibo discovery, verification, and asset download.
// Uses mobile m.weibo.cn/api/config for positive identity proof (weibo.com/ajax/config returns 403)
// and gallery-dl JSON streaming for bounded feed windows with strict author UID filtering.
type WeiboAdapter struct {
	galleryDLPath  string
	httpClient     *http.Client
	downloadClient *http.Client
}

func NewWeiboAdapter(galleryDLPath string) *WeiboAdapter {
	return &WeiboAdapter{
		galleryDLPath:  ResolveGalleryDLPath(galleryDLPath),
		httpClient:     &http.Client{Timeout: 12 * time.Second},
		downloadClient: &http.Client{Timeout: 90 * time.Second},
	}
}

func (w *WeiboAdapter) hasGalleryDL() bool {
	if w.galleryDLPath == "" {
		return false
	}
	info, err := os.Stat(w.galleryDLPath)
	return err == nil && !info.IsDir()
}

func (w *WeiboAdapter) Capabilities() core.PlatformCapabilities {
	avail := w.hasGalleryDL()
	note := "基于 gallery-dl 两步策略；强制校验作者 UID；支持实况图配对"
	if !avail {
		note = "未检测到 gallery-dl（可通过 --gallery-dl 指定或加入系统 PATH）"
	}
	return core.PlatformCapabilities{
		Platform:      "weibo",
		DisplayName:   "微博",
		Auth:          true,
		ResolveSource: true,
		ListFeed:      avail,
		DownloadAsset: avail,
		PublishDraft:  false,
		RiskFrozen:    false,
		StatusNote:    note,
	}
}

func (w *WeiboAdapter) VerifySession(ctx context.Context, rawCookie []byte) (VerifyResult, error) {
	cookieHeader := netscapeToCookieHeader(string(rawCookie), "weibo.cn")
	if cookieHeader == "" {
		cookieHeader = netscapeToCookieHeader(string(rawCookie), "weibo.com")
	}
	if cookieHeader == "" && !strings.Contains(string(rawCookie), "\t") {
		cookieHeader = strings.TrimSpace(string(rawCookie))
	}
	if cookieHeader == "" {
		return VerifyResult{State: core.AccountAuthRequired, Message: "凭据中缺少可用 Cookie"}, nil
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://m.weibo.cn/api/config", nil)
	if err != nil {
		return VerifyResult{State: core.AccountUnknown, Message: "构造核验请求失败"}, err
	}
	req.Header.Set("Cookie", cookieHeader)
	req.Header.Set("User-Agent", weiboUA)

	resp, err := w.httpClient.Do(req)
	if err != nil {
		return VerifyResult{State: core.AccountUnknown, Message: "网络请求失败，保留旧凭据"}, nil
	}
	defer resp.Body.Close()

	if resp.StatusCode == 429 {
		return VerifyResult{State: core.AccountRateLimited, Message: "平台限流，请稍后再试"}, nil
	}
	if resp.StatusCode >= 500 || resp.StatusCode == 403 {
		return VerifyResult{State: core.AccountUnknown, Message: fmt.Sprintf("暂无法判定登录态 (HTTP %d)", resp.StatusCode)}, nil
	}

	var payload struct {
		OK   int `json:"ok"`
		Data struct {
			Login bool        `json:"login"`
			UID   json.Number `json:"uid"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return VerifyResult{State: core.AccountUnknown, Message: "身份响应格式异常"}, nil
	}
	if payload.OK != 1 || !payload.Data.Login {
		return VerifyResult{LoggedIn: false, State: core.AccountAuthRequired, Message: "移动端确认当前未登录"}, nil
	}
	uid := payload.Data.UID.String()
	if uid == "" {
		return VerifyResult{State: core.AccountUnknown, Message: "响应已登录但缺少 UID"}, nil
	}
	hasDesktopSub := findNetscapeCookieValue(string(rawCookie), "SUB", "weibo.com") != ""
	msg := "已确认微博双域登录身份"
	if !hasDesktopSub {
		msg = "移动端已登录，但缺少 weibo.com 桌面域 SUB Cookie，建议通过 OpenCLI 重新同步"
	}
	return VerifyResult{
		LoggedIn: true,
		LoginUID: uid,
		State:    core.AccountReady,
		Message:  msg,
	}, nil
}

func (w *WeiboAdapter) ResolveSource(_ context.Context, input string) (core.Source, error) {
	input = strings.TrimSpace(input)
	if weiboUIDRe.MatchString(input) {
		return core.Source{
			Platform:   "weibo",
			RemoteUID:  input,
			ProfileURL: "https://weibo.com/u/" + input,
			Name:       "weibo_" + input,
		}, nil
	}
	u, err := url.Parse(input)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return core.Source{}, core.NewError(core.ErrCodeInvalidArgument, 400, false, "source", "check_url", "请输入有效的微博作者主页 URL 或数字 UID", nil)
	}
	host := strings.ToLower(u.Hostname())
	if !strings.HasSuffix(host, "weibo.com") && !strings.HasSuffix(host, "weibo.cn") {
		return core.Source{}, core.NewError(core.ErrCodeInvalidArgument, 400, false, "source", "check_url", "仅支持 weibo.com / weibo.cn 主页链接", nil)
	}
	m := weiboPathUIDRe.FindStringSubmatch(u.Path)
	if len(m) < 2 {
		return core.Source{}, core.NewError(core.ErrCodeInvalidArgument, 400, false, "source", "use_uid_url", "无法从该链接提取稳定作者 UID，请使用包含 /u/<UID> 的主页链接或直接输入数字 UID", nil)
	}
	uid := m[1]
	return core.Source{
		Platform:   "weibo",
		RemoteUID:  uid,
		ProfileURL: "https://weibo.com/u/" + uid,
		Name:       "weibo_" + uid,
	}, nil
}

// FetchFeedWindow invokes gallery-dl in bounded streaming JSON mode for [start, end].
// Strictly isolates posts whose author UID does not match source.RemoteUID.
func (w *WeiboAdapter) FetchFeedWindow(ctx context.Context, rawCookie []byte, source core.Source, start, end, seconds int, count *int) ([]DiscoveredPost, error) {
	if !w.hasGalleryDL() {
		return nil, core.NewError(core.ErrCodeDependencyMissing, 400, false, "weibo", "configure_gallery_dl", "未检测到可用的 gallery-dl 可执行文件", nil)
	}
	if start <= 0 {
		start = 1
	}
	if end < start {
		end = start + 24
	}

	tmpDir, err := os.MkdirTemp("", "moon-social-wb-*")
	if err != nil {
		return nil, core.NewError(core.ErrCodeInternal, 500, true, "weibo", "retry", "无法创建隔离临时目录", err)
	}
	defer os.RemoveAll(tmpDir)

	cookiePath := filepath.Join(tmpDir, "cookies.txt")
	if err := os.WriteFile(cookiePath, rawCookie, 0o600); err != nil {
		return nil, core.NewError(core.ErrCodeInternal, 500, true, "weibo", "retry", "无法写入临时凭据文件", err)
	}

	feedURL := fmt.Sprintf("https://weibo.com/u/%s?tabtype=feed", source.RemoteUID)
	postRange := fmt.Sprintf("%d-%d", start, end)

	// Deep --post-range scans can revisit earlier pages. Allow for request pacing.
	timeout := 120*time.Second + time.Duration((end/10+3)*seconds)*time.Second
	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	cmd := exec.CommandContext(callCtx, w.galleryDLPath,
		"--config-ignore",
		"--cache-file", ":memory:",
		"--cookies", cookiePath,
		"-R", "0",
		"--sleep-request", strconv.Itoa(seconds), "-o", "ratelimit=abort",
		"--post-range", postRange,
		"-j",
		feedURL,
	)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, core.NewError(core.ErrCodeInternal, 500, true, "weibo", "retry", "无法读取 gallery-dl 输出管道", err)
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr

	if err := cmd.Start(); err != nil {
		return nil, core.NewError(core.ErrCodeCoverageUnknown, 502, true, "weibo", "retry", "启动 gallery-dl 失败", err)
	}

	posts, parseErr := parseGalleryDLWeiboStream(stdout, source.RemoteUID, count)
	// Drain remainder so the child process does not block on a full pipe.
	_, _ = io.Copy(io.Discard, stdout)
	waitErr := cmd.Wait()

	if waitErr == nil {
		if issue := mapGalleryDLErr(stderr.String(), nil, "weibo"); issue.Code != core.ErrCodeCoverageUnknown {
			return nil, issue
		}
	}
	if waitErr != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if mapped := mapGalleryDLErr(stderr.String(), waitErr, "weibo"); mapped != nil {
			return nil, mapped
		}
	}
	if parseErr != nil {
		return nil, parseErr
	}
	return posts, nil
}

// DownloadAsset downloads one asset directly via streaming HTTP and falls back to
// one gallery-dl item for a missing link. Authentication and risk responses stop the job.
func (w *WeiboAdapter) DownloadAsset(ctx context.Context, rawCookie []byte, post core.Post, asset core.Asset, dstDir string, seconds int) (core.DownloadResult, error) {
	filename := strings.TrimSpace(asset.Filename)
	var directErr error

	if rawURL := strings.TrimSpace(asset.RemoteURL); rawURL != "" {
		res, err := w.downloadDirect(ctx, rawCookie, rawURL, asset, dstDir, filename)
		if err == nil {
			return res, nil
		}
		directErr = err
		ce := core.AsError(err)
		if ce.Code != core.ErrCodeSourceUnavailable || ce.Status != 404 {
			return core.DownloadResult{}, err
		}
		if ctx.Err() != nil {
			return core.DownloadResult{}, ctx.Err()
		}
	}

	if w.hasGalleryDL() && post.RemotePostID != "" {
		res, err := w.downloadViaGalleryDL(ctx, rawCookie, post, asset, dstDir, filename, seconds)
		if err == nil {
			return res, nil
		}
		return core.DownloadResult{}, err
	}

	if directErr != nil {
		return core.DownloadResult{}, directErr
	}
	return core.DownloadResult{}, core.NewError(core.ErrCodeSourceUnavailable, 502, true, "download", "retry", "附件缺少可下载地址且 gallery-dl 不可用", nil)
}

func (w *WeiboAdapter) downloadDirect(ctx context.Context, rawCookie []byte, rawURL string, asset core.Asset, dstDir, filename string) (core.DownloadResult, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return core.DownloadResult{}, core.NewError(core.ErrCodeInvalidArgument, 400, false, "download", "check_url", "附件 URL 无效", err)
	}
	req.Header.Set("User-Agent", weiboUA)
	req.Header.Set("Referer", "https://weibo.com/")
	// Only send session cookies to first-party weibo hosts.
	host := strings.ToLower(req.URL.Hostname())
	if host == "weibo.com" || host == "weibo.cn" || strings.HasSuffix(host, ".weibo.com") || strings.HasSuffix(host, ".weibo.cn") {
		if ch := netscapeToCookieHeader(string(rawCookie), host); ch != "" {
			req.Header.Set("Cookie", ch)
		}
	}

	return core.DownloadHTTP(w.downloadClient, req, dstDir, buildAssetFilename(asset, ".media"), func(ct string) string {
		if filename != "" {
			return filename
		}
		return buildAssetFilename(asset, core.ExtFromURLOrContentType(rawURL, ct, asset.Kind))
	})
}

func (w *WeiboAdapter) downloadViaGalleryDL(ctx context.Context, rawCookie []byte, post core.Post, asset core.Asset, dstDir, filename string, seconds int) (core.DownloadResult, error) {
	tmpDir, err := os.MkdirTemp("", "moon-social-dl-*")
	if err != nil {
		return core.DownloadResult{}, core.NewError(core.ErrCodeInternal, 500, true, "download", "retry", "无法创建临时下载目录", err)
	}
	defer os.RemoveAll(tmpDir)

	cookiePath := filepath.Join(tmpDir, "cookies.txt")
	if err := os.WriteFile(cookiePath, rawCookie, 0o600); err != nil {
		return core.DownloadResult{}, core.NewError(core.ErrCodeInternal, 500, true, "download", "retry", "无法写入临时凭据文件", err)
	}
	dlDir := filepath.Join(tmpDir, "files")
	if err := os.MkdirAll(dlDir, 0o700); err != nil {
		return core.DownloadResult{}, core.NewError(core.ErrCodeInternal, 500, true, "download", "retry", "无法创建临时输出目录", err)
	}

	callCtx, cancel := context.WithTimeout(ctx, time.Duration(120+seconds*5)*time.Second)
	defer cancel()

	args := []string{
		"--config-ignore",
		"--cache-file", ":memory:",
		"--cookies", cookiePath,
		"-R", "0",
		"--sleep-extractor", strconv.Itoa(seconds), "--sleep-request", strconv.Itoa(seconds), "--sleep", strconv.Itoa(seconds), "-o", "ratelimit=abort",
		"-D", dlDir,
	}
	// Never download an entire post as a fallback for one missing live pair member.
	if asset.PairID != "" {
		return core.DownloadResult{}, core.NewError(core.ErrCodeSourceUnavailable, 404, true, "download", "retry", "实况附件暂不可用，请刷新作品后重试", nil)
	}
	if asset.SortOrder >= 0 {
		args = append(args, "--range", strconv.Itoa(asset.SortOrder+1))
	}
	args = append(args, "https://weibo.com/detail/"+post.RemotePostID)

	cmd := exec.CommandContext(callCtx, w.galleryDLPath, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return core.DownloadResult{}, ctx.Err()
		}
		if mapped := mapGalleryDLErr(stderr.String(), err, "weibo"); mapped != nil {
			return core.DownloadResult{}, mapped
		}
		return core.DownloadResult{}, core.NewError(core.ErrCodeSourceUnavailable, 502, true, "download", "retry", "gallery-dl 单条回退下载失败", err)
	}

	entries, err := os.ReadDir(dlDir)
	if err != nil {
		return core.DownloadResult{}, core.NewError(core.ErrCodeInternal, 500, true, "download", "retry", "读取临时下载目录失败", err)
	}
	picked := pickDownloadedFile(dlDir, entries, asset)
	if picked == "" {
		return core.DownloadResult{}, core.NewError(core.ErrCodeSourceUnavailable, 404, false, "download", "skip", "单条回退未产生物理附件", nil)
	}

	f, err := os.Open(picked)
	if err != nil {
		return core.DownloadResult{}, core.NewError(core.ErrCodeInternal, 500, true, "download", "retry", "读取回退文件失败", err)
	}
	defer f.Close()

	if filename == "" {
		ext := strings.ToLower(filepath.Ext(picked))
		if ext == "" {
			ext = core.ExtFromURLOrContentType("", "", asset.Kind)
		}
		filename = buildAssetFilename(asset, ext)
	}
	n, sha, err := core.DownloadStreamToFile(dstDir, filename, f)
	if err != nil {
		return core.DownloadResult{}, err
	}
	return core.DownloadResult{
		Filename: filename,
		RelPath:  filename,
		Bytes:    n,
		SHA256:   sha,
	}, nil
}

func pickDownloadedFile(dir string, entries []os.DirEntry, asset core.Asset) string {
	var files []string
	var matching []string
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		full := filepath.Join(dir, name)
		files = append(files, full)
		ext := strings.ToLower(filepath.Ext(name))
		kind := kindFromExt(ext)
		if kind == asset.Kind {
			matching = append(matching, full)
		}
	}
	sort.Strings(files)
	sort.Strings(matching)
	if len(matching) == 1 {
		return matching[0]
	}
	if len(matching) > asset.SortOrder && asset.SortOrder >= 0 {
		return matching[asset.SortOrder]
	}
	if len(matching) > 0 {
		return matching[0]
	}
	if len(files) == 1 {
		return files[0]
	}
	return ""
}

func buildAssetFilename(asset core.Asset, ext string) string {
	if !strings.HasPrefix(ext, ".") {
		ext = "." + ext
	}
	order := asset.SortOrder + 1
	if order <= 0 {
		order = 1
	}
	role := ""
	if asset.Role == "still" || asset.Role == "motion" {
		role = "_" + asset.Role
	}
	base := fmt.Sprintf("%02d_%s%s%s", order, core.SanitizeSegment(asset.AssetKey, 48), role, ext)
	return base
}

func mapGalleryDLErr(stderr string, err error, platform string) *core.Error {
	label := "微博"
	if platform == "bilibili" {
		label = "B 站"
	}
	if platform == "x" {
		label = "X"
	}
	low := strings.ToLower(stderr)
	if strings.Contains(low, "captcha") || strings.Contains(low, "challenge required") || strings.Contains(low, "unusual activity") || strings.Contains(low, "验证码") || strings.Contains(low, "访问异常") {
		return core.NewError(core.ErrCodeRiskPaused, 403, false, "account", "verify", "平台要求验证，已暂停账号", err)
	}
	if strings.Contains(low, "403") || strings.Contains(low, "login") || strings.Contains(low, "unauthorized") {
		return core.NewError(core.ErrCodeAuthRequired, 401, false, "account", "relogin", label+" 会话可能已失效，请重新登录或核验身份", err)
	}
	if strings.Contains(low, "429") || strings.Contains(low, "rate limit") {
		return core.NewError(core.ErrCodeRateLimited, 429, true, "account", "wait", "触发"+label+"限流，请冷却后重试", err)
	}
	return core.NewError(core.ErrCodeCoverageUnknown, 502, true, platform, "retry", label+" gallery-dl 提取未完成", err)
}

// parseGalleryDLWeiboStream streams either a JSON array of [kind, ...] tuples
// or newline-delimited JSON tuples without buffering the entire output in memory.
func parseGalleryDLWeiboStream(r io.Reader, targetUID string, count *int) ([]DiscoveredPost, error) {
	dec := json.NewDecoder(r)
	dec.UseNumber()

	byID := make(map[string]*DiscoveredPost)
	order := make([]string, 0)
	seenKeys := make(map[string]int)

	handleTuple := func(tup []json.RawMessage) {
		if len(tup) < 2 {
			return
		}
		var kind int
		if err := json.Unmarshal(tup[0], &kind); err != nil {
			return
		}
		switch kind {
		case 2:
			*count++
			var meta map[string]any
			if err := decodeMetadata(tup[1], &meta); err != nil {
				return
			}
			postID := strField(meta, "idstr", "id")
			if postID == "" {
				return
			}
			uid := ""
			name := ""
			if userMap, ok := meta["user"].(map[string]any); ok {
				uid = strField(userMap, "idstr", "id")
				name = strField(userMap, "screen_name", "name")
			}
			// Strict author UID filtering per 2026-12-19 empirical findings!
			if uid == "" || uid != targetUID {
				return
			}
			if _, exists := byID[postID]; !exists {
				byID[postID] = &DiscoveredPost{
					RemotePostID: postID,
					AuthorUID:    uid,
					AuthorName:   name,
					Text:         strField(meta, "text_raw", "text"),
					PublishedAt:  strField(meta, "date", "created_at"),
					URL:          "https://weibo.com/detail/" + postID,
					Pinned:       boolField(meta, "isTop"),
				}
				order = append(order, postID)
			}
		case 3:
			if len(tup) < 3 {
				return
			}
			var remoteURL string
			var meta map[string]any
			if err := json.Unmarshal(tup[1], &remoteURL); err != nil {
				return
			}
			if err := decodeMetadata(tup[2], &meta); err != nil {
				return
			}
			// gallery-dl puts the parent status under each Weibo file.
			status, nested := meta["status"].(map[string]any)
			if !nested {
				status = meta
			}
			postID := strField(status, "idstr", "id")
			p, ok := byID[postID]
			if !ok {
				return
			}
			ext := strings.ToLower(strField(meta, "extension"))
			mediaKind := kindFromExt("." + strings.TrimPrefix(ext, "."))
			idx := len(p.Assets)
			if numRaw, ok := meta["num"]; ok {
				if n, err := strconv.Atoi(fmt.Sprint(numRaw)); err == nil && n > 0 {
					idx = n - 1
				}
			}
			baseKey := fmt.Sprintf("%s_%d_%s", postID, idx+1, mediaKind)
			seenKeys[baseKey]++
			assetKey := baseKey
			if seenKeys[baseKey] > 1 {
				assetKey = fmt.Sprintf("%s_%d", baseKey, seenKeys[baseKey])
			}
			duration, _ := strconv.ParseFloat(strField(meta, "duration"), 64)
			preview := strField(meta, "thumbnail", "poster", "preview_image")
			if mediaKind == "video" {
				page, _ := status["page_info"].(map[string]any)
				media, _ := page["media_info"].(map[string]any)
				if duration == 0 {
					duration, _ = strconv.ParseFloat(strField(media, "duration"), 64)
				}
				if pic, ok := page["page_pic"].(map[string]any); ok {
					preview = strField(pic, "url")
				}
			}
			p.Assets = append(p.Assets, DiscoveredAsset{
				Duration: duration, Preview: preview,
				AssetKey:  assetKey,
				SortOrder: idx,
				Kind:      mediaKind,
				RemoteURL: remoteURL,
			})
		}
	}

	// Peek first token to support both outer JSON array [[...], ...] and JSONL stream.
	tok, err := dec.Token()
	if err == io.EOF {
		return []DiscoveredPost{}, nil
	}
	if err != nil {
		return nil, core.NewError(core.ErrCodeCoverageUnknown, 502, true, "weibo", "retry", "解析 gallery-dl 结构化输出失败", err)
	}

	if delim, ok := tok.(json.Delim); ok && delim == '[' {
		for dec.More() {
			var tup []json.RawMessage
			if err := dec.Decode(&tup); err != nil {
				// Tolerate non-tuple elements gracefully.
				return nil, core.NewError(core.ErrCodeCoverageUnknown, 502, true, "feed", "retry", "采集结果截断，已保留当前进度", err)
			}
			handleTuple(tup)
		}
		if _, err := dec.Token(); err != nil {
			return nil, core.NewError(core.ErrCodeCoverageUnknown, 502, true, "feed", "retry", "作品列表不完整", err)
		}
	} else {
		// Re-parse line-delimited tuples if gallery-dl ever emits JSONL.
		var tup []json.RawMessage
		if err := dec.Decode(&tup); err == nil {
			handleTuple(tup)
		}
	}

	out := make([]DiscoveredPost, 0, len(order))
	for _, id := range order {
		p := byID[id]
		assignLivePhotoPairs(p)
		out = append(out, *p)
	}
	return out, nil
}

// assignLivePhotoPairs links a still image and a video sharing the same post and SortOrder
// (e.g., Weibo Live Photo .jpg + .mov/.mp4).
func assignLivePhotoPairs(p *DiscoveredPost) {
	groups := make(map[int][]int)
	for i := range p.Assets {
		groups[p.Assets[i].SortOrder] = append(groups[p.Assets[i].SortOrder], i)
	}
	for order, idxs := range groups {
		if len(idxs) != 2 {
			continue
		}
		stillIdx, motionIdx := -1, -1
		for _, i := range idxs {
			switch p.Assets[i].Kind {
			case "image":
				stillIdx = i
			case "video":
				motionIdx = i
			}
		}
		if stillIdx >= 0 && motionIdx >= 0 {
			pairID := fmt.Sprintf("%s_live_%d", p.RemotePostID, order+1)
			p.Assets[stillIdx].PairID = pairID
			p.Assets[stillIdx].Role = "still"
			p.Assets[motionIdx].PairID = pairID
			p.Assets[motionIdx].Role = "motion"
		}
	}
}

func kindFromExt(ext string) string {
	switch strings.ToLower(strings.TrimSpace(ext)) {
	case ".gif":
		return "gif"
	case ".mp4", ".mov", ".m4v", ".webm":
		return "video"
	default:
		return "image"
	}
}

func strField(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := m[k]; ok && v != nil {
			s := strings.TrimSpace(fmt.Sprint(v))
			if s != "" && s != "<nil>" {
				return s
			}
		}
	}
	return ""
}

func boolField(m map[string]any, key string) bool {
	if v, ok := m[key]; ok {
		switch tv := v.(type) {
		case bool:
			return tv
		case float64:
			return tv != 0
		case json.Number:
			if n, err := tv.Int64(); err == nil {
				return n != 0
			}
		case string:
			return tv == "1" || strings.EqualFold(tv, "true")
		}
	}
	return false
}

func netscapeToCookieHeader(raw, domainSubstr string) string {
	var parts []string
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Split(line, "\t")
		if len(fields) < 7 {
			continue
		}
		if strings.Contains(strings.ToLower(fields[0]), domainSubstr) {
			parts = append(parts, fields[5]+"="+fields[6])
		}
	}
	return strings.Join(parts, "; ")
}

// Preserve 64-bit post IDs when decoding nested gallery-dl tuples.
func decodeMetadata(data []byte, target *map[string]any) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	return decoder.Decode(target)
}
