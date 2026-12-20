package platforms

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

func (w *WeiboAdapter) favoriteRequest(ctx context.Context, raw []byte, login string, page int, remove string) (map[string]any, error) {
	if !numericPlatformID.MatchString(login) || remove != "" && !numericPlatformID.MatchString(remove) {
		return nil, favoriteUnconfirmed()
	}
	method, endpoint, body := "GET", "https://weibo.com/ajax/favorites/all_fav?uid="+login+"&page="+strconv.Itoa(page), ""
	if page == 0 && remove == "" {
		endpoint = "https://weibo.com/"
	}
	if remove != "" {
		method, endpoint = "POST", "https://weibo.com/ajax/statuses/destoryFavorites"
		b, _ := json.Marshal(map[string]string{"id": remove})
		body = string(b)
	}
	req, e := http.NewRequestWithContext(ctx, method, endpoint, strings.NewReader(body))
	if e != nil {
		return nil, e
	}
	cookie := netscapeToCookieHeader(string(raw), "weibo.com")
	if cookie == "" {
		return nil, core.NewError(core.ErrCodeAuthRequired, 401, true, "account", "login", "请重新绑定微博网页版", nil)
	}
	req.Header.Set("Cookie", cookie)
	req.Header.Set("User-Agent", weiboUA)
	req.Header.Set("Referer", "https://weibo.com/u/page/fav/"+login)
	req.Header.Set("X-Requested-With", "XMLHttpRequest")
	req.Header.Set("Origin", "https://weibo.com")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("X-XSRF-TOKEN", findNetscapeCookieValue(string(raw), "XSRF-TOKEN", "weibo.com"))
	if remove != "" {
		req.Header.Set("Content-Type", "application/json;charset=UTF-8")
	}
	client := http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, e := client.Do(req)
	unavailable := core.NewError(core.ErrCodeCoverageUnknown, 502, true, "favorites", "retry", "无法读取微博收藏，请检查登录状态", nil)
	if remove != "" {
		unavailable = favoriteUnconfirmed()
	}
	if e != nil {
		return nil, unavailable
	}
	defer res.Body.Close()
	if res.StatusCode == 429 {
		return nil, core.NewError(core.ErrCodeRateLimited, 429, true, "account", "wait", "微博请求受限", nil)
	}
	if res.StatusCode == 403 {
		return nil, core.NewError(core.ErrCodeRiskPaused, 403, false, "account", "verify", "微博要求人工验证", nil)
	}
	var payload map[string]any
	// The desktop home page embeds the signed-in user in its JSON bootstrap.
	// get_config can return only ab_test. Missing identity is not proof of a mismatch.
	if page == 0 && remove == "" {
		if res.StatusCode != http.StatusOK {
			return nil, unavailable
		}
		html, err := io.ReadAll(io.LimitReader(res.Body, 2<<20))
		if err != nil {
			return nil, unavailable
		}
		_, tail, ok := strings.Cut(string(html), "window.$CONFIG")
		if !ok {
			return nil, unavailable
		}
		tail = strings.TrimSpace(tail)
		if !strings.HasPrefix(tail, "=") {
			return nil, unavailable
		}
		cfg := json.NewDecoder(strings.NewReader(tail[1:]))
		cfg.UseNumber()
		if cfg.Decode(&payload) != nil {
			return nil, unavailable
		}
		return payload, nil
	}
	dec := json.NewDecoder(io.LimitReader(res.Body, 16<<20))
	dec.UseNumber()
	if res.StatusCode != 200 || dec.Decode(&payload) != nil || !boolField(payload, "ok") {
		return nil, unavailable
	}
	return payload, nil
}

func (w *WeiboAdapter) checkFavoriteOwner(ctx context.Context, raw []byte, login string, seconds int) error {
	payload, e := w.favoriteRequest(ctx, raw, login, 0, "")
	if e != nil {
		return e
	}
	owner := strField(payload, "uid")
	user := strField(obj(payload["user"]), "idstr", "id")
	if owner == "" {
		owner = user
	}
	if owner == "" {
		return core.NewError(core.ErrCodeCoverageUnknown, 502, true, "favorites", "retry", "微博未返回网页版账号身份，未执行操作", nil)
	}
	if owner != login || user != "" && user != login {
		return core.NewError(core.ErrCodeAuthRequired, 409, false, "account", "relogin", "微博网页版身份与登记账号不一致，请核对后重新绑定", nil)
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(time.Duration(seconds) * time.Second):
		return nil
	}
}
func (w *WeiboAdapter) RemoveFavorite(ctx context.Context, raw []byte, login, id string, seconds int) error {
	if id == "" {
		return favoriteUnconfirmed()
	}
	if e := w.checkFavoriteOwner(ctx, raw, login, seconds); e != nil {
		return e
	}
	_, e := w.favoriteRequest(ctx, raw, login, 0, id)
	return e
}

