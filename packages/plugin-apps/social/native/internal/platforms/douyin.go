package platforms

import (
	"context"
	_ "embed"
	"encoding/json"
	"net/url"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

//go:embed douyin.mjs
var douyinBridge string

type DouyinAdapter struct{ browser sync.Mutex }

func (d *DouyinAdapter) Capabilities() core.PlatformCapabilities {
	_, err := exec.LookPath("node")
	ok := err == nil && OpenCLIDirectory() != ""
	return core.PlatformCapabilities{Platform: "douyin", DisplayName: "抖音", Auth: true, ResolveSource: true, ListFeed: ok, DownloadAsset: ok, StatusNote: "需要 Node.js、OpenCLI 与已登录的浏览器"}
}
func (d *DouyinAdapter) ResolveSource(_ context.Context, input string) (core.Source, error) {
	return resolveVideoProfile("douyin", input)
}
func (d *DouyinAdapter) VerifySession(ctx context.Context, raw []byte) (VerifyResult, error) {
	if dySession(raw) == "" {
		return VerifyResult{State: core.AccountAuthRequired, Message: "请先登录抖音网页版"}, nil
	}
	if creator := findNetscapeCookieValue(string(raw), "sessionid", "creator.douyin.com"); creator != "" && creator != dySession(raw) {
		return VerifyResult{State: core.AccountAuthRequired, Message: "抖音网页版与创作者中心的登录态不一致，请重新登录"}, nil
	}
	return verifyVideoSession(ctx, "douyin", raw)
}
func dySession(raw []byte) string {
	for _, line := range strings.Split(string(raw), "\n") {
		f := strings.Split(strings.TrimSpace(strings.TrimPrefix(line, "#HttpOnly_")), "\t")
		if len(f) == 7 && f[5] == "sessionid" && (f[0] == ".douyin.com" || f[0] == "www.douyin.com") {
			return f[6]
		}
	}
	return ""
}

type dyURLs struct {
	URLs []string `json:"url_list"`
}
type dyItem struct {
	ID     string `json:"aweme_id"`
	Desc   string `json:"desc"`
	Time   int64  `json:"create_time"`
	Pinned any    `json:"is_top"`
	Author struct {
		ID   string `json:"sec_uid"`
		Name string `json:"nickname"`
	} `json:"author"`
	Video struct {
		Play     dyURLs  `json:"play_addr"`
		Cover    dyURLs  `json:"cover"`
		Duration float64 `json:"duration"`
	} `json:"video"`
	Images []struct {
		dyURLs
		Thumb dyURLs `json:"cover"`
	} `json:"images"`
}
type dyPage struct {
	Status int         `json:"status_code"`
	Msg    string      `json:"status_msg"`
	Cursor json.Number `json:"max_cursor"`
	More   int         `json:"has_more"`
	Items  []dyItem    `json:"aweme_list"`
	Detail *dyItem     `json:"aweme_detail"`
}

func dyError(code int) error {
	switch code {
	case 10:
		return core.NewError(core.ErrCodeAuthRequired, 401, true, "account", "relogin", "请将 OpenCLI 浏览器切换回绑定的抖音账号，必要时更新登录态", nil)
	case 11:
		return core.NewError(core.ErrCodeRiskPaused, 403, false, "account", "verify", "抖音要求人工验证，请检查浏览器", nil)
	case 12:
		return core.NewError(core.ErrCodeRateLimited, 429, true, "account", "wait", "抖音请求受限，已暂停", nil)
	}
	return core.NewError(core.ErrCodeCoverageUnknown, 502, true, "douyin", "retry", "未获得完整的抖音作品数据，请检查 OpenCLI 连接和作品可见性", nil)
}

func (d *DouyinAdapter) request(ctx context.Context, raw []byte, uid string, cursor, n, seconds int, detail string) (dyPage, error) {
	var data dyPage
	if !douyinSecUID.MatchString(uid) || detail != "" && !numericPlatformID.MatchString(detail) {
		return data, dyError(13)
	}
	session := dySession(raw)
	if session == "" {
		return data, dyError(10)
	}
	dir := OpenCLIDirectory()
	node, err := exec.LookPath("node")
	if err != nil || dir == "" {
		return data, core.NewError(core.ErrCodeDependencyMissing, 503, false, "douyin", "install", "未找到 Node.js 或 OpenCLI", nil)
	}
	d.browser.Lock()
	defer d.browser.Unlock()
	call, cancel := context.WithTimeout(ctx, time.Duration(80+seconds)*time.Second)
	defer cancel()
	cmd := exec.CommandContext(call, node, "--input-type=module", "--eval", douyinBridge, uid, strconv.Itoa(cursor), strconv.Itoa(n), detail, strconv.Itoa(seconds))
	cmd.Dir = dir
	cmd.Stdin = strings.NewReader(session)
	out, err := cmd.Output()
	if ctx.Err() != nil {
		return data, ctx.Err()
	}
	if err != nil {
		if cmd.ProcessState != nil {
			return data, dyError(cmd.ProcessState.ExitCode())
		}
		return data, dyError(13)
	}
	if json.Unmarshal(out, &data) != nil {
		return data, dyError(13)
	}
	if data.Status != 0 {
		if data.Status == 429 || strings.Contains(data.Msg, "频繁") {
			return data, dyError(12)
		}
		if strings.Contains(data.Msg, "登录") {
			return data, dyError(10)
		}
		if strings.Contains(data.Msg, "验证") {
			return data, dyError(11)
		}
		return data, dyError(13)
	}
	return data, nil
}

func dyMediaURL(raw string) bool {
	u, e := url.Parse(raw)
	if e != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" {
		return false
	}
	for _, suffix := range []string{".douyinvod.com", ".douyinpic.com", ".douyin.com", ".douyinstatic.com", ".byteimg.com", ".bytecdn.cn", ".zjcdn.com", ".amemv.com", ".snssdk.com", ".iesdouyin.com"} {
		if strings.HasSuffix(u.Host, suffix) {
			return true
		}
	}
	return false
}
func (a dyURLs) first() string {
	for _, raw := range a.URLs {
		if dyMediaURL(raw) {
			return raw
		}
	}
	return ""
}
func (item dyItem) post(uid string) (DiscoveredPost, error) {
	if item.Author.ID != uid || !numericPlatformID.MatchString(item.ID) || item.Time <= 0 {
		return DiscoveredPost{}, dyError(13)
	}
	p := DiscoveredPost{RemotePostID: item.ID, AuthorUID: uid, AuthorName: item.Author.Name, Text: item.Desc, PublishedAt: time.Unix(item.Time, 0).UTC().Format(time.RFC3339), Pinned: item.Pinned == true || item.Pinned == float64(1), URL: "https://www.douyin.com/video/" + item.ID}
	if len(item.Images) > 0 {
		p.URL = "https://www.douyin.com/note/" + item.ID
		for i, img := range item.Images {
			preview := img.Thumb.first()
			if preview == "" && i == 0 {
				preview = item.Video.Cover.first()
			}
			p.Assets = append(p.Assets, DiscoveredAsset{AssetKey: item.ID + "_image_" + strconv.Itoa(i+1), Kind: "image", SortOrder: i, RemoteURL: img.first(), Preview: preview})
		}
	} else {
		p.Assets = []DiscoveredAsset{{AssetKey: item.ID + "_video", Kind: "video", RemoteURL: item.Video.Play.first(), Preview: item.Video.Cover.first(), Duration: item.Video.Duration / 1000}}
	}
	return p, nil
}

