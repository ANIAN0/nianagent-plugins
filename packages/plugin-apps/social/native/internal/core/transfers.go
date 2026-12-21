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

type Limits struct {
	FavoritePages int `json:"favoritePages"`
	Posts         int `json:"posts"`
	Assets        int `json:"assets"`
	Daily         int `json:"daily"`
	Minutes       int `json:"minutes"`
	Seconds       int `json:"seconds"`
}
type Usage struct {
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
	b := Budget{Limits: Limits{FavoritePages: 2, Posts: 10, Assets: 30, Daily: 100, Minutes: 30, Seconds: 3}}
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
	now := time.Now()
	if now.Unix() >= b.Usage.Start+int64(b.Minutes*60) {
		b.Usage = Usage{Today: b.Usage.Today, Day: b.Usage.Day, Last: b.Usage.Last}
	}
	if day := now.Format(time.DateOnly); day != b.Usage.Day {
		b.Usage.Day = day
		b.Usage.Today = 0
	}
	return b, nil
}

func (s *Store) SetLimits(ctx context.Context, id string, l Limits) error {
	if l.FavoritePages == 0 {
		b, err := s.Budget(ctx, id)
		if err != nil {
			return err
		}
		l.FavoritePages = b.FavoritePages
	}
	if l.FavoritePages < 1 || l.FavoritePages > 20 || l.Posts < 1 || l.Posts > 100 || l.Assets < 1 || l.Assets > 300 || l.Daily < 1 || l.Daily > 2000 || l.Minutes < 1 || l.Minutes > 1440 || l.Seconds < 1 || l.Seconds > 120 {
		return NewError(ErrCodeInvalidArgument, 400, false, "account", "limits", "频率参数超出允许范围", nil)
	}
	p, _ := json.Marshal(l)
	_, err := s.db.ExecContext(ctx, `INSERT INTO account_budget VALUES(?,?,'{}') ON CONFLICT(account_id) DO UPDATE SET policy=excluded.policy`, id, string(p))
	if err == nil {
		// Reevaluate a quota wait with the new policy. Preserve platform cooldowns.
		_, err = s.db.ExecContext(ctx, "UPDATE jobs SET due_at=? WHERE account_id=? AND kind='sync_favorites' AND state='waiting' AND error_code='budget_wait'", nowISO(), id)
	}
	return err
}

// Reserve before contacting a remote service. All workers hold the account lock.
// An interrupted attempt counts, even if no bytes were received.
func (s *Store) Reserve(ctx context.Context, id, post string) (int, error) {
	for {
		b, err := s.Budget(ctx, id)
		if err != nil {
			return 0, err
		}
		u := b.Usage
		now := time.Now()
		if u.Start == 0 {
			u.Start = now.Unix()
		}
		next := time.Unix(u.Start+int64(b.Minutes*60), 0)
		wait := func(t time.Time, reason string) (int, error) {
			e := NewError("budget_wait", 429, true, "account", "wait", reason, nil)
			e.RetryAt = t.UTC().Format(time.RFC3339)
			return 0, e
		}
		if post == "@favorites" {
			if u.FavoritePages >= b.FavoritePages {
				return wait(next, "本批收藏页数已用完")
			}
		} else if post == "@remove" {
			if u.Removals >= b.Posts {
				return wait(next, "本批取消收藏次数已用完")
			}
		} else if post == "@preview" {
			if u.Previews >= b.Assets {
				return wait(next, "本批预览额度已用完")
			}
		} else if u.Today >= b.Daily {
			return wait(time.Date(now.Year(), now.Month(), now.Day()+1, 0, 0, 0, 0, now.Location()), "已达每日附件额度")
		}
		if post != "@favorites" && post != "@remove" && post != "@preview" && (u.Assets >= b.Assets || (u.Posts >= b.Posts && post != u.LastPost) || (post == "" && u.Pages >= 2)) {
			return wait(next, "已达本批额度")
		}
		if delay := time.Until(time.UnixMilli(u.Last).Add(time.Duration(b.Seconds) * time.Second)); delay > 0 {
			select {
			case <-ctx.Done():
				return 0, ctx.Err()
			case <-time.After(delay):
				continue
			}
		}
		if post == "@favorites" {
			u.FavoritePages++
		} else if post == "@remove" {
			u.Removals++
		} else if post == "@preview" {
			u.Previews++
		} else if post == "" {
			u.Pages++
		} else {
			if post != u.LastPost {
				u.Posts++
				u.LastPost = post
			}
			u.Assets++
			u.Today++
		}
		u.Last = now.UnixMilli()
		p, _ := json.Marshal(b.Limits)
		v, _ := json.Marshal(u)
		_, err = s.db.ExecContext(ctx, `INSERT INTO account_budget VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE SET usage=excluded.usage`, id, string(p), string(v))
		return b.Seconds, err
	}
}

// Checkpoint contains no credentials or signed URLs. Pending IDs resolve via the asset store.
type Checkpoint struct {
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
	End, Uncertain                                  bool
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
	r, err := s.db.ExecContext(ctx, `UPDATE jobs SET state='running',updated_at=? WHERE id=? AND state IN ('queued','waiting') AND due_at<=?`, nowISO(), id, nowISO())
	if err != nil {
		return false
	}
	n, _ := r.RowsAffected()
	return n == 1
}
func (s *Store) DueTransfers(ctx context.Context) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id FROM jobs JOIN transfers ON job_id=id WHERE state IN ('waiting','queued') AND due_at<=? ORDER BY kind='sync_backfill',due_at LIMIT 50`, nowISO())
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
