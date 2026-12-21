package platforms

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

var (
	bvID          = regexp.MustCompile("^BV[a-zA-Z0-9]{10}$")
	biliRateError = regexp.MustCompile(`\b(?:429|412)\b`)
	biliRiskError = regexp.MustCompile(`\b352\b`)
)

func videoTools() (string, string) {
	yt, _ := exec.LookPath("yt-dlp")
	ff, _ := exec.LookPath("ffmpeg")
	if home, e := os.UserHomeDir(); e == nil && yt == "" {
		yt, _ = exec.LookPath(filepath.Join(home, ".local", "bin", "yt-dlp"))
	}
	if ff == "" {
		if base := os.Getenv("LOCALAPPDATA"); base != "" {
			matches, _ := filepath.Glob(filepath.Join(base, "Microsoft", "WinGet", "Packages", "Gyan.FFmpeg_*", "ffmpeg-*", "bin", "ffmpeg.exe"))
			if len(matches) > 0 {
				ff = matches[len(matches)-1]
			}
		}
	}
	if ff == "" {
		if base := os.Getenv("APPDATA"); base != "" {
			matches, _ := filepath.Glob(filepath.Join(base, "uv", "tools", "yt-dlp", "Lib", "site-packages", "imageio_ffmpeg", "binaries", "ffmpeg-*.exe"))
			if len(matches) > 0 {
				ff = matches[0]
			}
		}
	}
	return yt, ff
}

func runBiliVideo(ctx context.Context, raw []byte, seconds int, stage string, args ...string) ([]byte, error) {
	yt, ff := videoTools()
	if yt == "" || ff == "" {
		return nil, core.NewError(core.ErrCodeDependencyMissing, 503, false, "bilibili", "install", "B 站视频需要 yt-dlp 和 FFmpeg", nil)
	}
	tmp, err := os.MkdirTemp("", "social-bili-video-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmp)
	cookie := filepath.Join(tmp, "cookies.txt")
	if err = os.WriteFile(cookie, raw, 0600); err != nil {
		return nil, err
	}
	flags := []string{"--ignore-config", "--no-cache-dir", "--no-progress", "--cookies", cookie, "--ffmpeg-location", ff, "--sleep-requests", strconv.Itoa(max(1, seconds)), "--retries", "0", "--extractor-retries", "0", "--fragment-retries", "0", "--abort-on-error", "--abort-on-unavailable-fragments"}
	cmd := exec.CommandContext(ctx, yt, append(flags, args...)...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err == nil {
		return out, nil
	}
	low := strings.ToLower(stderr.String())
	// A restricted video is an asset failure, not a failure of the whole feed.
	if strings.Contains(low, "this is a supporter-only video") {
		return nil, core.NewError(core.ErrCodeSupporterOnly, 403, false, "download", "check_access", "当前账号无权观看此充电专属视频", nil)
	}
	switch {
	case biliRateError.MatchString(low), strings.Contains(low, "rate limit"):
		return nil, core.NewError(core.ErrCodeRateLimited, 429, true, "account", "wait", "B 站限制请求，请等待冷却", nil)
	case biliRiskError.MatchString(low), strings.Contains(low, "captcha"), strings.Contains(low, "blocked by server"), strings.Contains(low, "验证"):
		return nil, core.NewError(core.ErrCodeRiskPaused, 403, false, "account", "verify", "B 站要求人工验证", nil)
	case strings.Contains(low, "login"), strings.Contains(low, "登录"):
		return nil, core.NewError(core.ErrCodeAuthRequired, 401, false, "account", "relogin", "请更新 B 站登录态", nil)
	}
	reason := "请检查作品可见性和 yt-dlp 版本"
	switch {
	case strings.Contains(low, "timed out"), strings.Contains(low, "timeout"):
		reason = "网络超时，请检查网络或代理"
	case strings.Contains(low, "http error 403"):
		reason = "B 站拒绝访问（403），请检查账号权限"
	case strings.Contains(low, "requested format is not available"):
		reason = "缺少可用的 MP4 视频或音频流"
	case strings.Contains(low, "postprocessing:"):
		reason = "合并音视频失败，请检查 FFmpeg"
	}
	return nil, core.NewError(core.ErrCodeCoverageUnknown, 502, true, "bilibili", "retry", stage+"失败，"+reason, nil)
}

func biliVideos(ctx context.Context, raw []byte, uid string, start, end, seconds int, count *int) ([]DiscoveredPost, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Duration(end-start+1)*time.Duration(45+seconds*8)*time.Second)
	defer cancel()
	out, err := runBiliVideo(ctx, raw, seconds, "读取空间投稿", "--socket-timeout", "45", "--flat-playlist", "--dump-single-json", "--skip-download", "--playlist-items", fmt.Sprintf("%d:%d", start, end), "https://space.bilibili.com/"+uid+"/video")
	if err != nil {
		return nil, err
	}
	var list struct {
		ID      string
		Entries []struct{ ID string }
	}
	if json.Unmarshal(out, &list) != nil || list.ID != uid || list.Entries == nil {
		return nil, core.NewError(core.ErrCodeCoverageUnknown, 502, true, "bilibili", "retry", "空间投稿列表无效，已保留进度", nil)
	}
	// Discovery needs metadata only. Resolve playback formats when downloading each part.
	client := &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	cookie := videoCookieHeader("bilibili", "api.bilibili.com", raw)
	posts := make([]DiscoveredPost, 0, len(list.Entries))
	for _, entry := range list.Entries {
		if !bvID.MatchString(entry.ID) {
			return nil, core.NewError(core.ErrCodeCoverageUnknown, 502, true, "bilibili", "retry", "空间投稿缺少有效 BV 号，已保留进度", nil)
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(time.Duration(max(1, seconds)) * time.Second):
		}
		post, err := biliVideoDetail(ctx, client, cookie, uid, entry.ID)
		if err != nil {
			return nil, err
		}
		posts = append(posts, post)
	}
	*count = len(posts)
	return posts, nil
}

func biliVideoDetail(ctx context.Context, client *http.Client, cookie, uid, id string) (DiscoveredPost, error) {
	var zero DiscoveredPost
	target := "https://www.bilibili.com/video/" + id
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.bilibili.com/x/web-interface/view?bvid="+id, nil)
	if err != nil {
		return zero, err
	}
	req.Header.Set("Referer", target)
	req.Header.Set("User-Agent", weiboUA)
	if cookie != "" {
		req.Header.Set("Cookie", cookie)
	}
	failure := func(reason string) error {
		return core.NewError(core.ErrCodeCoverageUnknown, 502, true, "bilibili", "retry", id+" 详情"+reason+"，已保留进度", nil)
	}
	res, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return zero, ctx.Err()
		}
		return zero, failure("请求失败，请检查网络")
	}
	defer res.Body.Close()
	var body struct {
		Code *int
		Data struct {
			BVID, Title, Desc, Pic string
			Pubdate                int64
			Videos                 int
			Owner                  struct {
				Mid  json.Number
				Name string
			}
			Pages []struct {
				Page     int
				Duration float64
			}
		}
	}
	code := res.StatusCode
	if code == http.StatusOK {
		if json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&body) != nil || body.Code == nil {
			return zero, failure("响应无效")
		}
		code = *body.Code
	}
	switch code {
	case 429, 412, -412:
		return zero, core.NewError(core.ErrCodeRateLimited, 429, true, "account", "wait", "B 站限制请求，请等待冷却", nil)
	case -352, -401:
		return zero, core.NewError(core.ErrCodeRiskPaused, 403, false, "account", "verify", "B 站要求人工验证", nil)
	case 401, -101:
		return zero, core.NewError(core.ErrCodeAuthRequired, 401, false, "account", "relogin", "请更新 B 站登录态", nil)
	case 0:
	default:
		return zero, failure(fmt.Sprintf("不可用（%d）", code))
	}
	v := body.Data
	if v.BVID != id || v.Owner.Mid.String() != uid || v.Pubdate <= 0 || v.Videos < 1 || len(v.Pages) != v.Videos {
		return zero, failure("的作者或分 P 信息不完整")
	}
	p := DiscoveredPost{RemotePostID: id, AuthorUID: uid, AuthorName: v.Owner.Name, Title: v.Title, Text: v.Title, URL: target, PublishedAt: time.Unix(v.Pubdate, 0).UTC().Format(time.RFC3339)}
	if v.Desc != "" && strings.TrimSpace(v.Desc) != "-" {
		p.Text += "\n" + v.Desc
	}
	for i, part := range v.Pages {
		if part.Page != i+1 {
			return zero, failure("的分 P 顺序异常")
		}
		p.Assets = append(p.Assets, DiscoveredAsset{AssetKey: fmt.Sprintf("%s_p%d", id, part.Page), Kind: "video", SortOrder: i, Duration: part.Duration, Preview: strings.Replace(v.Pic, "http://", "https://", 1)})
	}
	return p, nil
}

