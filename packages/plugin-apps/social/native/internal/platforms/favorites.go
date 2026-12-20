package platforms

import (
	"context"
	_ "embed"
	"encoding/json"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

// Favorites is independent of author subscriptions. The platform supplies each author.
type Favorites interface {
	ListFavorites(context.Context, []byte, string, int, int) ([]DiscoveredPost, bool, error)
	RemoveFavorite(context.Context, []byte, string, string, int) error
}

// CursorFavorites can continue from a platform cursor instead of replaying earlier pages.
type CursorFavorites interface {
	ListFavoritePage(ctx context.Context, raw []byte, page, seconds int, cursor string) ([]DiscoveredPost, bool, string, error)
}

func (x *XAdapter) ListFavorites(ctx context.Context, raw []byte, login string, page, seconds int) ([]DiscoveredPost, bool, error) {
	count := 0
	posts, e := x.FetchFeedWindow(ctx, raw, core.Source{ProfileURL: "https://x.com/i/bookmarks"}, (page-1)*20+1, page*20, seconds, &count)
	if e == nil && count > 0 && len(posts) == 0 {
		return nil, false, core.NewError(core.ErrCodeCoverageUnknown, 502, true, "favorites", "retry", "无法解析 X 书签页", nil)
	}
	return posts, count >= 20, e
}
func (x *XAdapter) RemoveFavorite(ctx context.Context, raw []byte, login, id string, seconds int) error {
	_, e := favoriteBrowser(ctx, "x", findNetscapeCookieValue(string(raw), "auth_token", "x.com"), id, 0, seconds, "")
	return e
}
func (d *DouyinAdapter) ListFavorites(ctx context.Context, raw []byte, login string, page, seconds int) ([]DiscoveredPost, bool, error) {
	posts, more, _, err := d.ListFavoritePage(ctx, raw, page, seconds, "")
	return posts, more, err
}
func (d *DouyinAdapter) ListFavoritePage(ctx context.Context, raw []byte, page, seconds int, cursor string) ([]DiscoveredPost, bool, string, error) {
	d.browser.Lock()
	defer d.browser.Unlock()
	out, e := favoriteBrowser(ctx, "douyin", dySession(raw), "", page, seconds, cursor)
	if e != nil {
		return nil, false, "", e
	}
	var data struct {
		Items  []dyItem
		More   bool
		Cursor string
	}
	if json.Unmarshal(out, &data) != nil || data.Items == nil {
		return nil, false, "", dyError(13)
	}
	posts := make([]DiscoveredPost, 0, len(data.Items))
	for _, v := range data.Items {
		if !douyinSecUID.MatchString(v.Author.ID) {
			continue
		}
		p, e := v.post(v.Author.ID)
		if e != nil {
			return nil, false, "", e
		}
		posts = append(posts, p)
	}
	if len(data.Items) > 0 && len(posts) == 0 || data.More && cursor != "" && cursor == data.Cursor {
		return nil, false, "", dyError(13)
	}
	return posts, data.More, data.Cursor, nil
}
func (d *DouyinAdapter) RemoveFavorite(ctx context.Context, raw []byte, login, id string, seconds int) error {
	d.browser.Lock()
	defer d.browser.Unlock()
	_, e := favoriteBrowser(ctx, "douyin", dySession(raw), id, 0, seconds, "")
	return e
}

//go:embed favorites.mjs
var favoriteScript string

func favoriteBrowser(ctx context.Context, site, expected, id string, page, seconds int, cursor string) ([]byte, error) {
	if id != "" && !numericPlatformID.MatchString(id) || page < 0 || page == 0 && id == "" {
		return nil, favoriteUnconfirmed()
	}
	dir := OpenCLIDirectory()
	node, e := exec.LookPath("node")
	if dir == "" || e != nil {
		return nil, core.NewError(core.ErrCodeDependencyMissing, 503, false, "opencli", "install", "请安装 OpenCLI 和 Node.js", nil)
	}
	if expected == "" {
		return nil, core.NewError(core.ErrCodeAuthRequired, 401, true, "account", "login", "请更新账号登录态", nil)
	}
	ctx, cancel := context.WithTimeout(ctx, time.Duration(70+(page+4)*max(2, seconds))*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, node, "--input-type=module", "--eval", favoriteScript, site, id, strconv.Itoa(page), strconv.Itoa(seconds), cursor)
	cmd.Dir = dir
	cmd.Stdin = strings.NewReader(expected)
	out, e := cmd.Output()
	if e != nil && cmd.ProcessState != nil {
		switch cmd.ProcessState.ExitCode() {
		case 10:
			return nil, core.NewError(core.ErrCodeRequestConflict, 409, true, "account", "switch", "请把 OpenCLI 浏览器切换到当前绑定的账号，再重试", nil)
		case 11, 12:
			return nil, dyError(cmd.ProcessState.ExitCode())
		}
	}
	if id != "" {
		if e != nil || strings.TrimSpace(string(out)) != "removed" {
			return nil, favoriteUnconfirmed()
		}
	} else if e != nil {
		return nil, core.NewError(core.ErrCodeCoverageUnknown, 502, true, "favorites", "retry", "未读到抖音收藏，请检查浏览器登录状态和收藏页", nil)
	}
	return out, nil
}
func favoriteUnconfirmed() *core.Error {
	return core.NewError(core.ErrCodeSourceUnavailable, 502, false, "favorites", "check", "平台未确认取消结果，已保留本地记录，请在原平台核对", nil)
}
