package core

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
)

// Each row freezes one target. Siblings share a plan ID but advance independently.
const publicationSchema = `
CREATE TABLE IF NOT EXISTS publication_plans (
 id TEXT PRIMARY KEY, digest TEXT NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS publication_targets (
 id TEXT PRIMARY KEY, plan TEXT NOT NULL REFERENCES publication_plans(id),
 revision INTEGER NOT NULL, state TEXT NOT NULL, due INTEGER NOT NULL, payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS publication_due ON publication_targets(state,due);
CREATE TABLE IF NOT EXISTS publication_works (
 id TEXT PRIMARY KEY, revision INTEGER NOT NULL, updated INTEGER NOT NULL, payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS publisher_identities (
 platform TEXT NOT NULL, alias TEXT NOT NULL COLLATE NOCASE, nickname TEXT NOT NULL,
 state TEXT NOT NULL, checked TEXT NOT NULL, preferred INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(platform,alias)
);
CREATE UNIQUE INDEX IF NOT EXISTS publisher_default ON publisher_identities(platform) WHERE preferred=1;
`

type PublishTarget struct {
	Platform  string    `json:"platform"`
	Alias     string    `json:"alias"`
	Kind      string    `json:"kind"`
	Mode      string    `json:"mode"`
	Intent    string    `json:"intent"`
	Title     string    `json:"title"`
	Body      string    `json:"body"`
	Tags      string    `json:"tags"`
	RootID    string    `json:"rootId"`
	Files     []string  `json:"files"`
	Cover     string    `json:"cover"`
	Author    string    `json:"author"`
	Digest    string    `json:"digest"`
	PublishAt time.Time `json:"publishAt"`
	Immediate bool      `json:"immediate,omitempty"`
}

type PublicationEvent struct {
	At      time.Time `json:"at"`
	State   string    `json:"state"`
	Message string    `json:"message"`
}

type Publication struct {
	PublisherUID string `json:"publisherUid,omitempty"`
	LoginDigest  string `json:"loginDigest,omitempty"`
	PublishTarget
	WorkID       string             `json:"workId,omitempty"`
	WorkRevision int                `json:"workRevision,omitempty"`
	StartedAt    *time.Time         `json:"startedAt,omitempty"`
	Receipt      string             `json:"receipt,omitempty"`
	Evidence     string             `json:"evidence,omitempty"`
	CheckAt      *time.Time         `json:"checkAt,omitempty"`
	Checks       int                `json:"checks,omitempty"`
	ID           string             `json:"id"`
	PlanID       string             `json:"planId"`
	Name         string             `json:"name"`
	Revision     int                `json:"revision"`
	State        string             `json:"state"`
	Fingerprint  string             `json:"fingerprint"`
	Session      string             `json:"session,omitempty"`
	Link         string             `json:"link,omitempty"`
	PublishedAt  *time.Time         `json:"publishedAt,omitempty"`
	Events       []PublicationEvent `json:"events"`
}

func (p *Publication) Transition(state, msg string) {
	p.State = state
	p.Events = append(p.Events, PublicationEvent{time.Now().UTC(), state, msg})
	p.Revision++
}

func publicationConflict() error {
	return NewError(ErrCodeRevisionConflict, 409, false, "publishing", "refresh", "计划已变化，请刷新后核对", nil)
}

func (s *Store) ExistingPlan(ctx context.Context, id, digest string) (bool, error) {
	var stored string
	err := s.db.QueryRowContext(ctx, "SELECT digest FROM publication_plans WHERE id=?", id).Scan(&stored)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if stored != digest {
		return false, publicationConflict()
	}
	return true, nil
}

func (p Publication) due() int64 {
	if p.CheckAt != nil && (p.State == "verifying" || p.State == "scheduled_remote") {
		return p.CheckAt.Unix()
	}
	if p.Mode == "local" && p.State == "queued" {
		return p.PublishAt.Add(-2 * time.Minute).Unix()
	}
	if p.Mode == "native" && p.State == "queued" {
		return 0
	}
	return p.PublishAt.Unix()
}

