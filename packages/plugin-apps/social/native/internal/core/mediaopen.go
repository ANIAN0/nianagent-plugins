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
	"time"
)

// Development builds live under social/.moon-builds/<buildId> in the shared workspace.
func ResolveMediaExe(configured string) string {
	if configured != "" {
		return configured
	}
	self, _ := os.Executable()
	builds := filepath.Dir(filepath.Dir(self))
	if filepath.Base(builds) == ".moon-builds" {
		dir := filepath.Join(builds, "../../../../../media-library")
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			if p, err := exec.LookPath(filepath.Join(dir, "bin", "media.exe")); err == nil {
				return p
			}
		}
	}
	p, err := exec.LookPath("media")
	if err != nil {
		return ""
	}
	return p
}

func mediaCall(ctx context.Context, exe string, input, result any, args ...string) error {
	if exe == "" {
		return NewError(ErrCodeDesktopMissing, 503, true, "media_library", "configure_media_exe", "尚未配置媒体库程序", nil)
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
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
		OK    bool
		Data  json.RawMessage
		Error *Error
	}
	if json.Unmarshal(out, &env) == nil {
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
	var v struct{ Capabilities []string }
	if err := mediaCall(ctx, exe, nil, &v, "version"); err != nil {
		return nil, err
	}
	for _, cap := range []string{"index", "postLookup", "thumbnail"} {
		if !slices.Contains(v.Capabilities, cap) {
			return nil, NewError(ErrCodeUnsupported, 503, false, "media_library", "update", "请更新媒体库程序", nil)
		}
	}
	var list struct {
		Libraries []struct{ ID, Name, RootPath string }
	}
	if err := mediaCall(ctx, exe, nil, &list, "library", "list"); err != nil {
		return nil, err
	}
	var roots []Root
	for _, lib := range list.Libraries {
		r, err := MediaRoot(ctx, exe, lib.ID)
		if err != nil {
			r = Root{ID: lib.ID, Path: lib.RootPath, State: "offline"}
		}
		r.Name = lib.Name
		roots = append(roots, r)
	}
	return roots, nil
}

func MediaRoot(ctx context.Context, exe, id string) (Root, error) {
	var data struct{ LibraryID, RootPath, RootState string }
	err := mediaCall(ctx, exe, nil, &data, "status", "--library", id)
	if err != nil || data.RootState != "online" || data.LibraryID != id || !filepath.IsAbs(data.RootPath) {
		return Root{}, NewError(ErrCodeRootOffline, 409, true, "media_library", "check_root", "媒体库离线或不可用，请检查库和程序路径", err)
	}
	return Root{ID: id, Path: data.RootPath, Name: filepath.Base(data.RootPath), State: "online"}, nil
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
