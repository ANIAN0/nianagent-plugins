package platforms

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

type BilibiliAdapter struct{ gallery string }

func (b *BilibiliAdapter) Capabilities() core.PlatformCapabilities {
	yt, ff := videoTools()
	ok := yt != "" && ff != ""
	return core.PlatformCapabilities{Platform: "bilibili", DisplayName: "B 站", Auth: true, ResolveSource: true, ListFeed: ok, DownloadAsset: ok, StatusNote: "视频需要 yt-dlp 和 FFmpeg，图文需要 gallery-dl"}
}
func (b *BilibiliAdapter) ResolveSource(_ context.Context, input string) (core.Source, error) {
	input = strings.TrimSpace(input)
	switch {
	case strings.HasPrefix(input, "//"):
		input = "https:" + input
	case strings.HasPrefix(strings.ToLower(input), "space.bilibili.com/"):
		input = "https://" + input
	}
	s, err := resolveVideoProfile("bilibili", input)
	if err != nil {
		return s, err
	}
	u, _ := url.Parse(input)
	if u != nil && (strings.HasSuffix(strings.TrimRight(u.Path, "/"), "/article") || strings.HasSuffix(strings.TrimRight(u.Path, "/"), "/upload/opus") || strings.HasSuffix(strings.TrimRight(u.Path, "/"), "/dynamic")) {
		s.ProfileURL += "/article"
		s.RemoteUID += ":opus"
		s.Name += " · 图文"
	} else {
		s.ProfileURL += "/video"
		s.Name += " · 视频"
	}
	return s, nil
}
func (b *BilibiliAdapter) VerifySession(ctx context.Context, raw []byte) (VerifyResult, error) {
	return verifyVideoSession(ctx, "bilibili", raw)
}

func (b *BilibiliAdapter) FetchFeedWindow(ctx context.Context, raw []byte, src core.Source, start, end, seconds int, count *int) ([]DiscoveredPost, error) {
	uid, article := strings.CutSuffix(src.RemoteUID, ":opus")
	if !numericPlatformID.MatchString(uid) || start < 1 || end < start {
		return nil, core.NewError(core.ErrCodeInvalidArgument, 400, false, "bilibili", "check_url", "无效的空间 UID 或分页范围", nil)
	}
	if !article {
		return biliVideos(ctx, raw, uid, start, end, seconds, count)
	}
	src.RemoteUID = uid
	if b.gallery == "" {
		return nil, core.NewError(core.ErrCodeDependencyMissing, 503, false, "bilibili", "install", "采集 B 站图文需要 gallery-dl", nil)
	}
	dir, err := os.MkdirTemp("", "social-bili-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	cookie := filepath.Join(dir, "cookies.txt")
	if err = os.WriteFile(cookie, raw, 0600); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute+time.Duration((end-start+2+end/10)*seconds)*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, b.gallery, "--config-ignore", "--cache-file", ":memory:", "--cookies", cookie, "-R", "0", "--sleep-request", strconv.Itoa(seconds), "--sleep-extractor", strconv.Itoa(seconds), "-o", "ratelimit=abort", "--child-range", fmt.Sprintf("%d-%d", start, end), "-J", "https://space.bilibili.com/"+src.RemoteUID+"/article")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	data, err := cmd.Output()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	issue := mapGalleryDLErr(stderr.String(), nil, "bilibili")
	if err != nil || issue.Code != core.ErrCodeCoverageUnknown || strings.Contains(stderr.String(), "[error]") {
		return nil, issue
	}
	return parseBiliArticles(data, src.RemoteUID, count)
}

