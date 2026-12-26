package server

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
	"github.com/ANIAN0/nianagent-plugins/social/internal/platforms"
)

const (
	discoveryWindowSize = 25
	discoveryStep       = 20 // 5-post overlap between adjacent windows
	discoveryMaxPosts   = 150
	anchorHitThreshold  = 3
)

// Server exposes the loopback-only JSON HTTP API consumed by the Moon workbench /social proxy.
type Server struct {
	store    *core.Store
	registry *platforms.Registry

	token         string
	galleryDLPath string
	mediaExePath  string

	mu               sync.Mutex
	accountLocks     map[string]*sync.Mutex
	postLocks        [64]sync.Mutex
	requestLocks     [64]sync.Mutex
	activeRequests   int
	publishing       publicationRuntime
	waitingFavorites int
	libraryMu        sync.Mutex
	libraryTime      time.Time
	libraryExe       string
	libraries        []core.Root
	activityMu       sync.Mutex
	cancelByJob      map[string]context.CancelFunc
	activeSubJobs    map[string]string // subID -> jobID
}

func New(store *core.Store, registry *platforms.Registry, token, galleryDLPath, mediaExePath string) *Server {
	return &Server{
		store:    store,
		registry: registry,

		token:         token,
		galleryDLPath: platforms.ResolveGalleryDLPath(galleryDLPath),
		mediaExePath:  mediaExePath,
		accountLocks:  make(map[string]*sync.Mutex),
		cancelByJob:   make(map[string]context.CancelFunc),
		activeSubJobs: make(map[string]string),
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", s.handleHealth)
	mux.HandleFunc("GET /v1/overview", s.auth(s.handleOverview))
	s.registerPublishing(mux)

	// Accounts
	mux.HandleFunc("GET /v1/accounts/{id}/limits", s.auth(s.handleLimits))
	mux.HandleFunc("POST /v1/accounts/{id}/limits", s.auth(s.handleLimits))
	mux.HandleFunc("POST /v1/subscriptions/{id}/backfill", s.auth(s.handleBackfill))
	mux.HandleFunc("GET /v1/accounts", s.auth(s.handleListAccounts))
	mux.HandleFunc("POST /v1/accounts", s.auth(s.handleAddAccount))
	mux.HandleFunc("POST /v1/accounts/{id}/check", s.auth(s.handleCheckAccount))
	mux.HandleFunc("POST /v1/accounts/{id}/state", s.auth(s.handleSetAccountState))
	mux.HandleFunc("POST /v1/accounts/opencli", s.auth(s.handleOpenCLIAccount))

	// Roots & sources
	mux.HandleFunc("GET /v1/roots", s.auth(s.handleListRoots))
	mux.HandleFunc("POST /v1/roots", s.auth(s.handleAddRoot))
	mux.HandleFunc("POST /v1/sources/resolve", s.auth(s.handleResolveSource))

	// Subscriptions
	mux.HandleFunc("GET /v1/subscriptions", s.auth(s.handleListSubscriptions))
	mux.HandleFunc("POST /v1/subscriptions", s.auth(s.handleSaveSubscription))
	mux.HandleFunc("DELETE /v1/subscriptions/{id}", s.auth(s.handleDeleteSubscription))
	mux.HandleFunc("POST /v1/subscriptions/{id}/state", s.auth(s.handleSetSubState))
	mux.HandleFunc("POST /v1/subscriptions/{id}/sync", s.auth(s.handleSyncNow))

	mux.HandleFunc("POST /v1/subscriptions/{id}/browse", s.auth(s.handleBrowse))
	mux.HandleFunc("GET /v1/accounts/{id}/favorites", s.auth(s.handleFavorites))
	mux.HandleFunc("POST /v1/accounts/{id}/favorites/sync", s.auth(s.handleFavoriteSync))
	mux.HandleFunc("POST /v1/accounts/{id}/favorites/download", s.auth(s.handleFavoriteDownload))
	mux.HandleFunc("POST /v1/accounts/{id}/favorites/{post}/remove", s.auth(s.handleFavoriteRemove))
	mux.HandleFunc("POST /v1/posts/download", s.auth(s.handleDownload))
	// Posts & media library bridge
	mux.HandleFunc("GET /v1/posts/{id}/thumbnail/{asset}", s.auth(s.handleThumbnail))
	mux.HandleFunc("GET /v1/posts", s.auth(s.handleListPosts))
	mux.HandleFunc("GET /v1/posts/{id}", s.auth(s.handleGetPost))
	mux.HandleFunc("POST /v1/posts/{id}/check-archive", s.auth(s.handleCheckArchive))
	mux.HandleFunc("POST /v1/posts/{id}/open-media", s.auth(s.handleOpenMedia))
	mux.HandleFunc("POST /v1/posts/{id}/retry-assets", s.auth(s.handleRetryPostAssets))

	// Jobs
	mux.HandleFunc("GET /v1/jobs", s.auth(s.handleListJobs))
	mux.HandleFunc("POST /v1/jobs/{id}/control", s.auth(s.handleJobControl))

	return mux
}

// StartScheduler reconciles interrupted jobs on startup and checks due subscriptions every 30s.
func (s *Server) StartScheduler(ctx context.Context) {
	s.startPublishing(ctx)
	s.store.MarkActiveJobsInterrupted(ctx)
	s.refreshFavoriteActivity()
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.enqueueDueSubscriptions(ctx, false)
			}
		}
	}()
}

