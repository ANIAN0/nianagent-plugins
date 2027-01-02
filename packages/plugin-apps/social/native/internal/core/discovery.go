package core

import (
	"context"
	"database/sql"
	"encoding/json"
	"strconv"
)

const discoverySchema = `
CREATE TABLE IF NOT EXISTS feed_entries (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, post_id TEXT NOT NULL UNIQUE REFERENCES posts(id) ON DELETE CASCADE,
 discovered_at TEXT NOT NULL, origin TEXT NOT NULL, opened TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS feed_opened ON feed_entries(opened, seq);
INSERT OR IGNORE INTO feed_entries(post_id,discovered_at,origin,opened)
 SELECT id,'','legacy','-' FROM posts WHERE NOT EXISTS(SELECT 1 FROM meta WHERE key='feed_seeded')
 AND NOT EXISTS(SELECT 1 FROM favorite_only WHERE post_id=posts.id);
INSERT OR IGNORE INTO meta(key,value) VALUES('feed_seeded','1');
CREATE TABLE IF NOT EXISTS favorite_history (
 account_id TEXT PRIMARY KEY REFERENCES accounts(id), cursor TEXT NOT NULL, fingerprints TEXT NOT NULL, updated_at TEXT NOT NULL
);
`

// Discovery is the normalized input to a page commit. No platform calls or file IO inside the transaction.
type Discovery struct {
	Source      Source
	Post        Post
	Assets      []Asset
	Favorite    *FavoriteRef
	Fresh, Save bool
}

func (s *Store) NewFeed(ctx context.Context, source string) (count int, through int64, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT count(*),coalesce(max(seq),0) FROM feed_entries f JOIN posts p ON p.id=f.post_id
 WHERE f.opened='' AND (?='' OR p.source_id=?)`, source, source).Scan(&count, &through)
	return
}

// Assign a stable list to this click. Newer arrivals stay unseen even while the user pages through it.
func (s *Store) OpenFeed(ctx context.Context, source string, through int64) (string, error) {
	key := makeID("feed_", source+":"+strconv.FormatInt(through, 10))
	_, err := s.db.ExecContext(ctx, `UPDATE feed_entries SET opened=? WHERE opened='' AND seq<=?
 AND (?='' OR post_id IN (SELECT id FROM posts WHERE source_id=?))`, key, through, source, source)
	return key, err
}

func (s *Store) CommitPage(ctx context.Context, j Job, sub Subscription, page *Checkpoint, items []Discovery, boundary *PageBoundary) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var current bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM jobs j JOIN accounts a ON j.account_id=a.id
 WHERE j.id=? AND j.state='running' AND a.generation=?
 AND (j.subscription_id='' OR EXISTS(SELECT 1 FROM subscriptions WHERE id=j.subscription_id AND state='active' AND revision=?)))`, j.ID, page.Generation, sub.Revision).Scan(&current)
	if err != nil {
		return err
	}
	if !current {
		return NewError(ErrCodeRequestConflict, 409, false, "job", "refresh", "任务、账号或订阅已变更，本页未提交", nil)
	}
	// A previously blocked job can be retried after a newer job advanced the same list.
	// Compare against the persisted checkpoint, before replacing it with this page.
	if page.Browse || (j.Kind == "sync_favorites" && !page.LatestFavorites) {
		var previous, saved int
		query := `SELECT coalesce(json_extract(t.checkpoint,'$.Next'),1),coalesce(b.position,1)
			FROM transfers t LEFT JOIN browse_progress b ON b.subscription_id=? WHERE t.job_id=?`
		key := sub.ID
		if !page.Browse {
			query = `SELECT coalesce(json_extract(t.checkpoint,'$.Next'),1),coalesce(f.next,1)
				FROM transfers t LEFT JOIN favorite_pages f ON f.account_id=? WHERE t.job_id=?`
			key = j.AccountID
		}
		if err = tx.QueryRowContext(ctx, query, key, j.ID).Scan(&previous, &saved); err != nil {
			return err
		}
		if previous > 1 && previous != saved {
			return NewError(ErrCodeRequestConflict, 409, false, "job", "refresh", "续读位置已变更，请从列表重新加载", nil)
		}
	}
	now := nowISO()
	groups := make(map[string]*Checkpoint)
	for _, item := range items {
		if item.Favorite != nil {
			src, e := upsertSource(ctx, tx, item.Source.Platform, item.Source.RemoteUID, item.Source.ProfileURL, "", "")
			if e != nil {
				return e
			}
			item.Post.SourceID = src.ID
		}
		p, e := upsertPost(ctx, tx, item.Post, item.Assets, item.Favorite)
		if e != nil {
			return e
		}
		if _, e = tx.ExecContext(ctx, "INSERT OR IGNORE INTO job_posts VALUES(?,?)", j.ID, p.ID); e != nil {
			return e
		}
		if item.Favorite != nil {
			continue
		}
		opened := "-"
		if item.Fresh {
			opened = ""
		}
		if _, e = tx.ExecContext(ctx, `INSERT OR IGNORE INTO feed_entries(post_id,discovered_at,origin,opened) VALUES(?,?,?,?)`, p.ID, now, j.Kind, opened); e != nil {
			return e
		}
		if !item.Save {
			continue
		}
		root, ids, e := automaticAssets(ctx, tx, j, p, page)
		if e != nil {
			return e
		}
		if len(ids) == 0 {
			page.Skipped++
			continue
		}
		child := groups[root]
		if child == nil {
			child = &Checkpoint{Source: page.Source, Root: page.Root, Mode: page.Mode, Images: page.Images, Videos: page.Videos,
				SingleBatch: page.SingleBatch, HistoryDownload: j.Kind == "sync_backfill", Generation: page.Generation,
				End: true, Selected: map[string][]string{}, Destinations: map[string]string{}}
			groups[root] = child
		}
		if _, exists := child.Selected[p.ID]; exists {
			continue
		}
		child.Pending = append(child.Pending, p.ID)
		child.Selected[p.ID] = ids
		child.Destinations[p.ID] = root
		page.Enqueued++
	}
	for root, c := range groups {
		key := "transfer:download_auto:" + j.ID + ":" + strconv.Itoa(page.Scanned) + ":" + root
		if _, err = insertTransfer(ctx, tx, Job{BatchID: j.BatchID, Kind: "download_auto", BusinessKey: key, SubscriptionID: sub.ID, AccountID: j.AccountID, Summary: "等待保存已发现的作品"}, c); err != nil {
			return err
		}
	}
	if j.Kind == "sync_favorites" {
		if err = finishFavorites(ctx, tx, j, *page); err != nil {
			return err
		}
	} else if boundary != nil {
		raw, e := json.Marshal(boundary)
		if e != nil {
			return e
		}
		stmt := "INSERT INTO browse_progress VALUES(?,?,?) ON CONFLICT(subscription_id) DO UPDATE SET position=excluded.position,overlap=excluded.overlap"
		if !page.Browse {
			stmt += " WHERE browse_progress.position=1"
		}
		if _, err = tx.ExecContext(ctx, stmt, sub.ID, page.Next, string(raw)); err != nil {
			return err
		}
	}
	raw, err := json.Marshal(page)
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE transfers SET checkpoint=? WHERE job_id=?", string(raw), j.ID); err != nil {
		return err
	}
	return tx.Commit()
}

