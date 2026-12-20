package core

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"time"
)

// A work is editable. Each confirmed plan stores its own frozen copy of the selected version.
type PublicationWork struct {
	ID        string          `json:"id"`
	Revision  int             `json:"revision"`
	Name      string          `json:"name"`
	Targets   []PublishTarget `json:"targets"`
	UpdatedAt time.Time       `json:"updatedAt"`
}

func (s *Store) SaveWork(ctx context.Context, w PublicationWork) (PublicationWork, error) {
	w.Revision++
	w.UpdatedAt = time.Now().UTC()
	data, err := json.Marshal(w)
	if err != nil {
		return w, err
	}
	q := "UPDATE publication_works SET revision=?,updated=?,payload=? WHERE id=? AND revision=?"
	args := []any{w.Revision, w.UpdatedAt.UnixMilli(), string(data), w.ID, w.Revision - 1}
	if w.Revision == 1 {
		q = "INSERT OR IGNORE INTO publication_works(revision,updated,payload,id) VALUES(?,?,?,?)"
		args = args[:4]
	}
	res, err := s.db.ExecContext(ctx, q, args...)
	if err != nil {
		return w, err
	}
	if n, err := res.RowsAffected(); err != nil {
		return w, err
	} else if n != 1 {
		var raw string
		var stored PublicationWork
		if s.db.QueryRowContext(ctx, "SELECT payload FROM publication_works WHERE id=? AND revision=?", w.ID, w.Revision).Scan(&raw) == nil && json.Unmarshal([]byte(raw), &stored) == nil && stored.Name == w.Name && reflect.DeepEqual(stored.Targets, w.Targets) {
			return stored, nil
		}
		return w, publicationConflict()
	}
	return w, nil
}

func (s *Store) ListWorks(ctx context.Context) ([]PublicationWork, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT payload FROM publication_works ORDER BY updated DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	works := []PublicationWork{}
	for rows.Next() {
		var data string
		if err := rows.Scan(&data); err != nil {
			return nil, err
		}
		var w PublicationWork
		if err := json.Unmarshal([]byte(data), &w); err != nil {
			return nil, err
		}
		works = append(works, w)
	}
	return works, rows.Err()
}

type PublisherIdentity struct {
	UID       string `json:"uid,omitempty"`
	Avatar    string `json:"avatar,omitempty"`
	Platform  string `json:"platform"`
	Alias     string `json:"alias"`
	Nickname  string `json:"nickname"`
	State     string `json:"state"`
	Checked   string `json:"checked"`
	Preferred bool   `json:"preferred"`
}

func (s *Store) Publishers(ctx context.Context) ([]PublisherIdentity, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT platform,alias,nickname,state,checked,preferred FROM publisher_identities ORDER BY platform,preferred DESC,alias")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []PublisherIdentity{}
	for rows.Next() {
		var a PublisherIdentity
		if err := rows.Scan(&a.Platform, &a.Alias, &a.Nickname, &a.State, &a.Checked, &a.Preferred); err != nil {
			return nil, err
		}
		result = append(result, a)
	}
	return result, rows.Err()
}

func (s *Store) SavePublisher(ctx context.Context, platform, alias, nickname, state string) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO publisher_identities(platform,alias,nickname,state,checked,preferred)
 VALUES(?,?,?,?,?,?='ready' AND NOT EXISTS(SELECT 1 FROM publisher_identities WHERE platform=? AND preferred=1))
 ON CONFLICT(platform,alias) DO UPDATE SET state=excluded.state,checked=excluded.checked,
 nickname=CASE WHEN excluded.nickname='' AND excluded.state!='ready' THEN nickname ELSE excluded.nickname END,
 preferred=MAX(preferred,excluded.preferred)`, platform, alias, nickname, state, nowISO(), state, platform)
	return err
}
func (s *Store) PreferPublisher(ctx context.Context, platform, alias string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "UPDATE publisher_identities SET preferred=0 WHERE platform=?", platform); err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, "UPDATE publisher_identities SET preferred=1 WHERE platform=? AND alias=? AND state='ready'", platform, alias)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return publicationConflict()
	}
	return tx.Commit()
}

// Fetch only rows whose revision the workbench does not already hold.
// Neither table supports deletion. A new engine connection starts a fresh cache.
func (s *Store) PublicationChanges(ctx context.Context, works bool, known map[string]int) ([]json.RawMessage, error) {
	table, order := "publication_targets", "due,id"
	if works {
		table, order = "publication_works", "updated DESC,id"
	}
	data, e := json.Marshal(known)
	if e != nil {
		return nil, e
	}
	rows, e := s.db.QueryContext(ctx, "WITH known AS MATERIALIZED (SELECT key,value FROM json_each(?)) SELECT json_remove(p.payload,'$.session','$.loginDigest') FROM "+table+" p LEFT JOIN known k ON k.key=p.id WHERE k.value IS NULL OR k.value<>p.revision ORDER BY "+order+" LIMIT 41", string(data))
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	result := []json.RawMessage{}
	for rows.Next() {
		var raw string
		if e := rows.Scan(&raw); e != nil {
			return nil, e
		}
		result = append(result, json.RawMessage(raw))
	}
	return result, rows.Err()
}

func (s *Store) PendingPublisherPlans(ctx context.Context) (map[string][]string, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT json_extract(payload,'$.platform'),json_extract(payload,'$.alias'),json_extract(payload,'$.name') FROM publication_targets WHERE state IN ('ready','preparing','queued') AND json_extract(payload,'$.mode')!='manual' ORDER BY due")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[string][]string{}
	for rows.Next() {
		var platform, alias, name string
		if e := rows.Scan(&platform, &alias, &name); e != nil {
			return nil, e
		}
		key := platform + "/" + strings.ToLower(alias)
		result[key] = append(result[key], name)
	}
	return result, rows.Err()
}
