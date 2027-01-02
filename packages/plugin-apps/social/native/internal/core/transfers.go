package core

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"
)

const transferSchema = `
CREATE TABLE IF NOT EXISTS asset_details (
 asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE, duration REAL NOT NULL, preview TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS browse_progress (
 subscription_id TEXT PRIMARY KEY REFERENCES subscriptions(id), position INTEGER NOT NULL, overlap TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_budget (
 account_id TEXT PRIMARY KEY REFERENCES accounts(id), policy TEXT NOT NULL, usage TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS transfers (
 job_id TEXT PRIMARY KEY REFERENCES jobs(id), checkpoint TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS one_live_transfer ON jobs(business_key)
 WHERE state IN ('queued','running','paused','waiting') AND substr(business_key,1,9)='transfer:';
`

const (
	CollectPosts     = ""
	CollectFavorites = "@favorites"
	RemoveFavorite   = "@remove"
	PreviewAsset     = "@preview"
	FetchDetail      = "@detail"

	// Collection window limits are independent of file download policy.
	removalLimit = 10
	previewLimit = 30
)

type Limits struct {
	Pages           int `json:"pages"`
	DownloadMinutes int `json:"downloadMinutes"`
	DownloadSeconds int `json:"downloadSeconds"`
	FavoritePages   int `json:"favoritePages"`
	Posts           int `json:"posts"`
	Assets          int `json:"assets"`
	Daily           int `json:"daily"`
	Minutes         int `json:"minutes"`
	Seconds         int `json:"seconds"`
}
type Usage struct {
	DownloadStart int64  `json:"downloadStart"`
	DownloadLast  int64  `json:"downloadLast"`
	FavoritePages int    `json:"favoritePages"`
	Removals      int    `json:"removals"`
	Previews      int    `json:"previews"`
	Day           string `json:"day"`
	Today         int    `json:"today"`
	Start         int64  `json:"start"`
	Posts         int    `json:"posts"`
	Assets        int    `json:"assets"`
	Pages         int    `json:"pages"`
	Last          int64  `json:"last"`
	LastPost      string `json:"lastPost"`
}
type Budget struct {
	Limits
	Usage Usage `json:"usage"`
}

func (s *Store) Budget(ctx context.Context, id string) (Budget, error) {
	b := Budget{Limits: Limits{Pages: 2, DownloadSeconds: 1, FavoritePages: 2, Posts: 10, Assets: 30, Daily: 100, Minutes: 30, Seconds: 3}}
	var policy, usage string
	err := s.db.QueryRowContext(ctx, "SELECT policy,usage FROM account_budget WHERE account_id=?", id).Scan(&policy, &usage)
	if err != nil && err != sql.ErrNoRows {
		return b, err
	}
	if err == nil {
		if err = json.Unmarshal([]byte(policy), &b.Limits); err != nil {
			return b, err
		}
		if err = json.Unmarshal([]byte(usage), &b.Usage); err != nil {
			return b, err
		}
	}
	if b.DownloadMinutes == 0 {
		b.DownloadMinutes = b.Minutes
	}
	u := &b.Usage
	// Existing accounts used a single window. Carry forward outstanding usage.
	if u.DownloadStart == 0 && u.Assets > 0 {
		u.DownloadStart, u.DownloadLast = u.Start, u.Last
	}
	now := time.Now()
	if now.Unix() >= u.Start+int64(b.Minutes*60) {
		u.Start, u.Pages, u.FavoritePages, u.Removals, u.Previews = 0, 0, 0, 0, 0
	}
	if now.Unix() >= u.DownloadStart+int64(b.DownloadMinutes*60) {
		u.DownloadStart, u.Posts, u.Assets, u.LastPost = 0, 0, 0, ""
	}
	if day := now.Format(time.DateOnly); day != b.Usage.Day {
		b.Usage.Day = day
		b.Usage.Today = 0
	}
	return b, nil
}

func (s *Store) SetLimits(ctx context.Context, id string, l Limits) error {
	if l.FavoritePages == 0 || l.Pages == 0 || l.DownloadMinutes == 0 || l.DownloadSeconds == 0 {
		b, err := s.Budget(ctx, id)
		if err != nil {
			return err
		}
		if l.FavoritePages == 0 {
			l.FavoritePages = b.FavoritePages
		}
		if l.Pages == 0 {
			l.Pages = b.Pages
		}
		if l.DownloadMinutes == 0 {
			l.DownloadMinutes = b.DownloadMinutes
		}
		if l.DownloadSeconds == 0 {
			l.DownloadSeconds = b.DownloadSeconds
		}
	}
	if l.Pages < 1 || l.Pages > 20 || l.DownloadMinutes < 1 || l.DownloadMinutes > 1440 || l.DownloadSeconds < 1 || l.DownloadSeconds > 120 || l.FavoritePages < 1 || l.FavoritePages > 20 || l.Posts < 1 || l.Posts > 100 || l.Assets < 1 || l.Assets > 300 || l.Daily < 1 || l.Daily > 2000 || l.Minutes < 1 || l.Minutes > 1440 || l.Seconds < 1 || l.Seconds > 120 {
		return NewError(ErrCodeInvalidArgument, 400, false, "account", "limits", "频率参数超出允许范围", nil)
	}
	p, _ := json.Marshal(l)
	_, err := s.db.ExecContext(ctx, `INSERT INTO account_budget VALUES(?,?,'{}') ON CONFLICT(account_id) DO UPDATE SET policy=excluded.policy`, id, string(p))
	if err == nil {
		// Reevaluate a quota wait with the new policy. Preserve platform cooldowns.
		_, err = s.db.ExecContext(ctx, "UPDATE jobs SET due_at=? WHERE account_id=? AND state='waiting' AND error_code IN ('budget_wait','download_wait')", nowISO(), id)
	}
	return err
}

