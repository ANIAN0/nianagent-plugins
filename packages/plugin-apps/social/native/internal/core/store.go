package core

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// Store manages social.sqlite under the plugin's private data directory.
// Never stores media binaries or plaintext session cookies.
type Store struct {
	dataDir string
	db      *sql.DB
}

func OpenStore(dataDir string) (*Store, error) {
	if strings.TrimSpace(dataDir) == "" {
		return nil, NewError(ErrCodeInvalidArgument, 400, false, "config", "set_data_dir", "缺少数据目录", nil)
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, NewError(ErrCodeInternal, 500, false, "storage", "check_permission", "无法创建数据目录", err)
	}
	dbPath := filepath.Join(dataDir, "social.sqlite")
	db, err := sql.Open("sqlite", dbPath+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(ON)")
	if err != nil {
		return nil, NewError(ErrCodeInternal, 500, false, "storage", "check_disk", "无法打开 social.sqlite", err)
	}
	db.SetMaxOpenConns(1)
	s := &Store{dataDir: dataDir, db: db}
	if err := s.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}

func (s *Store) DataDir() string { return s.dataDir }

func (s *Store) migrate() error {
	const schema = `
CREATE TABLE IF NOT EXISTS meta (
	key   TEXT PRIMARY KEY,
	value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
	id               TEXT PRIMARY KEY,
	platform         TEXT NOT NULL,
	login_uid        TEXT NOT NULL,
	display_name     TEXT NOT NULL DEFAULT '',
	generation       INTEGER NOT NULL DEFAULT 1,
	state            TEXT NOT NULL,
	last_verified_at TEXT NOT NULL DEFAULT '',
	blocked_until    TEXT NOT NULL DEFAULT '',
	last_error       TEXT NOT NULL DEFAULT '',
	created_at       TEXT NOT NULL,
	updated_at       TEXT NOT NULL,
	UNIQUE(platform, login_uid)
);

CREATE TABLE IF NOT EXISTS credentials (
	account_id TEXT NOT NULL,
	generation INTEGER NOT NULL,
	blob       BLOB NOT NULL,
	created_at TEXT NOT NULL,
	PRIMARY KEY(account_id, generation),
	FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sources (
	id          TEXT PRIMARY KEY,
	platform    TEXT NOT NULL,
	remote_uid  TEXT NOT NULL,
	profile_url TEXT NOT NULL,
	name        TEXT NOT NULL DEFAULT '',
	avatar_url  TEXT NOT NULL DEFAULT '',
	updated_at  TEXT NOT NULL,
	UNIQUE(platform, remote_uid)
);

CREATE TABLE IF NOT EXISTS roots (
	id         TEXT PRIMARY KEY,
	path       TEXT NOT NULL UNIQUE,
	name       TEXT NOT NULL,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subscriptions (
	id              TEXT PRIMARY KEY,
	source_id       TEXT NOT NULL,
	account_id      TEXT NOT NULL,
	root_id         TEXT NOT NULL DEFAULT '',
	mode            TEXT NOT NULL,
	state           TEXT NOT NULL,
	revision        INTEGER NOT NULL DEFAULT 1,
	interval_min    INTEGER NOT NULL DEFAULT 1440,
	history_scope   TEXT NOT NULL DEFAULT 'from_now',
	recent_days     INTEGER NOT NULL DEFAULT 0,
	include_images  INTEGER NOT NULL DEFAULT 1,
	include_videos  INTEGER NOT NULL DEFAULT 1,
	baseline_at     TEXT NOT NULL DEFAULT '',
	covered_at      TEXT NOT NULL DEFAULT '',
	last_attempt_at TEXT NOT NULL DEFAULT '',
	last_success_at TEXT NOT NULL DEFAULT '',
	next_run_at     TEXT NOT NULL DEFAULT '',
	coverage_gap    TEXT NOT NULL DEFAULT '',
	anchor_json     TEXT NOT NULL DEFAULT '[]',
	created_at      TEXT NOT NULL,
	updated_at      TEXT NOT NULL,
	FOREIGN KEY(source_id) REFERENCES sources(id),
	FOREIGN KEY(account_id) REFERENCES accounts(id)
);

CREATE TABLE IF NOT EXISTS posts (
	id                TEXT PRIMARY KEY,
	platform          TEXT NOT NULL,
	remote_post_id    TEXT NOT NULL,
	source_id         TEXT NOT NULL,
	author_uid        TEXT NOT NULL,
	author_name       TEXT NOT NULL DEFAULT '',
	title             TEXT NOT NULL DEFAULT '',
	text              TEXT NOT NULL DEFAULT '',
	published_at      TEXT NOT NULL DEFAULT '',
	url               TEXT NOT NULL DEFAULT '',
	pinned            INTEGER NOT NULL DEFAULT 0,
	root_id           TEXT NOT NULL DEFAULT '',
	archive_rel_dir   TEXT NOT NULL DEFAULT '',
	manifest_state    TEXT NOT NULL DEFAULT '',
	manifest_revision INTEGER NOT NULL DEFAULT 0,
	manifest_digest   TEXT NOT NULL DEFAULT '',
	created_at        TEXT NOT NULL,
	updated_at        TEXT NOT NULL,
	UNIQUE(platform, remote_post_id)
);
CREATE INDEX IF NOT EXISTS idx_posts_source_time ON posts(source_id, published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_posts_time ON posts(published_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS assets (
	id             TEXT PRIMARY KEY,
	post_id        TEXT NOT NULL,
	asset_key      TEXT NOT NULL,
	version        INTEGER NOT NULL DEFAULT 1,
	sort_order     INTEGER NOT NULL DEFAULT 0,
	kind           TEXT NOT NULL,
	remote_url     TEXT NOT NULL DEFAULT '',
	filename       TEXT NOT NULL DEFAULT '',
	local_rel_path TEXT NOT NULL DEFAULT '',
	expected_bytes INTEGER NOT NULL DEFAULT 0,
	actual_bytes   INTEGER NOT NULL DEFAULT 0,
	sha256         TEXT NOT NULL DEFAULT '',
	pair_id        TEXT NOT NULL DEFAULT '',
	role           TEXT NOT NULL DEFAULT '',
	state          TEXT NOT NULL DEFAULT 'pending',
	error          TEXT NOT NULL DEFAULT '',
	UNIQUE(post_id, asset_key, version),
	FOREIGN KEY(post_id) REFERENCES posts(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_timeline ON posts(published_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_assets_post ON assets(post_id, sort_order);

CREATE TABLE IF NOT EXISTS jobs (
	id              TEXT PRIMARY KEY,
	kind            TEXT NOT NULL,
	business_key    TEXT NOT NULL,
	account_id      TEXT NOT NULL DEFAULT '',
	subscription_id TEXT NOT NULL DEFAULT '',
	post_id         TEXT NOT NULL DEFAULT '',
	state           TEXT NOT NULL,
	attempt         INTEGER NOT NULL DEFAULT 0,
	summary         TEXT NOT NULL DEFAULT '',
	error_code      TEXT NOT NULL DEFAULT '',
	error_message   TEXT NOT NULL DEFAULT '',
	due_at          TEXT NOT NULL,
	created_at      TEXT NOT NULL,
	updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_state_due ON jobs(state, due_at);

CREATE TABLE IF NOT EXISTS requests (
	operation  TEXT NOT NULL,
	request_id TEXT NOT NULL,
	params_sha TEXT NOT NULL,
	result_ref TEXT NOT NULL,
	created_at TEXT NOT NULL,
	PRIMARY KEY(operation, request_id)
);
`
	if _, err := s.db.Exec(schema + transferSchema + favoriteSchema + publicationSchema); err != nil {
		return NewError(ErrCodeInternal, 500, false, "storage", "check_disk", "初始化 social.sqlite 失败", err)
	}
	_, _ = s.db.Exec(`INSERT OR IGNORE INTO meta(key, value) VALUES ('format_version', '1')`)
	return s.migrateSupporterOnly()
}

// The previous adapter recorded supporter-only denials as ordinary failures.
// Only reassign counters when the original job can be identified unambiguously.
func (s *Store) migrateSupporterOnly() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	result, err := tx.Exec("INSERT OR IGNORE INTO meta(key,value) VALUES ('supporter_only_migrated','1')")
	if err != nil {
		return err
	}
	if n, e := result.RowsAffected(); e != nil || n == 0 {
		return e
	}
	_, err = tx.Exec(`
WITH legacy AS (
 SELECT p.source_id, count(*) AS n FROM assets a JOIN posts p ON p.id=a.post_id
 WHERE p.platform='bilibili' AND a.state='failed'
 AND a.error='下载 '||a.asset_key||'失败，该视频为充电专属，当前账号无观看权限'
 GROUP BY p.source_id
), matched AS (
 SELECT min(t.job_id) AS id, l.n FROM legacy l JOIN transfers t
 ON json_extract(t.checkpoint,'$.Source')=l.source_id
 WHERE json_extract(t.checkpoint,'$.Failed')>0
 GROUP BY l.source_id,l.n HAVING count(*)=1 AND max(json_extract(t.checkpoint,'$.Failed'))=l.n
)
UPDATE transfers SET checkpoint=json_set(checkpoint,'$.Restricted',json_extract(checkpoint,'$.Failed'),'$.Failed',0)
WHERE job_id IN (SELECT id FROM matched);
UPDATE assets SET state='supporter_only',error='当前账号无权观看此充电专属视频'
WHERE state='failed' AND error='下载 '||asset_key||'失败，该视频为充电专属，当前账号无观看权限'
AND post_id IN (SELECT id FROM posts WHERE platform='bilibili');
`)
	if err != nil {
		return err
	}
	return tx.Commit()
}

