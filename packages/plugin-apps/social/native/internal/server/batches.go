package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

func (s *Server) handleFavoriteBatch(w http.ResponseWriter, r *http.Request) {
	var input struct{ AccountIDs []string }
	raw, err := readBody(r)
	if err != nil || json.Unmarshal(raw, &input) != nil || len(input.AccountIDs) == 0 || len(input.AccountIDs) > 200 {
		writeErr(w, badRequest("请选择 1 至 200 个收藏账号"))
		return
	}
	req := requestID(r, "")
	respond := func(ids []string) { writeJSON(w, 202, map[string]any{"batchId": ids[0], "jobIds": ids}) }
	if ref, handled := s.checkIdempotency(w, r, "favorites_batch", req, raw); handled {
		return
	} else if ref != "" {
		respond(strings.Split(ref, ","))
		return
	}
	var accounts []core.Account
	seen := map[string]bool{}
	for _, id := range input.AccountIDs {
		if seen[id] || id == "" {
			writeErr(w, badRequest("账号为空或重复"))
			return
		}
		seen[id] = true
		a, _, e := s.favoriteAccount(r.Context(), id)
		if e != nil {
			writeErr(w, e)
			return
		}
		if e = s.accountReady(r.Context(), id); e != nil {
			writeErr(w, e)
			return
		}
		accounts = append(accounts, a)
	}
	ids, err := s.store.QueueFavoriteBatch(r.Context(), accounts, req, raw)
	if err != nil {
		writeErr(w, err)
		return
	}
	s.refreshTransferActivity()
	go s.dispatch(context.Background(), false)
	respond(ids)
}

type batchIssue struct {
	ID        string   `json:"id"`
	Cause     string   `json:"cause"`
	Resource  string   `json:"resource"`
	BatchIDs  []string `json:"batchIds"`
	Jobs      int      `json:"jobs"`
	Posts     int      `json:"posts"`
	Automatic bool     `json:"automatic"`
	DueAt     string   `json:"dueAt,omitempty"`
	entries   []core.RecoveryJob
}

func destination(c core.Checkpoint, post string) string {
	if target := c.Destinations[post]; target != "" {
		return target
	}
	return c.Root
}

func issueFor(j core.RecoveryJob) (string, string) {
	if j.Invalid {
		return "", ""
	}
	c := j.Checkpoint
	if j.ErrorCode == core.ErrCodeAuthRequired || j.ErrorCode == core.ErrCodeRiskPaused || j.ErrorCode == core.ErrCodeRequestConflict && j.State == "blocked" && c.Generation != 0 && c.Generation != j.Generation {
		return "account", j.AccountID
	}
	root := c.Root
	if len(c.Pending) > 0 {
		root = destination(c, c.Pending[0])
	}
	switch j.ErrorCode {
	case core.ErrCodeDiskFull, core.ErrCodeRootOffline:
		if root != "" {
			return "root", root
		}
	case core.ErrCodeManifestUncertain:
		if root != "" {
			return "archive", root
		}
	case core.ErrCodeDesktopMissing:
		return "dependency", "media"
	case core.ErrCodeDependencyMissing:
		// Existing jobs persist the tool name in the summary but not the adapter's error scope.
		// An unknown dependency should never recover unrelated jobs on the same account.
		for _, tool := range []string{"gallery-dl", "OpenCLI", "yt-dlp"} {
			if strings.Contains(j.Summary, tool) {
				return "dependency", tool
			}
		}
		if strings.HasPrefix(root, "lib_") && len(c.Pending) > 0 && strings.Contains(j.Summary, "媒体库") {
			return "dependency", "media"
		}
	}
	return "", ""
}

// A recovery token covers the affected jobs, not every future failure of the same resource.
func (s *Server) issues(ctx context.Context) ([]*batchIssue, error) {
	candidates, err := s.store.RecoveryJobs(ctx, "", "", false)
	if err != nil {
		return nil, err
	}
	out := []*batchIssue{}
	groups := map[string]*batchIssue{}
	for _, j := range candidates {
		cause, resource := issueFor(j)
		if cause == "" {
			continue
		}
		key := cause + ":" + resource
		issue := groups[key]
		if issue == nil {
			issue = &batchIssue{Cause: cause, Resource: resource, Automatic: true}
			out = append(out, issue)
			groups[key] = issue
		}
		issue.entries = append(issue.entries, j)
		if !slices.Contains(issue.BatchIDs, j.BatchID) {
			issue.BatchIDs = append(issue.BatchIDs, j.BatchID)
		}
		if j.State != "waiting" || j.OfflineSince != "" && j.OfflineSince <= iso(time.Now().Add(-core.OfflineAttentionAfter)) {
			issue.Automatic = false
		}
		if j.State == "waiting" && (issue.DueAt == "" || issue.DueAt > j.DueAt) {
			issue.DueAt = j.DueAt
		}
	}
	for _, i := range out {
		digest := sha256.New()
		fmt.Fprintln(digest, i.Cause, i.Resource)
		posts := map[string]bool{}
		for _, j := range i.entries {
			fmt.Fprintln(digest, j.ID, j.ErrorCode, j.Raw)
			for _, id := range j.Checkpoint.Pending {
				posts[id] = true
			}
		}
		i.ID = fmt.Sprintf("issue_%x", digest.Sum(nil)[:16])
		i.Jobs = len(i.entries)
		i.Posts = len(posts)
	}
	slices.SortStableFunc(out, func(a, b *batchIssue) int {
		if a.Automatic == b.Automatic {
			return b.Jobs - a.Jobs
		}
		if a.Automatic {
			return 1
		}
		return -1
	})
	return out, nil
}

