package server

import (
	"context"
	"encoding/json"
	"os/exec"
	"regexp"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

var publicLinks = map[string]*regexp.Regexp{
	"douyin": regexp.MustCompile(`^https://www\.douyin\.com/(video|note)/[0-9]{10,24}$`),
	"xhs":    regexp.MustCompile(`^https://www\.xiaohongshu\.com/explore/[0-9a-f]{24}$`),
	"wechat": regexp.MustCompile(`^https://mp\.weixin\.qq\.com/s/[a-zA-Z0-9_-]{8,100}$`),
}

func validPublicLink(platform, link string) bool {
	pattern := publicLinks[platform]
	return pattern != nil && pattern.MatchString(link)
}
func scheduleVerification(p *core.Publication) (string, string) {
	at := time.Now().UTC().Add(30 * time.Second)
	if p.PublishAt.After(time.Now()) {
		at = p.PublishAt.Add(30 * time.Second)
	}
	p.CheckAt = &at
	p.Checks = 0
	return "verifying", "已取得作品标识，将按原链接核对公开状态"
}

// This path cannot call the submission command. A crash can retry the read.
func (s *Server) verifyPublication(ctx context.Context, p *core.Publication) (string, string) {
	if !validPublicLink(p.Platform, p.Receipt) {
		return "needs_review", "未取得可靠作品标识，请在平台核对结果"
	}
	timeout, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(timeout, s.sauPython(), "-X", "utf8", "-c", receiptAdapter, "verify", sauPlatforms[p.Platform].command, p.Receipt, p.Title)
	cmd.Dir = s.sauDir()
	data, err := cmd.Output()
	var result struct{ Link, Published, UID string }
	p.Checks++
	p.CheckAt = nil
	if err == nil && json.Unmarshal(data, &result) == nil && result.Link == p.Receipt {
		if result.UID != "" && p.PublisherUID != "" && result.UID != p.PublisherUID {
			return "needs_review", "公开作者与计划不一致，请手动核对"
		}
		if p.Evidence != "submission" && (result.UID == "" || p.PublisherUID == "") {
			return "needs_review", "作品已公开，但无法确认作者，请人工确认归属"
		}
		if t, err := time.Parse(time.RFC3339, result.Published); err == nil {
			if t.After(time.Now()) || t.Before(p.PublishAt.Add(-5*time.Minute)) {
				return "needs_review", "公开页时间与本次投递不符，请确认作品身份"
			}
			at := t.UTC()
			p.PublishedAt = &at
		} else {
			return "needs_review", "作品已公开，但缺少可靠发布时间，请人工核对"
		}
		p.Link = result.Link
		p.Evidence = "public_page"
		return "published", "已核对公开作品、投递凭据及发布时间"
	}
	delays := []time.Duration{2 * time.Minute, 10 * time.Minute, 30 * time.Minute}
	if p.Checks <= len(delays) {
		next := time.Now().UTC().Add(delays[p.Checks-1])
		p.CheckAt = &next
		return "verifying", "暂未确认公开，稍后自动核对"
	}
	return "needs_review", "多次查询仍无法确认公开状态，请人工核对"
}
