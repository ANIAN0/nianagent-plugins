package core

import "time"

const (
	AppVersion      = "0.1.0"
	ProtocolVersion = 1
)

// Account states per phase-1-weibo.md §3.2.
const (
	AccountUnverified   = "unverified"
	AccountReady        = "ready"
	AccountAuthRequired = "auth_required"
	AccountUnknown      = "unknown"
	AccountRateLimited  = "rate_limited"
	AccountRiskPaused   = "risk_paused"
	AccountDisabled     = "disabled"
	AccountDisconnected = "disconnected"
)

// Subscription modes and states.
const (
	SubStateActive  = "active"
	SubStatePaused  = "paused"
	SubStateRemoved = "unsubscribed"
	SubModeRecord   = "record_only"
	SubModeArchive  = "archive"
	ScopeFromNow    = "from_now"
	ScopeRecentDays = "recent_days"
	ScopeAllVisible = "all_visible"
)

// Job states.
const (
	JobQueued    = "queued"
	JobRunning   = "running"
	JobSucceeded = "succeeded"
	JobPartial   = "partial"
	JobFailed    = "failed"
	JobBlocked   = "blocked"
	JobCancelled = "cancelled"
)

// PlatformCapabilities declares what each platform adapter legitimately supports.
type PlatformCapabilities struct {
	Platform      string `json:"platform"`
	DisplayName   string `json:"displayName"`
	Auth          bool   `json:"auth"`
	ResolveSource bool   `json:"resolveSource"`
	ListFeed      bool   `json:"listFeed"`
	DownloadAsset bool   `json:"downloadAsset"`
	PublishDraft  bool   `json:"publishDraft"`
	RiskFrozen    bool   `json:"riskFrozen"`
	StatusNote    string `json:"statusNote,omitempty"`
}

// Account represents a user-authenticated login identity (never confused with subscribed authors).
type Account struct {
	ID             string `json:"id"`
	Platform       string `json:"platform"`
	LoginUID       string `json:"loginUid"`
	DisplayName    string `json:"displayName"`
	Generation     int64  `json:"generation"`
	HasCredential  bool   `json:"hasCredential"`
	State          string `json:"state"`
	LastVerifiedAt string `json:"lastVerifiedAt,omitempty"`
	BlockedUntil   string `json:"blockedUntil,omitempty"`
	LastError      string `json:"lastError,omitempty"`
	CreatedAt      string `json:"createdAt"`
	UpdatedAt      string `json:"updatedAt"`
}

// Source represents a tracked remote author or channel.
type Source struct {
	ID         string `json:"id"`
	Platform   string `json:"platform"`
	RemoteUID  string `json:"remoteUid"`
	ProfileURL string `json:"profileUrl"`
	Name       string `json:"name"`
	AvatarURL  string `json:"avatarUrl,omitempty"`
	UpdatedAt  string `json:"updatedAt"`
}

// Root represents an authorized local archive root directory.
type Root struct {
	IndexReady *bool  `json:"indexReady,omitempty"`
	ID         string `json:"id"`
	Path       string `json:"path"`
	Name       string `json:"name"`
	State      string `json:"state"` // online, offline, timeout, unknown
	CreatedAt  string `json:"createdAt"`
}

// Subscription binds a Source, Account, schedule, scope, media filter, and archive Root.
type Subscription struct {
	BatchID       string   `json:"batchId,omitempty"`
	InitialJobID  string   `json:"initialJobId,omitempty"`
	ID            string   `json:"id"`
	SourceID      string   `json:"sourceId"`
	Source        *Source  `json:"source,omitempty"`
	AccountID     string   `json:"accountId"`
	AccountName   string   `json:"accountName,omitempty"`
	RootID        string   `json:"rootId,omitempty"`
	RootPath      string   `json:"rootPath,omitempty"`
	Mode          string   `json:"mode"`  // record_only, archive
	State         string   `json:"state"` // active, paused, unsubscribed
	Revision      int64    `json:"revision"`
	IntervalMin   int      `json:"intervalMinutes"`
	HistoryScope  string   `json:"historyScope"` // from_now, recent_days, all_visible
	RecentDays    int      `json:"recentDays,omitempty"`
	IncludeImages bool     `json:"includeImages"`
	IncludeVideos bool     `json:"includeVideos"`
	BaselineAt    string   `json:"baselineAt,omitempty"`
	CoveredAt     string   `json:"coveredAt,omitempty"`
	LastAttemptAt string   `json:"lastAttemptAt,omitempty"`
	LastSuccessAt string   `json:"lastSuccessAt,omitempty"`
	NextRunAt     string   `json:"nextRunAt,omitempty"`
	CoverageGap   string   `json:"coverageGap,omitempty"`
	AnchorPostIDs []string `json:"anchorPostIds,omitempty"`
	CreatedAt     string   `json:"createdAt"`
	UpdatedAt     string   `json:"updatedAt"`
}

// Asset describes a single attachment belonging to a Post.
type Asset struct {
	Duration      float64 `json:"duration,omitempty"`
	Preview       string  `json:"-"`
	ID            string  `json:"id"`
	PostID        string  `json:"postId"`
	AssetKey      string  `json:"assetKey"`
	Version       int     `json:"version"`
	SortOrder     int     `json:"order"`
	Kind          string  `json:"kind"` // image, gif, video
	RemoteURL     string  `json:"-"`    // Never leaked to frontend or post.json
	Filename      string  `json:"filename,omitempty"`
	LocalRelPath  string  `json:"localRelPath,omitempty"`
	ExpectedBytes int64   `json:"expectedBytes,omitempty"`
	ActualBytes   int64   `json:"actualBytes,omitempty"`
	SHA256        string  `json:"sha256,omitempty"`
	PairID        string  `json:"pairId,omitempty"`
	Role          string  `json:"role,omitempty"` // still, motion
	State         string  `json:"state"`          // pending, downloading, done, failed, skipped
	Error         string  `json:"error,omitempty"`
}

