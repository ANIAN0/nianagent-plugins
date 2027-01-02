package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
	"github.com/ANIAN0/nianagent-plugins/social/internal/platforms"
)

func (s *Server) favoriteAccount(ctx context.Context, id string) (core.Account, platforms.Favorites, error) {
	a, e := s.store.GetAccount(ctx, id)
	if e != nil {
		return a, nil, e
	}
	ad, _ := s.registry.Get(a.Platform)
	f, ok := ad.(platforms.Favorites)
	if !ok {
		return a, nil, badRequest("该平台未接入收藏")
	}
	return a, f, nil
}
func (s *Server) handleFavorites(w http.ResponseWriter, r *http.Request) {
	a, _, e := s.favoriteAccount(r.Context(), r.PathValue("id"))
	if e != nil {
		writeErr(w, e)
		return
	}
	q := r.URL.Query()
	offset, offsetErr := strconv.Atoi(q.Get("offset"))
	if (q.Get("offset") != "" && offsetErr != nil) || offset < 0 || !slices.Contains([]string{"", "pending", "done", "remaining", "saved", "removed"}, q.Get("filter")) {
		writeErr(w, badRequest("收藏筛选参数无效"))
		return
	}
	result, e := s.store.Favorites(r.Context(), a.ID, q.Get("filter"), offset, q.Get("q"))
	if e != nil {
		writeErr(w, e)
		return
	}
	writeJSON(w, 200, result)
}
func (s *Server) handleFavoriteSync(w http.ResponseWriter, r *http.Request) {
	const kind = "sync_favorites"
	ctx := r.Context()
	a, _, e := s.favoriteAccount(ctx, r.PathValue("id"))
	if e != nil {
		writeErr(w, e)
		return
	}
	var body struct {
		All    bool
		Older  bool
		RootID string
		Items  []struct {
			PostID   string
			AssetIDs []string
		}
	}
	raw, e := readBody(r)
	if e != nil || json.Unmarshal(raw, &body) != nil {
		writeErr(w, badRequest("收藏请求格式无效"))
		return
	}
	if body.All && body.Older || body.RootID != "" || body.Items != nil {
		writeErr(w, badRequest("收藏同步范围或下载参数冲突"))
		return
	}
	op := kind + ":" + a.ID
	req := requestID(r, "")
	if ref, done := s.checkIdempotency(w, r, op, req, raw); done {
		return
	} else if ref != "" {
		writeJSON(w, 202, map[string]string{"jobId": ref, "batchId": ref})
		return
	}
	if e = s.accountReady(ctx, a.ID); e != nil {
		writeErr(w, e)
		return
	}
	key := "transfer:" + op
	c := core.Checkpoint{Next: 1, Images: true, Videos: true, Generation: a.Generation, LatestFavorites: !body.Older && !body.All, OlderFavorites: body.Older}
	if c.LatestFavorites {
		key += ":latest"
	}
	c.AllFavorites = body.All
	if body.Older {
		e = s.store.LoadFavoriteHistory(ctx, a.ID, &c)
		if e != nil {
			writeErr(w, e)
			return
		}
		if c.Next <= 0 {
			writeErr(w, conflict("已到上次同步的末尾，请刷新收藏"))
			return
		}
	}
	if s.store.ActiveTransfer(ctx, key) != "" {
		writeErr(w, conflict("该账号已有同类收藏任务，请在任务页查看"))
		return
	}
	summary := "等待处理收藏"
	if c.AllFavorites {
		summary = "等待同步全部历史收藏"
	}
	j, e := s.store.CreateTransfer(ctx, core.Job{Kind: kind, AccountID: a.ID, BusinessKey: key, Summary: summary}, &c)
	if e != nil {
		writeErr(w, e)
		return
	}

	if e := s.store.SaveRequest(context.Background(), op, req, string(raw), j.ID); e != nil {
		writeErr(w, conflict("操作已受理，回执保存失败，请刷新核对结果后再操作"))
		return
	}
	go s.runTransfer(context.Background(), j.ID)
	writeJSON(w, 202, map[string]string{"jobId": j.ID, "batchId": j.BatchID})
}

