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
	"strconv"
	"strings"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

const xUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36"

var (
	xHandleRe       = regexp.MustCompile(`^[A-Za-z0-9_]{1,20}$`)
	xReservedRoutes = map[string]bool{
		"home": true, "explore": true, "search": true, "notifications": true,
		"messages": true, "settings": true, "i": true, "compose": true, "login": true,
		"signup": true, "logout": true, "tos": true, "privacy": true, "hashtag": true,
	}
)

// XAdapter implements X (Twitter) discovery, verification, and asset download via gallery-dl.
type XAdapter struct {
	galleryDLPath string

	downloadClient *http.Client
}

func NewXAdapter(galleryDLPath string) *XAdapter {
	return &XAdapter{
		galleryDLPath: ResolveGalleryDLPath(galleryDLPath),

		downloadClient: &http.Client{Timeout: 90 * time.Second},
	}
}

func (x *XAdapter) hasGalleryDL() bool {
	if x.galleryDLPath == "" {
		return false
	}
	info, err := os.Stat(x.galleryDLPath)
	return err == nil && !info.IsDir()
}

func (x *XAdapter) Capabilities() core.PlatformCapabilities {
	avail := x.hasGalleryDL()
	note := "基于 gallery-dl 引擎；使用 OpenCLI 同步 auth_token 与 ct0"
	if !avail {
		note = "未检测到 gallery-dl（可通过 --gallery-dl 指定或加入系统 PATH）"
	}
	return core.PlatformCapabilities{
		Platform:      "x",
		DisplayName:   "X (Twitter)",
		Auth:          true,
		ResolveSource: true,
		ListFeed:      avail,
		DownloadAsset: avail,
		PublishDraft:  false,
		RiskFrozen:    false,
		StatusNote:    note,
	}
}

func (x *XAdapter) VerifySession(ctx context.Context, rawCookie []byte) (VerifyResult, error) {
	raw := string(rawCookie)
	authToken := findNetscapeCookieValue(raw, "auth_token", "x.com", "twitter.com")
	ct0 := findNetscapeCookieValue(raw, "ct0", "x.com", "twitter.com")
	if authToken == "" || ct0 == "" {
		return VerifyResult{
			State:   core.AccountAuthRequired,
			Message: "凭据中缺少 X 必需的 auth_token 或 ct0 Cookie，请通过 OpenCLI 重新同步",
		}, nil
	}

	// Match OpenCLI's account-switch-safe lookup: resolve the numeric
	// session identity through gallery-dl's authenticated TwitterInfoExtractor.
	twid, err := url.QueryUnescape(findNetscapeCookieValue(raw, "twid", "x.com", "twitter.com"))
	uid := strings.TrimPrefix(strings.Trim(twid, "\""), "u=")
	if _, parseErr := strconv.ParseUint(uid, 10, 64); err != nil || parseErr != nil {
		return VerifyResult{State: core.AccountAuthRequired, Message: "缺少 X 账号标识，请在 x.com 登录后重新绑定"}, nil
	}
	if !x.hasGalleryDL() {
		return VerifyResult{}, core.NewError(core.ErrCodeDependencyMissing, 503, false, "x", "configure_gallery_dl", "核验 X 账号需要 gallery-dl", nil)
	}
	dir, err := os.MkdirTemp("", "moon-social-x-check-*")
	if err != nil {
		return VerifyResult{}, err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "cookies.txt")
	if err := os.WriteFile(path, rawCookie, 0600); err != nil {
		return VerifyResult{}, err
	}
	callCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(callCtx, x.galleryDLPath, "--config-ignore", "--cache-file", ":memory:", "--cookies", path, "-R", "0", "-j", "https://x.com/id:"+uid+"/info")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	data, err := cmd.Output()
	if err != nil {
		return VerifyResult{}, mapGalleryDLErr(stderr.String(), err, "x")
	}
	var rows [][]json.RawMessage
	if json.Unmarshal(data, &rows) != nil {
		return VerifyResult{State: core.AccountUnknown, Message: "X 身份响应格式异常"}, nil
	}
	var handle string
	for _, row := range rows {
		if len(row) < 2 || string(row[0]) != "2" {
			continue
		}
		var info struct {
			ID   json.Number `json:"id"`
			Name string      `json:"name"`
		}
		if json.Unmarshal(row[1], &info) == nil && info.ID.String() == uid && xHandleRe.MatchString(info.Name) {
			handle = info.Name
			break
		}
	}
	if handle == "" {
		return VerifyResult{State: core.AccountUnknown, Message: "无法确认 X 当前登录账号，请重新登录后重试"}, nil
	}
	return VerifyResult{
		LoggedIn:    true,
		LoginUID:    strings.ToLower(handle),
		DisplayName: "@" + handle,
		State:       core.AccountReady,
		Message:     "已确认 X 登录身份 @" + handle,
	}, nil
}

