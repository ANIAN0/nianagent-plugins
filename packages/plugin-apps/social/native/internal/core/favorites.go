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

// Refreshing the head can seed the first continuation, never rewind an existing one.
func finishFavorites(ctx context.Context, tx *sql.Tx, j Job, c Checkpoint) error {
	now := nowISO()
	var exists bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM favorite_pages WHERE account_id=?)", j.AccountID).Scan(&exists); err != nil {
		return err
	}
	if c.LatestFavorites && exists {
		_, err := tx.ExecContext(ctx, "UPDATE favorite_pages SET synced=? WHERE account_id=?", now, j.AccountID)
		return err
	}
	var latest string
	if c.LatestFavorites || c.AllFavorites && c.Completed <= 1 || !exists {
		latest = now
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO favorite_pages VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE SET next=excluded.next,
 synced=CASE WHEN excluded.synced!='' THEN excluded.synced ELSE favorite_pages.synced END`, j.AccountID, c.Next, latest); err != nil {
		return err
	}
	hashes, err := json.Marshal(c.FavoriteHistory)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO favorite_history VALUES(?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET
 cursor=excluded.cursor,fingerprints=excluded.fingerprints,updated_at=excluded.updated_at`, j.AccountID, c.FavoriteCursor, string(hashes), now)
	return err
}

func (s *Store) LoadFavoriteHistory(ctx context.Context, id string, c *Checkpoint) error {
	var hashes string
	err := s.db.QueryRowContext(ctx, `SELECT next,coalesce(cursor,''),coalesce(fingerprints,'[]') FROM favorite_pages LEFT JOIN favorite_history USING(account_id) WHERE account_id=?`, id).Scan(&c.Next, &c.FavoriteCursor, &hashes)
	if err == sql.ErrNoRows {
		c.Next = 1
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal([]byte(hashes), &c.FavoriteHistory)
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
	if _, e = tx.ExecContext(ctx, "DELETE FROM favorite_history WHERE account_id=?", id); e != nil {
		return e
	}
	return tx.Commit()
}
func (s *Store) Favorites(ctx context.Context, id, filter string, offset int, keyword string) (FavoritePage, error) {
	page := FavoritePage{Posts: []Post{}}
	var err error
	page.Next, page.Synced, err = s.FavoritePosition(ctx, id)
	if err != nil {
		return page, err
	}
	where := " FROM favorites f JOIN posts p ON f.post_id=p.id WHERE f.account_id=? AND f.removed=0"
	switch filter {
	case "remaining":
		where += " AND EXISTS(SELECT 1 FROM assets WHERE post_id=p.id AND state!='done')"
	case "saved":
		where += " AND EXISTS(SELECT 1 FROM assets WHERE post_id=p.id AND state='done') AND NOT EXISTS(SELECT 1 FROM assets WHERE post_id=p.id AND state!='done')"
	case "pending":
		where += " AND EXISTS(SELECT 1 FROM assets WHERE post_id=p.id) AND (p.manifest_state!='complete' OR EXISTS(SELECT 1 FROM assets WHERE post_id=p.id AND state!='done'))"
	case "done":
		where += " AND p.manifest_state='complete' AND EXISTS(SELECT 1 FROM assets WHERE post_id=p.id) AND NOT EXISTS(SELECT 1 FROM assets WHERE post_id=p.id AND state!='done')"
	case "removed":
		where = " FROM favorites f JOIN posts p ON f.post_id=p.id WHERE f.account_id=? AND f.removed=1"
	}
	args := []any{id}
	if keyword != "" {
		like := "%" + keyword + "%"
		where += " AND (p.title LIKE ? OR p.text LIKE ? OR p.author_name LIKE ? OR p.remote_post_id LIKE ?)"
		args = append(args, like, like, like, like)
	}
	if err = s.db.QueryRowContext(ctx, "SELECT COUNT(*)"+where, args...).Scan(&page.Total); err != nil {
		return page, err
	}
	rows, err := s.db.QueryContext(ctx, "SELECT f.post_id"+where+" ORDER BY f.position,f.rowid DESC LIMIT 20 OFFSET ?", append(args, offset)...)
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

// Keep the scoped engine alive between scheduled turns.
func (s *Store) WaitingTransfers(ctx context.Context) (int, error) {
	var n int
	e := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM jobs JOIN transfers ON job_id=id WHERE state IN ('queued','waiting')").Scan(&n)
	return n, e
}

func (s *Store) FavoriteAccounts(ctx context.Context, postID string) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT account_id FROM favorites WHERE post_id=? AND removed=0", postID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if e := rows.Scan(&id); e != nil {
			return nil, e
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}
