package core

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"strings"
)

// A selection spanning several authors is validated before any job is committed.
type Selection struct {
	Sub          Subscription
	Pending      []string
	Assets       map[string][]string
	Destinations map[string]string
	Generation   int64
}

func (s *Store) QueueSelections(ctx context.Context, groups map[string]*Selection, favorite, operation, requestID string, body []byte) ([]Job, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var jobs []Job
	var batchID string
	for _, g := range groups {
		sub := g.Sub
		c := Checkpoint{Generation: g.Generation, Destinations: g.Destinations, Source: sub.SourceID, Root: sub.RootID, Mode: sub.Mode, Images: sub.IncludeImages, Videos: sub.IncludeVideos, Pending: g.Pending, Selected: g.Assets, End: true}
		raw, _ := json.Marshal(g.Assets)
		key := "transfer:selection:" + sub.ID + ":" + makeID("", string(raw))
		kind, summary := "download_selection", "等待下载所选作品"
		if favorite != "" {
			key, kind, summary = "transfer:download_favorites:"+favorite, "download_favorites", "等待下载收藏"
		}
		var live bool
		if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM jobs WHERE business_key=? AND state IN ('queued','running','waiting','paused'))", key).Scan(&live); err != nil {
			return nil, err
		}
		if live {
			return nil, NewError(ErrCodeRequestConflict, 409, false, "selection", "jobs", "相同选择已在任务列表中", nil)
		}
		for _, postID := range g.Pending {
			var available bool
			err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM posts WHERE id=? AND (root_id='' OR root_id=?)
				AND `+activeJobExpr+`=''
				AND EXISTS(SELECT 1 FROM accounts WHERE id=? AND generation=?)
				AND ((?='' AND EXISTS(SELECT 1 FROM subscriptions WHERE id=? AND revision=? AND state='active'))
				OR EXISTS(SELECT 1 FROM favorites WHERE account_id=? AND post_id=posts.id AND removed=0)))`,
				postID, g.Destinations[postID], sub.AccountID, g.Generation, favorite, sub.ID, sub.Revision, favorite).Scan(&available)
			if err != nil {
				return nil, err
			}
			if !available {
				return nil, NewError(ErrCodeRequestConflict, 409, false, "selection", "refresh", "来源、位置或任务已变更，请重新核对", nil)
			}
		}
		job, e := insertTransfer(ctx, tx, Job{BatchID: batchID, Kind: kind, BusinessKey: key, AccountID: sub.AccountID, SubscriptionID: sub.ID, Summary: summary}, &c)
		if e != nil {
			return nil, e
		}
		batchID = job.BatchID
		jobs = append(jobs, job)
	}
	if requestID != "" {
		var ids []string
		for _, j := range jobs {
			ids = append(ids, j.ID)
		}
		if err := saveBatchReceipt(ctx, tx, operation, requestID, body, strings.Join(ids, ",")); err != nil {
			return nil, err
		}
	}
	return jobs, tx.Commit()
}

func saveBatchReceipt(ctx context.Context, tx *sql.Tx, operation, requestID string, body []byte, ref string) error {
	sum := sha256.Sum256(body)
	res, e := tx.ExecContext(ctx, "INSERT OR IGNORE INTO requests VALUES(?,?,?,?,?)", operation, requestID, hex.EncodeToString(sum[:]), ref, nowISO())
	if e != nil {
		return e
	}
	if n, e := res.RowsAffected(); e != nil || n != 1 {
		return NewError(ErrCodeRequestConflict, 409, false, "selection", "jobs", "请求已经提交，请查看任务", e)
	}
	return nil
}

func (s *Store) AttachArchive(ctx context.Context, p Post, root string) (Post, error) {
	dir := AllocatePostRelDir(p.Platform, p.AuthorName, p.AuthorUID, p.PublishedAt, p.RemotePostID)
	_, e := s.db.ExecContext(ctx, "UPDATE posts SET root_id=?,archive_rel_dir=?,manifest_state='partial' WHERE id=? AND root_id=''", root, dir, p.ID)
	if e != nil {
		return Post{}, e
	}
	return s.GetPost(ctx, p.ID)
}

type PageBoundary struct {
	IDs    []string
	Cursor int
}

func (s *Store) BrowsePosition(ctx context.Context, id string) (int, PageBoundary, error) {
	var pos int
	var overlap string
	err := s.db.QueryRowContext(ctx, "SELECT position,overlap FROM browse_progress WHERE subscription_id=?", id).Scan(&pos, &overlap)
	if err == sql.ErrNoRows {
		return 1, PageBoundary{}, nil
	}
	if err != nil {
		return 0, PageBoundary{}, err
	}
	var boundary PageBoundary
	if len(overlap) > 0 && overlap[0] == '[' {
		err = json.Unmarshal([]byte(overlap), &boundary.IDs)
	} else {
		err = json.Unmarshal([]byte(overlap), &boundary)
	}
	return pos, boundary, err
}

// Preserve the last actual file write independently of feed refreshes and repairs.
// Legacy rows with no timestamp sort after known writes.
const archiveSchema = `
CREATE TABLE IF NOT EXISTS archive_status (
 post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
 saved_at TEXT NOT NULL DEFAULT '', issue TEXT NOT NULL DEFAULT ''
);
CREATE TRIGGER IF NOT EXISTS remember_saved_asset AFTER UPDATE OF state ON assets
WHEN NEW.state='done' AND OLD.state!='done'
BEGIN
 INSERT INTO archive_status(post_id,saved_at,issue)
 VALUES(NEW.post_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'),'manifest')
 ON CONFLICT(post_id) DO UPDATE SET saved_at=excluded.saved_at,issue='manifest';
END;
CREATE TABLE IF NOT EXISTS job_posts (
 job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
 post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
 PRIMARY KEY(job_id,post_id)
);
CREATE INDEX IF NOT EXISTS job_posts_reverse ON job_posts(post_id,job_id);
`

func (s *Store) indexPastJobs() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	result, err := tx.Exec("INSERT OR IGNORE INTO meta(key,value) VALUES ('job_posts_v1','1')")
	if err != nil {
		return err
	}
	if n, e := result.RowsAffected(); e != nil || n == 0 {
		return e
	}
	_, err = tx.Exec(`INSERT OR IGNORE INTO job_posts
 SELECT j.id,p.id FROM jobs j JOIN posts p ON p.id=j.post_id
 UNION ALL SELECT t.job_id,p.id FROM transfers t,json_each(CASE WHEN json_valid(t.checkpoint) THEN t.checkpoint ELSE '{}' END,'$.Selected') x JOIN posts p ON p.id=x.key
 UNION ALL SELECT t.job_id,p.id FROM transfers t,json_each(CASE WHEN json_valid(t.checkpoint) THEN t.checkpoint ELSE '{}' END,'$.Pending') x JOIN posts p ON p.id=x.value`)
	if err != nil {
		return err
	}
	return tx.Commit()
}

type PostFilter struct {
	BatchID                                                         string
	Stable                                                          bool
	Opened                                                          string
	SourceID, State, Keyword, Before, RootID, Platform, Kind, JobID string
	Archive                                                         bool
	Limit                                                           int
}

// Only pending work blocks a new selection. A sync may also link posts it merely discovered.
const activeJobExpr = `COALESCE((SELECT j.id FROM job_posts l JOIN jobs j ON j.id=l.job_id
 WHERE l.post_id=posts.id AND j.state IN ('running','queued','waiting','paused','blocked')
 AND EXISTS(SELECT 1 FROM transfers t,json_each(CASE WHEN json_valid(t.checkpoint) THEN t.checkpoint ELSE '{}' END,'$.Pending') x
 WHERE t.job_id=j.id AND x.value=posts.id)
 ORDER BY j.updated_at DESC LIMIT 1),'')`

const hasSaved = "EXISTS(SELECT 1 FROM assets WHERE post_id=posts.id AND state='done')"
const allSaved = hasSaved + " AND NOT EXISTS(SELECT 1 FROM assets WHERE post_id=posts.id AND state!='done')"
const issueExpr = `COALESCE((SELECT issue FROM archive_status WHERE post_id=posts.id),
 CASE WHEN manifest_state!='complete' AND ((` + allSaved + `) OR (substr(root_id,1,4)='lib_' AND manifest_revision>0)) THEN 'unknown' ELSE '' END)`
