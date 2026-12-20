package core

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var winInvalidChars = regexp.MustCompile(`[<>:"/\\|?*\x00-\x1f]`)
var winReservedNames = map[string]bool{
	"CON": true, "PRN": true, "AUX": true, "NUL": true,
	"COM1": true, "COM2": true, "COM3": true, "COM4": true, "COM5": true, "COM6": true, "COM7": true, "COM8": true, "COM9": true,
	"LPT1": true, "LPT2": true, "LPT3": true, "LPT4": true, "LPT5": true, "LPT6": true, "LPT7": true, "LPT8": true, "LPT9": true,
}

// SanitizeSegment makes a folder/file segment safe on Windows while preserving readability.
func SanitizeSegment(raw string, maxRunes int) string {
	s := winInvalidChars.ReplaceAllString(strings.TrimSpace(raw), "_")
	s = strings.TrimRight(s, ". ")
	if s == "" {
		s = "item"
	}
	if winReservedNames[strings.ToUpper(s)] {
		s = "_" + s
	}
	r := []rune(s)
	if maxRunes > 0 && len(r) > maxRunes {
		s = strings.TrimRight(string(r[:maxRunes]), ". ")
		if s == "" {
			s = "item"
		}
	}
	return s
}

// AllocatePostRelDir computes the stable archive relative path:
// <platform>/<authorName>_<authorUID>/<YYYY-MM-DD>_<postID>
func AllocatePostRelDir(platform, authorName, authorUID, publishedAt, remotePostID string) string {
	platSeg := SanitizeSegment(platform, 24)
	uidSeg := SanitizeSegment(authorUID, 40)
	nameSeg := SanitizeSegment(authorName, 32)
	authorFolder := nameSeg + "_" + uidSeg
	if nameSeg == "" || nameSeg == "item" {
		authorFolder = uidSeg
	}

	dateSeg := "unknown"
	if publishedAt != "" {
		for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05", "2006-01-02 15:04:05", "2006-01-02"} {
			if t, err := time.Parse(layout, publishedAt); err == nil {
				dateSeg = t.Format("2006-01-02")
				break
			}
		}
	}
	postSeg := SanitizeSegment(remotePostID, 64)
	return filepath.ToSlash(filepath.Join(platSeg, authorFolder, dateSeg+"_"+postSeg))
}

// StripSignedQuery removes auth/signature query params before writing public post URLs.
func StripSignedQuery(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return ""
	}
	u.RawQuery = ""
	u.Fragment = ""
	u.User = nil
	return u.String()
}

// WritePostManifest atomically writes UTF-8 post.json v1 inside absDir.
// Returns the SHA-256 hex digest of the written JSON bytes.
func WritePostManifest(absDir string, post Post, assets []Asset, nextRev int64) (string, error) {
	if err := os.MkdirAll(absDir, 0o755); err != nil {
		return "", NewError(ErrCodeRootOffline, 500, true, "archive", "check_disk", "无法创建作品目录", err)
	}

	manifestAssets := make([]MediaManifestAsset, 0, len(assets))
	allDone := true
	for _, a := range assets {
		if a.State != "done" || a.Filename == "" {
			allDone = false
			continue
		}
		if strings.ContainsAny(a.Filename, `/\:`) {
			return "", NewError(ErrCodePathConflict, 400, false, "archive", "check_manifest", "清单文件名包含非法字符", nil)
		}
		manifestAssets = append(manifestAssets, MediaManifestAsset{
			AssetID: a.AssetKey,
			Version: max(1, a.Version),
			Order:   a.SortOrder,
			File:    a.Filename,
			Kind:    a.Kind,
			Bytes:   a.ActualBytes,
			SHA256:  a.SHA256,
			PairID:  a.PairID,
			Role:    a.Role,
		})
	}

	state := "complete"
	if !allDone {
		state = "partial"
	}

	var titlePtr, textPtr, pubPtr, urlPtr *string
	if post.Title != "" {
		v := post.Title
		titlePtr = &v
	}
	if post.Text != "" {
		v := post.Text
		textPtr = &v
	}
	if post.PublishedAt != "" {
		v := post.PublishedAt
		pubPtr = &v
	}
	if clean := StripSignedQuery(post.URL); clean != "" {
		urlPtr = &clean
	}

	m := MediaManifest{
		SchemaVersion: 1,
		Revision:      nextRev,
		Platform:      post.Platform,
		PostID:        post.RemotePostID,
		Author: MediaManifestAuthor{
			ID:   post.AuthorUID,
			Name: post.AuthorName,
		},
		Title:       titlePtr,
		Text:        textPtr,
		PublishedAt: pubPtr,
		URL:         urlPtr,
		State:       state,
		Assets:      manifestAssets,
	}

	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return "", NewError(ErrCodeInternal, 500, false, "archive", "retry", "序列化清单失败", err)
	}
	data = append(data, '\n')
	sum := sha256.Sum256(data)
	digest := hex.EncodeToString(sum[:])

	dst := filepath.Join(absDir, "post.json")
	if st, err := os.Lstat(dst); err == nil {
		if !st.Mode().IsRegular() {
			return "", NewError(ErrCodePathConflict, 409, false, "archive", "check_manifest", "清单路径不是普通文件", nil)
		}
		if sum, e := HashFileSHA256(dst); e == nil && sum == digest {
			return digest, nil
		}
		if !ValidManifest(absDir, post) {
			return "", NewError(ErrCodePathConflict, 409, false, "archive", "check_manifest", "已有清单被修改或归属不明，请移开该文件后修复", nil)
		}
	} else if !os.IsNotExist(err) {
		return "", err
	}
	f, e := os.CreateTemp(absDir, ".post-*.tmp")
	if e != nil {
		return "", NewError(ErrCodeManifestUncertain, 500, true, "archive", "retry_manifest", "无法创建临时清单", e)
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	_, e = f.Write(data)
	if closeErr := f.Close(); e == nil {
		e = closeErr
	}
	if e != nil {
		return "", NewError(ErrCodeManifestUncertain, 500, true, "archive", "retry_manifest", "写入临时清单失败", e)
	}
	if _, e := os.Lstat(dst); os.IsNotExist(e) {
		if err := PublishFile(tmp, dst, digest); err != nil {
			return "", err
		}
		return digest, nil
	}
	if !ValidManifest(absDir, post) {
		return "", NewError(ErrCodePathConflict, 409, false, "archive", "check_manifest", "归档清单已变化，未覆盖", nil)
	}
	if err := os.Rename(tmp, dst); err != nil {
		_ = os.Remove(tmp)
		return "", NewError(ErrCodeManifestUncertain, 500, true, "archive", "retry_manifest", "原子替换 post.json 失败", err)
	}
	return digest, nil
}

func ValidManifest(dir string, p Post) bool {
	path := filepath.Join(dir, "post.json")
	info, e := os.Lstat(path)
	if e != nil || !info.Mode().IsRegular() || p.ManifestDigest == "" {
		return false
	}
	data, e := os.ReadFile(path)
	var m MediaManifest
	if e != nil || json.Unmarshal(data, &m) != nil {
		return false
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:]) == p.ManifestDigest && m.SchemaVersion == 1 && m.PostID == p.RemotePostID && m.Author.ID == p.AuthorUID && m.Platform == p.Platform && m.Revision == p.ManifestRev
}