// Reserve before contacting a remote service. All workers hold the account lock.
// An interrupted attempt counts, even if no bytes were received.
func (s *Store) Reserve(ctx context.Context, id, operation string) (int, error) {
	return s.reserve(ctx, id, operation, false)
}

// ReserveDownload spaces file starts independently. The returned interval is
// for platform API requests made inside extractors, not an extra file delay.
func (s *Store) ReserveDownload(ctx context.Context, id, post string) (int, error) {
	return s.reserve(ctx, id, post, true)
}

func (s *Store) reserve(ctx context.Context, id, post string, download bool) (int, error) {
	for {
		b, err := s.Budget(ctx, id)
		if err != nil {
			return 0, err
		}
		u := b.Usage
		now := time.Now()
		start, last, minutes, seconds, code := &u.Start, &u.Last, b.Minutes, b.Seconds, "budget_wait"
		if download {
			start, last, minutes, seconds, code = &u.DownloadStart, &u.DownloadLast, b.DownloadMinutes, b.DownloadSeconds, "download_wait"
		}
		if *start == 0 {
			*start = now.Unix()
		}
		next := time.Unix(*start+int64(minutes*60), 0)
		wait := func(t time.Time, reason string) (int, error) {
			e := NewError(code, 429, true, "account", "wait", reason, nil)
			e.RetryAt = t.UTC().Format(time.RFC3339)
			return 0, e
		}
		switch {
		case download:
			if u.Today >= b.Daily {
				return wait(time.Date(now.Year(), now.Month(), now.Day()+1, 0, 0, 0, 0, now.Location()), "已达每日附件额度")
			}
			if u.Assets >= b.Assets || u.Posts >= b.Posts && post != u.LastPost {
				return wait(next, "已达本批下载额度")
			}
			if post != u.LastPost {
				u.Posts++
				u.LastPost = post
			}
			u.Assets++
			u.Today++
		case post == CollectFavorites:
			if u.FavoritePages >= b.FavoritePages {
				return wait(next, "本批收藏页数已用完")
			}
			u.FavoritePages++
		case post == RemoveFavorite:
			if u.Removals >= removalLimit {
				return wait(next, "本批取消收藏次数已用完")
			}
			u.Removals++
		case post == PreviewAsset:
			if u.Previews >= previewLimit {
				return wait(next, "本批预览额度已用完")
			}
			u.Previews++
		case post == CollectPosts:
			if u.Pages >= b.Pages {
				return wait(next, "本批作品列表采集额度已用完")
			}
			u.Pages++
		case post == FetchDetail:
			// Respect the platform request interval without consuming a list page.
		default:
			return 0, NewError(ErrCodeInvalidArgument, 400, false, "account", "limits", "未知采集操作", nil)
		}
		if delay := time.Until(time.UnixMilli(*last).Add(time.Duration(seconds) * time.Second)); delay > 0 {
			// Queue turns must not hold the account lock while waiting for a request interval.
			// Detail fetches belong to an in-flight download and keep their reservation.
			if download || post == CollectPosts || post == CollectFavorites {
				code = "interval_wait"
				return wait(now.Add(delay).Add(time.Second-time.Nanosecond), "等待账号请求间隔")
			}
			select {
			case <-ctx.Done():
				return 0, ctx.Err()
			case <-time.After(delay):
				continue
			}
		}
		*last = now.UnixMilli()
		p, _ := json.Marshal(b.Limits)
		v, _ := json.Marshal(u)
		_, err = s.db.ExecContext(ctx, `INSERT INTO account_budget VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE SET usage=excluded.usage`, id, string(p), string(v))
		return b.Seconds, err
	}
}