func (d *DouyinAdapter) FetchPage(ctx context.Context, raw []byte, src core.Source, cursor, n, seconds int) ([]DiscoveredPost, int, error) {
	page, e := d.request(ctx, raw, src.RemoteUID, cursor, min(n, 20), seconds, "")
	if e != nil {
		return nil, 0, e
	}
	var posts []DiscoveredPost
	for _, item := range page.Items {
		p, e := item.post(src.RemoteUID)
		if e != nil {
			return nil, 0, e
		}
		posts = append(posts, p)
	}
	next := 0
	if page.More != 0 {
		next, e = strconv.Atoi(page.Cursor.String())
		if e != nil || next <= 0 || next == cursor {
			return nil, 0, dyError(13)
		}
	}
	return posts, next, nil
}
func (d *DouyinAdapter) FetchFeedWindow(ctx context.Context, raw []byte, src core.Source, start, end, seconds int, count *int) ([]DiscoveredPost, error) {
	if start != 1 {
		return nil, dyError(13)
	}
	posts, _, e := d.FetchPage(ctx, raw, src, 0, end, seconds)
	*count = len(posts)
	return posts, e
}
func (d *DouyinAdapter) DownloadAsset(ctx context.Context, raw []byte, p core.Post, a core.Asset, dir string, seconds int) (core.DownloadResult, error) {
	return d.ForPost(ctx, raw, p, dir, func() (int, error) { return seconds, nil })(a)
}

func (d *DouyinAdapter) ForPost(ctx context.Context, raw []byte, p core.Post, dir string, reserveDetail func() (int, error)) func(core.Asset) (core.DownloadResult, error) {
	var refreshed map[string][]string
	return func(a core.Asset) (core.DownloadResult, error) {
		var zero core.DownloadResult
		tried := make(map[string]bool)
		var transient error
		attempt := func(link string) (core.DownloadResult, error, bool) {
			if tried[link] || !dyMediaURL(link) {
				return zero, nil, false
			}
			tried[link] = true
			a.RemoteURL = link
			result, err := downloadCDN(ctx, a, dir, "https://www.douyin.com/", dyMediaURL)
			if err == nil {
				return result, nil, true
			}
			ce := core.AsError(err)
			// A CDN denial can be an expired signature. Only the browser can
			// establish account state. Never retry throttling or disk errors here.
			if ce.Scope != "download" || ctx.Err() != nil {
				return zero, err, true
			}
			switch {
			case ce.Code == core.ErrCodeAuthRequired, ce.Code == core.ErrCodeSourceUnavailable:
				return zero, nil, false
			case ce.Code == core.ErrCodeInternal && ce.Status >= 500, ce.Code == "short_download":
				transient = err
				return zero, nil, false
			default:
				return zero, err, true
			}
		}
		if refreshed == nil {
			if result, err, done := attempt(a.RemoteURL); done {
				return result, err
			}
			seconds, err := reserveDetail()
			if err != nil {
				return zero, err
			}
			page, err := d.request(ctx, raw, p.AuthorUID, 0, 1, seconds, p.RemotePostID)
			if err != nil {
				return zero, err
			}
			item := page.Detail
			if item == nil || item.ID != p.RemotePostID {
				return zero, dyError(13)
			}
			fresh, err := item.post(p.AuthorUID)
			if err != nil {
				return zero, err
			}
			refreshed = make(map[string][]string, len(fresh.Assets))
			for i, v := range fresh.Assets {
				if v.Kind == "image" {
					refreshed[v.AssetKey] = item.Images[i].URLs
				} else {
					refreshed[v.AssetKey] = item.Video.Play.URLs
				}
			}
		}
		for _, link := range refreshed[a.AssetKey] {
			if result, err, done := attempt(link); done {
				return result, err
			}
		}
		if transient != nil {
			return zero, transient
		}
		return zero, core.NewError(core.ErrCodeSourceUnavailable, 502, true, "douyin", "refresh", "所选附件暂不可用", nil)
	}
}
