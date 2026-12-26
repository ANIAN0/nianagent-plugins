package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
	"github.com/ANIAN0/nianagent-plugins/social/internal/platforms"
)

func badRequest(msg string) error {
	return core.NewError(core.ErrCodeInvalidArgument, 400, false, "transfer", "check", msg, nil)
}
func conflict(msg string) error {
	return core.NewError(core.ErrCodeRequestConflict, 409, false, "transfer", "refresh", msg, nil)
}
func iso(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func (s *Server) handleLimits(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, err := s.store.GetAccount(r.Context(), id); err != nil {
		writeErr(w, err)
		return
	}
	if r.Method == "POST" {
		var l core.Limits
		if json.NewDecoder(r.Body).Decode(&l) != nil {
			writeErr(w, badRequest("频率参数无效"))
			return
		}
		if err := s.store.SetLimits(r.Context(), id, l); err != nil {
			writeErr(w, err)
			return
		}
	}
	b, err := s.store.Budget(r.Context(), id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, b)
}

func (s *Server) handleBackfill(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	raw, err := readBody(r)
	var body struct {
		From, To    string
		SingleBatch bool
	}
	if err != nil || json.Unmarshal(raw, &body) != nil {
		writeErr(w, badRequest("请指定历史范围"))
		return
	}
	op := "backfill:" + id
	req := requestID(r, "")
	if ref, handled := s.checkIdempotency(w, r, op, req, raw); handled {
		return
	} else if ref != "" {
		j, e := s.store.GetJob(r.Context(), ref)
		if e != nil {
			writeErr(w, e)
			return
		}
		writeJSON(w, 202, j)
		return
	}
	sub, err := s.store.GetSubscription(r.Context(), id)
	if err != nil {
		writeErr(w, err)
		return
	}
	c := core.Checkpoint{SingleBatch: body.SingleBatch, Until: iso(time.Now())}
	if body.To != "" {
		t, e := time.ParseInLocation(time.DateOnly, body.To, time.Local)
		if e != nil {
			writeErr(w, badRequest("结束日期无效"))
			return
		}
		if t = t.AddDate(0, 0, 1); t.Before(time.Now()) {
			c.Until = iso(t)
		}
	}
	if body.From != "" {
		t, e := time.ParseInLocation(time.DateOnly, body.From, time.Local)
		if e != nil || iso(t) >= c.Until {
			writeErr(w, badRequest("开始日期不能晚于结束日期或当前时间"))
			return
		}
		c.From = iso(t)
	}
	j, err := s.newTransfer(r.Context(), sub, "sync_backfill", "", c)
	if err != nil {
		writeErr(w, err)
		return
	}

	if e := s.store.SaveRequest(context.Background(), op, req, string(raw), j.ID); e != nil {
		writeErr(w, conflict("操作已受理，回执保存失败，请刷新核对结果后再操作"))
		return
	}
	go s.runTransfer(context.Background(), j.ID)
	writeJSON(w, 202, j)
}

func (s *Server) accountReady(ctx context.Context, id string) error {
	acc, err := s.store.GetAccount(ctx, id)
	if err != nil {
		return err
	}
	if acc.BlockedUntil > iso(time.Now()) {
		e := core.NewError(core.ErrCodeRateLimited, 429, true, "account", "wait", "账号冷却中", nil)
		e.RetryAt = acc.BlockedUntil
		return e
	}
	if !accountCanSync(acc, iso(time.Now())) || acc.State != core.AccountReady && acc.State != core.AccountRateLimited {
		return core.NewError(core.ErrCodeRiskPaused, 409, false, "account", "check_account", "账号未就绪，请检查授权或风险状态", nil)
	}
	return nil
}
func (s *Server) newTransfer(ctx context.Context, sub core.Subscription, kind, post string, c core.Checkpoint) (core.Job, error) {
	var j core.Job
	if sub.State != core.SubStateActive || sub.Source == nil {
		return j, conflict("订阅未启用")
	}
	if err := s.accountReady(ctx, sub.AccountID); err != nil {
		return j, err
	}
	key := "transfer:" + kind + ":" + sub.ID + ":" + post
	if s.store.ActiveTransfer(ctx, key) != "" {
		return j, conflict("已有任务，请在任务页查看或继续")
	}
	if c.Next < 1 {
		c.Next = 1
	}
	if kind == "sync_backfill" && sub.RootID == "" {
		return j, badRequest("请先设置订阅的保存位置")
	}
	c.Root = sub.RootID
	c.Mode = sub.Mode
	c.Source = sub.SourceID
	c.Images = sub.IncludeImages
	c.Videos = sub.IncludeVideos
	if kind == "sync_incremental" {
		if t := computeLowerBound(sub); !t.IsZero() {
			c.From = iso(t)
		}
	}
	if post != "" {
		c.Pending = []string{post}
		c.End = true
	}
	j = core.Job{Kind: kind, BusinessKey: key, AccountID: sub.AccountID, SubscriptionID: sub.ID, PostID: post, Summary: "等待执行"}
	return s.store.CreateTransfer(ctx, j, &c)
}

func (s *Server) enqueueDueSubscriptions(ctx context.Context, syncWait bool) int {
	subs, _ := s.store.ListDueSubscriptions(ctx, iso(time.Now()))
	for _, sub := range subs {
		if ctx.Err() != nil {
			break
		}
		_, _ = s.newTransfer(ctx, sub, "sync_incremental", "", core.Checkpoint{})
	}
	ids, _ := s.store.DueTransfers(ctx)
	for _, id := range ids {
		if syncWait {
			s.runTransfer(ctx, id)
		} else {
			go s.runTransfer(ctx, id)
		}
	}
	return len(ids)
}

func (s *Server) controlTransfer(w http.ResponseWriter, r *http.Request, j core.Job, action string) {
	target := ""
	summary := ""
	switch action {
	case "pause", "cancel":
		if !slices.Contains([]string{"running", "queued", "waiting", "paused", "blocked"}, j.State) {
			writeErr(w, conflict("该任务已结束"))
			return
		}
		target = "paused"
		summary = "已暂停，保留进度"
		if action == "cancel" {
			target = "cancelled"
			summary = "已取消，保留归档"
		}
	case "resume", "retry":
		if j.State != "paused" && j.State != "blocked" && j.State != "failed" {
			writeErr(w, conflict("当前任务不可继续"))
			return
		}
		if err := s.accountReady(r.Context(), j.AccountID); err != nil {
			writeErr(w, err)
			return
		}
		s.mu.Lock()
		busy := s.cancelByJob[j.ID] != nil
		s.mu.Unlock()
		if busy {
			writeErr(w, conflict("正在保存进度，请稍后继续"))
			return
		}
		target = "queued"
		summary = "等待续传"
	default:
		writeErr(w, badRequest("任务操作无效"))
		return
	}
	if c, e := s.store.Checkpoint(r.Context(), j.ID); e == nil {
		summary += " · " + progress(c)
	}
	if err := s.store.Transition(r.Context(), j.ID, j.State, target, "", summary, ""); err != nil {
		writeErr(w, err)
		return
	}
	if j.Kind == "sync_favorites" {
		s.refreshFavoriteActivity()
	}
	if target == "queued" {
		go s.runTransfer(context.Background(), j.ID)
	} else {
		s.mu.Lock()
		cancel := s.cancelByJob[j.ID]
		if cancel != nil {
			cancel()
		}
		s.mu.Unlock()
	}
	updated, _ := s.store.GetJob(r.Context(), j.ID)
	writeJSON(w, 200, updated)
}

func progress(c core.Checkpoint) string {
	if c.AllFavorites {
		return fmt.Sprintf("历史收藏 · 已同步 %d 页，读取 %d 篇", c.Completed, c.Scanned)
	}
	text := fmt.Sprintf("已检查 %d 篇，处理 %d 篇，复用 %d 篇，下载 %d 个附件", c.Scanned, c.Completed, c.Skipped, c.Downloaded)
	if len(c.Pending) > 0 {
		text += fmt.Sprintf("，队列待处理 %d 篇", len(c.Pending))
	}
	if c.Oldest != "" {
		if date, ok := parsePostTime(c.Oldest); ok {
			text += " · 最早 " + date.Local().Format(time.DateOnly)
		}
	}
	if c.Restricted > 0 {
		text += fmt.Sprintf(" · 充电专属 %d", c.Restricted)
	}
	if c.Resumed > 0 {
		text += fmt.Sprintf(" · 续传复用 %d 字节", c.Resumed)
	}
	return text
}
func (s *Server) runTransfer(parent context.Context, id string) {
	bg := context.Background()
	j, err := s.store.GetJob(parent, id)
	if err != nil {
		return
	}
	if !s.store.Claim(parent, id) {
		return
	}
	ctx, cancel := context.WithCancel(parent)
	s.registerJobCancel(id, j.SubscriptionID, cancel)
	defer func() { cancel(); s.unregisterJobCancel(id, j.SubscriptionID) }()
	if j.Kind == "sync_favorites" {
		s.refreshFavoriteActivity()
		defer s.refreshFavoriteActivity()
	}
	unlock := s.lockAccount(j.AccountID)
	defer unlock()
	current, e := s.store.GetJob(bg, id)
	if e != nil || current.State != "running" {
		return
	}
	c, err := s.store.Checkpoint(bg, id)
	var sub core.Subscription
	if err == nil {
		if j.Kind == "sync_favorites" || j.Kind == "download_favorites" {
			err = s.runFavorites(ctx, j, &c)
		} else {
			sub, err = s.store.GetSubscription(bg, j.SubscriptionID)
			if err == nil {
				err = s.transfer(ctx, j, sub, &c)
			}
		}
	}
	if ctx.Err() != nil {
		_ = s.store.Transition(bg, id, "running", "waiting", "", progress(c), "")
		return
	}
	state, summary, code, due := core.JobSucceeded, progress(c), "", ""
	if j.Kind == "sync_favorites" && c.AllFavorites {
		if err == nil && !c.End {
			state = "waiting"
			due = iso(time.Now().Add(time.Second))
			if b, e := s.store.Budget(bg, j.AccountID); e == nil {
				if b.Usage.FavoritePages >= b.FavoritePages {
					due = iso(time.Unix(b.Usage.Start+int64(60*b.Minutes), 0))
					code = "budget_wait"
					summary += " · 等待下一批"
				} else if t := time.UnixMilli(b.Usage.Last).Add(time.Duration(b.Seconds) * time.Second); iso(t) > due {
					due = iso(t)
				}
			}
		} else if err == nil {
			summary += " · 已到可见列表末尾"
		}
	} else if j.Kind == "sync_favorites" {
		summary = fmt.Sprintf("已读取 %d 篇收藏", c.Scanned)
	}
	now := time.Now()
	if c.VisibleEnd {
		summary += " · 已到可见范围末尾"
	}
	if c.Uncertain {
		state = core.JobPartial
		code = core.ErrCodeCoverageUnknown
		summary += " · 采集范围未能核实"
	}
	if c.Failed > 0 {
		state = core.JobPartial
		summary += fmt.Sprintf(" · %d 个附件需补全", c.Failed)
	}
	if err != nil {
		ce := core.AsError(err)
		state = core.JobBlocked
		code = ce.Code
		summary = ce.Message + " · " + progress(c)
		// If the remote cursor expired, a manual retry can relocate by page number.
		if c.AllFavorites && c.FavoriteCursor != "" && ce.Code == core.ErrCodeCoverageUnknown {
			c.FavoriteCursor = ""
			if s.store.SaveCheckpoint(bg, id, c) == nil {
				summary += " · 继续时将按页重新定位"
			}
		}
		switch ce.Code {
		case "budget_wait", "download_wait":
			state = "waiting"
			due = ce.RetryAt
			if c.SingleBatch {
				state = "paused"
				summary = "单批结束，已暂停 · " + progress(c)
			}
		case core.ErrCodeRateLimited:
			due = iso(now.Add(30 * time.Minute))
			if ce.RetryAt > due {
				due = ce.RetryAt
			}
			_ = s.store.UpdateAccountState(bg, j.AccountID, core.AccountRateLimited, ce.Message, "", due, false)
			state = "waiting"
		case core.ErrCodeRiskPaused, core.ErrCodeAuthRequired:
			_ = s.store.UpdateAccountState(bg, j.AccountID, ce.Code, ce.Message, "", "", false)
		case core.ErrCodeRootOffline:
			state = "waiting"
			due = iso(now.Add(5 * time.Minute))
		}
	}
	if j.Kind == "sync_incremental" && state != "waiting" && state != "paused" && sub.ID != "" {
		success, gap := "", ""
		anchors := []string{}
		if err == nil && !c.Uncertain {
			success = iso(now)
			anchors = c.Anchors
		}
		if c.Uncertain {
			gap = "本轮发现存在未核实区间"
		}
		_ = s.store.UpdateSubscriptionProgress(bg, sub.ID, success, iso(now), success, iso(now.Add(time.Duration(max(15, sub.IntervalMin))*time.Minute)), gap, anchors)
	}
	_ = s.store.Transition(bg, id, "running", state, due, summary, code)
}

func (s *Server) validateTransfer(ctx context.Context, j core.Job, c *core.Checkpoint) error {
	if j.Kind == "download_favorites" {
		if len(c.Pending) == 0 {
			return conflict("没有待下载收藏")
		}
		ok, e := s.store.HasFavorite(ctx, j.AccountID, c.Pending[0])
		if e != nil {
			return e
		}
		if !ok {
			return conflict("该账号收藏已变更")
		}
		return s.accountReady(ctx, j.AccountID)
	}
	sub, err := s.store.GetSubscription(ctx, j.SubscriptionID)
	if err != nil {
		return err
	}
	if sub.State != core.SubStateActive || sub.AccountID != j.AccountID || sub.SourceID != c.Source || sub.RootID != c.Root || (j.Kind == "sync_incremental" && sub.Mode != c.Mode) || sub.IncludeImages != c.Images || sub.IncludeVideos != c.Videos {
		return conflict("订阅已暂停或规则已变更，请检查订阅")
	}
	return s.accountReady(ctx, j.AccountID)
}
func (s *Server) transfer(ctx context.Context, j core.Job, sub core.Subscription, c *core.Checkpoint) error {
	if sub.Source == nil || sub.State != core.SubStateActive || sub.AccountID != j.AccountID || sub.SourceID != c.Source || sub.RootID != c.Root || (j.Kind == "sync_incremental" && sub.Mode != c.Mode) || sub.IncludeImages != c.Images || sub.IncludeVideos != c.Videos {
		return conflict("订阅已暂停或规则已变更，请检查订阅")
	}
	if err := s.accountReady(ctx, j.AccountID); err != nil {
		return err
	}
	adapter, ok := s.registry.Get(sub.Source.Platform)
	if !ok {
		return badRequest("平台不可用")
	}
	secret, _, err := s.store.LoadAccountSecret(ctx, j.AccountID)
	if err != nil {
		return err
	}
	defer clear(secret)
	var root core.Root
	download := !c.Browse && (sub.Mode == core.SubModeArchive || j.Kind != "sync_incremental")
	if download && sub.RootID != "" {
		root, err = s.resolveRoot(ctx, sub.RootID)
		if err != nil {
			return err
		}
		if root.State != "online" {
			return core.NewError(core.ErrCodeRootOffline, 409, true, "root", "check", "归档目录离线", nil)
		}
	}
	for !c.End || len(c.Pending) > 0 {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if len(c.Pending) == 0 {
			if err := s.discover(ctx, j, sub, c, adapter, secret, root); err != nil {
				return err
			}
		} else {
			err := func() error {
				unlock := s.lockPost(c.Pending[0])
				defer unlock()
				p, err := s.store.GetPost(ctx, c.Pending[0])
				if err != nil {
					return err
				}
				if p.SourceID != sub.SourceID {
					return conflict("作品来源不匹配")
				}
				eligible := c.Selected != nil || slices.ContainsFunc(p.Assets, func(a core.Asset) bool { return a.Kind == "video" && c.Videos || a.Kind != "video" && c.Images })
				if download && eligible && p.RootID == "" {
					if root.ID == "" {
						return conflict("缺少下载位置")
					}
					p, err = s.store.AttachArchive(ctx, p, root.ID)
					if err != nil {
						return err
					}
				}
				if p.RootID != "" && download && eligible {
					target := root
					if p.RootID != root.ID {
						target, err = s.resolveRoot(ctx, p.RootID)
						if err != nil {
							return err
						}
						if target.State != "online" {
							return conflict("原归档位置不可用")
						}
					}
					if err := s.commit(ctx, j, c, adapter, secret, target, p); err != nil {
						return err
					}
				}
				return nil
			}()
			if err != nil {
				// Allow one bounded page of lookahead during a file quota wait.
				// Never delay already queued work for a later collection window.
				if core.AsError(err).Code == "download_wait" && !c.SingleBatch && !c.End && c.Selected == nil && len(c.Pending) < discoveryWindowSize {
					next := *c
					next.Pending = slices.Clone(c.Pending)
					next.Overlap = slices.Clone(c.Overlap)
					next.Anchors = slices.Clone(c.Anchors)
					// Selected is nil here. Discovery never touches favorite history.
					if e := s.discover(ctx, j, sub, &next, adapter, secret, root); e != nil {
						if ctx.Err() != nil {
							return ctx.Err()
						}
						switch core.AsError(e).Code {
						case core.ErrCodeAuthRequired, core.ErrCodeRiskPaused, core.ErrCodeRateLimited:
							return e
						}
					} else {
						if e := s.save(ctx, j.ID, next); e != nil {
							return e
						}
						*c = next
					}
				}
				return err
			}
			c.Completed++
			c.Pending = c.Pending[1:]
		}
		if err := s.save(ctx, j.ID, *c); err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) save(ctx context.Context, id string, c core.Checkpoint) error {
	if err := s.store.SaveCheckpoint(ctx, id, c); err != nil {
		return err
	}
	return s.store.Transition(ctx, id, "running", "running", "", progress(c), "")
}

func (s *Server) discover(ctx context.Context, j core.Job, sub core.Subscription, c *core.Checkpoint, adapter platforms.Adapter, secret []byte, root core.Root) error {
	seconds, err := s.store.Reserve(ctx, j.AccountID, core.CollectPosts)
	if err != nil {
		return err
	}
	if err := s.validateTransfer(ctx, j, c); err != nil {
		return err
	}
	first := c.Next
	end := first + discoveryWindowSize - 1
	history := j.Kind == "sync_backfill" || c.Browse
	if !history {
		end = min(end, discoveryMaxPosts)
	}
	if err := s.store.Transition(ctx, j.ID, "running", "running", "", fmt.Sprintf("正在检查第 %d–%d 篇 · %s", first, end, progress(*c)), ""); err != nil {
		return err
	}
	count := 0
	var batch []platforms.DiscoveredPost
	feed, usesCursor := adapter.(platforms.CursorFeed)
	nextCursor := 0
	if usesCursor {
		batch, nextCursor, err = feed.FetchPage(ctx, secret, *sub.Source, c.Cursor, end-first+1, seconds)
		count = len(batch)
	} else {
		batch, err = adapter.FetchFeedWindow(ctx, secret, *sub.Source, first, end, seconds, &count)
	}
	if err != nil {
		return err
	}
	if count == 0 || len(batch) == 0 {
		return core.NewError(core.ErrCodeCoverageUnknown, 502, true, "feed", "retry", "未取得有效作品，无法确认是否到达末尾", nil)
	}
	var ids []string
	overlap := first == 1 || usesCursor && c.Cursor > 0
	for _, dp := range batch {
		ids = append(ids, dp.RemotePostID)
		if !dp.Pinned && slices.Contains(c.Overlap, dp.RemotePostID) {
			overlap = true
		}
	}
	if !overlap {
		if c.Browse {
			_ = s.store.SaveBrowsePosition(ctx, sub.ID, 1, core.PageBoundary{})
		}
		return core.NewError(core.ErrCodeCoverageUnknown, 409, true, "feed", "retry", "翻页未衔接，暂停以免遗漏", nil)
	}
	hits := 0
	older := false
	newCount := 0
	for _, dp := range batch {
		if slices.Contains(c.Overlap, dp.RemotePostID) {
			continue
		}
		newCount++
		c.Scanned++
		date, known := parsePostTime(dp.PublishedAt)
		if !history && (!known || c.From != "" && iso(date) < c.From) {
			if !known {
				c.Uncertain = true
			} else if !dp.Pinned {
				older = true
			}
			if _, e := s.persist(ctx, dp, *sub.Source, nil); e != nil {
				return e
			}
			continue
		}
		if !known && (c.From != "" || c.Until != "") {
			c.Uncertain = true
			continue
		}
		if c.Until != "" && iso(date) >= c.Until {
			continue
		}
		if c.From != "" && iso(date) < c.From && (history || !dp.Pinned) {
			if !dp.Pinned {
				older = true
			}
			continue
		}
		if !history && !dp.Pinned {
			if len(c.Anchors) < 20 {
				c.Anchors = append(c.Anchors, dp.RemotePostID)
			}
			if slices.Contains(sub.AnchorPostIDs, dp.RemotePostID) {
				hits++
			}
		}
		if !dp.Pinned && known && (c.Oldest == "" || iso(date) < c.Oldest) {
			c.Oldest = iso(date)
		}
		p, err := s.persist(ctx, dp, *sub.Source, nil)
		if err != nil {
			return err
		}
		if root.ID == "" {
			c.Completed++
			continue
		}
		if p.RootID != "" && p.ManifestRev > 0 && p.ManifestState == "complete" && p.AssetsCompleted == p.AssetsTotal && root.ID == p.RootID && intact(root, p) {
			c.Skipped++
			continue
		}
		c.Pending = append(c.Pending, p.ID)
	}
	c.Overlap = ids
	c.Next = end - (discoveryWindowSize - discoveryStep) + 1
	exhausted := count < end-first+1
	if usesCursor {
		c.Next = first + count
		c.Cursor = nextCursor
		exhausted = nextCursor == 0
	}
	boundary := core.PageBoundary{IDs: ids, Cursor: c.Cursor}
	if c.Browse {
		c.End = true
		if exhausted || newCount == 0 {
			c.VisibleEnd = exhausted
			c.Uncertain = c.Uncertain || !exhausted
			return s.store.SaveBrowsePosition(ctx, sub.ID, 0, core.PageBoundary{})
		}
		return s.store.SaveBrowsePosition(ctx, sub.ID, c.Next, boundary)
	}
	if first == 1 && !history {
		pos, _, e := s.store.BrowsePosition(ctx, sub.ID)
		if e == nil && pos == 1 && !exhausted {
			if e = s.store.SaveBrowsePosition(ctx, sub.ID, c.Next, boundary); e != nil {
				return e
			}
		}
	}
	switch {
	case older || !history && hits >= anchorHitThreshold:
		c.End = true
	case exhausted || newCount == 0:
		c.End = true
		c.VisibleEnd = history && exhausted
		c.Uncertain = c.Uncertain || !exhausted || !history && newCount == 0
	case !history && (usesCursor && c.Next > discoveryMaxPosts || !usesCursor && end >= discoveryMaxPosts):
		c.End = true
		c.Uncertain = true
	}
	return nil
}

func intact(root core.Root, p core.Post) bool {
	dir, err := archiveDir(root, p)
	if err != nil {
		return false
	}
	if !core.ValidManifest(dir, p) {
		return false
	}
	for _, a := range p.Assets {
		if !verified(dir, a) {
			return false
		}
	}
	return true
}
func verified(dir string, a core.Asset) bool {
	if a.State != "done" || a.Filename == "" || a.SHA256 == "" || !filepath.IsLocal(a.Filename) || filepath.Base(a.Filename) != a.Filename {
		return false
	}
	path := filepath.Join(dir, a.Filename)
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() != a.ActualBytes {
		return false
	}
	digest, err := core.HashFileSHA256(path)
	return err == nil && digest == a.SHA256
}

func (s *Server) commit(ctx context.Context, j core.Job, c *core.Checkpoint, adapter platforms.Adapter, secret []byte, root core.Root, p core.Post) error {
	dir, err := archiveDir(root, p)
	if err != nil {
		return err
	}
	bg := context.Background()
	var download func(core.Asset) (core.DownloadResult, error)
	if scoped, ok := adapter.(platforms.PostDownloader); ok {
		download = scoped.ForPost(ctx, secret, p, dir, func() (int, error) {
			return s.store.Reserve(ctx, j.AccountID, core.FetchDetail)
		})
	}
	// Count restrictions once when the post leaves Pending, even across budget pauses.
	restricted := 0
	for _, a := range p.Assets {
		if c.Selected != nil {
			if !slices.Contains(c.Selected[p.ID], a.ID) {
				continue
			}
		} else if (a.Kind == "video" && !c.Videos) || (a.Kind != "video" && !c.Images) {
			continue
		}
		if a.State == core.AssetSupporterOnly && !c.CheckAccess {
			restricted++
			continue
		}
		if verified(dir, a) {
			continue
		}
		if err := s.accountReady(ctx, j.AccountID); err != nil {
			return err
		}
		seconds, err := s.store.ReserveDownload(ctx, j.AccountID, p.ID)
		if err != nil {
			if core.AsError(err).Code == "download_wait" {
				if fresh, e := s.store.GetPost(ctx, p.ID); e == nil && fresh.AssetsCompleted > 0 && fresh.AssetsCompleted < fresh.AssetsTotal && fresh.ManifestRev == 0 {
					if e := s.publish(ctx, dir, fresh); e != nil {
						return e
					}
				}
			}
			return err
		}
		if err := s.validateTransfer(ctx, j, c); err != nil {
			return err
		}
		// Preserve a known restriction across interrupted manual permission checks.
		if a.State != core.AssetSupporterOnly {
			if err := s.store.UpdateAssetResult(ctx, a.ID, "", "", 0, "", "downloading", ""); err != nil {
				return err
			}
		}
		var res core.DownloadResult
		if download != nil {
			res, err = download(a)
		} else {
			res, err = adapter.DownloadAsset(ctx, secret, p, a, dir, seconds)
		}
		if err != nil {
			ce := core.AsError(err)
			if ce.Code == core.ErrCodeSupporterOnly {
				if e := s.store.UpdateAssetResult(bg, a.ID, "", "", 0, "", core.AssetSupporterOnly, ce.Message); e != nil {
					return e
				}
				restricted++
				continue
			}
			if a.State == core.AssetSupporterOnly {
				return err
			}
			if ctx.Err() != nil || errors.Is(err, context.Canceled) {
				_ = s.store.UpdateAssetResult(bg, a.ID, "", "", 0, "", "pending", "等待续传")
				return err
			}
			_ = s.store.UpdateAssetResult(bg, a.ID, "", "", 0, "", "failed", ce.Message)
			if ce.Code != core.ErrCodeSourceUnavailable {
				return err
			}
			c.Failed++
			continue
		}
		if err := s.store.UpdateAssetResult(bg, a.ID, res.Filename, res.RelPath, res.Bytes, res.SHA256, "done", ""); err != nil {
			return err
		}
		c.Downloaded++
		c.Resumed += res.Resumed
		if err := s.save(bg, j.ID, *c); err != nil {
			return err
		}
	}
	fresh, err := s.store.GetPost(ctx, p.ID)
	if err != nil {
		return err
	}
	if fresh.AssetsCompleted > 0 || fresh.AssetsTotal == 0 {
		if err := s.publish(ctx, dir, fresh); err != nil {
			return err
		}
	}
	c.Restricted += restricted
	return nil
}
func (s *Server) publish(ctx context.Context, dir string, fresh core.Post) error {
	rev := fresh.ManifestRev + 1
	digest, err := core.WritePostManifest(dir, fresh, fresh.Assets, rev)
	if err != nil {
		if e := s.store.UpdatePostManifest(context.Background(), fresh.ID, "partial", fresh.ManifestRev, fresh.ManifestDigest); e != nil {
			return e
		}
		return err
	}
	state := "complete"
	if fresh.AssetsCompleted != fresh.AssetsTotal {
		state = "partial"
	}
	if err := s.store.UpdatePostManifest(context.Background(), fresh.ID, "partial", rev, digest); err != nil {
		return err
	}
	if strings.HasPrefix(fresh.RootID, "lib_") {
		exe, err := core.ResolveMediaExe(ctx, s.mediaExePath)
		if err != nil {
			return err
		}
		if err := core.IndexPost(ctx, exe, fresh); err != nil {
			return err
		}
	}
	return s.store.UpdatePostManifest(context.Background(), fresh.ID, state, rev, digest)
}

func archiveDir(root core.Root, p core.Post) (string, error) {
	if root.State != "online" || !filepath.IsAbs(root.Path) || !filepath.IsLocal(p.ArchiveRelDir) || p.ArchiveRelDir == "." {
		return "", conflict("原归档目录离线或路径无效，请检查磁盘")
	}
	dir := root.Path
	for _, part := range strings.Split(filepath.ToSlash(p.ArchiveRelDir), "/") {
		dir = filepath.Join(dir, part)
		st, e := os.Lstat(dir)
		if os.IsNotExist(e) {
			continue
		}
		if e != nil || !st.IsDir() || st.Mode()&os.ModeSymlink != 0 {
			return "", conflict("归档目录已改变，请检查路径")
		}
	}
	return dir, nil
}

func (s *Server) checkArchive(ctx context.Context, id string, repair bool) error {
	defer s.lockPost(id)()
	p, err := s.store.GetPost(ctx, id)
	if err != nil {
		return err
	}
	root, err := s.resolveRoot(ctx, p.RootID)
	if err != nil {
		return err
	}
	dir, err := archiveDir(root, p)
	if err != nil {
		return err
	}
	invalid := []string{}
	for _, a := range p.Assets {
		if a.State == "done" && !verified(dir, a) {
			invalid = append(invalid, a.ID)
		}
	}
	if st, e := os.Stat(root.Path); e != nil || !st.IsDir() {
		return conflict("磁盘离线，请重新连接")
	}
	if len(invalid) > 0 || !core.ValidManifest(dir, p) || p.ManifestState != "complete" && p.AssetsCompleted == p.AssetsTotal {
		if e := s.store.UpdatePostManifest(ctx, id, "partial", p.ManifestRev, p.ManifestDigest); e != nil {
			return e
		}
		for _, key := range invalid {
			if e := s.store.UpdateAssetResult(ctx, key, "", "", 0, "", "failed", "原件缺失或内容变化"); e != nil {
				return e
			}
		}
		if len(invalid) > 0 {
			return conflict("原件缺失或内容变化，请保留并移开冲突文件，再重新下载")
		}
		if !repair {
			return conflict("清单异常，请检查并修复归档")
		}
		return s.publish(ctx, dir, p)
	}
	return nil
}
func (s *Server) handleCheckArchive(w http.ResponseWriter, r *http.Request) {
	if e := s.checkArchive(r.Context(), r.PathValue("id"), true); e != nil {
		writeErr(w, e)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
