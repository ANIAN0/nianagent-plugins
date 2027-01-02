package core

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"time"
)

// Membership is immutable. A pre-upgrade job with no record is a singleton.
// Only child job states are authoritative, including while a discovery page commits.
const batchSchema = `
CREATE TABLE IF NOT EXISTS job_batches(
 job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 batch_id TEXT NOT NULL REFERENCES jobs(id),
 offline_since TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS batch_members ON job_batches(batch_id,job_id);
INSERT OR IGNORE INTO job_batches(job_id,batch_id,offline_since)
 SELECT j.id,j.id,CASE WHEN j.error_code='root_offline' THEN j.updated_at ELSE '' END
 FROM jobs j JOIN transfers t ON t.job_id=j.id WHERE NOT EXISTS(SELECT 1 FROM job_batches m WHERE m.job_id=j.id);
CREATE TRIGGER IF NOT EXISTS track_offline AFTER UPDATE OF error_code ON jobs
WHEN NEW.error_code!=OLD.error_code
BEGIN
 UPDATE job_batches SET offline_since=CASE WHEN NEW.error_code='root_offline' THEN NEW.updated_at ELSE '' END WHERE job_id=NEW.id;
END;
-- A cancelled overdue check must not be recreated at the next scheduler tick.
CREATE TRIGGER IF NOT EXISTS skip_cancelled_check AFTER UPDATE OF state ON jobs
WHEN NEW.kind='sync_incremental' AND NEW.state='cancelled' AND OLD.state IN ('queued','running','paused','waiting')
BEGIN
 UPDATE subscriptions SET next_run_at=strftime('%Y-%m-%dT%H:%M:%SZ',NEW.updated_at,'+'||max(15,interval_min)||' minutes')
 WHERE id=NEW.subscription_id AND account_id=NEW.account_id AND state='active' AND next_run_at!='' AND next_run_at<=NEW.updated_at;
END;
CREATE VIEW IF NOT EXISTS batch_jobs AS
 SELECT j.*,coalesce(m.batch_id,j.id) AS batch_id,coalesce(m.offline_since,'') AS offline_since
 FROM jobs j LEFT JOIN job_batches m ON j.id=m.job_id;
`

const OfflineAttentionAfter = 15 * time.Minute
const offlineAttention = "state='waiting' AND error_code='root_offline' AND offline_since!='' AND offline_since<=?"

func offlineCutoff() string { return time.Now().UTC().Add(-OfflineAttentionAfter).Format(time.RFC3339) }

type Batch struct {
	Initial        bool   `json:"initial,omitempty"`
	Managed        bool   `json:"managed"`
	ID             string `json:"id"`
	Kind           string `json:"kind"`
	CreatedAt      string `json:"createdAt"`
	UpdatedAt      string `json:"updatedAt"`
	DueAt          string `json:"dueAt,omitempty"`
	AccountID      string `json:"accountId,omitempty"`
	Accounts       int    `json:"accounts"`
	SubscriptionID string `json:"subscriptionId,omitempty"`
	RootID         string `json:"rootId,omitempty"`
	From           string `json:"from,omitempty"`
	Until          string `json:"until,omitempty"`
	RecordOnly     bool   `json:"recordOnly,omitempty"`
	Latest         bool   `json:"latest,omitempty"`
	Bucket         string `json:"bucket"`
	Total          int    `json:"total"`
	Running        int    `json:"running"`
	Waiting        int    `json:"waiting"`
	Paused         int    `json:"paused"`
	Blocked        int    `json:"blocked"`
	Partial        int    `json:"partial"`
	Completed      int    `json:"completed"`
	Cancelled      int    `json:"cancelled"`
	Posts          int    `json:"posts"`
	SavedPosts     int    `json:"savedPosts"`
	Downloaded     int    `json:"downloaded"`
}

type BatchPage struct {
	Batches []Batch        `json:"batches"`
	Counts  map[string]int `json:"counts"`
}