func (s *Server) runFavorites(ctx context.Context, j core.Job, c *core.Checkpoint) error {
	if j.Kind == "sync_favorites" && c.End {
		return nil
	}
	if e := s.accountReady(ctx, j.AccountID); e != nil {
		return e
	}
	a, f, e := s.favoriteAccount(ctx, j.AccountID)
	if e != nil {
		return e
	}
	raw, gen, e := s.store.LoadAccountSecret(ctx, a.ID)
	if e != nil {
		return e
	}
	defer clear(raw)
	if c.Generation != 0 && gen != c.Generation {
		return conflict("登录态已变化，请核对原账号后继续")
	}
	c.Generation = gen
	if j.Kind == "sync_favorites" {
		seconds, e := s.store.Reserve(ctx, a.ID, "@favorites")
		if e != nil {
			return e
		}
		var batch []platforms.DiscoveredPost
		var more bool
		var cursor string
		if reader, ok := f.(platforms.CursorFavorites); ok {
			batch, more, cursor, e = reader.ListFavoritePage(ctx, raw, c.Next, seconds, c.FavoriteCursor)
		} else {
			batch, more, e = f.ListFavorites(ctx, raw, a.LoginUID, c.Next, seconds)
		}
		if e != nil {
			return e
		}
		page := *c
		page.FavoriteCursor = cursor
		if len(batch) == 0 && (more || c.Next > 1) || cursor != "" && cursor == c.FavoriteCursor && more {
			return core.NewError(core.ErrCodeCoverageUnknown, 409, true, "favorites", "retry", "收藏续读位置无法核实，已保留进度", nil)
		}
		if !c.AllFavorites && !c.OlderFavorites && c.Next == 1 {
			page.LatestFavorites = true
		}
		if len(batch) > 0 {
			h := sha256.New()
			for _, dp := range batch {
				fmt.Fprintln(h, dp.RemotePostID)
			}
			key := fmt.Sprintf("%x", h.Sum(nil))
			if slices.Contains(c.FavoriteHistory, key) {
				return core.NewError(core.ErrCodeCoverageUnknown, 502, true, "favorites", "retry", "平台返回重复页或无法解析的收藏页，已保留进度", nil)
			}
			page.FavoriteHistory = append(page.FavoriteHistory, key)
		}
		ad, _ := s.registry.Get(a.Platform)
		var items []core.Discovery
		for i, dp := range batch {
			src, e := ad.ResolveSource(ctx, dp.AuthorUID)
			if e != nil {
				return e
			}
			src.Platform = a.Platform
			items = append(items, discovered(dp, src, &core.FavoriteRef{Account: a.ID, Position: (c.Next-1)*100 + i}))
			page.Scanned++
		}
		if len(batch) > 0 {
			page.Completed++
		}
		page.Next = 0
		if more {
			page.Next = c.Next + 1
		}
		page.End = !more || !page.AllFavorites
		if e = s.store.CommitPage(ctx, j, core.Subscription{}, &page, items, nil); e != nil {
			return e
		}
		*c = page
		return nil
	}
	ad, _ := s.registry.Get(a.Platform)
	if len(c.Pending) > 0 {
		if e := s.validateTransfer(ctx, j, c); e != nil {
			return e
		}
		if e := s.downloadFavorite(ctx, j, c, a, ad, raw); e != nil {
			return e
		}
		c.Pending = c.Pending[1:]
		c.Completed++
		return s.save(ctx, j.ID, *c)
	}
	return nil
}
func (s *Server) downloadFavorite(ctx context.Context, j core.Job, c *core.Checkpoint, a core.Account, ad platforms.Adapter, raw []byte) error {
	id := c.Pending[0]
	unlock := s.lockPost(id)
	defer unlock()
	p, e := s.store.GetPost(ctx, id)
	if e != nil {
		return e
	}
	if p.Platform != a.Platform || len(c.Selected[id]) == 0 {
		return conflict("收藏来源或选择已变更")
	}
	target := c.Destinations[p.ID]
	if target == "" {
		target = p.RootID
		if target == "" {
			target = c.Root
		}
	}
	if p.RootID != "" && p.RootID != target {
		return conflict("作品保存位置已改变，请重新选择")
	}
	root, e := s.resolveRoot(ctx, target)
	if e != nil {
		return e
	}
	if root.State != "online" {
		return core.NewError(core.ErrCodeRootOffline, 409, true, "root", "check", "归档目录离线", nil)
	}
	if p.RootID == "" {
		p, e = s.store.AttachArchive(ctx, p, target)
		if e != nil {
			return e
		}
	}
	if p.RootID != target {
		return conflict("作品保存位置已改变，请重新选择")
	}
	if p.ManifestState == "complete" && intact(root, p) {
		c.Skipped++
		return nil
	}
	return s.commit(ctx, j, c, ad, raw, root, p)
}