func (s *Server) handleBatches(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	filter := q.Get("filter")
	if filter == "" {
		filter = "all"
	}
	limit, offset := 20, 0
	var e error
	if q.Has("limit") {
		limit, e = strconv.Atoi(q.Get("limit"))
	}
	if e == nil && q.Has("offset") {
		offset, e = strconv.Atoi(q.Get("offset"))
	}
	if e != nil || limit < 1 || limit > 100 || offset < 0 || !slices.Contains([]string{"all", "active", "attention", "done"}, filter) {
		writeErr(w, badRequest("批次筛选或分页参数无效"))
		return
	}
	result, err := s.store.Batches(r.Context(), filter, q.Get("postId"), q.Get("subscriptionId"), q.Get("accountId"), q.Get("batchId"), limit, offset)
	if err != nil {
		writeErr(w, err)
		return
	}
	var issues []*batchIssue
	unscoped := q.Get("postId") == "" && q.Get("subscriptionId") == "" && q.Get("accountId") == "" && q.Get("batchId") == ""
	if unscoped {
		issues, err = s.issues(r.Context())
		if err != nil {
			writeErr(w, err)
			return
		}
	}
	var live []core.Job
	if unscoped && q.Get("live") == "1" {
		live, err = s.store.ListJobs(r.Context(), 0, 0, "live", "", "")
		if err != nil {
			writeErr(w, err)
			return
		}
	}
	writeJSON(w, 200, struct {
		core.BatchPage
		Live   []core.Job    `json:"live,omitempty"`
		Issues []*batchIssue `json:"issues,omitempty"`
	}{result, live, issues})
}

func (s *Server) cancelWorkers(ids []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, id := range ids {
		if cancel := s.cancelByJob[id]; cancel != nil {
			cancel()
		}
	}
}