func downloadBiliVideo(ctx context.Context, raw []byte, p core.Post, a core.Asset, dir string, seconds int) (core.DownloadResult, error) {
	var zero core.DownloadResult
	if !bvID.MatchString(p.RemotePostID) || a.SortOrder < 0 {
		return zero, core.NewError(core.ErrCodeInvalidArgument, 400, false, "bilibili", "refresh", "视频标识无效", nil)
	}
	name := buildAssetFilename(a, ".mp4")
	stage := filepath.Join(dir, ".transfer-"+a.ID)
	if err := os.MkdirAll(stage, 0700); err != nil {
		return zero, err
	}
	file := filepath.Join(stage, "video.mp4")
	target := fmt.Sprintf("https://www.bilibili.com/video/%s?p=%d", p.RemotePostID, a.SortOrder+1)
	_, err := runBiliVideo(ctx, raw, seconds, "下载 "+a.AssetKey, "--no-playlist", "--continue", "--no-overwrites", "-f", "bv[ext=mp4]+ba[ext=m4a]/b[ext=mp4]", "--merge-output-format", "mp4", "-P", stage, "-o", "video.%(ext)s", target)
	if err != nil {
		return zero, err
	}
	stat, err := os.Lstat(file)
	if err != nil || !stat.Mode().IsRegular() || stat.Size() == 0 {
		return zero, core.NewError(core.ErrCodeSourceUnavailable, 502, true, "download", "retry", "未获得完整的 MP4 文件", nil)
	}
	digest, err := core.HashFileSHA256(file)
	if err != nil {
		return zero, err
	}
	dst := filepath.Join(dir, name)
	if err := core.PublishFile(file, dst, digest); err != nil {
		return zero, err
	}
	_ = os.Remove(file)
	_ = os.Remove(stage)
	return core.DownloadResult{Filename: name, RelPath: name, Bytes: stat.Size(), SHA256: digest}, nil
}