type publicationReader interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func priorDeliveries(ctx context.Context, db publicationReader, workID string, items []Publication) ([]string, error) {
	ids := []string{}
	if workID == "" {
		return ids, nil
	}
	rows, err := db.QueryContext(ctx, `SELECT id,json_extract(payload,'$.platform'),json_extract(payload,'$.alias')
 FROM publication_targets WHERE json_extract(payload,'$.workId')=? AND state NOT IN ('cancelled','rejected','checked','prepared') ORDER BY id`, workID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, platform, alias string
		if err := rows.Scan(&id, &platform, &alias); err != nil {
			return nil, err
		}
		for _, p := range items {
			if p.Platform == platform && strings.EqualFold(p.Alias, alias) {
				ids = append(ids, id)
				break
			}
		}
	}
	return ids, rows.Err()
}
func (s *Store) PriorDeliveries(ctx context.Context, workID string, items []Publication) ([]string, error) {
	return priorDeliveries(ctx, s.db, workID, items)
}

func (s *Store) CreatePublications(ctx context.Context, id, name, digest string, items []Publication, prior []string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var existing string
	err = tx.QueryRowContext(ctx, "SELECT digest FROM publication_plans WHERE id=?", id).Scan(&existing)
	if err == nil {
		if existing != digest {
			return publicationConflict()
		}
		return nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if len(items) > 0 && items[0].WorkID != "" {
		var revision int
		err = tx.QueryRowContext(ctx, "SELECT revision FROM publication_works WHERE id=?", items[0].WorkID).Scan(&revision)
		if errors.Is(err, sql.ErrNoRows) {
			return publicationConflict()
		}
		if err != nil {
			return err
		}
		if revision != items[0].WorkRevision {
			return publicationConflict()
		}
		current, err := priorDeliveries(ctx, tx, items[0].WorkID, items)
		if err != nil {
			return err
		}
		if !slices.Equal(current, prior) {
			return publicationConflict()
		}
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO publication_plans VALUES(?,?,?,?)", id, digest, name, time.Now().UnixMilli()); err != nil {
		return err
	}
	for _, p := range items {
		data, err := json.Marshal(p)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "INSERT INTO publication_targets VALUES(?,?,?,?,?,?)", p.ID, id, p.Revision, p.State, p.due(), string(data)); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// A worker must win this compare-and-swap before performing any external write.
func (s *Store) AdvancePublication(ctx context.Context, p *Publication, state, msg string) error {
	next := *p
	next.Transition(state, msg)
	data, err := json.Marshal(next)
	if err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx, "UPDATE publication_targets SET revision=?,state=?,due=?,payload=? WHERE id=? AND revision=?", next.Revision, state, next.due(), string(data), p.ID, p.Revision)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n != 1 {
		return publicationConflict()
	}
	*p = next
	return nil
}

func (s *Store) Publications(ctx context.Context, id string, dueOnly bool) ([]Publication, error) {
	q := "SELECT payload FROM publication_targets"
	var args []any
	if id != "" {
		q += " WHERE id=?"
		args = append(args, id)
	}
	if dueOnly {
		q += " WHERE state IN ('running','awaiting_qr','preparing') OR (state IN ('queued','ready','verifying','scheduled_remote') AND due<=?)"
		args = append(args, time.Now().Unix())
	}
	rows, err := s.db.QueryContext(ctx, q+" ORDER BY due,id", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []Publication{}
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		var p Publication
		if err := json.Unmarshal([]byte(raw), &p); err != nil {
			return nil, err
		}
		items = append(items, p)
	}
	return items, rows.Err()
}

// Rehydrate outstanding notices without replaying delivery actions.
func (s *Store) PendingPublicationNotices(ctx context.Context) ([]Publication, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT payload FROM publication_targets WHERE state IN ('manual','failed','missed','needs_review','submitted','prepared','awaiting_qr') ORDER BY due DESC,id LIMIT 128")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []Publication
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		var p Publication
		if err := json.Unmarshal([]byte(raw), &p); err != nil {
			return nil, err
		}
		items = append(items, p)
	}
	return items, rows.Err()
}

func (s *Store) PublicationAttention(ctx context.Context) (int, error) {
	var count int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM publication_targets
 WHERE state IN ('manual','failed','missed','needs_review','submitted','prepared','awaiting_qr')
 OR (state='scheduled_remote' AND due<=?)`, time.Now().Unix()).Scan(&count)
	return count, err
}