// RunDueOnce executes all currently due subscriptions synchronously (for CLI sync-due).
func (s *Server) RunDueOnce(ctx context.Context) (int, error) {
	s.store.MarkActiveJobsInterrupted(ctx)
	return s.enqueueDueSubscriptions(ctx, true), nil
}

func accountCanSync(acc core.Account, nowStr string) bool {
	switch acc.State {
	case core.AccountRiskPaused, core.AccountAuthRequired, core.AccountDisabled, core.AccountDisconnected:
		return false
	}
	if acc.BlockedUntil != "" && acc.BlockedUntil > nowStr {
		return false
	}
	return acc.HasCredential
}

func (s *Server) lockPost(id string) func() {
	var index uint32
	for _, v := range id {
		index = index*31 + uint32(v)
	}
	m := &s.postLocks[index%64]
	m.Lock()
	return m.Unlock
}
func (s *Server) lockAccount(accountID string) func() {
	m := s.accountMutex(accountID)
	m.Lock()
	return m.Unlock
}
func (s *Server) accountMutex(accountID string) *sync.Mutex {
	s.mu.Lock()
	m, ok := s.accountLocks[accountID]
	if !ok {
		m = &sync.Mutex{}
		s.accountLocks[accountID] = m
	}
	s.mu.Unlock()
	return m
}

func (s *Server) refreshFavoriteActivity() {
	if os.Getenv("MOON_SOCIAL_SCOPED") != "1" {
		return
	}
	s.activityMu.Lock()
	defer s.activityMu.Unlock()
	n, e := s.store.WaitingFavorites(context.Background())
	if e != nil {
		return
	}
	s.mu.Lock()
	s.waitingFavorites = n
	s.reportActivityLocked()
	s.mu.Unlock()
}

// The scoped process writes activity events after its startup handshake.
func (s *Server) reportActivityLocked() {
	if os.Getenv("MOON_SOCIAL_SCOPED") == "1" {
		_ = json.NewEncoder(os.Stdout).Encode(map[string]int{"activeJobs": len(s.cancelByJob) + s.activeRequests + s.waitingFavorites})
	}
}

func (s *Server) registerJobCancel(jobID, subID string, cancel context.CancelFunc) {
	s.mu.Lock()
	s.cancelByJob[jobID] = cancel
	if subID != "" {
		s.activeSubJobs[subID] = jobID
	}
	s.reportActivityLocked()
	s.mu.Unlock()
}

func (s *Server) unregisterJobCancel(jobID, subID string) {
	s.mu.Lock()
	delete(s.cancelByJob, jobID)
	if subID != "" && s.activeSubJobs[subID] == jobID {
		delete(s.activeSubJobs, subID)
	}
	s.reportActivityLocked()
	s.mu.Unlock()
}

func (s *Server) isSubRunning(subID string) bool {
	s.mu.Lock()
	_, ok := s.activeSubJobs[subID]
	s.mu.Unlock()
	return ok
}

func (s *Server) auth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.token != "" {
			got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
			if subtle.ConstantTimeCompare([]byte(got), []byte(s.token)) != 1 {
				writeErr(w, core.NewError(core.ErrCodeAuthRequired, 401, false, "auth", "check_token", "本机服务认证失败", nil))
				return
			}
		}
		s.mu.Lock()
		s.activeRequests++
		s.reportActivityLocked()
		s.mu.Unlock()
		defer func() {
			s.mu.Lock()
			s.activeRequests--
			s.reportActivityLocked()
			s.mu.Unlock()
		}()
		if key := r.Header.Get("X-Request-Id"); key != "" && r.Method == "POST" && r.URL.Path != "/v1/publishing/changes" {
			var index uint32
			for _, ch := range key {
				index = index*31 + uint32(ch)
			}
			m := &s.requestLocks[index%64]
			m.Lock()
			defer m.Unlock()
		}
		next(w, r)
	}
}

func requestID(r *http.Request, bodyReqID string) string {
	if id := strings.TrimSpace(r.Header.Get("X-Request-Id")); id != "" {
		return id
	}
	return strings.TrimSpace(bodyReqID)
}

func readBody(r *http.Request) ([]byte, error) {
	if r.Body == nil {
		return nil, nil
	}
	return io.ReadAll(io.LimitReader(r.Body, 4*1024*1024))
}

func (s *Server) checkIdempotency(w http.ResponseWriter, r *http.Request, op, reqID string, rawBody []byte) (string, bool) {
	if reqID == "" {
		return "", false
	}
	ref, err := s.store.CheckRequest(r.Context(), op, reqID, string(rawBody))
	if err != nil {
		writeErr(w, err)
		return "", true
	}
	return ref, false
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, 200, map[string]any{"ok": true, "version": core.AppVersion, "contract": 1, "pid": os.Getpid()})
}

func (s *Server) handleOverview(w http.ResponseWriter, r *http.Request) {
	acc, subs, posts, blocked, running := s.store.CountOverview(r.Context())
	gAvail := fileExists(s.galleryDLPath)
	exe, err := core.ResolveMediaExe(r.Context(), s.mediaExePath)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, core.Overview{
		Version:            core.AppVersion,
		ProtocolVersion:    core.ProtocolVersion,
		GalleryDLPath:      s.galleryDLPath,
		GalleryDLAvailable: gAvail,
		MediaExeAvailable:  exe != "",

		AccountsCount:    acc,
		ActiveSubsCount:  subs,
		PostsCount:       posts,
		BlockedCount:     blocked,
		RunningJobsCount: running,
		Platforms:        s.registry.ListCapabilities(),
	})
}

