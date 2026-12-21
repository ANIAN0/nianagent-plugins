package server

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

func initialDownload(mode, date string, now time.Time) (*core.Checkpoint, error) {
	switch mode {
	case "", "none":
		return nil, nil
	case "all":
		return &core.Checkpoint{}, nil
	case "since":
		t, err := time.ParseInLocation(time.DateOnly, date, time.Local)
		if err != nil || t.After(now) {
			return nil, badRequest("请选择不晚于今天的日期")
		}
		return &core.Checkpoint{From: iso(t)}, nil
	default:
		return nil, badRequest("未知的首次下载方式")
	}
}

func (s *Server) handleBrowse(w http.ResponseWriter, r *http.Request) {
	sub, err := s.store.GetSubscription(r.Context(), r.PathValue("id"))
	if err != nil {
		writeErr(w, err)
		return
	}
	next, overlap, err := s.store.BrowsePosition(r.Context(), sub.ID)
	if err != nil {
		writeErr(w, err)
		return
	}
	if r.URL.Query().Get("restart") == "1" {
		next = 1
		overlap = core.PageBoundary{}
	}
	if next == 0 {
		writeErr(w, conflict("已到当前可见范围末尾"))
		return
	}
	j, err := s.newTransfer(r.Context(), sub, "browse", "", core.Checkpoint{Browse: true, Next: next, Overlap: overlap.IDs, Cursor: overlap.Cursor})
	if err != nil {
		writeErr(w, err)
		return
	}
	go s.runTransfer(context.Background(), j.ID)
	writeJSON(w, 202, j)
}

func (s *Server) handleDownload(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var body struct {
		Items []struct {
			PostID   string
			AssetIDs []string
		}
	}
	raw, err := readBody(r)
	if err != nil || json.Unmarshal(raw, &body) != nil || len(body.Items) < 1 || len(body.Items) > 200 {
		writeErr(w, badRequest("一次请选择 1 至 200 篇作品"))
		return
	}
	req := requestID(r, "")
	if ref, handled := s.checkIdempotency(w, r, "selection", req, raw); handled {
		return
	} else if ref != "" {
		writeJSON(w, 202, map[string]any{"jobIds": strings.Split(ref, ",")})
		return
	}
	subs, err := s.store.ListSubscriptions(ctx)
	if err != nil {
		writeErr(w, err)
		return
	}
	sources := map[string]core.Subscription{}
	for _, sub := range subs {
		if sub.State == core.SubStateActive {
			sources[sub.SourceID] = sub
		}
	}
	groups := map[string]*core.Selection{}
	seen := map[string]bool{}
	for _, item := range body.Items {
		if seen[item.PostID] || item.AssetIDs != nil && len(item.AssetIDs) == 0 {
			writeErr(w, badRequest("作品重复或未选择附件"))
			return
		}
		seen[item.PostID] = true
		p, e := s.store.GetPost(ctx, item.PostID)
		if e != nil {
			writeErr(w, e)
			return
		}
		sub, ok := sources[p.SourceID]
		if !ok || sub.Source == nil || sub.Source.Platform != p.Platform {
			writeErr(w, conflict("请先启用作品对应的订阅"))
			return
		}
		if sub.RootID == "" && p.RootID == "" {
			writeErr(w, conflict("请先在订阅规则中选择保存位置"))
			return
		}
		var ids []string
		matched := 0
		for _, a := range p.Assets {
			if item.AssetIDs == nil || slices.Contains(item.AssetIDs, a.ID) {
				matched++
				if a.State != core.AssetSupporterOnly {
					ids = append(ids, a.ID)
				}
			}
		}
		if matched == 0 || item.AssetIDs != nil && matched != len(item.AssetIDs) {
			writeErr(w, badRequest("所选附件无效，请刷新作品"))
			return
		}
		if len(ids) == 0 {
			continue
		}
		g := groups[sub.ID]
		if g == nil {
			if e := s.accountReady(ctx, sub.AccountID); e != nil {
				writeErr(w, e)
				return
			}
			g = &core.Selection{Sub: sub, Assets: map[string][]string{}}
			groups[sub.ID] = g
		}
		g.Pending = append(g.Pending, p.ID)
		g.Assets[p.ID] = ids
	}
	if len(groups) == 0 {
		writeErr(w, conflict("所选内容均为充电专属，请在获得权限后从作品明细重新下载"))
		return
	}
	jobs, err := s.store.QueueSelections(ctx, groups)
	if err != nil {
		writeErr(w, err)
		return
	}
	var ids []string
	for _, job := range jobs {
		ids = append(ids, job.ID)
		go s.runTransfer(context.Background(), job.ID)
	}

	if e := s.store.SaveRequest(context.Background(), "selection", req, string(raw), strings.Join(ids, ",")); e != nil {
		writeErr(w, conflict("操作已受理，回执保存失败，请刷新核对结果后再操作"))
		return
	}
	writeJSON(w, 202, map[string]any{"jobIds": ids})
}