func (x *XAdapter) ResolveSource(_ context.Context, input string) (core.Source, error) {
	s := strings.TrimSpace(input)
	if strings.HasPrefix(s, "@") {
		s = strings.TrimPrefix(s, "@")
	}
	if xHandleRe.MatchString(s) && !xReservedRoutes[strings.ToLower(s)] {
		return core.Source{
			Platform:   "x",
			RemoteUID:  strings.ToLower(s),
			ProfileURL: "https://x.com/" + s,
			Name:       "@" + s,
		}, nil
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return core.Source{}, core.NewError(core.ErrCodeInvalidArgument, 400, false, "source", "check_url", "请输入有效的 X 主页链接或 @用户名", nil)
	}
	host := strings.ToLower(u.Hostname())
	if !strings.HasSuffix(host, "x.com") && !strings.HasSuffix(host, "twitter.com") {
		return core.Source{}, core.NewError(core.ErrCodeInvalidArgument, 400, false, "source", "check_url", "仅支持 x.com / twitter.com 主页链接", nil)
	}
	seg := strings.Trim(u.Path, "/")
	if idx := strings.IndexByte(seg, '/'); idx >= 0 {
		seg = seg[:idx]
	}
	seg = strings.TrimPrefix(seg, "@")
	if !xHandleRe.MatchString(seg) || xReservedRoutes[strings.ToLower(seg)] {
		return core.Source{}, core.NewError(core.ErrCodeInvalidArgument, 400, false, "source", "check_url", "无法从链接提取有效 X 用户名", nil)
	}
	return core.Source{
		Platform:   "x",
		RemoteUID:  strings.ToLower(seg),
		ProfileURL: "https://x.com/" + seg,
		Name:       "@" + seg,
	}, nil
}