func (s *Server) handleListAccounts(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListAccounts(r.Context(), r.URL.Query().Get("platform"))
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"accounts": list})
}

func (s *Server) handleAddAccount(w http.ResponseWriter, r *http.Request) {
	raw, _ := readBody(r)
	var body struct {
		RequestID   string `json:"requestId"`
		Platform    string `json:"platform"`
		LoginUID    string `json:"loginUid"`
		DisplayName string `json:"displayName"`
		CookieText  string `json:"cookieText"`
	}
	if err := json.NewDecoder(bytes.NewReader(raw)).Decode(&body); err != nil {
		writeErr(w, core.NewError(core.ErrCodeInvalidArgument, 400, false, "account", "check_json", "请求 JSON 无效", err))
		return
	}
	reqID := requestID(r, body.RequestID)
	if ref, handled := s.checkIdempotency(w, r, "add_account", reqID, raw); handled {
		return
	} else if ref != "" {
		if acc, err := s.store.GetAccount(r.Context(), ref); err == nil {
			writeJSON(w, 200, acc)
			return
		}
	}

	adapter, ok := s.registry.Get(strings.ToLower(strings.TrimSpace(body.Platform)))
	if !ok {
		writeErr(w, core.NewError(core.ErrCodeUnsupported, 400, false, "account", "select_platform", "不支持的平台", nil))
		return
	}
	if adapter.Capabilities().RiskFrozen {
		writeErr(w, core.NewError(core.ErrCodeRiskPaused, 403, false, "account", "manual_review", adapter.Capabilities().StatusNote, nil))
		return
	}
	acc, err := s.store.UpsertAccount(r.Context(), body.Platform, body.LoginUID, body.DisplayName, core.AccountUnverified, []byte(body.CookieText))
	if err != nil {
		writeErr(w, err)
		return
	}

	if e := s.store.SaveRequest(context.Background(), "add_account", reqID, string(raw), acc.ID); e != nil {
		writeErr(w, conflict("操作已受理，回执保存失败，请刷新核对结果后再操作"))
		return
	}
	writeJSON(w, 200, acc)
}

