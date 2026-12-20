package core

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// DownloadResult describes a verified file committed atomically on disk.
type DownloadResult struct {
	Filename string
	RelPath  string
	Bytes    int64
	SHA256   string
	Resumed  int64
}

// DownloadStreamToFile streams respBody to a same-volume .part file, calculates SHA-256,
// verifies non-empty content, and atomically publishes dst without overwriting existing files.
func DownloadStreamToFile(dstDir, filename string, respBody io.Reader) (int64, string, error) {
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		return 0, "", classifyIOErr(err, "无法创建归档目录")
	}
	dst := filepath.Join(dstDir, filename)
	f, err := os.CreateTemp(dstDir, ".download-*.part")
	if err != nil {
		return 0, "", classifyIOErr(err, "无法创建临时下载文件")
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	h := sha256.New()
	n, copyErr := io.Copy(io.MultiWriter(f, h), respBody)
	closeErr := f.Close()
	if copyErr != nil {
		_ = os.Remove(tmp)
		return 0, "", classifyIOErr(copyErr, "下载流中断")
	}
	if closeErr != nil {
		_ = os.Remove(tmp)
		return 0, "", classifyIOErr(closeErr, "写入临时文件失败")
	}
	if n == 0 {
		_ = os.Remove(tmp)
		return 0, "", NewError(ErrCodeSourceUnavailable, 502, true, "download", "retry", "下载内容为空", nil)
	}
	digest := hex.EncodeToString(h.Sum(nil))
	if err := PublishFile(tmp, dst, digest); err != nil {
		return 0, "", err
	}
	return n, digest, nil
}

// Never replace a user's file. Volumes without hard links use exclusive creation.
func PublishFile(tmp, dst, digest string) error {
	if err := os.Link(tmp, dst); err == nil {
		return nil
	}
	existing := func() error {
		if st, e := os.Lstat(dst); e == nil && st.Mode().IsRegular() {
			if sum, e := HashFileSHA256(dst); e == nil && sum == digest {
				return nil
			}
		}
		return NewError(ErrCodePathConflict, 409, false, "download", "check_folder", "同名文件内容不同，已保留原件，请移开冲突文件后重试", nil)
	}
	if _, e := os.Lstat(dst); e == nil {
		return existing()
	}
	src, e := os.Open(tmp)
	if e != nil {
		return e
	}
	defer src.Close()
	out, e := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if os.IsExist(e) {
		return existing()
	}
	if e != nil {
		return classifyIOErr(e, "归档目录不可写")
	}
	original, _ := out.Stat()
	_, e = io.Copy(out, src)
	if e == nil {
		e = out.Sync()
	}
	if closeErr := out.Close(); e == nil {
		e = closeErr
	}
	if e == nil {
		if sum, err := HashFileSHA256(dst); err == nil && sum == digest {
			return nil
		}
	}
	if now, err := os.Lstat(dst); err == nil && original != nil && os.SameFile(original, now) {
		_ = os.Remove(dst)
	}
	return NewError(ErrCodeInternal, 500, true, "download", "retry", "归档副本校验失败，请检查磁盘", e)
}

func HashFileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// ExtFromURLOrContentType picks a safe lowercase extension for a downloaded asset.
func ExtFromURLOrContentType(rawURL, contentType, kind string) string {
	if u, err := url.Parse(rawURL); err == nil {
		ext := strings.ToLower(filepath.Ext(u.Path))
		switch ext {
		case ".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif", ".mp4", ".mov", ".m4v", ".webm":
			return ext
		}
	}
	ct := strings.ToLower(strings.Split(contentType, ";")[0])
	switch strings.TrimSpace(ct) {
	case "image/jpeg":
		return ".jpg"
	case "image/png":
		return ".png"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "video/mp4":
		return ".mp4"
	case "video/quicktime":
		return ".mov"
	case "video/webm":
		return ".webm"
	}
	switch kind {
	case "gif":
		return ".gif"
	case "video":
		return ".mp4"
	default:
		return ".jpg"
	}
}

// NewHTTPStatusError maps HTTP download responses to structured domain errors.
func NewHTTPStatusError(status int) *Error {
	switch {
	case status == http.StatusTooManyRequests:
		return NewError(ErrCodeRateLimited, 429, true, "download", "wait", "触发平台限流 (HTTP 429)", nil)
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return NewError(ErrCodeAuthRequired, status, true, "download", "refresh_post", "签名链接已过期或无权限 (HTTP 403/401)", nil)
	case status == http.StatusNotFound || status == http.StatusGone:
		return NewError(ErrCodeSourceUnavailable, status, false, "download", "skip", "远端附件已不可用", nil)
	default:
		return NewError(ErrCodeInternal, status, true, "download", "retry", "下载失败 (HTTP "+http.StatusText(status)+")", nil)
	}
}

func classifyIOErr(err error, msg string) *Error {
	var errno syscall.Errno
	if errors.As(err, &errno) {
		// Windows ERROR_DISK_FULL (112) / ERROR_HANDLE_DISK_FULL (39) or POSIX ENOSPC (28)
		if errno == 112 || errno == 39 || errno == 28 {
			return NewError(ErrCodeDiskFull, 507, false, "storage", "free_space", "磁盘空间不足，已暂停写入", err)
		}
	}
	return NewError(ErrCodeInternal, 500, true, "storage", "retry", msg, err)
}