func (x *XAdapter) FetchFeedWindow(ctx context.Context, rawCookie []byte, source core.Source, start, end, seconds int, count *int) ([]DiscoveredPost, error) {
	if !x.hasGalleryDL() {
		return nil, core.NewError(core.ErrCodeDependencyMissing, 400, false, "x", "configure_gallery_dl", "未检测到可用的 gallery-dl 可执行文件", nil)
	}
	if start <= 0 {
		start = 1
	}
	if end < start {
		end = start + 24
	}

	tmpDir, err := os.MkdirTemp("", "moon-social-x-*")
	if err != nil {
		return nil, core.NewError(core.ErrCodeInternal, 500, true, "x", "retry", "无法创建隔离临时目录", err)
	}
	defer os.RemoveAll(tmpDir)

	cookiePath := filepath.Join(tmpDir, "cookies.txt")
	if err := os.WriteFile(cookiePath, rawCookie, 0o600); err != nil {
		return nil, core.NewError(core.ErrCodeInternal, 500, true, "x", "retry", "无法写入临时凭据文件", err)
	}

	feedURL := "https://x.com/" + source.RemoteUID + "/media"
	options := []string{}
	if source.RemoteUID == "" && source.ProfileURL == "https://x.com/i/bookmarks" {
		feedURL = source.ProfileURL
		options = []string{"-o", "text-tweets=true", "-o", "quoted=false", "-o", "retweets=false", "-o", "replies=true"}
	}
	postRange := fmt.Sprintf("%d-%d", start, end)

	// Deep --post-range scans can revisit earlier pages. Allow for request pacing.
	timeout := 120*time.Second + time.Duration((end/10+3)*seconds)*time.Second
	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	args := []string{"--config-ignore", "--cache-file", ":memory:", "--cookies", cookiePath, "-R", "0", "--sleep-request", strconv.Itoa(seconds), "-o", "ratelimit=abort", "--post-range", postRange, "-j"}
	cmd := exec.CommandContext(callCtx, x.galleryDLPath, append(append(args, options...), feedURL)...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, core.NewError(core.ErrCodeInternal, 500, true, "x", "retry", "无法读取 gallery-dl 输出管道", err)
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr

	if err := cmd.Start(); err != nil {
		return nil, core.NewError(core.ErrCodeCoverageUnknown, 502, true, "x", "retry", "启动 gallery-dl 失败", err)
	}

	posts, parseErr := parseGalleryDLXStream(stdout, source.RemoteUID, count)
	_, _ = io.Copy(io.Discard, stdout)
	waitErr := cmd.Wait()

	if waitErr == nil {
		if issue := mapGalleryDLErr(stderr.String(), nil, "x"); issue.Code != core.ErrCodeCoverageUnknown {
			return nil, issue
		}
	}
	if waitErr != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if mapped := mapGalleryDLErr(stderr.String(), waitErr, "x"); mapped != nil {
			return nil, mapped
		}
	}
	if parseErr != nil {
		return nil, parseErr
	}
	return posts, nil
}

func (x *XAdapter) DownloadAsset(ctx context.Context, rawCookie []byte, post core.Post, asset core.Asset, dstDir string, seconds int) (core.DownloadResult, error) {
	filename := strings.TrimSpace(asset.Filename)
	var directErr error

	if rawURL := strings.TrimSpace(asset.RemoteURL); rawURL != "" {
		res, err := x.downloadDirect(ctx, rawURL, asset, dstDir, filename)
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

	if x.hasGalleryDL() && post.RemotePostID != "" {
		return x.downloadViaGalleryDL(ctx, rawCookie, post, asset, dstDir, filename, seconds)
	}
	if directErr != nil {
		return core.DownloadResult{}, directErr
	}
	return core.DownloadResult{}, core.NewError(core.ErrCodeSourceUnavailable, 502, true, "download", "retry", "附件缺少可下载地址且 gallery-dl 不可用", nil)
}

func (x *XAdapter) downloadDirect(ctx context.Context, rawURL string, asset core.Asset, dstDir, filename string) (core.DownloadResult, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return core.DownloadResult{}, core.NewError(core.ErrCodeInvalidArgument, 400, false, "download", "check_url", "附件 URL 无效", err)
	}
	req.Header.Set("User-Agent", xUA)
	req.Header.Set("Referer", "https://x.com/")
	// Never leak X session cookies to CDN hosts (pbs.twimg.com / video.twimg.com).

	return core.DownloadHTTP(x.downloadClient, req, dstDir, buildAssetFilename(asset, ".media"), func(ct string) string {
		if filename != "" {
			return filename
		}
		return buildAssetFilename(asset, core.ExtFromURLOrContentType(rawURL, ct, asset.Kind))
	})
}