// Bind only eligible asset versions, keeping manual choices and existing work intact.
func automaticAssets(ctx context.Context, tx *sql.Tx, owner Job, p Post, page *Checkpoint) (string, []string, error) {
	var root string
	if err := tx.QueryRowContext(ctx, "SELECT root_id FROM posts WHERE id=?", p.ID).Scan(&root); err != nil {
		return "", nil, err
	}
	if root == "" {
		root = page.Root
	}
	if root == "" {
		return "", nil, NewError(ErrCodeRequestConflict, 409, false, "subscription", "refresh", "缺少自动保存位置", nil)
	}
	rows, err := tx.QueryContext(ctx, `SELECT a.id FROM assets a WHERE a.post_id=? AND a.state NOT IN ('done','supporter_only')
 AND ((a.kind='video' AND ?) OR (a.kind!='video' AND ?))
 AND NOT EXISTS(SELECT 1 FROM job_posts l JOIN jobs j ON j.id=l.job_id JOIN transfers t ON t.job_id=j.id
  WHERE l.post_id=a.post_id AND j.subscription_id=? AND j.account_id=? AND j.state IN ('running','queued','waiting','paused','blocked')
  AND json_valid(t.checkpoint)
  AND coalesce(json_extract(t.checkpoint,'$.Generation'),?)=?
  AND EXISTS(SELECT 1 FROM json_each(t.checkpoint,'$.Pending') x WHERE x.value=a.post_id)
  AND (json_type(t.checkpoint,'$.Selected')='null' OR EXISTS(
   SELECT 1 FROM json_each(t.checkpoint,'$.Selected.'||a.post_id) y WHERE y.value=a.id)))
 ORDER BY a.sort_order,a.id`, p.ID, page.Videos, page.Images, owner.SubscriptionID, owner.AccountID, page.Generation, page.Generation)
	if err != nil {
		return "", nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return "", nil, err
		}
		ids = append(ids, id)
	}
	return root, ids, rows.Err()
}