// A resume may refresh credentials for the same verified platform UID. It may never
// substitute a new account, redirect pending files, or expand the original selection.
func (s *Server) resumeJob(ctx context.Context, j core.RecoveryJob, roots map[string]error) error {
	if j.Invalid {
		return conflict("任务进度损坏，无法按原选择继续")
	}
	s.mu.Lock()
	busy := s.cancelByJob[j.ID] != nil
	s.mu.Unlock()
	if busy {
		return conflict("正在保存进度，请稍后继续")
	}
	c := &j.Checkpoint
	if len(c.Pending) > 0 && (j.ErrorCode == core.ErrCodeManifestUncertain || j.ErrorCode == core.ErrCodeDesktopMissing || j.ErrorCode == core.ErrCodeDependencyMissing) {
		id := c.Pending[0]
		p, err := s.store.GetPost(ctx, id)
		if err != nil {
			return err
		}
		if p.AssetsCompleted > 0 && (p.ArchiveIssue != "" || j.ErrorCode == core.ErrCodeManifestUncertain || fullySaved(p, *c)) {
			if c.Destinations != nil && c.Destinations[id] != p.RootID {
				return conflict("原件保存位置已变更，请重新选择")
			}
			if err = s.checkArchive(ctx, id, true); err != nil {
				return err
			}
			if fullySaved(p, *c) {
				c.Pending = c.Pending[1:]
				c.Denied, c.Unavailable = nil, nil
				c.Completed++
				if c.End && len(c.Pending) == 0 {
					return s.store.ResumeChecked(ctx, j, 0, true)
				}
			}
		}
	}
	if err := s.accountReady(ctx, j.AccountID); err != nil {
		return err
	}
	a, err := s.store.GetAccount(ctx, j.AccountID)
	if err != nil {
		return err
	}
	if a.Generation != j.Generation || (c.Generation != a.Generation && (a.State != core.AccountReady || a.LastVerifiedAt == "")) {
		return conflict("请先重新核验原账号身份")
	}
	c.Generation = a.Generation
	var revision int64
	if j.SubscriptionID != "" {
		sub, e := s.store.GetSubscription(ctx, j.SubscriptionID)
		if e != nil {
			return e
		}
		if !matchesSubscription(sub, j.Job, c) {
			return conflict("订阅状态或规则已变化，未恢复，请核对订阅")
		}
		revision = sub.Revision
	}
	for _, id := range c.Pending {
		p, e := s.store.GetPost(ctx, id)
		if e != nil {
			return e
		}
		if j.Kind == "download_favorites" {
			ok, err := s.store.HasFavorite(ctx, j.AccountID, id)
			if err != nil {
				return err
			}
			if !ok || p.Platform != a.Platform {
				return conflict("原收藏已发生变化，请重新选择作品")
			}
		} else if p.SourceID != c.Source {
			return conflict("作品来源已经变化")
		}
		if c.Selected != nil {
			if len(c.Selected[id]) == 0 {
				return conflict("未找到原附件选择")
			}
			for _, asset := range c.Selected[id] {
				if !slices.ContainsFunc(p.Assets, func(v core.Asset) bool { return v.ID == asset }) {
					return conflict("附件版本发生变化，请重新选择")
				}
			}
		}
		root := destination(*c, id)
		if c.Destinations != nil && c.Destinations[id] == "" {
			return conflict("原任务缺少保存位置，请重新选择")
		}
		if c.Destinations == nil && p.RootID != "" {
			root = p.RootID
		}
		if root == "" || p.RootID != "" && p.RootID != root {
			return conflict("保存位置已变化，未恢复")
		}
		if _, ok := roots[root]; !ok {
			target, e := s.resolveRoot(ctx, root)
			if e == nil && target.State != "online" {
				e = conflict("原保存位置仍离线，请连接后重试")
			}
			roots[root] = e
		}
		if roots[root] != nil {
			return roots[root]
		}
	}
	return s.store.ResumeChecked(ctx, j, revision, false)
}

func fullySaved(p core.Post, c core.Checkpoint) bool {
	selected := c.Selected[p.ID]
	if len(selected) == 0 {
		return p.AssetsTotal > 0 && p.AssetsCompleted == p.AssetsTotal
	}
	for _, id := range selected {
		if !slices.ContainsFunc(p.Assets, func(a core.Asset) bool { return a.ID == id && a.State == "done" }) {
			return false
		}
	}
	return true
}

func (s *Server) handleBatchControl(w http.ResponseWriter, r *http.Request) {
	var body struct{ Action, BatchID, IssueID string }
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body) != nil || (body.BatchID == "") == (body.IssueID == "") {
		writeErr(w, badRequest("请指定一个批次或待处理问题"))
		return
	}
	ctx := r.Context()
	changed := []string{}
	skipped := []map[string]string{}
	switch {
	case body.BatchID != "" && (body.Action == "pause" || body.Action == "cancel"):
		ids, err := s.store.StopBatch(ctx, body.BatchID, body.Action == "cancel")
		if err != nil {
			writeErr(w, err)
			return
		}
		changed = ids
		s.cancelWorkers(ids)
	case body.BatchID != "" && body.Action == "resume" || body.IssueID != "" && body.Action == "recover":
		var candidates []core.RecoveryJob
		if body.BatchID != "" {
			entries, err := s.store.RecoveryJobs(ctx, body.BatchID, "", true)
			if err != nil {
				writeErr(w, err)
				return
			}
			candidates = entries
		} else {
			issues, err := s.issues(ctx)
			if err != nil {
				writeErr(w, err)
				return
			}
			for _, issue := range issues {
				if issue.ID == body.IssueID {
					candidates = issue.entries
					break
				}
			}
		}
		roots := map[string]error{}
		for _, j := range candidates {
			if err := s.resumeJob(ctx, j, roots); err != nil {
				skipped = append(skipped, map[string]string{"jobId": j.ID, "reason": core.AsError(err).Message})
			} else {
				changed = append(changed, j.ID)
			}
		}
	default:
		writeErr(w, badRequest("不支持的批次操作"))
		return
	}
	if len(changed)+len(skipped) == 0 {
		writeErr(w, conflict("可操作范围已变化，请刷新后重试"))
		return
	}
	s.refreshTransferActivity()
	if len(changed) > 0 && (body.Action == "resume" || body.Action == "recover") {
		go s.dispatch(context.Background(), false)
	}
	writeJSON(w, 200, map[string]any{"changed": len(changed), "jobIds": changed, "skipped": skipped})
}