func (w *WeiboAdapter) ListFavorites(ctx context.Context, raw []byte, login string, page, seconds int) ([]DiscoveredPost, bool, error) {
	if e := w.checkFavoriteOwner(ctx, raw, login, seconds); e != nil {
		return nil, false, e
	}
	payload, e := w.favoriteRequest(ctx, raw, login, page, "")
	if e != nil {
		return nil, false, e
	}
	rows, ok := payload["data"].([]any)
	if !ok {
		rows, ok = obj(payload["data"])["list"].([]any)
	}
	if !ok {
		return nil, false, core.NewError(core.ErrCodeCoverageUnknown, 502, true, "favorites", "retry", "微博收藏列表格式变化", nil)
	}
	var posts []DiscoveredPost
	for _, v := range rows {
		m := obj(v)
		if status := obj(m["status"]); status != nil {
			m = status
		}
		id := strField(m, "idstr", "id")
		user := obj(m["user"])
		uid := strField(user, "idstr", "id")
		if !numericPlatformID.MatchString(id) || !numericPlatformID.MatchString(uid) {
			continue
		}
		at := strField(m, "created_at")
		if date, e := time.Parse(time.RubyDate, at); e == nil {
			at = date.UTC().Format(time.RFC3339)
		}
		p := DiscoveredPost{RemotePostID: id, AuthorUID: uid, AuthorName: strField(user, "screen_name", "name"), PublishedAt: at, Text: strField(m, "text_raw", "text"), URL: "https://weibo.com/detail/" + id}
		add := func(raw, kind string, idx int, preview string, duration float64) {
			if strings.HasPrefix(raw, "//") {
				raw = "https:" + raw
			}
			raw = strings.Replace(raw, "http://", "https://", 1)
			u, e := url.Parse(raw)
			if e != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" {
				return
			}
			allowed := false
			for _, domain := range []string{".sinaimg.cn", ".weibocdn.com", ".weibo.com", ".weibo.cn", ".sinajs.cn", ".sina.com.cn"} {
				if strings.HasSuffix(u.Host, domain) {
					allowed = true
					break
				}
			}
			if !allowed {
				return
			}
			// Keep the same sequential file numbering as gallery-dl, including Live Photo pairs.
			idx = len(p.Assets)
			if strings.HasSuffix(u.Path, ".m3u8") {
				raw = ""
			}
			if kind == "image" && kindFromExt(path.Ext(u.Path)) == "gif" {
				kind = "gif"
			}
			p.Assets = append(p.Assets, DiscoveredAsset{RemoteURL: raw, Kind: kind, SortOrder: idx, AssetKey: fmt.Sprintf("%s_%d_%s", id, idx+1, kind), Preview: preview, Duration: duration})
		}
		pic := func(info map[string]any, i int) {
			for _, key := range []string{"largest", "original", "large", "bmiddle"} {
				if link := strField(obj(info[key]), "url"); link != "" {
					add(link, "image", i, "", 0)
					break
				}
			}
			if strField(info, "type") == "livephoto" {
				n := len(p.Assets)
				add(strField(info, "video"), "video", i, "", 0)
				if n > 0 && len(p.Assets) == n+1 && p.Assets[n-1].Kind == "image" {
					pair := fmt.Sprintf("%s_live_%d", id, i+1)
					p.Assets[n-1].Role = "still"
					p.Assets[n-1].PairID = pair
					p.Assets[n].Role = "motion"
					p.Assets[n].PairID = pair
				}
			}
		}
		video := func(info map[string]any, i int) {
			media := obj(info["media_info"])
			link := strField(media, "replay_hd", "stream_url_hd", "stream_url")
			best := -1
			for _, v := range arr(media["playback_list"]) {
				quality, _ := strconv.Atoi(strField(obj(obj(v)["meta"]), "quality_index"))
				if candidate := strField(obj(obj(v)["play_info"]), "url"); candidate != "" && quality > best {
					best = quality
					link = candidate
				}
			}
			duration, _ := strconv.ParseFloat(strField(media, "duration"), 64)
			add(link, "video", i, strField(obj(info["page_pic"]), "url"), duration)
		}
		if items := arr(obj(m["mix_media_info"])["items"]); len(items) > 0 {
			for i, v := range items {
				item := obj(v)
				if strField(item, "type") == "video" {
					video(obj(item["data"]), i)
				} else {
					pic(obj(item["data"]), i)
				}
			}
		} else {
			ids := arr(m["pic_ids"])
			for i, key := range ids {
				pic(obj(obj(m["pic_infos"])[fmt.Sprint(key)]), i)
			}
			video(obj(m["page_info"]), len(ids))
		}
		posts = append(posts, p)
	}
	return posts, len(rows) > 0, nil
}
func obj(v any) map[string]any { m, _ := v.(map[string]any); return m }
func arr(v any) []any          { a, _ := v.([]any); return a }