func parseBiliArticles(data []byte, uid string, count *int) ([]DiscoveredPost, error) {
	var tuples [][]json.RawMessage
	invalid := core.NewError(core.ErrCodeCoverageUnknown, 502, true, "bilibili", "retry", "图文数据不完整，未推进分页", nil)
	if json.Unmarshal(data, &tuples) != nil {
		return nil, invalid
	}
	var posts []DiscoveredPost
	for _, row := range tuples {
		if len(row) < 2 {
			return nil, invalid
		}
		var m map[string]any
		if decodeMetadata(row[len(row)-1], &m) != nil {
			return nil, invalid
		}
		switch string(row[0]) {
		case "2":
			id := strField(m, "id", "opus_id")
			if !numericPlatformID.MatchString(id) || strField(m, "user_id") != uid {
				return nil, invalid
			}
			var text strings.Builder
			parts, _ := m["content"].([]any)
			for _, v := range parts {
				if s, ok := v.(string); ok {
					text.WriteString(s)
				}
			}
			posts = append(posts, DiscoveredPost{RemotePostID: id, AuthorUID: uid, AuthorName: strField(m, "username"), Title: strField(m, "title"), Text: text.String(), PublishedAt: strField(m, "date"), URL: "https://www.bilibili.com/opus/" + id})
		case "3":
			if len(row) != 3 || len(posts) == 0 {
				return nil, invalid
			}
			p := &posts[len(posts)-1]
			var raw string
			if json.Unmarshal(row[1], &raw) != nil {
				return nil, invalid
			}
			if strings.HasPrefix(raw, "//") {
				raw = "https:" + raw
			}
			raw = strings.Replace(raw, "http://", "https://", 1)
			if !biliMediaURL(raw) {
				return nil, invalid
			}
			num, e := strconv.Atoi(strField(m, "num"))
			if e != nil || num < 1 {
				return nil, invalid
			}
			kind := kindFromExt("." + strField(m, "extension"))
			if strField(m, "suffix") == "l" {
				kind = "video"
			}
			p.Assets = append(p.Assets, DiscoveredAsset{AssetKey: fmt.Sprintf("%s_%d_%s", p.RemotePostID, num, kind), SortOrder: num - 1, Kind: kind, RemoteURL: raw})
		default:
			return nil, invalid
		}
	}
	for i := range posts {
		assignLivePhotoPairs(&posts[i])
	}
	*count = len(posts)
	return posts, nil
}

func biliMediaURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.User == nil && u.Port() == "" && (strings.HasSuffix(u.Host, ".hdslb.com") || strings.HasSuffix(u.Host, ".bilivideo.com") || strings.HasSuffix(u.Host, ".bilivideo.cn"))
}
func (b *BilibiliAdapter) DownloadAsset(ctx context.Context, raw []byte, p core.Post, a core.Asset, dir string, seconds int) (core.DownloadResult, error) {
	if bvID.MatchString(p.RemotePostID) {
		return downloadBiliVideo(ctx, raw, p, a, dir, seconds)
	}
	return downloadCDN(ctx, a, dir, "https://www.bilibili.com/", biliMediaURL)
}
func downloadCDN(ctx context.Context, a core.Asset, dir, ref string, allowed func(string) bool) (core.DownloadResult, error) {
	if !allowed(a.RemoteURL) {
		return core.DownloadResult{}, core.NewError(core.ErrCodeSourceUnavailable, 400, false, "download", "refresh", "附件地址无效，请刷新作品", nil)
	}
	req, err := http.NewRequestWithContext(ctx, "GET", a.RemoteURL, nil)
	if err != nil {
		return core.DownloadResult{}, err
	}
	req.Header.Set("Referer", ref)
	req.Header.Set("User-Agent", weiboUA)
	client := &http.Client{Timeout: 30 * time.Minute, CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if len(via) > 4 || !allowed(r.URL.String()) {
			return http.ErrUseLastResponse
		}
		return nil
	}}
	return core.DownloadHTTP(client, req, dir, buildAssetFilename(a, ".media"), func(ct string) string {
		return buildAssetFilename(a, core.ExtFromURLOrContentType(a.RemoteURL, ct, a.Kind))
	})
}