// Never queue or automatically retry a remote write.
func (s *Server) handleFavoriteRemove(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id, post := r.PathValue("id"), r.PathValue("post")
	var body struct {
		Confirm    bool
		Generation int64
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body) != nil || !body.Confirm {
		writeErr(w, badRequest("需要明确确认取消平台收藏"))
		return
	}
	m := s.accountMutex(id)
	if !m.TryLock() {
		writeErr(w, conflict("账号正在处理其他请求，请稍后重试"))
		return
	}
	defer m.Unlock()
	a, f, e := s.favoriteAccount(ctx, id)
	if e != nil {
		writeErr(w, e)
		return
	}
	if e = s.accountReady(ctx, id); e != nil {
		writeErr(w, e)
		return
	}
	if s.store.ActiveTransfer(ctx, "transfer:sync_favorites:"+id) != "" || s.store.ActiveTransfer(ctx, "transfer:sync_favorites:"+id+":latest") != "" {
		writeErr(w, conflict("收藏同步期间不能取消收藏"))
		return
	}
	ok, e := s.store.HasFavorite(ctx, id, post)
	if e != nil {
		writeErr(w, e)
		return
	}
	if !ok || a.Generation != body.Generation {
		writeErr(w, conflict("账号或收藏已变更，请刷新"))
		return
	}
	p, e := s.store.GetPost(ctx, post)
	if e != nil {
		writeErr(w, e)
		return
	}
	if p.Platform != a.Platform {
		writeErr(w, conflict("收藏平台不匹配"))
		return
	}
	raw, gen, e := s.store.LoadAccountSecret(ctx, id)
	if e != nil {
		writeErr(w, e)
		return
	}
	defer clear(raw)
	if gen != body.Generation {
		writeErr(w, conflict("登录态已变更，请刷新"))
		return
	}
	seconds, e := s.store.Reserve(ctx, id, "@remove")
	if e != nil {
		writeErr(w, e)
		return
	}
	if e = f.RemoveFavorite(ctx, raw, a.LoginUID, p.RemotePostID, seconds); e != nil {
		ce := core.AsError(e)
		if ce.Code == core.ErrCodeRateLimited {
			_ = s.store.UpdateAccountState(ctx, id, core.AccountRateLimited, ce.Message, "", iso(time.Now().Add(30*time.Minute)), false)
		}
		if ce.Code == core.ErrCodeRiskPaused || ce.Code == core.ErrCodeAuthRequired {
			_ = s.store.UpdateAccountState(ctx, id, ce.Code, ce.Message, "", "", false)
		}
		writeErr(w, e)
		return
	}
	if e = s.store.RemoveFavorite(context.Background(), id, post); e != nil {
		writeErr(w, e)
		return
	}
	writeJSON(w, 200, map[string]bool{"removed": true})
}