func (s *Server) handleOpenCLIAccount(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Platform  string `json:"platform"`
		AccountID string `json:"accountId"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&body) != nil || decoder.Decode(new(any)) != io.EOF {
		writeErr(w, core.NewError(core.ErrCodeInvalidArgument, 400, false, "account", "check_json", "请求 JSON 无效", nil))
		return
	}
	reqID := requestID(r, "")
	raw, _ := json.Marshal(body)
	if ref, done := s.checkIdempotency(w, r, "opencli", reqID, raw); done {
		return
	} else if ref != "" {
		acc, e := s.store.GetAccount(r.Context(), ref)
		if e != nil {
			writeErr(w, e)
			return
		}
		writeJSON(w, 200, map[string]any{"account": acc, "message": "已处理该绑定"})
		return
	}
	plat := body.Platform
	adapter, ok := s.registry.Get(plat)
	if !ok || !adapter.Capabilities().Auth || adapter.Capabilities().RiskFrozen {
		writeErr(w, core.NewError(core.ErrCodeUnsupported, 400, false, "account", "select_platform", "该平台暂不支持 OpenCLI 绑定", nil))
		return
	}
	var existing core.Account
	if body.AccountID != "" {
		var err error
		existing, err = s.store.GetAccount(r.Context(), body.AccountID)
		if err != nil {
			writeErr(w, err)
			return
		}
		if existing.Platform != plat {
			writeErr(w, core.NewError(core.ErrCodeRequestConflict, 409, false, "account", "check_platform", "原账号平台不匹配", nil))
			return
		}
	}
	rawCookie, err := readOpenCLISession(r.Context(), plat)
	if err != nil {
		writeErr(w, err)
		return
	}
	defer clear(rawCookie)
	ver, verr := adapter.VerifySession(r.Context(), rawCookie)
	if verr != nil {
		writeErr(w, verr)
		return
	}
	if ver.State != core.AccountReady || ver.LoginUID == "" || ver.LoginUID == "<nil>" {
		switch ver.State {
		case core.AccountRiskPaused:
			writeErr(w, core.NewError(core.ErrCodeRiskPaused, 403, false, "account", "verify", ver.Message, nil))
		case core.AccountRateLimited:
			writeErr(w, core.NewError(core.ErrCodeRateLimited, 429, true, "account", "wait", ver.Message, nil))
		case core.AccountAuthRequired:
			writeErr(w, core.NewError(core.ErrCodeAuthRequired, 401, true, "account", "login_site", ver.Message, nil))
		default:
			writeErr(w, core.NewError(core.ErrCodeSourceUnavailable, 502, true, "account", "retry", ver.Message, nil))
		}
		return
	}
	name := ver.DisplayName
	if body.AccountID != "" {
		if existing.LoginUID != ver.LoginUID {
			writeErr(w, core.NewError(core.ErrCodeRequestConflict, 409, false, "account", "check_uid", "浏览器登录的账号与原账号不一致，请切换账号后重试", nil))
			return
		}
		name = existing.DisplayName
	}
	acc, err := s.store.UpsertAccount(r.Context(), plat, ver.LoginUID, name, core.AccountReady, rawCookie)
	if err != nil {
		writeErr(w, err)
		return
	}

	if e := s.store.SaveRequest(context.Background(), "opencli", reqID, string(raw), acc.ID); e != nil {
		writeErr(w, conflict("操作已受理，回执保存失败，请刷新核对结果后再操作"))
		return
	}
	writeJSON(w, 200, map[string]any{"account": acc, "message": ver.Message})
}

func (s *Server) handleCheckAccount(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	unlock := s.lockAccount(id)
	defer unlock()
	if acc, e := s.store.GetAccount(r.Context(), id); e == nil && acc.BlockedUntil > iso(time.Now()) {
		writeErr(w, core.NewError(core.ErrCodeRateLimited, 429, true, "account", "wait", "账号冷却中", nil))
		return
	}
	acc, err := s.store.GetAccount(r.Context(), id)
	if err != nil {
		writeErr(w, err)
		return
	}
	adapter, ok := s.registry.Get(acc.Platform)
	if !ok {
		writeErr(w, core.NewError(core.ErrCodeUnsupported, 400, false, "account", "check_platform", "不支持的平台", nil))
		return
	}
	secret, _, err := s.store.LoadAccountSecret(r.Context(), id)
	if err != nil {
		_ = s.store.UpdateAccountState(r.Context(), id, core.AccountAuthRequired, err.Error(), "", "", false)
		writeErr(w, err)
		return
	}
	res, verr := adapter.VerifySession(r.Context(), secret)
	if verr != nil {
		writeErr(w, verr)
		return
	}
	verifiedAt := ""
	blockedUntil := ""
	if res.State == core.AccountReady {
		if res.LoginUID != "" && res.LoginUID != acc.LoginUID {
			_ = s.store.UpdateAccountState(r.Context(), id, core.AccountAuthRequired, "登录身份与绑定 UID 不一致", "", "", false)
			writeErr(w, core.NewError(core.ErrCodeAuthRequired, 409, false, "account", "relogin", "登录身份与绑定 UID 不一致，已保留原绑定", nil))
			return
		}
		verifiedAt = time.Now().UTC().Format(time.RFC3339)
	} else if res.State == core.AccountRateLimited {
		blockedUntil = time.Now().UTC().Add(30 * time.Minute).Format(time.RFC3339)
	}
	_ = s.store.UpdateAccountState(r.Context(), id, res.State, res.Message, verifiedAt, blockedUntil, false)
	updated, _ := s.store.GetAccount(r.Context(), id)
	writeJSON(w, 200, map[string]any{"account": updated, "message": res.Message})
}

func (s *Server) handleSetAccountState(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Action string `json:"action"` // disable, enable, disconnect, acknowledgeRisk
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, core.NewError(core.ErrCodeInvalidArgument, 400, false, "account", "check_json", "请求 JSON 无效", err))
		return
	}
	switch body.Action {
	case "disable":
		_ = s.store.UpdateAccountState(r.Context(), id, core.AccountDisabled, "", "", "", false)
	case "enable", "acknowledgeRisk":
		_ = s.store.UpdateAccountState(r.Context(), id, core.AccountUnverified, "", "", "", false)
	case "disconnect":
		_ = s.store.UpdateAccountState(r.Context(), id, core.AccountDisconnected, "已断开授权", "", "", true)
	default:
		writeErr(w, core.NewError(core.ErrCodeInvalidArgument, 400, false, "account", "check_action", "未知账号动作", nil))
		return
	}
	acc, err := s.store.GetAccount(r.Context(), id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, acc)
}

func (s *Server) resolveRoot(ctx context.Context, id string) (core.Root, error) {
	if strings.HasPrefix(id, "lib_") {
		exe, err := core.ResolveMediaExe(ctx, s.mediaExePath)
		if err != nil {
			return core.Root{}, err
		}
		return core.MediaRoot(ctx, exe, id)
	}
	return s.store.GetRoot(ctx, id)
}

func (s *Server) handleListRoots(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListRoots(r.Context())
	if err != nil {
		writeErr(w, err)
		return
	}
	warning := ""
	if exe, err := core.ResolveMediaExe(r.Context(), s.mediaExePath); err != nil {
		warning = core.AsError(err).Message
	} else if exe != "" {
		s.libraryMu.Lock()
		libs := s.libraries
		var lookupErr error
		if s.libraryExe != exe || time.Since(s.libraryTime) > 15*time.Second {
			libs, lookupErr = core.MediaLibraries(r.Context(), exe)
			complete := lookupErr == nil && r.Context().Err() == nil
			for _, lib := range libs {
				if lib.State == "timeout" || lib.State == "unknown" {
					complete = false
					break
				}
			}
			if complete {
				s.libraryExe, s.libraries, s.libraryTime = exe, libs, time.Now()
			}
		}
		s.libraryMu.Unlock()
		if lookupErr != nil {
			warning = core.AsError(lookupErr).Message
		} else {
			list = append(libs, list...)
		}
	}
	writeJSON(w, 200, map[string]any{"roots": list, "warning": warning})
}

func (s *Server) handleAddRoot(w http.ResponseWriter, r *http.Request) {
	raw, _ := readBody(r)
	var body struct {
		RequestID string `json:"requestId"`
		Path      string `json:"path"`
	}
	if err := json.NewDecoder(bytes.NewReader(raw)).Decode(&body); err != nil {
		writeErr(w, core.NewError(core.ErrCodeInvalidArgument, 400, false, "root", "check_json", "请求 JSON 无效", err))
		return
	}
	reqID := requestID(r, body.RequestID)
	if ref, handled := s.checkIdempotency(w, r, "add_root", reqID, raw); handled {
		return
	} else if ref != "" {
		if root, err := s.store.GetRoot(r.Context(), ref); err == nil {
			writeJSON(w, 200, root)
			return
		}
	}
	root, err := s.store.RegisterRoot(r.Context(), body.Path)
	if err != nil {
		writeErr(w, err)
		return
	}

	if e := s.store.SaveRequest(context.Background(), "add_root", reqID, string(raw), root.ID); e != nil {
		writeErr(w, conflict("操作已受理，回执保存失败，请刷新核对结果后再操作"))
		return
	}
	writeJSON(w, 200, root)
}

func (s *Server) handleResolveSource(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Platform string `json:"platform"`
		URL      string `json:"url"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, core.NewError(core.ErrCodeInvalidArgument, 400, false, "source", "check_json", "请求 JSON 无效", err))
		return
	}
	adapter, ok := s.registry.Get(strings.ToLower(strings.TrimSpace(body.Platform)))
	if !ok {
		writeErr(w, core.NewError(core.ErrCodeUnsupported, 400, false, "source", "select_platform", "不支持的平台", nil))
		return
	}
	src, err := adapter.ResolveSource(r.Context(), body.URL)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"source": src, "capabilities": adapter.Capabilities()})
}

