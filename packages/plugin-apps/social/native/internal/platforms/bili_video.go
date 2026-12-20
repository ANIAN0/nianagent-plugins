package platforms

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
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

var bvID = regexp.MustCompile("^BV[a-zA-Z0-9]{10}$")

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

func runBiliVideo(ctx context.Context, raw []byte, seconds int, args ...string) ([]byte, error) {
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
	switch {
	case strings.Contains(low, "429"), strings.Contains(low, "rate limit"), strings.Contains(low, "412"):
		return nil, core.NewError(core.ErrCodeRateLimited, 429, true, "account", "wait", "B 站限制请求，请等待冷却", nil)
	case strings.Contains(low, "352"), strings.Contains(low, "captcha"), strings.Contains(low, "blocked by server"), strings.Contains(low, "验证"):
		return nil, core.NewError(core.ErrCodeRiskPaused, 403, false, "account", "verify", "B 站要求人工验证", nil)
	case strings.Contains(low, "login"), strings.Contains(low, "登录"):
		return nil, core.NewError(core.ErrCodeAuthRequired, 401, false, "account", "relogin", "请更新 B 站登录态", nil)
	}
	return nil, core.NewError(core.ErrCodeCoverageUnknown, 502, true, "bilibili", "retry", "yt-dlp 未完成 B 站请求，请检查作品可见性和工具版本", nil)
}

type biliEntry struct {
	ID          string      `json:"id"`
	URL         string      `json:"webpage_url"`
	UID         string      `json:"uploader_id"`
	Author      string      `json:"uploader"`
	Title       string      `json:"title"`
	Description string      `json:"description"`
	Timestamp   int64       `json:"timestamp"`
	Duration    float64     `json:"duration"`
	Thumbnail   string      `json:"thumbnail"`
	Entries     []biliEntry `json:"entries"`
}

func biliVideos(ctx context.Context, raw []byte, uid string, start, end, seconds int, count *int) ([]DiscoveredPost, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Duration(end-start+1)*time.Duration(45+seconds*8)*time.Second)
	defer cancel()
	out, err := runBiliVideo(ctx, raw, seconds, "--flat-playlist", "--dump-single-json", "--skip-download", "--playlist-items", fmt.Sprintf("%d:%d", start, end), "https://space.bilibili.com/"+uid+"/video")
	if err != nil {
		return nil, err
	}
	invalid := core.NewError(core.ErrCodeCoverageUnknown, 502, true, "bilibili", "retry", "无法确认 B 站视频作者或分 P 信息，已保留进度", nil)
	var list biliEntry
	if json.Unmarshal(out, &list) != nil || list.ID != uid {
		return nil, invalid
	}
	// Limit only the space page. Applying --playlist-items to nested playlists
	// would silently truncate multi-part submissions.
	args := []string{"--dump-single-json", "--skip-download", "--ignore-no-formats-error"}
	var ids []string
	for _, entry := range list.Entries {
		if !bvID.MatchString(entry.ID) {
			return nil, invalid
		}
		ids = append(ids, entry.ID)
		args = append(args, "https://www.bilibili.com/video/"+entry.ID)
	}
	if len(ids) == 0 {
		return nil, nil
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(time.Duration(seconds) * time.Second):
	}
	details, err := runBiliVideo(ctx, raw, seconds, args...)
	if err != nil {
		return nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(details))
	var posts []DiscoveredPost
	for _, expected := range ids {
		var item biliEntry
		if dec.Decode(&item) != nil {
			return nil, invalid
		}
		parts := item.Entries
		if len(parts) == 0 {
			parts = []biliEntry{item}
		}
		first := parts[0]
		u, e := url.Parse(first.URL)
		if e != nil {
			return nil, invalid
		}
		id := strings.Trim(strings.TrimPrefix(u.Path, "/video/"), "/")
		if id != expected || first.UID != uid || first.Timestamp <= 0 {
			return nil, invalid
		}
		p := DiscoveredPost{RemotePostID: id, AuthorUID: uid, AuthorName: first.Author, Title: first.Title, Text: first.Description, URL: "https://www.bilibili.com/video/" + id, PublishedAt: time.Unix(first.Timestamp, 0).UTC().Format(time.RFC3339)}
		if p.Text == "" {
			p.Text = p.Title
		} else {
			p.Text = p.Title + "\n" + p.Text
		}
		for i, v := range parts {
			partURL, e := url.Parse(v.URL)
			if e != nil || v.UID != uid || strings.TrimSuffix(partURL.Path, "/") != "/video/"+id {
				return nil, invalid
			}
			n, _ := strconv.Atoi(partURL.Query().Get("p"))
			if n == 0 && len(parts) == 1 {
				n = 1
			}
			if n != i+1 {
				return nil, invalid
			}
			p.Assets = append(p.Assets, DiscoveredAsset{AssetKey: fmt.Sprintf("%s_p%d", id, n), Kind: "video", SortOrder: i, Duration: v.Duration, Preview: strings.Replace(v.Thumbnail, "http://", "https://", 1)})
		}
		posts = append(posts, p)
	}
	*count = len(posts)
	return posts, nil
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
	_, err := runBiliVideo(ctx, raw, seconds, "--no-playlist", "--continue", "--no-overwrites", "-f", "bv[ext=mp4]+ba[ext=m4a]/b[ext=mp4]", "--merge-output-format", "mp4", "-P", stage, "-o", "video.%(ext)s", target)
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
