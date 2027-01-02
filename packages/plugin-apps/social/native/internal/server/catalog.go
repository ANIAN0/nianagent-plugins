package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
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
	case "all", "list":
		return &core.Checkpoint{RecordOnly: mode == "list"}, nil
	case "since", "list_since":
		t, err := time.ParseInLocation(time.DateOnly, date, time.Local)
		if err != nil || t.After(now) {
			return nil, badRequest("请选择不晚于今天的日期")
		}
		return &core.Checkpoint{From: iso(t), RecordOnly: mode == "list_since"}, nil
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

type selectionItem struct {
	PostID   string   `json:"postId"`
	AssetIDs []string `json:"assetIds,omitempty"`
	Proof    string   `json:"proof,omitempty"`
}

type downloadOption struct {
	LoginAccount       string   `json:"loginAccount,omitempty"`
	ManualSubscription string   `json:"manualSubscription,omitempty"`
	DifferentRoot      bool     `json:"differentRoot,omitempty"`
	Favorites          []string `json:"favorites,omitempty"`
	PostID             string   `json:"postId"`
	Name               string   `json:"name"`
	RootID             string   `json:"rootId,omitempty"`
	Bound              bool     `json:"bound"`
	Count              int      `json:"count"`
	Restricted         int      `json:"restricted"`
	Status             string   `json:"status"`
	Reason             string   `json:"reason,omitempty"`
	Proof              string   `json:"proof,omitempty"`
}