// Post represents an archived or recorded social media post.
type Post struct {
	ID               string  `json:"id"`
	Platform         string  `json:"platform"`
	RemotePostID     string  `json:"remotePostId"`
	SourceID         string  `json:"sourceId"`
	AuthorUID        string  `json:"authorUid"`
	AuthorName       string  `json:"authorName,omitempty"`
	Title            string  `json:"title,omitempty"`
	Text             string  `json:"text,omitempty"`
	PublishedAt      string  `json:"publishedAt,omitempty"`
	URL              string  `json:"url,omitempty"`
	Pinned           bool    `json:"pinned"`
	RootID           string  `json:"rootId,omitempty"`
	ArchiveRelDir    string  `json:"archiveRelDir,omitempty"`
	ManifestState    string  `json:"manifestState,omitempty"` // "", pending, complete, partial, failed
	SavedAt          string  `json:"savedAt,omitempty"`
	ArchiveIssue     string  `json:"archiveIssue,omitempty"`
	ActiveJobID      string  `json:"activeJobId,omitempty"`
	ManifestDigest   string  `json:"-"`
	ManifestRev      int64   `json:"manifestRevision,omitempty"`
	AssetsTotal      int     `json:"assetsTotal"`
	AssetsCompleted  int     `json:"assetsCompleted"`
	AssetsRestricted int     `json:"assetsRestricted"`
	AssetsFailed     int     `json:"assetsFailed"`
	Assets           []Asset `json:"assets,omitempty"`
	CreatedAt        string  `json:"createdAt"`
	UpdatedAt        string  `json:"updatedAt"`
}

const AssetSupporterOnly = "supporter_only"

type JobProgress struct {
	Discovery  bool `json:"discovery,omitempty"`
	RecordOnly bool `json:"recordOnly,omitempty"`
	Enqueued   int  `json:"enqueued,omitempty"`
	Selected   int  `json:"selected,omitempty"`
	VisibleEnd bool `json:"visibleEnd,omitempty"`
	Downloaded int  `json:"downloaded"`
	Restricted int  `json:"restricted"`
	Failed     int  `json:"failed"`
	Pending    int  `json:"pending"`
	Skipped    int  `json:"skipped"`
	Scanned    int  `json:"scanned"`
}

// Job records an async sync, download, identity check, or manifest commit task.
type Job struct {
	BatchID        string       `json:"batchId,omitempty"`
	PostCount      int          `json:"postCount,omitempty"`
	Progress       *JobProgress `json:"progress,omitempty"`
	ID             string       `json:"id"`
	Kind           string       `json:"kind"` // check_account, sync_incremental, sync_backfill, download_post, commit_manifest
	BusinessKey    string       `json:"businessKey"`
	AccountID      string       `json:"accountId,omitempty"`
	SubscriptionID string       `json:"subscriptionId,omitempty"`
	PostID         string       `json:"postId,omitempty"`
	State          string       `json:"state"`
	Attempt        int          `json:"attempt"`
	Summary        string       `json:"summary,omitempty"`
	ErrorCode      string       `json:"errorCode,omitempty"`
	ErrorMessage   string       `json:"errorMessage,omitempty"`
	DueAt          string       `json:"dueAt"`
	CreatedAt      string       `json:"createdAt"`
	UpdatedAt      string       `json:"updatedAt"`
}

// Overview aggregates status counts and tool availability without making platform requests.
type Overview struct {
	Version            string `json:"version"`
	ProtocolVersion    int    `json:"protocolVersion"`
	GalleryDLPath      string `json:"galleryDlPath,omitempty"`
	GalleryDLAvailable bool   `json:"galleryDlAvailable"`
	MediaExePath       string `json:"mediaExePath,omitempty"`
	MediaExeAvailable  bool   `json:"mediaExeAvailable"`

	AccountsCount    int                    `json:"accountsCount"`
	ActiveSubsCount  int                    `json:"activeSubsCount"`
	PostsCount       int                    `json:"postsCount"`
	BlockedCount     int                    `json:"blockedCount"`
	RunningJobsCount int                    `json:"runningJobsCount"`
	Platforms        []PlatformCapabilities `json:"platforms"`
}

// MediaManifest matches media-library's read-only post.json v1 contract verbatim.
type MediaManifest struct {
	SchemaVersion int                  `json:"schemaVersion"`
	Revision      int64                `json:"revision"`
	Platform      string               `json:"platform"`
	PostID        string               `json:"postId"`
	Author        MediaManifestAuthor  `json:"author"`
	Title         *string              `json:"title"`
	Text          *string              `json:"text"`
	PublishedAt   *string              `json:"publishedAt"`
	URL           *string              `json:"url"`
	State         string               `json:"state"` // partial, complete
	Assets        []MediaManifestAsset `json:"assets"`
}

type MediaManifestAuthor struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type MediaManifestAsset struct {
	AssetID string `json:"assetId"`
	Version int    `json:"version"`
	Order   int    `json:"order"`
	File    string `json:"file"`
	Kind    string `json:"kind"`
	Bytes   int64  `json:"bytes"`
	SHA256  string `json:"sha256,omitempty"`
	PairID  string `json:"pairId,omitempty"`
	Role    string `json:"role,omitempty"`
}

func nowISO() string {
	return time.Now().UTC().Format(time.RFC3339)
}