func makeID(prefix, key string) string {
	sum := sha256.Sum256([]byte(key))
	return prefix + hex.EncodeToString(sum[:8])
}

// MarkActiveJobsInterrupted reconciles jobs and assets left in active state after an unexpected exit.
func (s *Store) MarkActiveJobsInterrupted(ctx context.Context) {
	s.RecoverTransfers(ctx)
	_, _ = s.db.ExecContext(ctx, `
		UPDATE jobs
		SET state = ?, error_code = 'interrupted', error_message = '上次退出时任务尚未完成，可点击重试或核对', updated_at = ?
		WHERE state IN (?, ?)
	`, JobBlocked, nowISO(), JobQueued, JobRunning)
	_, _ = s.db.ExecContext(ctx, `
		UPDATE assets
		SET state = 'pending', error = '上次退出时下载中断，可重试'
		WHERE state = 'downloading'
	`)
}

// CheckRequest enforces idempotency for mutating operations carrying requestId.
func (s *Store) CheckRequest(ctx context.Context, op, reqID, paramsJSON string) (existingRef string, err error) {
	if reqID == "" {
		return "", nil
	}
	sha := sha256.Sum256([]byte(paramsJSON))
	hashStr := hex.EncodeToString(sha[:])
	var prevHash, prevRef string
	qErr := s.db.QueryRowContext(ctx, `SELECT params_sha, result_ref FROM requests WHERE operation = ? AND request_id = ?`, op, reqID).Scan(&prevHash, &prevRef)
	if qErr == sql.ErrNoRows {
		return "", nil
	}
	if qErr != nil {
		return "", qErr
	}
	if prevHash != hashStr {
		return "", NewError(ErrCodeRequestConflict, 409, false, "request", "new_request_id", "相同 requestId 对应了不同的请求参数", nil)
	}
	return prevRef, nil
}

func (s *Store) SaveRequest(ctx context.Context, op, reqID, paramsJSON, resultRef string) error {
	if reqID == "" {
		return nil
	}
	sha := sha256.Sum256([]byte(paramsJSON))
	_, err := s.db.ExecContext(ctx, `
		INSERT OR IGNORE INTO requests(operation, request_id, params_sha, result_ref, created_at)
		VALUES (?, ?, ?, ?, ?)
	`, op, reqID, hex.EncodeToString(sha[:]), resultRef, nowISO())
	return err
}