func (s *Server) handleDownload(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var body struct {
		RootID string
		Items  []selectionItem
		All    bool
	}
	preview := strings.HasSuffix(r.URL.Path, "/preview")
	favorite := r.PathValue("id")
	raw, err := readBody(r)
	if err != nil || json.Unmarshal(raw, &body) != nil || body.All || len(body.Items) < 1 || len(body.Items) > 200 {
		writeErr(w, badRequest("一次请选择 1 至 200 篇作品"))
		return
	}
	op := "selection"
	if favorite != "" {
		op = "download_favorites:" + favorite
	}
	respond := func(ids []string) {
		if favorite != "" {
			writeJSON(w, 202, map[string]string{"jobId": ids[0], "batchId": ids[0]})
		} else {
			writeJSON(w, 202, map[string]any{"jobIds": ids, "batchId": ids[0]})
		}
	}
	req := requestID(r, "")
	if !preview {
		if ref, handled := s.checkIdempotency(w, r, op, req, raw); handled {
			return
		} else if ref != "" {
			respond(strings.Split(ref, ","))
			return
		}
	}
	sources := map[string]core.Subscription{}
	var owner core.Account
	if favorite != "" {
		owner, _, err = s.favoriteAccount(ctx, favorite)
		if err != nil {
			writeErr(w, err)
			return
		}
	} else {
		subs, err := s.store.ListSubscriptions(ctx)
		if err != nil {
			writeErr(w, err)
			return
		}
		for _, sub := range subs {
			if sub.State == core.SubStateActive {
				sources[sub.SourceID] = sub
			}
		}
	}
	roots := map[string]core.Root{}
	groups := map[string]*core.Selection{}
	seen := map[string]bool{}
	var options []downloadOption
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
		account := owner
		option := downloadOption{PostID: p.ID, Name: p.AuthorName + " · " + p.RemotePostID, Bound: p.RootID != "", RootID: p.RootID, Status: "ready"}
		if favorite != "" {
			valid, e := s.store.HasFavorite(ctx, favorite, p.ID)
			if e != nil {
				writeErr(w, e)
				return
			}
			if !valid || p.Platform != owner.Platform {
				if !preview {
					writeErr(w, conflict("收藏已变更，请刷新"))
					return
				}
				option.Reason = "该账号没有收藏此作品"
			}
			sub = core.Subscription{AccountID: favorite, RootID: body.RootID, IncludeImages: true, IncludeVideos: true}
		} else if !ok || sub.Source == nil || sub.Source.Platform != p.Platform || sub.State != core.SubStateActive {
			option.Reason = "请先启用对应订阅"
			if preview {
				option.Favorites, e = s.store.FavoriteAccounts(ctx, p.ID)
				if e != nil {
					writeErr(w, e)
					return
				}
				if len(option.Favorites) > 0 {
					option.Reason = "可选择收藏账号下载"
				}
			}
		} else {
			account, e = s.store.GetAccount(ctx, sub.AccountID)
			if e != nil {
				writeErr(w, e)
				return
			}
		}
		if option.Bound {
			preferred := body.RootID
			if preferred == "" {
				preferred = sub.RootID
			}
			option.DifferentRoot = preferred != "" && preferred != p.RootID
		} else {
			if favorite == "" && sub.Mode == core.SubModeRecord && sub.RootID == "" && option.Reason == "" {
				option.ManualSubscription = sub.ID
			}
			option.RootID = body.RootID
			if option.RootID == "" {
				option.RootID = sub.RootID
			}
		}
		var ids []string
		matched := 0
		for _, a := range p.Assets {
			if item.AssetIDs != nil && !slices.Contains(item.AssetIDs, a.ID) {
				continue
			}
			matched++
			if a.State == core.AssetSupporterOnly {
				option.Restricted++
				continue
			}
			// Legacy calls can explicitly recheck the existing files.
			if a.State == "done" && (preview || item.Proof != "") {
				continue
			}
			ids = append(ids, a.ID)
		}
		if matched == 0 || item.AssetIDs != nil && matched != len(item.AssetIDs) {
			writeErr(w, badRequest("所选附件无效，请刷新作品"))
			return
		}
		option.Count = len(ids)
		switch {
		case len(ids) == 0 && option.Restricted == 0:
			option.Status = "saved"
			option.Reason = "所选附件已保存"
		case len(ids) == 0:
			option.Status = "restricted"
			option.Reason = "剩余附件受限"
		case p.ActiveJobID != "":
			option.Status = "active"
			option.Reason = "已有相关任务，请查看进度"
		case option.Reason != "":
			option.Status = "blocked"
		case favorite != "" && s.store.ActiveTransfer(ctx, "transfer:download_favorites:"+favorite) != "":
			option.Status = "active"
			option.Reason = "该账号已有收藏下载任务"
		case option.RootID == "":
			option.Status = "missing"
			option.Reason = "请选择本次保存位置"
		default:
			if e := s.accountReady(ctx, account.ID); e != nil {
				if !preview && item.Proof == "" {
					writeErr(w, e)
					return
				}
				option.Status = "blocked"
				option.Reason = core.AsError(e).Message
				if account.State == core.AccountAuthRequired || account.State == core.AccountRiskPaused || account.State == core.AccountUnverified {
					option.LoginAccount = account.ID
				}
			} else {
				root, cached := roots[option.RootID]
				if !cached {
					root, e = s.resolveRoot(ctx, option.RootID)
					if e != nil {
						root = core.Root{State: "unknown"}
					}
					roots[option.RootID] = root
				}
				if root.State != "online" {
					option.Status = "blocked"
					option.Reason = "保存位置离线或不可用"
				} else {
					b, _ := json.Marshal([]any{p.ID, p.RootID, root.ID, root.Path, sub.ID, sub.Revision, account.ID, account.Generation, ids})
					option.Proof = fmt.Sprintf("%x", sha256.Sum256(b))
				}
			}
		}
		options = append(options, option)
		if preview {
			continue
		}
		if item.Proof != "" && item.Proof != option.Proof {
			writeErr(w, conflict("作品、账号或位置已变更，请重新核对下载范围"))
			return
		}
		if option.Status == "restricted" {
			continue
		}
		if option.Status != "ready" {
			writeErr(w, conflict(option.Reason))
			return
		}
		g := groups[sub.ID]
		if g == nil {
			g = &core.Selection{Sub: sub, Generation: account.Generation, Assets: map[string][]string{}, Destinations: map[string]string{}}
			groups[sub.ID] = g
		}
		g.Pending = append(g.Pending, p.ID)
		g.Assets[p.ID] = ids
		g.Destinations[p.ID] = option.RootID
	}
	if preview {
		writeJSON(w, 200, map[string]any{"items": options})
		return
	}
	if len(groups) == 0 {
		writeErr(w, conflict("没有可下载的附件"))
		return
	}
	jobs, e := s.store.QueueSelections(ctx, groups, favorite, op, req, raw)
	if e != nil {
		writeErr(w, e)
		return
	}
	var ids []string
	for _, j := range jobs {
		ids = append(ids, j.ID)
		go s.runTransfer(context.Background(), j.ID)
	}
	respond(ids)
}
