package server

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

// Only issue credential-free requests for derived CDN thumbnails.
func previewURL(a core.Asset) string {
	raw := a.Preview
	if raw == "" && a.Kind != "video" {
		raw = a.RemoteURL
	}
	u, e := url.Parse(raw)
	if e != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" || strings.Contains(u.Path, "..") {
		return ""
	}
	if strings.HasSuffix(u.Host, ".douyinpic.com") || strings.HasSuffix(u.Host, ".byteimg.com") || strings.HasSuffix(u.Host, ".douyinstatic.com") {
		if a.Preview == "" {
			return ""
		}
		return u.String()
	}
	u.RawQuery = ""
	u.Fragment = ""
	u.RawPath = ""
	switch {
	case strings.HasSuffix(u.Host, ".hdslb.com"):
		u.Path = strings.SplitN(u.Path, "@", 2)[0] + "@480w.webp"
	case u.Host == "pbs.twimg.com":
		if !(strings.HasPrefix(u.Path, "/media/") || strings.Contains(u.Path, "_video_thumb/") || strings.HasPrefix(u.Path, "/tweet_video_thumb/")) {
			return ""
		}
		u.RawQuery = "format=jpg&name=small"
	case strings.HasSuffix(u.Host, ".sinaimg.cn"):
		parts := strings.Split(u.Path, "/")
		if len(parts) != 3 || parts[2] == "" {
			return ""
		}
		u.Path = "/bmiddle/" + parts[2]
	default:
		return ""
	}
	return u.String()
}

func (s *Server) servePreview(w http.ResponseWriter, r *http.Request, p core.Post, a core.Asset) {
	target := previewURL(a)
	if target == "" {
		http.NotFound(w, r)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	subs, err := s.store.ListSubscriptions(ctx)
	if err != nil {
		writeErr(w, err)
		return
	}
	var id string
	for _, sub := range subs {
		if sub.SourceID == p.SourceID && sub.State == core.SubStateActive {
			id = sub.AccountID
			break
		}
	}
	if account := r.URL.Query().Get("favoriteAccount"); account != "" {
		ok, e := s.store.HasFavorite(ctx, account, p.ID)
		if e != nil || !ok {
			http.NotFound(w, r)
			return
		}
		id = account
	}
	if id == "" {
		http.NotFound(w, r)
		return
	}
	m := s.accountMutex(id)
	for !m.TryLock() {
		select {
		case <-ctx.Done():
			http.Error(w, "账号忙", http.StatusServiceUnavailable)
			return
		case <-time.After(200 * time.Millisecond):
		}
	}
	defer m.Unlock()
	if err = s.accountReady(ctx, id); err != nil {
		writeErr(w, err)
		return
	}
	if _, err = s.store.Reserve(ctx, id, "@preview"); err != nil {
		writeErr(w, err)
		return
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if strings.HasSuffix(req.URL.Host, ".hdslb.com") {
		req.Header.Set("Referer", "https://www.bilibili.com/")
	}
	if strings.HasSuffix(req.URL.Host, ".sinaimg.cn") {
		req.Header.Set("Referer", "https://weibo.com/")
	}
	client := http.Client{Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer res.Body.Close()
	if res.StatusCode == 429 {
		_ = s.store.UpdateAccountState(context.Background(), id, core.AccountRateLimited, "缩略图请求受限", "", iso(time.Now().Add(30*time.Minute)), false)
		w.WriteHeader(429)
		return
	}
	if res.StatusCode != 200 {
		http.NotFound(w, r)
		return
	}
	const limit = 2 << 20
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	mime := http.DetectContentType(data)
	if err != nil || len(data) > limit || (mime != "image/jpeg" && mime != "image/png" && mime != "image/webp" && mime != "image/gif") {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=1800")
	_, _ = w.Write(data)
}