// Checkpoint contains no credentials or signed URLs. Pending IDs resolve via the asset store.
type Checkpoint struct {
	// Terminal outcomes on the current post must survive a yield between attachments.
	Unavailable     map[string]bool `json:",omitempty"`
	Denied          map[string]bool `json:",omitempty"`
	RecordOnly      bool            `json:",omitempty"`
	Enqueued        int             `json:",omitempty"`
	LatestFavorites bool            `json:",omitempty"`
	OlderFavorites  bool            `json:",omitempty"`
	StartedAt       string          `json:",omitempty"`
	HistoryDownload bool            `json:",omitempty"`
	SeenPages       []string        `json:",omitempty"`
	// The subscription's Root remains a rule snapshot. Destinations never edit that rule.
	Destinations                                    map[string]string `json:",omitempty"`
	Generation                                      int64             `json:",omitempty"`
	AllFavorites                                    bool
	FavoriteCursor                                  string   `json:",omitempty"`
	FavoriteHistory                                 []string `json:",omitempty"`
	Cursor                                          int
	Selected                                        map[string][]string
	Browse                                          bool
	From, Until                                     string
	Next                                            int
	Pending                                         []string
	Overlap, Anchors                                []string
	End, Uncertain, VisibleEnd                      bool
	Oldest                                          string
	Scanned, Completed, Downloaded, Skipped, Failed int
	Resumed                                         int64
	Restricted                                      int
	CheckAccess                                     bool
	SingleBatch                                     bool
	Source, Root, Mode                              string
	Images, Videos                                  bool
}

func (s *Store) SaveCheckpoint(ctx context.Context, id string, c Checkpoint) error {
	raw, err := json.Marshal(c)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `INSERT INTO transfers VALUES(?,?) ON CONFLICT(job_id) DO UPDATE SET checkpoint=excluded.checkpoint`, id, string(raw))
	return err
}
func (s *Store) Checkpoint(ctx context.Context, id string) (Checkpoint, error) {
	var c Checkpoint
	var raw string
	err := s.db.QueryRowContext(ctx, "SELECT checkpoint FROM transfers WHERE job_id=?", id).Scan(&raw)
	if err == nil {
		err = json.Unmarshal([]byte(raw), &c)
	}
	return c, err
}
func (s *Store) Claim(ctx context.Context, id string) bool {
	r, err := s.db.ExecContext(ctx, `UPDATE jobs SET state='running',updated_at=? WHERE id=? AND state IN ('queued','waiting') AND due_at<=?
 AND NOT EXISTS (SELECT 1 FROM jobs busy JOIN transfers t ON t.job_id=busy.id WHERE busy.account_id=jobs.account_id AND busy.state='running')`, nowISO(), id, nowISO())
	if err != nil {
		return false
	}
	n, _ := r.RowsAffected()
	return n == 1
}
func (s *Store) DueTransfers(ctx context.Context) ([]string, error) {
	// Promote overdue background work to avoid starvation under continuous manual use.
	rows, err := s.db.QueryContext(ctx, `WITH ready AS (
	SELECT id,account_id,due_at,CASE
	 WHEN due_at<=? THEN 0
	 WHEN kind IN ('download_post','download_selection','download_favorites','sync_incremental') OR business_key LIKE '%:latest' THEN 1
	 WHEN kind='browse' OR (kind='download_auto' AND coalesce(json_extract(CASE WHEN json_valid(checkpoint) THEN checkpoint ELSE '{}' END,'$.HistoryDownload'),0)=0) THEN 2
	 ELSE 3 END AS priority
	FROM jobs JOIN transfers ON job_id=id WHERE state IN ('waiting','queued') AND due_at<=?
	AND NOT EXISTS(SELECT 1 FROM jobs busy JOIN transfers t ON t.job_id=busy.id WHERE busy.account_id=jobs.account_id AND busy.state='running'))
	SELECT id FROM (SELECT *,row_number() OVER(PARTITION BY account_id ORDER BY priority,due_at,id) AS turn FROM ready)
	WHERE turn=1 ORDER BY priority,due_at LIMIT 50`, time.Now().UTC().Add(-2*time.Minute).Format(time.RFC3339), nowISO())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func (s *Store) Transition(ctx context.Context, id, from, to, due, summary, code string) error {
	if due == "" {
		due = nowISO()
	}
	res, err := s.db.ExecContext(ctx, `UPDATE jobs SET state=?,due_at=?,summary=?,error_code=?,error_message='',updated_at=? WHERE id=? AND state=?`, to, due, summary, code, nowISO(), id, from)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n != 1 {
		return NewError(ErrCodeRequestConflict, 409, true, "job", "refresh", "任务状态已变化，请刷新", nil)
	}
	return nil
}
func (s *Store) ActiveTransfer(ctx context.Context, key string) string {
	var id string
	_ = s.db.QueryRowContext(ctx, `SELECT id FROM jobs WHERE business_key=? AND state IN ('queued','running','waiting','paused')`, key).Scan(&id)
	return id
}
func (s *Store) RecoverTransfers(ctx context.Context) {
	_, _ = s.db.ExecContext(ctx, `UPDATE jobs SET state='waiting',due_at=?,summary='中断后等待续传' WHERE state IN ('running','queued') AND id IN (SELECT job_id FROM transfers)`, nowISO())
}