// UpsertAccount creates or updates an account and optionally persists a DPAPI-protected credential blob.
func (s *Store) UpsertAccount(ctx context.Context, platform, loginUID, displayName, state string, rawCookie []byte) (Account, error) {
	platform = strings.ToLower(strings.TrimSpace(platform))
	loginUID = strings.TrimSpace(loginUID)
	if platform == "" || loginUID == "" {
		return Account{}, NewError(ErrCodeInvalidArgument, 400, false, "account", "check_input", "平台与登录 UID 不能为空", nil)
	}
	if state == "" {
		state = AccountUnverified
	}

	var protected []byte
	if len(rawCookie) > 0 {
		var err error
		protected, err = ProtectSecret(rawCookie)
		if err != nil {
			return Account{}, err
		}
	}

	id := makeID("acc_", platform+":"+loginUID)
	now := nowISO()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Account{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var gen int64 = 1
	var existingGen int64
	if qErr := tx.QueryRowContext(ctx, `SELECT generation FROM accounts WHERE id = ?`, id).Scan(&existingGen); qErr == nil {
		gen = existingGen
		if len(protected) > 0 {
			gen++
		}
		_, err = tx.ExecContext(ctx, `
			UPDATE accounts SET display_name = CASE WHEN ? != '' THEN ? ELSE display_name END,
			       generation = ?, state = ?, last_error = '', updated_at = ?
			WHERE id = ?
		`, displayName, displayName, gen, state, now, id)
	} else {
		_, err = tx.ExecContext(ctx, `
			INSERT INTO accounts(id, platform, login_uid, display_name, generation, state, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		`, id, platform, loginUID, displayName, gen, state, now, now)
	}
	if err != nil {
		return Account{}, err
	}
	if len(protected) > 0 {
		if _, err = tx.ExecContext(ctx, `
			INSERT INTO credentials(account_id, generation, blob, created_at) VALUES (?, ?, ?, ?)
		`, id, gen, protected, now); err != nil {
			return Account{}, err
		}
		_, _ = tx.ExecContext(ctx, `DELETE FROM credentials WHERE account_id = ? AND generation < ?`, id, gen)
	}
	if state == AccountReady {
		if _, err = tx.ExecContext(ctx, `UPDATE accounts SET last_verified_at = ?, blocked_until = CASE WHEN blocked_until > ? THEN blocked_until ELSE '' END WHERE id = ?`, now, now, id); err != nil {
			return Account{}, err
		}
	}
	if err = tx.Commit(); err != nil {
		return Account{}, err
	}
	return s.GetAccount(ctx, id)
}

func (s *Store) GetAccount(ctx context.Context, id string) (Account, error) {
	var a Account
	var credCount int
	err := s.db.QueryRowContext(ctx, `
		SELECT a.id, a.platform, a.login_uid, a.display_name, a.generation, a.state,
		       a.last_verified_at, a.blocked_until, a.last_error, a.created_at, a.updated_at,
		       (SELECT COUNT(*) FROM credentials c WHERE c.account_id = a.id AND c.generation = a.generation)
		FROM accounts a WHERE a.id = ?
	`, id).Scan(&a.ID, &a.Platform, &a.LoginUID, &a.DisplayName, &a.Generation, &a.State,
		&a.LastVerifiedAt, &a.BlockedUntil, &a.LastError, &a.CreatedAt, &a.UpdatedAt, &credCount)
	if err == sql.ErrNoRows {
		return Account{}, NewError(ErrCodeNotFound, 404, false, "account", "check_account", "未找到指定账号", nil)
	}
	if err != nil {
		return Account{}, err
	}
	a.HasCredential = credCount > 0
	return a, nil
}

func (s *Store) LoadAccountSecret(ctx context.Context, id string) ([]byte, int64, error) {
	var gen int64
	var blob []byte
	err := s.db.QueryRowContext(ctx, `
		SELECT a.generation, c.blob
		FROM accounts a
		JOIN credentials c ON c.account_id = a.id AND c.generation = a.generation
		WHERE a.id = ?
	`, id).Scan(&gen, &blob)
	if err == sql.ErrNoRows {
		return nil, 0, NewError(ErrCodeAuthRequired, 401, false, "account", "relogin", "该账号尚未保存授权凭据", nil)
	}
	if err != nil {
		return nil, 0, err
	}
	plain, err := UnprotectSecret(blob)
	return plain, gen, err
}

func (s *Store) ListAccounts(ctx context.Context, platform string) ([]Account, error) {
	q := `
		SELECT a.id, a.platform, a.login_uid, a.display_name, a.generation, a.state,
		       a.last_verified_at, a.blocked_until, a.last_error, a.created_at, a.updated_at,
		       (SELECT COUNT(*) FROM credentials c WHERE c.account_id = a.id AND c.generation = a.generation)
		FROM accounts a`
	var args []any
	if platform != "" {
		q += ` WHERE a.platform = ?`
		args = append(args, strings.ToLower(strings.TrimSpace(platform)))
	}
	q += ` ORDER BY a.updated_at DESC`

	rows, err := s.db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Account, 0)
	for rows.Next() {
		var a Account
		var cc int
		if err := rows.Scan(&a.ID, &a.Platform, &a.LoginUID, &a.DisplayName, &a.Generation, &a.State,
			&a.LastVerifiedAt, &a.BlockedUntil, &a.LastError, &a.CreatedAt, &a.UpdatedAt, &cc); err != nil {
			return nil, err
		}
		a.HasCredential = cc > 0
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Store) UpdateAccountState(ctx context.Context, id, state, lastErr, verifiedAt, blockedUntil string, dropCreds bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	_, err = tx.ExecContext(ctx, `
		UPDATE accounts
		SET state = ?,
		    last_error = ?,
		    last_verified_at = CASE WHEN ? != '' THEN ? ELSE last_verified_at END,
		    blocked_until = CASE WHEN blocked_until > ? AND blocked_until > ? THEN blocked_until ELSE ? END,
		    updated_at = ?
		WHERE id = ?
	`, state, lastErr, verifiedAt, verifiedAt, nowISO(), blockedUntil, blockedUntil, nowISO(), id)
	if err != nil {
		return err
	}
	if dropCreds {
		_, _ = tx.ExecContext(ctx, `DELETE FROM credentials WHERE account_id = ?`, id)
	}
	return tx.Commit()
}

func (s *Store) RegisterRoot(ctx context.Context, rawPath string) (Root, error) {
	rawPath = strings.TrimSpace(rawPath)
	if !filepath.IsAbs(rawPath) {
		return Root{}, NewError(ErrCodeInvalidArgument, 400, false, "root", "pick_folder", "请选择已存在的绝对目录", nil)
	}
	clean, err := filepath.EvalSymlinks(filepath.Clean(rawPath))
	if err != nil {
		return Root{}, NewError(ErrCodeRootOffline, 400, true, "root", "check_folder", "目录不可访问", err)
	}
	info, err := os.Lstat(clean)
	if err != nil || !info.IsDir() {
		return Root{}, NewError(ErrCodeRootOffline, 400, true, "root", "check_folder", "归档目录不存在或不可访问", err)
	}
	roots, err := s.ListRoots(ctx)
	if err != nil {
		return Root{}, err
	}
	for _, root := range roots {
		if old, e := os.Stat(root.Path); e == nil && os.SameFile(info, old) {
			return root, nil
		}
	}
	key := filepath.ToSlash(clean)
	if os.PathSeparator == '\\' {
		key = strings.ToLower(key)
	}
	id := makeID("rot_", key)
	name := filepath.Base(clean)
	now := nowISO()
	_, err = s.db.ExecContext(ctx, `
		INSERT INTO roots(id, path, name, created_at) VALUES (?, ?, ?, ?)
		ON CONFLICT DO NOTHING
	`, id, clean, name, now)
	if err != nil {
		return Root{}, err
	}
	return s.GetRoot(ctx, id)
}

func (s *Store) GetRoot(ctx context.Context, id string) (Root, error) {
	var r Root
	err := s.db.QueryRowContext(ctx, `SELECT id, path, name, created_at FROM roots WHERE id = ?`, id).
		Scan(&r.ID, &r.Path, &r.Name, &r.CreatedAt)
	if err == sql.ErrNoRows {
		return Root{}, NewError(ErrCodeNotFound, 404, false, "root", "register_root", "未找到归档根目录", nil)
	}
	if err != nil {
		return Root{}, err
	}
	if info, serr := os.Lstat(r.Path); serr == nil && info.IsDir() {
		r.State = "online"
	} else {
		r.State = "offline"
	}
	return r, nil
}

func (s *Store) ListRoots(ctx context.Context) ([]Root, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, path, name, created_at FROM roots ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Root, 0)
	for rows.Next() {
		var r Root
		if err := rows.Scan(&r.ID, &r.Path, &r.Name, &r.CreatedAt); err != nil {
			return nil, err
		}
		if info, serr := os.Lstat(r.Path); serr == nil && info.IsDir() {
			r.State = "online"
		} else {
			r.State = "offline"
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) UpsertSource(ctx context.Context, platform, remoteUID, profileURL, name, avatarURL string) (Source, error) {
	platform = strings.ToLower(strings.TrimSpace(platform))
	remoteUID = strings.TrimSpace(remoteUID)
	id := makeID("src_", platform+":"+remoteUID)
	now := nowISO()
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO sources(id, platform, remote_uid, profile_url, name, avatar_url, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(platform, remote_uid) DO UPDATE SET
			profile_url = excluded.profile_url,
			name = CASE WHEN excluded.name != '' THEN excluded.name ELSE sources.name END,
			avatar_url = CASE WHEN excluded.avatar_url != '' THEN excluded.avatar_url ELSE sources.avatar_url END,
			updated_at = excluded.updated_at
	`, id, platform, remoteUID, profileURL, name, avatarURL, now)
	if err != nil {
		return Source{}, err
	}
	return Source{ID: id, Platform: platform, RemoteUID: remoteUID, ProfileURL: profileURL, Name: name, AvatarURL: avatarURL, UpdatedAt: now}, nil
}

func (s *Store) SaveSubscription(ctx context.Context, sub Subscription, expectedRev int64, initial *Checkpoint) (Subscription, error) {
	now := nowISO()
	if sub.IntervalMin <= 0 {
		sub.IntervalMin = 1440
	}
	if sub.HistoryScope == "" {
		sub.HistoryScope = ScopeFromNow
	}
	if sub.Mode == "" {
		sub.Mode = SubModeArchive
	}
	if sub.State == "" {
		sub.State = SubStateActive
	}
	if sub.BaselineAt == "" {
		sub.BaselineAt = now
	}
	if sub.NextRunAt == "" {
		sub.NextRunAt = now
	}
	anchorJSON, _ := json.Marshal(sub.AnchorPostIDs)
	if len(anchorJSON) == 0 {
		anchorJSON = []byte("[]")
	}

	if sub.ID == "" {
		sub.ID = makeID("sub_", sub.SourceID+":"+now)
		sub.Revision = 1
		sub.CreatedAt = now
		sub.UpdatedAt = now
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return Subscription{}, err
		}
		defer tx.Rollback()
		var exists bool
		if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM subscriptions WHERE source_id=? AND state!='unsubscribed')", sub.SourceID).Scan(&exists); err != nil {
			return Subscription{}, err
		}
		if exists {
			return Subscription{}, NewError(ErrCodeRequestConflict, 409, false, "subscription", "edit", "已订阅该作者，请编辑现有订阅", nil)
		}
		_, err = tx.ExecContext(ctx, `
			INSERT INTO subscriptions(
				id, source_id, account_id, root_id, mode, state, revision, interval_min,
				history_scope, recent_days, include_images, include_videos,
				baseline_at, next_run_at, anchor_json, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`, sub.ID, sub.SourceID, sub.AccountID, sub.RootID, sub.Mode, sub.State, sub.Revision,
			sub.IntervalMin, sub.HistoryScope, sub.RecentDays, boolInt(sub.IncludeImages), boolInt(sub.IncludeVideos),
			sub.BaselineAt, sub.NextRunAt, string(anchorJSON), now, now)
		if err != nil {
			return Subscription{}, err
		}
		if initial != nil {
			initial.Next = 1
			initial.Source = sub.SourceID
			initial.Root = sub.RootID
			initial.Mode = sub.Mode
			initial.Images = sub.IncludeImages
			initial.Videos = sub.IncludeVideos
			initial.Until = sub.BaselineAt
			j, e := insertTransfer(ctx, tx, Job{Kind: "sync_backfill", BusinessKey: "transfer:sync_backfill:" + sub.ID + ":", SubscriptionID: sub.ID, AccountID: sub.AccountID, Summary: "首次下载"}, initial)
			if e != nil {
				return Subscription{}, e
			}
			sub.InitialJobID = j.ID
		}
		if err = tx.Commit(); err != nil {
			return Subscription{}, err
		}
		saved, e := s.GetSubscription(ctx, sub.ID)
		saved.InitialJobID = sub.InitialJobID
		return saved, e
	}

	if expectedRev <= 0 {
		return Subscription{}, NewError(ErrCodeInvalidArgument, 400, false, "subscription", "provide_revision", "更新订阅必须提供 expectedRevision", nil)
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE subscriptions SET
			baseline_at = CASE WHEN mode='record_only' AND ?='archive' THEN ? ELSE baseline_at END,
 account_id = ?, root_id = ?, mode = ?, revision = revision + 1,
			interval_min = ?, history_scope = ?, recent_days = ?,
			include_images = ?, include_videos = ?, updated_at = ?
		WHERE id = ? AND revision = ?
	`, sub.Mode, now, sub.AccountID, sub.RootID, sub.Mode, sub.IntervalMin, sub.HistoryScope,
		sub.RecentDays, boolInt(sub.IncludeImages), boolInt(sub.IncludeVideos), now, sub.ID, expectedRev)
	if err != nil {
		return Subscription{}, err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return Subscription{}, NewError(ErrCodeRevisionConflict, 409, false, "subscription", "reload", "订阅已被其他操作修改，请刷新后重试", nil)
	}
	return s.GetSubscription(ctx, sub.ID)
}

func (s *Store) GetSubscription(ctx context.Context, id string) (Subscription, error) {
	var sub Subscription
	var src Source
	var incImg, incVid int
	var anchorRaw string
	var rootPath sql.NullString
	err := s.db.QueryRowContext(ctx, `
		SELECT sub.id, sub.source_id, sub.account_id, COALESCE(a.display_name, a.login_uid, ''),
		       sub.root_id, r.path, sub.mode, sub.state, sub.revision, sub.interval_min,
		       sub.history_scope, sub.recent_days, sub.include_images, sub.include_videos,
		       sub.baseline_at, sub.covered_at, sub.last_attempt_at, sub.last_success_at,
		       sub.next_run_at, sub.coverage_gap, sub.anchor_json, sub.created_at, sub.updated_at,
		       src.id, src.platform, src.remote_uid, src.profile_url,
		       CASE WHEN src.platform='douyin' AND src.name IN ('','douyin_'||src.remote_uid)
		        THEN COALESCE((SELECT author_name FROM posts WHERE source_id=src.id AND author_uid=src.remote_uid AND trim(author_name)!='' ORDER BY published_at DESC LIMIT 1),src.name)
		        WHEN src.platform='bilibili' AND src.name IN ('bilibili_'||src.remote_uid||' · 视频','bilibili_'||replace(src.remote_uid,':opus','')||' · 图文')
		        THEN COALESCE((SELECT author_name FROM posts WHERE source_id=src.id AND author_name!='' ORDER BY published_at DESC LIMIT 1),src.name)
		        ELSE src.name END, src.avatar_url, src.updated_at
		FROM subscriptions sub
		JOIN sources src ON src.id = sub.source_id
		LEFT JOIN accounts a ON a.id = sub.account_id
		LEFT JOIN roots r ON r.id = sub.root_id
		WHERE sub.id = ?
	`, id).Scan(
		&sub.ID, &sub.SourceID, &sub.AccountID, &sub.AccountName,
		&sub.RootID, &rootPath, &sub.Mode, &sub.State, &sub.Revision, &sub.IntervalMin,
		&sub.HistoryScope, &sub.RecentDays, &incImg, &incVid,
		&sub.BaselineAt, &sub.CoveredAt, &sub.LastAttemptAt, &sub.LastSuccessAt,
		&sub.NextRunAt, &sub.CoverageGap, &anchorRaw, &sub.CreatedAt, &sub.UpdatedAt,
		&src.ID, &src.Platform, &src.RemoteUID, &src.ProfileURL, &src.Name, &src.AvatarURL, &src.UpdatedAt,
	)
	if err == sql.ErrNoRows {
		return Subscription{}, NewError(ErrCodeNotFound, 404, false, "subscription", "check_id", "未找到指定订阅", nil)
	}
	if err != nil {
		return Subscription{}, err
	}
	sub.RootPath = rootPath.String
	sub.IncludeImages = incImg != 0
	sub.IncludeVideos = incVid != 0
	_ = json.Unmarshal([]byte(anchorRaw), &sub.AnchorPostIDs)
	sub.Source = &src
	return sub, nil
}

func (s *Store) ListSubscriptions(ctx context.Context) ([]Subscription, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id FROM subscriptions ORDER BY updated_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err == nil {
			ids = append(ids, id)
		}
	}
	_ = rows.Close()
	out := make([]Subscription, 0, len(ids))
	for _, id := range ids {
		if sub, err := s.GetSubscription(ctx, id); err == nil {
			out = append(out, sub)
		}
	}
	return out, nil
}

func (s *Store) ListDueSubscriptions(ctx context.Context, now string) ([]Subscription, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id FROM subscriptions
		WHERE state = ? AND next_run_at != '' AND next_run_at <= ?
		ORDER BY next_run_at ASC LIMIT 20
	`, SubStateActive, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err == nil {
			ids = append(ids, id)
		}
	}
	_ = rows.Close()
	out := make([]Subscription, 0, len(ids))
	for _, id := range ids {
		if sub, err := s.GetSubscription(ctx, id); err == nil {
			out = append(out, sub)
		}
	}
	return out, nil
}

func (s *Store) UpdateSubscriptionProgress(ctx context.Context, id, coveredAt, lastAttemptAt, lastSuccessAt, nextRunAt, gap string, anchors []string) error {
	b, _ := json.Marshal(anchors)
	_, err := s.db.ExecContext(ctx, `
		UPDATE subscriptions SET
			covered_at = CASE WHEN ? != '' THEN ? ELSE covered_at END,
			last_attempt_at = ?,
			last_success_at = CASE WHEN ? != '' THEN ? ELSE last_success_at END,
			next_run_at = ?,
			coverage_gap = ?,
			anchor_json = CASE WHEN ? != '[]' THEN ? ELSE anchor_json END,
			updated_at = ?
		WHERE id = ?
	`, coveredAt, coveredAt, lastAttemptAt, lastSuccessAt, lastSuccessAt, nextRunAt, gap, string(b), string(b), nowISO(), id)
	return err
}

func (s *Store) SetSubscriptionState(ctx context.Context, id, state string) error {
	res, err := s.db.ExecContext(ctx, `UPDATE subscriptions SET state = ?, revision = revision + 1, updated_at = ? WHERE id = ?`, state, nowISO(), id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return NewError(ErrCodeNotFound, 404, false, "subscription", "check_id", "未找到指定订阅", nil)
	}
	return nil
}

// UpsertPostWithAssets persists a discovered post and its assets.
// Upgrades record_only -> archive cleanly without clobbering an existing archive_rel_dir.
func (s *Store) UpsertPostWithAssets(ctx context.Context, p Post, assets []Asset, favorite *FavoriteRef) (Post, error) {
	now := nowISO()
	p.ID = makeID("pst_", p.Platform+":"+p.RemotePostID)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Post{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var existed bool
	if favorite != nil {
		if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM posts WHERE id=?)", p.ID).Scan(&existed); err != nil {
			return Post{}, err
		}
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO posts(
			id, platform, remote_post_id, source_id, author_uid, author_name,
			title, text, published_at, url, pinned, root_id, archive_rel_dir,
			manifest_state, manifest_revision, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(platform, remote_post_id) DO UPDATE SET
			author_name = CASE WHEN excluded.author_name != '' THEN excluded.author_name ELSE posts.author_name END,
			title = CASE WHEN excluded.title != '' THEN excluded.title ELSE posts.title END,
			text = excluded.text,
			pinned = excluded.pinned,
			root_id = CASE WHEN posts.root_id = '' AND excluded.root_id != '' THEN excluded.root_id ELSE posts.root_id END,
			archive_rel_dir = CASE WHEN posts.archive_rel_dir = '' AND excluded.archive_rel_dir != '' THEN excluded.archive_rel_dir ELSE posts.archive_rel_dir END,
			manifest_state = CASE WHEN posts.manifest_state = '' AND excluded.manifest_state != '' THEN excluded.manifest_state ELSE posts.manifest_state END,
			updated_at = excluded.updated_at
	`, p.ID, p.Platform, p.RemotePostID, p.SourceID, p.AuthorUID, p.AuthorName,
		p.Title, p.Text, p.PublishedAt, StripSignedQuery(p.URL), boolInt(p.Pinned),
		p.RootID, p.ArchiveRelDir, p.ManifestState, p.ManifestRev, now, now)
	if err != nil {
		return Post{}, err
	}

	if favorite == nil {
		_, err = tx.ExecContext(ctx, "DELETE FROM favorite_only WHERE post_id=?", p.ID)
	} else {
		_, err = tx.ExecContext(ctx, "INSERT INTO favorites(account_id,post_id,position) VALUES(?,?,?) ON CONFLICT(account_id,post_id) DO UPDATE SET position=excluded.position,removed=0", favorite.Account, p.ID, favorite.Position)
		if err == nil && !existed {
			_, err = tx.ExecContext(ctx, "INSERT INTO favorite_only VALUES(?)", p.ID)
		}
	}
	if err != nil {
		return Post{}, err
	}
	for i := range assets {
		a := &assets[i]
		a.PostID = p.ID
		if a.Version <= 0 {
			a.Version = 1
		}
		a.ID = makeID("ast_", p.ID+":"+a.AssetKey+":"+strconv.Itoa(a.Version))
		if a.State == "" {
			a.State = "pending"
		}
		_, err = tx.ExecContext(ctx, `
			INSERT INTO assets(
				id, post_id, asset_key, version, sort_order, kind, remote_url,
				expected_bytes, pair_id, role, state
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(post_id, asset_key, version) DO UPDATE SET
				sort_order = excluded.sort_order,
				remote_url = CASE WHEN excluded.remote_url != '' THEN excluded.remote_url ELSE assets.remote_url END,
				pair_id = CASE WHEN excluded.pair_id != '' THEN excluded.pair_id ELSE assets.pair_id END,
				role = CASE WHEN excluded.role != '' THEN excluded.role ELSE assets.role END
		`, a.ID, a.PostID, a.AssetKey, a.Version, a.SortOrder, a.Kind, a.RemoteURL,
			a.ExpectedBytes, a.PairID, a.Role, a.State)
		if err == nil && (a.Duration > 0 || a.Preview != "") {
			_, err = tx.ExecContext(ctx, `INSERT INTO asset_details VALUES(?,?,?) ON CONFLICT(asset_id) DO UPDATE SET duration=excluded.duration,preview=excluded.preview`, a.ID, a.Duration, a.Preview)
		}
		if err != nil {
			return Post{}, err
		}
	}
	if err = tx.Commit(); err != nil {
		return Post{}, err
	}
	return s.GetPost(ctx, p.ID)
}

func (s *Store) UpdateAssetResult(ctx context.Context, assetID, filename, relPath string, actualBytes int64, sha, state, errMsg string) error {
	_, err := s.db.ExecContext(ctx, `
		UPDATE assets SET
			filename = CASE WHEN ? != '' THEN ? ELSE filename END,
			local_rel_path = CASE WHEN ? != '' THEN ? ELSE local_rel_path END,
			actual_bytes = CASE WHEN ? > 0 THEN ? ELSE actual_bytes END,
			sha256 = CASE WHEN ? != '' THEN ? ELSE sha256 END,
			state = ?,
			error = ?
		WHERE id = ?
	`, filename, filename, relPath, relPath, actualBytes, actualBytes, sha, sha, state, errMsg, assetID)
	return err
}

func (s *Store) UpdatePostManifest(ctx context.Context, postID, state string, rev int64, digest string) error {
	_, err := s.db.ExecContext(ctx, `
		UPDATE posts SET manifest_state = ?, manifest_revision = ?, manifest_digest = ?, updated_at = ?
		WHERE id = ?
	`, state, rev, digest, nowISO(), postID)
	return err
}

// GetPost returns full post metadata plus its assets (including internal RemoteURL for downloaders).
func (s *Store) GetPost(ctx context.Context, id string) (Post, error) {
	var p Post
	var pinned int
	err := s.db.QueryRowContext(ctx, `
		SELECT id, platform, remote_post_id, source_id, author_uid, author_name,
		       title, text, published_at, url, pinned, root_id, archive_rel_dir,
		       manifest_state, manifest_revision, coalesce(manifest_digest,''), created_at, updated_at
		FROM posts WHERE id = ?
	`, id).Scan(
		&p.ID, &p.Platform, &p.RemotePostID, &p.SourceID, &p.AuthorUID, &p.AuthorName,
		&p.Title, &p.Text, &p.PublishedAt, &p.URL, &pinned, &p.RootID, &p.ArchiveRelDir,
		&p.ManifestState, &p.ManifestRev, &p.ManifestDigest, &p.CreatedAt, &p.UpdatedAt,
	)
	if err == sql.ErrNoRows {
		return Post{}, NewError(ErrCodeNotFound, 404, false, "post", "check_id", "未找到指定作品", nil)
	}
	if err != nil {
		return Post{}, err
	}
	p.Pinned = pinned != 0
	if p.Platform == "bilibili" && p.Title != "" && strings.TrimSpace(strings.TrimPrefix(p.Text, p.Title)) == "-" {
		p.Text = p.Title
	}

	rows, err := s.db.QueryContext(ctx, `
		SELECT id, post_id, asset_key, version, sort_order, kind, remote_url, filename, local_rel_path,
		       expected_bytes, actual_bytes, sha256, pair_id, role, state, error,COALESCE(d.duration,0),COALESCE(d.preview,'')
 FROM assets LEFT JOIN asset_details d ON d.asset_id=assets.id WHERE post_id = ? ORDER BY sort_order ASC, id ASC
	`, p.ID)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var a Asset
			if err := rows.Scan(&a.ID, &a.PostID, &a.AssetKey, &a.Version, &a.SortOrder, &a.Kind,
				&a.RemoteURL, &a.Filename, &a.LocalRelPath, &a.ExpectedBytes, &a.ActualBytes, &a.SHA256,
				&a.PairID, &a.Role, &a.State, &a.Error, &a.Duration, &a.Preview); err == nil {
				p.AssetsTotal++
				if a.State == "done" {
					p.AssetsCompleted++
				} else if a.State == "failed" {
					p.AssetsFailed++
				} else if a.State == AssetSupporterOnly {
					p.AssetsRestricted++
				}
				p.Assets = append(p.Assets, a)
			}
		}
	}
	return p, nil
}