func (s *Server) handleListSubscriptions(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListSubscriptions(r.Context())
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"subscriptions": list})
}

func (s *Server) handleSaveSubscription(w http.ResponseWriter, r *http.Request) {
	raw, _ := readBody(r)
	var body struct {
		RequestID        string `json:"requestId"`
		ID               string `json:"id"`
		Platform         string `json:"platform"`
		ExpectedUID      string `json:"expectedUid"`
		ProfileURL       string `json:"profileUrl"`
		SourceName       string `json:"sourceName"`
		AccountID        string `json:"accountId"`
		RootID           string `json:"rootId"`
		Mode             string `json:"mode"`
		IntervalMinutes  int    `json:"intervalMinutes"`
		HistoryScope     string `json:"historyScope"`
		InitialDownload  string `json:"initialDownload"`
		Since            string `json:"since"`
		RecentDays       int    `json:"recentDays"`
		IncludeImages    *bool  `json:"includeImages"`
		IncludeVideos    *bool  `json:"includeVideos"`
		ExpectedRevision int64  `json:"expectedRevision"`
	}
	if err := json.NewDecoder(bytes.NewReader(raw)).Decode(&body); err != nil {
		writeErr(w, core.NewError(core.ErrCodeInvalidArgument, 400, false, "subscription", "check_json", "请求 JSON 无效", err))
		return
	}
	reqID := requestID(r, body.RequestID)
	if ref, handled := s.checkIdempotency(w, r, "save_sub", reqID, raw); handled {
		return
	} else if ref != "" {
		if sub, err := s.store.GetSubscription(r.Context(), ref); err == nil {
			writeJSON(w, 200, sub)
			return
		}
	}

	adapter, ok := s.registry.Get(strings.ToLower(strings.TrimSpace(body.Platform)))
	if !ok {
		writeErr(w, core.NewError(core.ErrCodeUnsupported, 400, false, "subscription", "select_platform", "不支持的平台", nil))
		return
	}
	resolved, err := adapter.ResolveSource(r.Context(), body.ProfileURL)
	if err != nil {
		writeErr(w, err)
		return
	}
	account, err := s.store.GetAccount(r.Context(), body.AccountID)
	if err != nil {
		writeErr(w, err)
		return
	}
	if body.ExpectedUID != "" && resolved.RemoteUID != body.ExpectedUID {
		writeErr(w, conflict("作者身份与预览不一致，请重新解析主页"))
		return
	}
	if account.Platform != resolved.Platform {
		writeErr(w, core.NewError(core.ErrCodeInvalidArgument, 400, false, "subscription", "select_account", "请选择与订阅平台一致的账号", nil))
		return
	}
	if body.Mode == "" {
		body.Mode = core.SubModeArchive
	}
	if body.Mode != core.SubModeArchive && body.Mode != core.SubModeRecord {
		writeErr(w, badRequest("订阅方式无效"))
		return
	}
	now := time.Now()
	initial, e := initialDownload(body.InitialDownload, body.Since, now)
	if e != nil {
		writeErr(w, e)
		return
	}
	if body.ID != "" && initial != nil {
		writeErr(w, badRequest("已有订阅请使用补采历史"))
		return
	}
	if body.InitialDownload != "" || body.ID != "" {
		body.HistoryScope = core.ScopeFromNow
		body.RecentDays = 0
	}
	if body.RootID == "" && (body.Mode == core.SubModeArchive || initial != nil) {
		writeErr(w, badRequest("请选择保存位置"))
		return
	}
	if body.RootID != "" {
		root, err := s.resolveRoot(r.Context(), body.RootID)
		if err != nil {
			writeErr(w, err)
			return
		}
		if root.State != "online" {
			writeErr(w, core.NewError(core.ErrCodeRootOffline, 409, true, "root", "check_folder", "归档目录离线", nil))
			return
		}
	}
	if strings.TrimSpace(body.SourceName) != "" {
		resolved.Name = strings.TrimSpace(body.SourceName)
	}
	src, err := s.store.UpsertSource(r.Context(), resolved.Platform, resolved.RemoteUID, resolved.ProfileURL, resolved.Name, "")
	if err != nil {
		writeErr(w, err)
		return
	}
	if body.ID != "" {
		original, e := s.store.GetSubscription(r.Context(), body.ID)
		if e != nil {
			writeErr(w, e)
			return
		}
		if original.SourceID != src.ID {
			writeErr(w, conflict("不能更换订阅作者"))
			return
		}
	}
	incImg := true
	if body.IncludeImages != nil {
		incImg = *body.IncludeImages
	}
	incVid := true
	if body.IncludeVideos != nil {
		incVid = *body.IncludeVideos
	}
	if !incImg && !incVid {
		writeErr(w, badRequest("至少选择一种下载类型"))
		return
	}
	next := ""
	if initial != nil {
		interval := body.IntervalMinutes
		if interval <= 0 {
			interval = 1440
		}
		next = iso(now.Add(time.Duration(max(15, interval)) * time.Minute))
	}
	sub, err := s.store.SaveSubscription(r.Context(), core.Subscription{
		BaselineAt: iso(now), NextRunAt: next,
		ID:            body.ID,
		SourceID:      src.ID,
		AccountID:     body.AccountID,
		RootID:        body.RootID,
		Mode:          body.Mode,
		State:         core.SubStateActive,
		IntervalMin:   body.IntervalMinutes,
		HistoryScope:  body.HistoryScope,
		RecentDays:    body.RecentDays,
		IncludeImages: incImg,
		IncludeVideos: incVid,
	}, body.ExpectedRevision, initial)
	if err != nil {
		writeErr(w, err)
		return
	}

	if e := s.store.SaveRequest(context.Background(), "save_sub", reqID, string(raw), sub.ID); e != nil {
		writeErr(w, conflict("操作已受理，回执保存失败，请刷新核对结果后再操作"))
		return
	}
	if sub.InitialJobID != "" {
		go s.runTransfer(context.Background(), sub.InitialJobID)
	} else if body.ID == "" {
		// Discover the first page immediately. The scheduler retries if the account isn't ready yet.
		if j, e := s.newTransfer(r.Context(), sub, "sync_incremental", "", core.Checkpoint{}); e == nil {
			go s.runTransfer(context.Background(), j.ID)
		}
	}
	writeJSON(w, 200, sub)
}

