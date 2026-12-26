package platforms

import (
	"context"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

// DiscoveredPost is a normalized feed entry produced by an adapter before persistence.
type DiscoveredPost struct {
	RemotePostID string
	AuthorUID    string
	AuthorName   string
	Title        string
	Text         string
	PublishedAt  string
	URL          string
	Pinned       bool
	Assets       []DiscoveredAsset
}

// DiscoveredAsset describes one attachment observed during feed discovery.
type DiscoveredAsset struct {
	Duration      float64
	Preview       string
	AssetKey      string
	SortOrder     int
	Kind          string // image, gif, video
	RemoteURL     string
	ExpectedBytes int64
	PairID        string
	Role          string // still, motion
}

// VerifyResult reports the verified login identity of a credential blob.
type VerifyResult struct {
	LoggedIn    bool
	LoginUID    string
	DisplayName string
	State       string // ready, auth_required, unknown, risk_paused
	Message     string
}

// Adapter defines the uniform platform contract for horizontal expansion.
type Adapter interface {
	Capabilities() core.PlatformCapabilities
	VerifySession(ctx context.Context, rawCookie []byte) (VerifyResult, error)
	ResolveSource(ctx context.Context, inputURL string) (core.Source, error)
	FetchFeedWindow(ctx context.Context, rawCookie []byte, source core.Source, start, end, seconds int, count *int) ([]DiscoveredPost, error)
	DownloadAsset(ctx context.Context, rawCookie []byte, post core.Post, asset core.Asset, dstDir string, seconds int) (core.DownloadResult, error)
}

// PostDownloader shares transient media links only within one post and account.
type PostDownloader interface {
	ForPost(ctx context.Context, raw []byte, p core.Post, dir string, reserveDetail func() (int, error)) func(core.Asset) (core.DownloadResult, error)
}

// CursorFeed supplies an opaque continuation instead of ordinal ranges.
type CursorFeed interface {
	FetchPage(context.Context, []byte, core.Source, int, int, int) ([]DiscoveredPost, int, error)
}

// Registry holds all registered platform adapters.
type Registry struct {
	byID map[string]Adapter
	list []Adapter
}

func NewRegistry(galleryDLPath string) *Registry {
	r := &Registry{byID: make(map[string]Adapter)}
	for _, a := range []Adapter{
		NewWeiboAdapter(galleryDLPath),
		NewXAdapter(galleryDLPath),
		&DouyinAdapter{},
		&BilibiliAdapter{gallery: ResolveGalleryDLPath(galleryDLPath)},
		NewWechatStub(),
		NewXHSFrozenStub(),
	} {
		caps := a.Capabilities()
		r.byID[caps.Platform] = a
		r.list = append(r.list, a)
	}
	return r
}

func (r *Registry) Get(platform string) (Adapter, bool) {
	a, ok := r.byID[platform]
	return a, ok
}

func (r *Registry) ListCapabilities() []core.PlatformCapabilities {
	out := make([]core.PlatformCapabilities, 0, len(r.list))
	for _, a := range r.list {
		out = append(out, a.Capabilities())
	}
	return out
}
