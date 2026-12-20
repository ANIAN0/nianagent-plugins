package core

import (
	"context"
	"database/sql"
	"encoding/json"
)

const favoriteSchema = `
CREATE TABLE IF NOT EXISTS favorites(
 account_id TEXT NOT NULL REFERENCES accounts(id),post_id TEXT NOT NULL REFERENCES posts(id),
 position INTEGER NOT NULL,removed INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(account_id,post_id)
);
CREATE INDEX IF NOT EXISTS favorite_order ON favorites(account_id,removed,position);
CREATE TABLE IF NOT EXISTS favorite_only(post_id TEXT PRIMARY KEY REFERENCES posts(id));
CREATE TABLE IF NOT EXISTS favorite_pages(account_id TEXT PRIMARY KEY REFERENCES accounts(id),next INTEGER NOT NULL,synced TEXT NOT NULL);
`

type FavoriteRef struct {
	Account  string
	Position int
}
type FavoritePage struct {
	Posts  []Post `json:"posts"`
	Next   int    `json:"next"`
	Synced string `json:"synced"`
	More   bool   `json:"more"`
	Total  int    `json:"total"`
}

func (s *Store) FavoritePosition(ctx context.Context, id string) (int, string, error) {
	var next int
	var at string
	e := s.db.QueryRowContext(ctx, "SELECT next,synced FROM favorite_pages WHERE account_id=?", id).Scan(&next, &at)
	if e == sql.ErrNoRows {
		return 1, "", nil
	}
	return next, at, e
}

// Posts are idempotent. Advance both cursors only after the entire page was persisted.
func (s *Store) FinishFavorites(ctx context.Context, j Job, c Checkpoint) error {
	raw, e := json.Marshal(c)
	if e != nil {
		return e
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	res, e := tx.ExecContext(ctx, "UPDATE transfers SET checkpoint=? WHERE job_id=? AND EXISTS(SELECT 1 FROM jobs WHERE id=? AND state='running')", string(raw), j.ID, j.ID)
	if e != nil {
		return e
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return context.Canceled
	}
	if _, e = tx.ExecContext(ctx, "INSERT INTO favorite_pages VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE SET next=excluded.next,synced=excluded.synced", j.AccountID, c.Next, nowISO()); e != nil {
		return e
	}
	return tx.Commit()
}
func (s *Store) HasFavorite(ctx context.Context, id, post string) (bool, error) {
	var yes bool
	e := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM favorites WHERE account_id=? AND post_id=? AND removed=0)", id, post).Scan(&yes)
	return yes, e
}
func (s *Store) RemoveFavorite(ctx context.Context, id, post string) error {
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	if _, e = tx.ExecContext(ctx, "UPDATE favorites SET removed=1 WHERE account_id=? AND post_id=?", id, post); e != nil {
		return e
	}
	// Offset-based remote lists shift after removing a bookmark. Revisit the boundary.
	if _, e = tx.ExecContext(ctx, "UPDATE favorite_pages SET next=max(1,next-1) WHERE account_id=? AND next>0", id); e != nil {
		return e
	}
	return tx.Commit()
}
func (s *Store) Favorites(ctx context.Context, id, filter string, offset int) (FavoritePage, error) {
	page := FavoritePage{Posts: []Post{}}
	var err error
	page.Next, page.Synced, err = s.FavoritePosition(ctx, id)
	if err != nil {
		return page, err
	}
	where := " FROM favorites f JOIN posts p ON f.post_id=p.id WHERE f.account_id=? AND f.removed=0"
	switch filter {
	case "pending":
		where += " AND EXISTS(SELECT 1 FROM assets WHERE post_id=p.id) AND (p.manifest_state!='complete' OR EXISTS(SELECT 1 FROM assets WHERE post_id=p.id AND state!='done'))"
	case "done":
		where += " AND p.manifest_state='complete' AND EXISTS(SELECT 1 FROM assets WHERE post_id=p.id) AND NOT EXISTS(SELECT 1 FROM assets WHERE post_id=p.id AND state!='done')"
	case "removed":
		where = " FROM favorites f JOIN posts p ON f.post_id=p.id WHERE f.account_id=? AND f.removed=1"
	}
	if err = s.db.QueryRowContext(ctx, "SELECT COUNT(*)"+where, id).Scan(&page.Total); err != nil {
		return page, err
	}
	rows, err := s.db.QueryContext(ctx, "SELECT f.post_id"+where+" ORDER BY f.position,f.rowid DESC LIMIT 20 OFFSET ?", id, offset)
	if err != nil {
		return page, err
	}
	var ids []string
	for rows.Next() {
		var key string
		if err = rows.Scan(&key); err != nil {
			rows.Close()
			return page, err
		}
		ids = append(ids, key)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return page, err
	}
	for _, key := range ids {
		p, e := s.GetPost(ctx, key)
		if e != nil {
			return page, e
		}
		page.Posts = append(page.Posts, p)
	}
	page.More = offset+len(ids) < page.Total
	return page, nil
}

// A scheduled list sync still needs the engine between batches.
func (s *Store) WaitingFavorites(ctx context.Context) (int, error) {
	var n int
	e := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM jobs WHERE kind='sync_favorites' AND state IN ('queued','waiting')").Scan(&n)
	return n, e
}