func (s *Server) handleDeleteSubscription(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.store.SetSubscriptionState(r.Context(), id, core.SubStateRemoved); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"id": id, "state": core.SubStateRemoved})
}

func (s *Server) handleSetSubState(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Action string `json:"action"` // pause, resume, unsubscribe
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, core.NewError(core.ErrCodeInvalidArgument, 400, false, "subscription", "check_json", "请求 JSON 无效", err))
		return
	}
	state := ""
	switch body.Action {
	case "pause":
		state = core.SubStatePaused
	case "resume":
		state = core.SubStateActive
	case "unsubscribe":
		state = core.SubStateRemoved
	default:
		writeErr(w, core.NewError(core.ErrCodeInvalidArgument, 400, false, "subscription", "check_action", "未知订阅动作", nil))
		return
	}
	if err := s.store.SetSubscriptionState(r.Context(), id, state); err != nil {
		writeErr(w, err)
		return
	}
	sub, err := s.store.GetSubscription(r.Context(), id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, sub)
}

func (s *Server) handleSyncNow(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	sub, err := s.store.GetSubscription(r.Context(), id)
	if err != nil {
		writeErr(w, err)
		return
	}
	if sub.Source == nil {
		writeErr(w, core.NewError(core.ErrCodeNotFound, 404, false, "sync", "check_sub", "订阅缺少来源信息", nil))
		return
	}
	if s.isSubRunning(sub.ID) {
		writeErr(w, core.NewError(core.ErrCodeRequestConflict, 409, true, "sync", "wait", "该订阅已有正在执行的同步任务", nil))
		return
	}
	acc, err := s.store.GetAccount(r.Context(), sub.AccountID)
	if err != nil {
		writeErr(w, err)
		return
	}
	if acc.State == core.AccountRiskPaused || acc.State == core.AccountDisabled || acc.State == core.AccountDisconnected {
		writeErr(w, core.NewError(core.ErrCodeRiskPaused, 403, false, "account", "check_account", "关联账号当前不可用于同步", nil))
		return
	}
	reqID := requestID(r, "")
	if ref, handled := s.checkIdempotency(w, r, "sync_sub:"+id, reqID, []byte(id)); handled {
		return
	} else if ref != "" {
		if job, gerr := s.store.GetJob(r.Context(), ref); gerr == nil {
			writeJSON(w, 202, job)
			return
		}
	}

	job, err := s.newTransfer(r.Context(), sub, "sync_incremental", "", core.Checkpoint{})
	if err != nil {
		writeErr(w, err)
		return
	}

	if e := s.store.SaveRequest(context.Background(), "sync_sub:"+id, reqID, id, job.ID); e != nil {
		writeErr(w, conflict("操作已受理，回执保存失败，请刷新核对结果后再操作"))
		return
	}

	go s.runTransfer(context.Background(), job.ID)
	writeJSON(w, 202, job)
}

