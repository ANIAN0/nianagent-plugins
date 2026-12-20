package core

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type resumeInfo struct {
	Validator string
	Total     int64
}

// Only append after a matching validator and a contiguous Content-Range.
// Servers without a usable validator fall back to restarting this file.
func DownloadHTTP(client *http.Client, req *http.Request, dir, stem string, name func(string) string) (DownloadResult, error) {
	var zero DownloadResult
	if err := os.MkdirAll(dir, 0755); err != nil {
		return zero, classifyIOErr(err, "无法创建归档目录")
	}
	tmp := filepath.Join(dir, stem+".part")
	meta := tmp + ".json"
	var saved resumeInfo
	var offset int64
	if raw, err := os.ReadFile(meta); err == nil && json.Unmarshal(raw, &saved) == nil && saved.Validator != "" {
		if fi, err := os.Lstat(tmp); err == nil && fi.Mode().IsRegular() && fi.Size() > 0 && fi.Size() < saved.Total {
			offset = fi.Size()
			req.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
			req.Header.Set("If-Range", saved.Validator)
		}
	}
	req.Header.Set("Accept-Encoding", "identity")
	resp, err := client.Do(req)
	if err != nil {
		if req.Context().Err() != nil {
			return zero, req.Context().Err()
		}
		return zero, NewError(ErrCodeInternal, 502, true, "download", "retry", "下载请求失败", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 && resp.StatusCode != 206 {
		e := NewHTTPStatusError(resp.StatusCode)
		if resp.StatusCode == 416 {
			_ = os.Remove(meta)
		}
		if resp.StatusCode == 429 {
			v := resp.Header.Get("Retry-After")
			if seconds, err := strconv.Atoi(v); err == nil && seconds > 0 {
				e.RetryAt = time.Now().UTC().Add(time.Duration(seconds) * time.Second).Format(time.RFC3339)
			} else if t, err := http.ParseTime(v); err == nil {
				e.RetryAt = t.UTC().Format(time.RFC3339)
			}
		}
		return zero, e
	}
	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.HasPrefix(ct, "text/") || strings.Contains(ct, "json") {
		return zero, NewError(ErrCodeRiskPaused, 403, false, "download", "verify", "平台返回非媒体内容，请人工检查", nil)
	}
	validator := resp.Header.Get("ETag")
	if !strings.HasPrefix(validator, "\"") {
		validator = resp.Header.Get("Last-Modified")
	}
	total := resp.ContentLength
	flags := os.O_CREATE | os.O_WRONLY
	if resp.StatusCode == 206 {
		var first, last int64
		n, _ := fmt.Sscanf(resp.Header.Get("Content-Range"), "bytes %d-%d/%d", &first, &last, &total)
		if offset == 0 || n != 3 || first != offset || total != saved.Total || last != total-1 || validator != saved.Validator {
			_ = os.Remove(meta)
			return zero, NewError("invalid_range", 502, true, "download", "retry", "续传内容已变化，将重新下载该附件", nil)
		}
		flags |= os.O_APPEND
	} else {
		offset = 0
		// After a crash following publication, tmp may still be a hard link to the final file.
		// Unlink it before starting a new transfer to keep the published copy intact.
		if err := os.Remove(tmp); err != nil && !os.IsNotExist(err) {
			return zero, classifyIOErr(err, "无法重置临时文件")
		}
		flags |= os.O_EXCL
	}
	if info, err := os.Lstat(tmp); err == nil && !info.Mode().IsRegular() {
		return zero, NewError(ErrCodePathConflict, 409, false, "download", "check", "临时文件路径冲突", nil)
	}
	file, err := os.OpenFile(tmp, flags, 0600)
	if err != nil {
		return zero, classifyIOErr(err, "无法写入临时文件")
	}
	if offset == 0 {
		if err := WriteJSONAtomic(meta, resumeInfo{validator, total}); err != nil {
			file.Close()
			return zero, err
		}
	}
	n, copyErr := io.Copy(file, resp.Body)
	closeErr := file.Close()
	if req.Context().Err() != nil {
		return zero, context.Canceled
	}
	if copyErr != nil {
		return zero, classifyIOErr(copyErr, "下载中断，已保留进度")
	}
	if closeErr != nil {
		return zero, classifyIOErr(closeErr, "写入失败")
	}
	if n <= 0 || total >= 0 && offset+n != total {
		return zero, NewError("short_download", 502, true, "download", "retry", "附件不完整，已保留进度", nil)
	}
	digest, err := HashFileSHA256(tmp)
	if err != nil {
		return zero, err
	}
	filename := name(ct)
	dst := filepath.Join(dir, filename)
	if err := PublishFile(tmp, dst, digest); err != nil {
		return zero, err
	}
	_ = os.Remove(tmp)
	_ = os.Remove(meta)
	return DownloadResult{Filename: filename, RelPath: filename, Bytes: offset + n, SHA256: digest, Resumed: offset}, nil
}
