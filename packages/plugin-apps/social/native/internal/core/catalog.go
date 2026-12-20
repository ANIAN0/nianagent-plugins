package core

import (
	"context"
	"database/sql"
	"encoding/json"
)

// A selection spanning several authors is validated before any job is committed.
type Selection struct {
	Sub     Subscription
	Pending []string
	Assets  map[string][]string
}

func (s *Store) QueueSelections(ctx context.Context, groups map[string]*Selection) ([]Job, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var jobs []Job
	for _, g := range groups {
		sub := g.Sub
		c := Checkpoint{Source: sub.SourceID, Root: sub.RootID, Mode: sub.Mode, Images: sub.IncludeImages, Videos: sub.IncludeVideos, Pending: g.Pending, Selected: g.Assets, End: true}
		raw, _ := json.Marshal(g.Assets)
		key := "transfer:selection:" + sub.ID + ":" + makeID("", string(raw))
		var live bool
		if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM jobs WHERE business_key=? AND state IN ('queued','running','waiting','paused'))", key).Scan(&live); err != nil {
			return nil, err
		}
		if live {
			return nil, NewError(ErrCodeRequestConflict, 409, false, "selection", "jobs", "相同选择已在任务列表中", nil)
		}
		job, e := insertTransfer(ctx, tx, Job{Kind: "download_selection", BusinessKey: key, AccountID: sub.AccountID, SubscriptionID: sub.ID, Summary: "等待下载所选作品"}, &c)
		if e != nil {
			return nil, e
		}
		jobs = append(jobs, job)
	}
	return jobs, tx.Commit()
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
func (s *Store) SaveBrowsePosition(ctx context.Context, id string, next int, page PageBoundary) error {
	b, err := json.Marshal(page)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, "INSERT INTO browse_progress VALUES(?,?,?) ON CONFLICT(subscription_id) DO UPDATE SET position=excluded.position,overlap=excluded.overlap", id, next, string(b))
	return err
}