func (s *Server) persist(ctx context.Context, dp platforms.DiscoveredPost, source core.Source, favorite *core.FavoriteRef) (core.Post, error) {
	assets := make([]core.Asset, 0, len(dp.Assets))
	for _, da := range dp.Assets {

		assets = append(assets, core.Asset{
			AssetKey: da.AssetKey, Duration: da.Duration, Preview: da.Preview,
			Version:       1,
			SortOrder:     da.SortOrder,
			Kind:          da.Kind,
			RemoteURL:     da.RemoteURL,
			ExpectedBytes: da.ExpectedBytes,
			PairID:        da.PairID,
			Role:          da.Role,
			State:         "available",
		})
	}

	return s.store.UpsertPostWithAssets(ctx, core.Post{
		Platform:     source.Platform,
		RemotePostID: dp.RemotePostID,
		SourceID:     source.ID,
		AuthorUID:    dp.AuthorUID,
		AuthorName:   dp.AuthorName,
		Title:        dp.Title,
		Text:         dp.Text,
		PublishedAt:  dp.PublishedAt,
		URL:          dp.URL,
		Pinned:       dp.Pinned,
	}, assets, favorite)
}
func (s *Server) handleRetryPostAssets(w http.ResponseWriter, r *http.Request) {
	postID := r.PathValue("id")
	post, err := s.store.GetPost(r.Context(), postID)
	if err != nil {
		writeErr(w, err)
		return
	}
	if post.RootID == "" || post.ArchiveRelDir == "" {
		writeErr(w, core.NewError(core.ErrCodeInvalidArgument, 400, false, "post", "record_only", "该作品仅为记录模式，没有本地归档目录", nil))
		return
	}
	root, err := s.resolveRoot(r.Context(), post.RootID)
	if err != nil || root.State != "online" {
		writeErr(w, core.NewError(core.ErrCodeRootOffline, 400, true, "root", "check_folder", "归档根目录离线或不存在", err))
		return
	}
	subs, _ := s.store.ListSubscriptions(r.Context())
	var matchedSub *core.Subscription
	for i := range subs {
		if subs[i].SourceID == post.SourceID && subs[i].AccountID != "" {
			matchedSub = &subs[i]
			break
		}
	}
	if matchedSub == nil {
		writeErr(w, core.NewError(core.ErrCodeNotFound, 404, false, "account", "check_sub", "未找到该作品关联的订阅账号", nil))
		return
	}
	var c core.Checkpoint
	if r.URL.Query().Get("checkAccess") == "1" {
		var ids []string
		for _, a := range post.Assets {
			if a.State == core.AssetSupporterOnly {
				ids = append(ids, a.ID)
			}
		}
		if len(ids) == 0 {
			writeErr(w, conflict("权限状态已变化，请刷新作品"))
			return
		}
		c.CheckAccess = true
		c.Selected = map[string][]string{post.ID: ids}
	} else if post.AssetsRestricted > 0 && post.AssetsRestricted+post.AssetsCompleted == post.AssetsTotal {
		writeErr(w, conflict("剩余附件为充电专属，请在获得权限后从作品明细重新下载"))
		return
	}
	job, err := s.newTransfer(r.Context(), *matchedSub, "download_post", post.ID, c)
	if err != nil {
		writeErr(w, err)
		return
	}
	go s.runTransfer(context.Background(), job.ID)
	writeJSON(w, 202, job)
}

func (s *Server) handleListPosts(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	list, err := s.store.ListPosts(r.Context(), q.Get("sourceId"), q.Get("state"), q.Get("q"), q.Get("before"), limit)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"posts": list})
}

func (s *Server) handleGetPost(w http.ResponseWriter, r *http.Request) {
	post, err := s.store.GetPost(r.Context(), r.PathValue("id"))
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, post)
}

func (s *Server) handleThumbnail(w http.ResponseWriter, r *http.Request) {
	p, err := s.store.GetPost(r.Context(), r.PathValue("id"))
	if err != nil {
		writeErr(w, err)
		return
	}
	for _, a := range p.Assets {
		if a.ID == r.PathValue("asset") && (a.State != "done" || !strings.HasPrefix(p.RootID, "lib_")) {
			s.servePreview(w, r, p, a)
			return
		}
	}
	if strings.HasPrefix(p.RootID, "lib_") {
		for _, a := range p.Assets {
			if a.ID != r.PathValue("asset") || a.State != "done" {
				continue
			}
			exe, err := core.ResolveMediaExe(r.Context(), s.mediaExePath)
			if err != nil {
				writeErr(w, err)
				return
			}
			thumb, err := core.Thumbnail(r.Context(), exe, p, a)
			if err != nil {
				writeErr(w, err)
				return
			}
			w.Header().Set("Content-Type", thumb.Mime)
			w.Header().Set("X-Content-Type-Options", "nosniff")
			http.ServeFile(w, r, thumb.Path)
			return
		}
	}
	http.NotFound(w, r)
}