// Filter the membership first, then count the complete operation, never only one page of jobs.
func (s *Store) Batches(ctx context.Context, filter, post, sub, account, batch string, limit, offset int) (BatchPage, error) {
	out := BatchPage{Batches: []Batch{}, Counts: map[string]int{"all": 0, "attention": 0, "active": 0, "done": 0}}
	args := []any{offlineCutoff()}
	scope := ""
	if post != "" || sub != "" || account != "" || batch != "" {
		scope = ` WHERE batch_id IN (SELECT batch_id FROM batch_jobs WHERE (?='' OR subscription_id=?) AND (?='' OR account_id=?)
 AND (?='' OR id IN (SELECT job_id FROM job_posts WHERE post_id=?)) AND (?='' OR batch_id=?))`
		args = append(args, sub, sub, account, account, post, post, batch, batch)
	}
	base := `WITH groupset AS (SELECT batch_id, max(updated_at) updated,
 CASE WHEN max(state IN ('blocked','failed','partial') OR (` + offlineAttention + `)) THEN 'attention'
 WHEN max(state IN ('queued','running','waiting','paused')) THEN 'active' ELSE 'done' END bucket,
 count(*) total,sum(state IN ('queued','running')) running,sum(state='waiting') waiting,sum(state='paused') paused,
 sum(state IN ('failed','blocked')) blocked,sum(state='partial') partial,sum(state='succeeded') completed,sum(state='cancelled') cancelled,
 coalesce(min(CASE WHEN state='waiting' THEN due_at END),'') due,
 count(distinct account_id) accounts,CASE WHEN count(distinct account_id)=1 THEN min(account_id) ELSE '' END account,
 CASE WHEN count(distinct subscription_id)=1 THEN min(subscription_id) ELSE '' END sub
 FROM batch_jobs` + scope + ` GROUP BY batch_id)`
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, base+" SELECT bucket,count(*) FROM groupset GROUP BY bucket", args...)
	if err != nil {
		return out, err
	}
	for rows.Next() {
		var key string
		var n int
		if err = rows.Scan(&key, &n); err != nil {
			rows.Close()
			return out, err
		}
		out.Counts[key] = n
		out.Counts["all"] += n
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return out, err
	}
	rows, err = tx.QueryContext(ctx, base+`, page AS (
 SELECT * FROM groupset WHERE (?='all' OR bucket=?) ORDER BY bucket='done',updated DESC,batch_id LIMIT ? OFFSET ?
 ), members AS (
 SELECT j.id,j.batch_id,j.kind,CASE WHEN json_valid(t.checkpoint) THEN t.checkpoint ELSE '{}' END cp
 FROM page p JOIN batch_jobs j ON j.batch_id=p.batch_id LEFT JOIN transfers t ON t.job_id=j.id
 ), content AS (
 SELECT m.batch_id,count(distinct l.post_id) posts,count(distinct CASE WHEN EXISTS(SELECT 1 FROM assets WHERE post_id=l.post_id AND state='done') THEN l.post_id END) saved
 FROM members m JOIN job_posts l ON m.id=l.job_id GROUP BY m.batch_id
 ), totals AS (
 SELECT batch_id,sum(coalesce(json_extract(cp,'$.Downloaded'),0)) downloads,
 max(CASE WHEN kind='sync_backfill' THEN cp END) history FROM members GROUP BY batch_id
 ), locations AS (
 SELECT m.batch_id,CASE WHEN count(distinct d.value)=1 THEN min(d.value) ELSE '' END root
 FROM members m JOIN json_each(m.cp,'$.Destinations') d GROUP BY m.batch_id
 )
 SELECT p.batch_id,j.kind,j.created_at,p.updated,p.due,p.account,p.accounts,p.sub,p.bucket,p.total,p.running,p.waiting,p.paused,p.blocked,p.partial,p.completed,p.cancelled,
 coalesce(c.posts,0),coalesce(c.saved,0),t.downloads,coalesce(t.history,m.cp),coalesce(loc.root,''),t.history IS NOT NULL AND j.kind='sync_incremental',EXISTS(SELECT 1 FROM transfers WHERE job_id=p.batch_id)
 FROM page p JOIN jobs j ON j.id=p.batch_id JOIN members m ON m.id=p.batch_id JOIN totals t ON t.batch_id=p.batch_id
 LEFT JOIN locations loc ON loc.batch_id=p.batch_id LEFT JOIN content c ON c.batch_id=p.batch_id ORDER BY p.bucket='done',p.updated DESC,p.batch_id`, append(args, filter, filter, limit, offset)...)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var b Batch
		var raw string
		if err = rows.Scan(&b.ID, &b.Kind, &b.CreatedAt, &b.UpdatedAt, &b.DueAt, &b.AccountID, &b.Accounts, &b.SubscriptionID, &b.Bucket, &b.Total, &b.Running, &b.Waiting, &b.Paused, &b.Blocked, &b.Partial, &b.Completed, &b.Cancelled, &b.Posts, &b.SavedPosts, &b.Downloaded, &raw, &b.RootID, &b.Initial, &b.Managed); err != nil {
			return out, err
		}
		var cp Checkpoint
		if json.Unmarshal([]byte(raw), &cp) == nil {
			b.From, b.Until = cp.From, cp.Until
			b.RecordOnly = cp.RecordOnly || cp.Browse || !b.Initial && b.Kind == "sync_incremental" && cp.Mode == SubModeRecord
			b.Latest = cp.LatestFavorites
			if b.Total == 1 && cp.Destinations == nil && b.SubscriptionID != "" && !b.RecordOnly {
				b.RootID = cp.Root
			}
		}
		out.Batches = append(out.Batches, b)
	}
	if err = rows.Err(); err != nil {
		return out, err
	}
	return out, tx.Commit()
}