func (x *XAdapter) downloadViaGalleryDL(ctx context.Context, rawCookie []byte, post core.Post, asset core.Asset, dstDir, filename string, seconds int) (core.DownloadResult, error) {
	tmpDir, err := os.MkdirTemp("", "moon-social-xdl-*")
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

	author := strings.TrimPrefix(post.AuthorUID, "@")
	if author == "" {
		author = "i"
	}
	args := []string{
		"--config-ignore",
		"--cache-file", ":memory:",
		"--cookies", cookiePath,
		"-R", "0",
		"--sleep-extractor", strconv.Itoa(seconds), "--sleep-request", strconv.Itoa(seconds), "--sleep", strconv.Itoa(seconds), "-o", "ratelimit=abort",
		"-D", dlDir,
	}
	if asset.SortOrder >= 0 {
		args = append(args, "--range", strconv.Itoa(asset.SortOrder+1))
	}
	args = append(args, fmt.Sprintf("https://x.com/%s/status/%s", author, post.RemotePostID))

	cmd := exec.CommandContext(callCtx, x.galleryDLPath, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return core.DownloadResult{}, ctx.Err()
		}
		if mapped := mapGalleryDLErr(stderr.String(), err, "x"); mapped != nil {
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
	return core.DownloadResult{Filename: filename, RelPath: filename, Bytes: n, SHA256: sha}, nil
}

func parseGalleryDLXStream(r io.Reader, targetHandle string, count *int) ([]DiscoveredPost, error) {
	dec := json.NewDecoder(r)
	dec.UseNumber()
	target := strings.ToLower(strings.TrimPrefix(targetHandle, "@"))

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
			postID := strField(meta, "tweet_id", "id_str", "id")
			if postID == "" {
				return
			}
			authorHandle := ""
			authorName := ""
			if authorMap, ok := meta["author"].(map[string]any); ok {
				authorHandle = strings.ToLower(strField(authorMap, "name"))
				authorName = strField(authorMap, "nick", "name")
			}
			if authorHandle == "" || (target != "" && authorHandle != target) {
				return
			}
			if _, exists := byID[postID]; !exists {
				byID[postID] = &DiscoveredPost{
					RemotePostID: postID,
					AuthorUID:    authorHandle,
					AuthorName:   authorName,
					Text:         strField(meta, "content", "text"),
					PublishedAt:  strField(meta, "date"),
					URL:          fmt.Sprintf("https://x.com/%s/status/%s", authorHandle, postID),
					Pinned:       boolField(meta, "pinned"),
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
			postID := strField(meta, "tweet_id", "id_str", "id")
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

			p.Assets = append(p.Assets, DiscoveredAsset{
				Duration: duration, Preview: preview,
				AssetKey:  assetKey,
				SortOrder: idx,
				Kind:      mediaKind,
				RemoteURL: remoteURL,
			})
		}
	}

	tok, err := dec.Token()
	if err == io.EOF {
		return []DiscoveredPost{}, nil
	}
	if err != nil {
		return nil, core.NewError(core.ErrCodeCoverageUnknown, 502, true, "x", "retry", "解析 gallery-dl 结构化输出失败", err)
	}
	if delim, ok := tok.(json.Delim); ok && delim == '[' {
		for dec.More() {
			var tup []json.RawMessage
			if err := dec.Decode(&tup); err != nil {
				return nil, core.NewError(core.ErrCodeCoverageUnknown, 502, true, "feed", "retry", "采集结果截断，已保留当前进度", err)
			}
			handleTuple(tup)
		}
		if _, err := dec.Token(); err != nil {
			return nil, core.NewError(core.ErrCodeCoverageUnknown, 502, true, "feed", "retry", "作品列表不完整", err)
		}
	}

	out := make([]DiscoveredPost, 0, len(order))
	for _, id := range order {
		out = append(out, *byID[id])
	}
	return out, nil
}

func findNetscapeCookieValue(raw, name string, domainSubstrs ...string) string {
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Split(line, "\t")
		if len(fields) < 7 {
			continue
		}
		dom := strings.ToLower(fields[0])
		matched := false
		for _, sub := range domainSubstrs {
			if strings.Contains(dom, sub) {
				matched = true
				break
			}
		}
		if matched && fields[5] == name && strings.TrimSpace(fields[6]) != "" {
			return strings.TrimSpace(fields[6])
		}
	}
	return ""
}