func (s *Server) handleOpenMedia(w http.ResponseWriter, r *http.Request) {
	post, err := s.store.GetPost(r.Context(), r.PathValue("id"))
	if err != nil {
		writeErr(w, err)
		return
	}
	if post.RootID == "" || post.ArchiveRelDir == "" {
		writeErr(w, core.NewError(core.ErrCodeInvalidArgument, 400, false, "media_library", "record_only", "该作品仅为记录模式，尚无本地归档目录", nil))
		return
	}
	root, err := s.resolveRoot(r.Context(), post.RootID)
	if err != nil {
		writeErr(w, err)
		return
	}
	key := ""
	if id := r.URL.Query().Get("assetId"); id != "" {
		for _, a := range post.Assets {
			if a.ID == id && a.State == "done" {
				key = a.AssetKey
				break
			}
		}
		if key == "" {
			http.NotFound(w, r)
			return
		}
	}
	exe, err := core.ResolveMediaExe(r.Context(), s.mediaExePath)
	if err != nil {
		writeErr(w, err)
		return
	}
	if err := core.OpenInMediaLibrary(r.Context(), exe, root, post, key); err != nil {
		if issue := s.checkArchive(r.Context(), post.ID, false); issue != nil {
			writeErr(w, issue)
			return
		}
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"state": "launched"})
}

func (s *Server) handleListJobs(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	filter := r.URL.Query().Get("filter")
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	counts, err := s.store.JobCounts(r.Context())
	if err != nil {
		writeErr(w, err)
		return
	}
	if filter == "" {
		filter = "all"
	}
	if _, ok := counts[filter]; !ok || offset < 0 {
		writeErr(w, badRequest("任务分页参数无效"))
		return
	}
	live, err := s.store.ListJobs(r.Context(), 0, 0, "live")
	if err != nil {
		writeErr(w, err)
		return
	}
	list, err := s.store.ListJobs(r.Context(), limit, offset, filter)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"jobs": list, "counts": counts, "live": live})
}

func (s *Server) handleJobControl(w http.ResponseWriter, r *http.Request) {
	jobID := r.PathValue("id")
	var body struct {
		Action string `json:"action"` // cancel, retry, reconcile
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, core.NewError(core.ErrCodeInvalidArgument, 400, false, "job", "check_json", "请求 JSON 无效", err))
		return
	}
	job, err := s.store.GetJob(r.Context(), jobID)
	if err != nil {
		writeErr(w, err)
		return
	}

	if strings.HasPrefix(job.BusinessKey, "transfer:") {
		s.controlTransfer(w, r, job, body.Action)
		return
	}
	switch body.Action {
	case "retry":
		if job.State == core.JobRunning || job.State == core.JobQueued || job.State == core.JobSucceeded {
			writeErr(w, conflict("当前任务不可重试"))
			return
		}
		if job.Kind != "sync_incremental" && job.Kind != "download_post" && job.Kind != "sync_backfill" {
			writeErr(w, badRequest("该任务不可重试"))
			return
		}
		sub, e := s.store.GetSubscription(r.Context(), job.SubscriptionID)
		if e != nil {
			writeErr(w, e)
			return
		}
		next, e := s.newTransfer(r.Context(), sub, job.Kind, job.PostID, core.Checkpoint{})
		if e != nil {
			writeErr(w, e)
			return
		}
		go s.runTransfer(context.Background(), next.ID)
		writeJSON(w, 202, next)
	case "reconcile":
		if job.State != core.JobBlocked {
			writeErr(w, conflict("任务已变化，请刷新"))
			return
		}
		state, msg := core.JobFailed, "请重试任务"
		if job.PostID != "" {
			if e := s.checkArchive(r.Context(), job.PostID, true); e != nil {
				writeErr(w, e)
				return
			}
			p, err := s.store.GetPost(r.Context(), job.PostID)
			if err != nil {
				writeErr(w, err)
				return
			}
			if p.AssetsCompleted == p.AssetsTotal && p.ManifestState == "complete" {
				state, msg = core.JobSucceeded, "已核对归档"
			} else {
				msg = "仍有未完成附件，请重试下载"
			}
		}
		if e := s.store.Transition(r.Context(), jobID, job.State, state, "", msg, ""); e != nil {
			writeErr(w, e)
			return
		}
		updated, e := s.store.GetJob(r.Context(), jobID)
		if e != nil {
			writeErr(w, e)
			return
		}
		writeJSON(w, 200, updated)
	default:
		writeErr(w, core.NewError(core.ErrCodeInvalidArgument, 400, false, "job", "check_action", "未知任务控制动作", nil))
	}
}

func computeLowerBound(sub core.Subscription) time.Time {
	switch sub.HistoryScope {
	case core.ScopeAllVisible:
		return time.Time{}
	case core.ScopeRecentDays:
		days := sub.RecentDays
		if days <= 0 {
			days = 7
		}
		return time.Now().UTC().AddDate(0, 0, -days)
	default: // from_now
		if t, ok := parsePostTime(sub.BaselineAt); ok {
			return t
		}
		return time.Time{}
	}
}

func parsePostTime(raw string) (time.Time, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05", "2006-01-02 15:04:05", "2006-01-02"} {
		if t, err := time.Parse(layout, raw); err == nil {
			return t.UTC(), true
		}
	}
	return time.Time{}, false
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	data, err := json.Marshal(v)
	if err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":{"code":"internal","message":"响应 JSON 序列化失败","retryable":false}}`))
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

func writeErr(w http.ResponseWriter, err error) {
	ce := core.AsError(err)
	st := ce.Status
	if st <= 0 {
		st = 500
	}
	writeJSON(w, st, map[string]any{"error": ce})
}

func fileExists(p string) bool {
	if strings.TrimSpace(p) == "" {
		return false
	}
	info, err := os.Stat(p)
	return err == nil && !info.IsDir()
}