func (s *Store) ListPosts(ctx context.Context, sourceID, stateFilter, keyword, before string, limit int) ([]Post, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	where := []string{"NOT EXISTS(SELECT 1 FROM favorite_only WHERE post_id=posts.id)"}
	var args []any
	if sourceID != "" {
		where = append(where, "source_id = ?")
		args = append(args, sourceID)
	}
	if before != "" {
		where = append(where, "(published_at,id)<(SELECT published_at,id FROM posts WHERE id=?)")
		args = append(args, before)
	}
	if stateFilter == "text" {
		where = append(where, "NOT EXISTS (SELECT 1 FROM assets WHERE post_id=posts.id)")
	} else if stateFilter == "available" {
		where = append(where, "EXISTS(SELECT 1 FROM assets WHERE post_id=posts.id AND state NOT IN ('done','supporter_only','downloading'))")
	} else if stateFilter == "restricted" {
		where = append(where, "EXISTS(SELECT 1 FROM assets WHERE post_id=posts.id AND state='supporter_only')")
	} else if stateFilter == "partial" {
		where = append(where, "EXISTS(SELECT 1 FROM assets WHERE post_id=posts.id AND state='done') AND EXISTS(SELECT 1 FROM assets WHERE post_id=posts.id AND state!='done')")
	} else if stateFilter != "" {
		where = append(where, "manifest_state = ?")
		args = append(args, stateFilter)
	}
	if kw := strings.TrimSpace(keyword); kw != "" {
		like := "%" + kw + "%"
		where = append(where, "(text LIKE ? OR author_name LIKE ? OR remote_post_id LIKE ?)")
		args = append(args, like, like, like)
	}
	q := `SELECT id FROM posts`
	if len(where) > 0 {
		q += ` WHERE ` + strings.Join(where, " AND ")
	}
	q += ` ORDER BY published_at DESC, id DESC LIMIT ?`
	args = append(args, limit)

	rows, err := s.db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err == nil {
			ids = append(ids, id)
		}
	}
	_ = rows.Close()
	out := make([]Post, 0, len(ids))
	for _, id := range ids {
		if p, err := s.GetPost(ctx, id); err == nil {
			out = append(out, p)
		}
	}
	return out, nil
}

