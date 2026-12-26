package core

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// Explicit choices are authoritative. Automatic candidates must speak the
// media CLI protocol before they can shadow a later PATH entry or Moon.
func ResolveMediaExe(ctx context.Context, configured string) (string, error) {
	override, set := os.LookupEnv("MOON_APPLICATION_MEDIA_LIBRARY")
	if configured != "" || set {
		if configured == "" {
			configured = override
		}
		if !validMediaExecutable(configured) {
			return "", NewError(ErrCodeInvalidArgument, 400, false, "media_library", "configure_media_exe", "请指定媒体库程序的绝对路径", nil)
		}
		if _, err := mediaCapabilities(ctx, configured); err != nil {
			return "", err
		}
		return configured, nil
	}
	dirs := filepath.SplitList(os.Getenv("PATH"))
	for _, name := range []string{"media-library", "media"} {
		if filepath.Separator == '\\' {
			name += ".exe"
		}
		for _, dir := range dirs {
			if ctx.Err() != nil {
				return "", ctx.Err()
			}
			exe := filepath.Join(dir, name)
			if !validMediaExecutable(exe) {
				continue
			}
			if _, err := mediaCapabilities(ctx, exe); err == nil {
				return exe, nil
			}
		}
	}
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	registry := os.Getenv("MOON_NATIVE_APPLICATIONS")
	if registry == "" {
		return "", nil
	}
	var snapshot struct {
		SchemaVersion int
		Applications  map[string]struct{ Executable, BuildID string }
	}
	raw, err := os.ReadFile(registry)
	if os.IsNotExist(err) {
		return "", nil
	}
	if err == nil {
		err = json.Unmarshal(raw, &snapshot)
	}
	invalid := func() error {
		return NewError(ErrCodeInvalidArgument, 500, false, "media_library", "check_registry", "无法读取 Moon 原生应用清单，请检查 native-applications.json", err)
	}
	if err != nil || snapshot.SchemaVersion != 1 || snapshot.Applications == nil {
		return "", invalid()
	}
	app, ok := snapshot.Applications["media-library"]
	if !ok {
		return "", nil
	}
	if app.BuildID == "" || !validMediaExecutable(app.Executable) {
		return "", invalid()
	}
	if _, err := mediaCapabilities(ctx, app.Executable); err != nil {
		return "", ctx.Err()
	}
	return app.Executable, nil
}

func validMediaExecutable(path string) bool {
	if !filepath.IsAbs(path) {
		return false
	}
	if filepath.Separator == '\\' {
		return len(filepath.VolumeName(path)) == 2 && strings.EqualFold(filepath.Ext(path), ".exe")
	}
	return true
}

type mediaProbe struct {
	file         os.FileInfo
	capabilities []string
	err          error
	checked      time.Time
}

// Serialize probes so concurrent thumbnails don't start duplicate processes.
// Retry transient failures after a minute, or immediately on file replacement.
var versionCache = struct {
	sync.Mutex
	entries map[string]mediaProbe
}{entries: make(map[string]mediaProbe)}

func mediaCapabilities(ctx context.Context, exe string) ([]string, error) {
	versionCache.Lock()
	defer versionCache.Unlock()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	file, err := os.Stat(exe)
	if err != nil || !file.Mode().IsRegular() {
		delete(versionCache.entries, exe)
		return nil, NewError(ErrCodeDesktopMissing, 503, true, "media_library", "configure_media_exe", "媒体库未启用或程序不可用", err)
	}
	if old, ok := versionCache.entries[exe]; ok && os.SameFile(old.file, file) && old.file.Size() == file.Size() && old.file.ModTime().Equal(file.ModTime()) && (old.err == nil || time.Since(old.checked) < time.Minute) {
		return old.capabilities, old.err
	}
	var v struct {
		ProtocolVersion int
		Capabilities    []string
	}
	err = mediaCall(ctx, exe, nil, &v, "version")
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err == nil && v.ProtocolVersion != 1 {
		err = NewError(ErrCodeUnsupported, 503, false, "media_library", "update", "媒体库协议不兼容，请检查程序版本", nil)
	}
	versionCache.entries[exe] = mediaProbe{file, v.Capabilities, err, time.Now()}
	return v.Capabilities, err
}

func mediaCall(ctx context.Context, exe string, input, result any, args ...string) error {
	if exe == "" {
		return NewError(ErrCodeDesktopMissing, 503, true, "media_library", "configure_media_exe", "尚未配置媒体库程序", nil)
	}
	if args[0] != "version" {
		caps, err := mediaCapabilities(ctx, exe)
		if err != nil {
			return err
		}
		required := args[0]
		if required != "status" && required != "library" && !slices.Contains(caps, required) || slices.Contains(args, "--post-id") && !slices.Contains(caps, "postLookup") {
			return NewError(ErrCodeUnsupported, 503, false, "media_library", "update", "媒体库版本不支持该操作，请更新媒体库", nil)
		}
	}
	deadline := 30 * time.Second
	if args[0] == "index" {
		deadline = 5 * time.Minute
	}
	if args[0] == "version" {
		deadline = 5 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, deadline)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, append(args, "--json")...)
	if input != nil {
		b, err := json.Marshal(input)
		if err != nil {
			return err
		}
		cmd.Stdin = bytes.NewReader(b)
	}
	out, err := cmd.Output()
	var env struct {
		SchemaVersion int
		Command       string
		OK            bool
		Data          json.RawMessage
		Error         *Error
	}
	command := args[0]
	if command == "library" {
		command += " " + args[1]
	}
	if json.Unmarshal(out, &env) == nil && env.SchemaVersion == 1 && env.Command == command {
		if !env.OK && env.Error != nil {
			env.Error.Status = 502
			return env.Error
		}
		if err == nil && env.OK {
			if result == nil {
				return nil
			}
			return json.Unmarshal(env.Data, result)
		}
	}
	return NewError(ErrCodeDependencyMissing, 502, true, "media_library", "check_media_exe", "媒体库调用失败，请检查程序版本及路径", err)
}