// The update and membership lookup share a write transaction with respect to page commits.
// A running discovery either commits its children first or observes the stopped parent.
func (s *Store) StopBatch(ctx context.Context, id string, cancel bool) ([]string, error) {
	state, summary := "paused", "整批暂停，保留进度"
	eligible := "('queued','running','waiting')"
	if cancel {
		state, summary = "cancelled", "整批取消，保留原件"
		eligible = "('queued','running','waiting','paused','blocked','failed')"
	}
	rows, err := s.db.QueryContext(ctx, `UPDATE jobs SET state=?,summary=?,updated_at=? WHERE id IN
 (SELECT j.id FROM batch_jobs j JOIN transfers t ON j.id=t.job_id WHERE j.batch_id=?) AND state IN `+eligible+" RETURNING id", state, summary, nowISO(), id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var key string
		if err = rows.Scan(&key); err != nil {
			return nil, err
		}
		ids = append(ids, key)
	}
	return ids, rows.Err()
}

type RecoveryJob struct {
	Invalid bool
	Job
	Checkpoint   Checkpoint
	Raw          string
	Generation   int64
	OfflineSince string
}

func (s *Store) RecoveryJobs(ctx context.Context, batch, job string, includePaused bool) ([]RecoveryJob, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT j.id,j.batch_id,j.kind,j.business_key,j.account_id,j.subscription_id,j.state,j.error_code,j.summary,j.due_at,t.checkpoint,a.generation,j.offline_since
 FROM batch_jobs j JOIN transfers t ON t.job_id=j.id JOIN accounts a ON a.id=j.account_id
 WHERE (?='' OR j.batch_id=?) AND (?='' OR j.id=?) AND (j.state IN ('failed','blocked') OR (? AND j.state='paused') OR (j.state='waiting' AND j.error_code='root_offline'))
 ORDER BY j.id`, batch, batch, job, job, includePaused)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []RecoveryJob
	for rows.Next() {
		var j RecoveryJob
		if err = rows.Scan(&j.ID, &j.BatchID, &j.Kind, &j.BusinessKey, &j.AccountID, &j.SubscriptionID, &j.State, &j.ErrorCode, &j.Summary, &j.DueAt, &j.Raw, &j.Generation, &j.OfflineSince); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(j.Raw), &j.Checkpoint); err != nil {
			j.Invalid = true
		}
		out = append(out, j)
	}
	return out, rows.Err()
}

func (s *Store) ResumeChecked(ctx context.Context, j RecoveryJob, revision int64, finished bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	raw, err := json.Marshal(j.Checkpoint)
	if err != nil {
		return err
	}
	now := nowISO()
	code := ""
	state, due, msg := "queued", now, "已核对，等待继续"
	if j.State == "paused" && j.DueAt > now && j.ErrorCode != ErrCodeRootOffline {
		state, due, code = "waiting", j.DueAt, j.ErrorCode
	}
	if finished {
		state, msg = "succeeded", "已在本地修复归档"
		if j.Checkpoint.Failed > 0 || j.Checkpoint.Uncertain {
			state = "partial"
		}
	}
	result, err := tx.ExecContext(ctx, `UPDATE jobs SET state=?,due_at=?,summary=?,updated_at=?,error_code=?,error_message='' WHERE id=? AND state=? AND error_code=?
 AND EXISTS(SELECT 1 FROM transfers WHERE job_id=jobs.id AND checkpoint=?)
 AND (? OR (EXISTS(SELECT 1 FROM accounts WHERE id=jobs.account_id AND generation=? AND state IN ('ready','rate_limited') AND blocked_until<=?)
 AND (subscription_id='' OR EXISTS(SELECT 1 FROM subscriptions WHERE id=jobs.subscription_id AND revision=? AND state='active'))))
 AND NOT EXISTS(SELECT 1 FROM jobs other WHERE other.id!=jobs.id AND other.business_key=jobs.business_key AND other.state IN ('queued','running','waiting','paused'))`,
		state, due, msg, now, code, j.ID, j.State, j.ErrorCode, j.Raw, finished, j.Generation, now, revision)
	if err != nil {
		return err
	}
	if n, e := result.RowsAffected(); e != nil || n != 1 {
		return NewError(ErrCodeRequestConflict, 409, false, "job", "refresh", "任务、账号或规则已变化，请刷新", e)
	}
	if _, err = tx.ExecContext(ctx, "UPDATE transfers SET checkpoint=? WHERE job_id=?", string(raw), j.ID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) QueueFavoriteBatch(ctx context.Context, accounts []Account, req string, body []byte) ([]string, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var ids []string
	batch := ""
	for _, a := range accounts {
		key := "transfer:sync_favorites:" + a.ID
		var ok bool
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM accounts WHERE id=? AND generation=? AND state IN ('ready','rate_limited') AND blocked_until<=?) AND NOT EXISTS(SELECT 1 FROM jobs WHERE business_key=? AND state IN ('queued','running','waiting','paused'))`, a.ID, a.Generation, nowISO(), key).Scan(&ok); err != nil {
			return nil, err
		}
		if !ok {
			return nil, NewError(ErrCodeRequestConflict, 409, false, "favorites", "refresh", "收藏任务或登录身份已变化，请重新选择账号", nil)
		}
		j, e := insertTransfer(ctx, tx, Job{BatchID: batch, Kind: "sync_favorites", AccountID: a.ID, BusinessKey: key, Summary: "等待同步全部历史收藏"}, &Checkpoint{Next: 1, Generation: a.Generation, Images: true, Videos: true, AllFavorites: true})
		if e != nil {
			return nil, e
		}
		ids = append(ids, j.ID)
		batch = j.BatchID
	}
	if req != "" {
		if err = saveBatchReceipt(ctx, tx, "favorites_batch", req, body, strings.Join(ids, ",")); err != nil {
			return nil, err
		}
	}
	return ids, tx.Commit()
}