func (s *Store) CreateTransfer(ctx context.Context, j Job, c *Checkpoint) (Job, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Job{}, err
	}
	defer tx.Rollback()
	out, err := insertTransfer(ctx, tx, j, c)
	if err != nil {
		return Job{}, err
	}
	return out, tx.Commit()
}
func insertTransfer(ctx context.Context, tx *sql.Tx, j Job, c *Checkpoint) (Job, error) {
	now := nowISO()
	j.ID = makeID("job_", j.BusinessKey+":"+time.Now().UTC().Format(time.RFC3339Nano)+":"+strconv.Itoa(j.Attempt))
	if j.State == "" {
		j.State = JobQueued
	}
	if j.DueAt == "" {
		j.DueAt = now
	}
	j.CreatedAt = now
	j.UpdatedAt = now
	_, err := tx.ExecContext(ctx, `
		INSERT INTO jobs(id, kind, business_key, account_id, subscription_id, post_id, state, attempt, summary, error_code, error_message, due_at, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, j.ID, j.Kind, j.BusinessKey, j.AccountID, j.SubscriptionID, j.PostID, j.State, j.Attempt, j.Summary, j.ErrorCode, j.ErrorMessage, j.DueAt, now, now)
	if err != nil {
		return Job{}, err
	}
	if c != nil {
		raw, e := json.Marshal(c)
		if e != nil {
			return Job{}, e
		}
		if _, e = tx.ExecContext(ctx, "INSERT INTO transfers VALUES(?,?)", j.ID, string(raw)); e != nil {
			return Job{}, e
		}
	}
	return j, nil
}

func (s *Store) GetJob(ctx context.Context, id string) (Job, error) {
	var j Job
	err := s.db.QueryRowContext(ctx, `
		SELECT id, kind, business_key, account_id, subscription_id, post_id, state, attempt,
		       summary, error_code, error_message, due_at, created_at, updated_at
		FROM jobs WHERE id = ?
	`, id).Scan(&j.ID, &j.Kind, &j.BusinessKey, &j.AccountID, &j.SubscriptionID, &j.PostID,
		&j.State, &j.Attempt, &j.Summary, &j.ErrorCode, &j.ErrorMessage, &j.DueAt, &j.CreatedAt, &j.UpdatedAt)
	if err == sql.ErrNoRows {
		return Job{}, NewError(ErrCodeNotFound, 404, false, "job", "check_id", "未找到指定任务", nil)
	}
	return j, err
}

const jobBucket = "CASE WHEN state IN ('queued','running','paused','waiting') THEN 'active' WHEN state IN ('failed','partial','blocked') THEN 'attention' ELSE 'done' END"

func (s *Store) JobCounts(ctx context.Context) (map[string]int, error) {
	rows, e := s.db.QueryContext(ctx, "SELECT "+jobBucket+",count(*) FROM jobs GROUP BY 1")
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	counts := map[string]int{"active": 0, "attention": 0, "done": 0, "all": 0}
	for rows.Next() {
		var k string
		var n int
		if e := rows.Scan(&k, &n); e != nil {
			return nil, e
		}
		counts[k] = n
		counts["all"] += n
	}
	return counts, rows.Err()
}
func (s *Store) ListJobs(ctx context.Context, limit, offset int, filter string) ([]Job, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	if filter == "live" {
		limit = -1
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, kind, business_key, account_id, subscription_id, post_id, state, attempt,
		       summary, error_code, error_message, due_at, created_at, updated_at,
		(SELECT checkpoint FROM transfers WHERE job_id=jobs.id AND jobs.kind IN ('sync_backfill','sync_incremental','download_selection','download_post'))
		FROM jobs WHERE ?='all' OR (?='live' AND (state IN ('queued','running','paused','waiting','blocked') OR id IN (SELECT id FROM (SELECT id,row_number() OVER(PARTITION BY account_id,kind ORDER BY updated_at DESC,id DESC) AS position FROM jobs WHERE kind IN ('sync_favorites','download_favorites')) WHERE position=1))) OR `+jobBucket+`=? ORDER BY state IN ('queued','running','paused','waiting') DESC,updated_at DESC,id LIMIT ? OFFSET ?
 `, filter, filter, filter, limit, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Job, 0)
	for rows.Next() {
		var j Job
		var checkpoint sql.NullString
		if err := rows.Scan(&j.ID, &j.Kind, &j.BusinessKey, &j.AccountID, &j.SubscriptionID, &j.PostID,
			&j.State, &j.Attempt, &j.Summary, &j.ErrorCode, &j.ErrorMessage, &j.DueAt, &j.CreatedAt, &j.UpdatedAt, &checkpoint); err != nil {
			return nil, err
		}
		if checkpoint.Valid {
			var c Checkpoint
			if json.Unmarshal([]byte(checkpoint.String), &c) == nil && (j.Kind != "sync_incremental" || c.Mode == SubModeArchive) {
				j.Progress = &JobProgress{VisibleEnd: c.VisibleEnd, Downloaded: c.Downloaded, Restricted: c.Restricted, Failed: c.Failed, Pending: len(c.Pending), Skipped: c.Skipped, Scanned: c.Scanned}
			}
		}
		out = append(out, j)
	}
	return out, rows.Err()
}

func (s *Store) CountOverview(ctx context.Context) (accounts, activeSubs, posts, blocked, running int) {
	_ = s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM accounts`).Scan(&accounts)
	_ = s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM subscriptions WHERE state = 'active'`).Scan(&activeSubs)
	_ = s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM posts`).Scan(&posts)
	_ = s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM accounts WHERE state IN ('auth_required','risk_paused','rate_limited')`).Scan(&blocked)
	_ = s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM jobs WHERE state IN ('queued','running')`).Scan(&running)
	return
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}