func MediaLibraries(ctx context.Context, exe string) ([]Root, error) {
	var list struct {
		Libraries []struct{ ID, Name, RootPath string }
	}
	if err := mediaCall(ctx, exe, nil, &list, "library", "list"); err != nil {
		return nil, err
	}
	roots := make([]Root, len(list.Libraries))
	// Each probe gets its own deadline. Keep output in registration order.
	jobs := make(chan int, len(roots))
	for i := range roots {
		jobs <- i
	}
	close(jobs)
	var workers sync.WaitGroup
	for range min(4, len(roots)) {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for i := range jobs {
				if ctx.Err() != nil {
					return
				}
				lib := list.Libraries[i]
				probe, cancel := context.WithTimeout(ctx, 5*time.Second)
				r, err := MediaRoot(probe, exe, lib.ID)
				if err != nil {
					state := "unknown"
					if probe.Err() == context.DeadlineExceeded {
						state = "timeout"
					} else if AsError(err).Code == ErrCodeRootOffline {
						state = "offline"
					}
					r = Root{ID: lib.ID, Path: lib.RootPath, State: state}
				}
				cancel()
				r.Name = lib.Name
				roots[i] = r
			}
		}()
	}
	workers.Wait()
	return roots, ctx.Err()
}

func MediaRoot(ctx context.Context, exe, id string) (Root, error) {
	var data struct {
		LibraryID, RootPath, RootState string
		IndexReady                     *bool
	}
	if err := mediaCall(ctx, exe, nil, &data, "status", "--library", id); err != nil {
		return Root{}, err
	}
	if data.LibraryID != id || !filepath.IsAbs(data.RootPath) || (data.RootState != "online" && data.RootState != "offline") {
		return Root{}, NewError(ErrCodeDependencyMissing, 502, true, "media_library", "check_media_exe", "无法确认媒体库目录状态", nil)
	}
	if data.RootState != "online" {
		return Root{}, NewError(ErrCodeRootOffline, 409, true, "media_library", "check_root", "媒体库离线，请检查磁盘", nil)
	}
	return Root{ID: id, Path: data.RootPath, Name: filepath.Base(data.RootPath), State: "online", IndexReady: data.IndexReady}, nil
}

func IndexPost(ctx context.Context, exe string, p Post) error {
	if !strings.HasPrefix(p.RootID, "lib_") {
		return nil
	}
	for attempt := 0; ; attempt++ {
		err := mediaCall(ctx, exe, nil, nil, "index", p.RootID, "--scope", p.ArchiveRelDir)
		if err == nil {
			return nil
		}
		if attempt >= 3 || ctx.Err() != nil {
			return NewError(ErrCodeManifestUncertain, 502, true, "media_library", "retry", "作品已保存，媒体库索引更新失败，请重试", err)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second << attempt):
		}
	}
}

func OpenInMediaLibrary(ctx context.Context, exe string, root Root, p Post, assetKey string) error {
	args := []string{"open", root.Path, "--select", p.ArchiveRelDir}
	if strings.HasPrefix(root.ID, "lib_") && p.AssetsCompleted > 0 {
		args = []string{"open", "--library", root.ID, "--platform", p.Platform, "--post-id", p.RemotePostID}
		if assetKey != "" {
			args = append(args, "--asset-id", assetKey)
		}
	}
	return mediaCall(ctx, exe, nil, nil, args...)
}

type Preview struct{ Path, Mime, Status string }

func Thumbnail(ctx context.Context, exe string, p Post, a Asset) (Preview, error) {
	var data struct{ Items []Preview }
	item := map[string]string{"libraryId": p.RootID, "relPath": filepath.ToSlash(filepath.Join(p.ArchiveRelDir, a.Filename))}
	input := map[string]any{"maxEdge": 320, "items": []any{item}}
	if err := mediaCall(ctx, exe, input, &data, "thumbnail", "--stdin"); err != nil {
		return Preview{}, err
	}
	if len(data.Items) != 1 || !slices.Contains([]string{"available", "moved"}, data.Items[0].Status) || !strings.HasPrefix(data.Items[0].Mime, "image/") {
		return Preview{}, NewError(ErrCodeNotFound, 404, true, "media_library", "retry", "缩略图暂不可用", nil)
	}
	return data.Items[0], nil
}
