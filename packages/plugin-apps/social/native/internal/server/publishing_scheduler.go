package server

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

func publisherKey(platform, alias string) string { return platform + "/" + strings.ToLower(alias) }

func (s *Server) startPublishing(ctx context.Context) {
	rt := &s.publishing
	rt.ctx = ctx
	rt.busy = map[string]bool{}
	rt.messages = map[string]string{}
	rt.wake = make(chan struct{}, 1)
	go func() {
		if os.Getenv("MOON_SOCIAL_SCOPED") == "1" {
			if items, err := s.store.PendingPublicationNotices(ctx); err == nil {
				for i := range items {
					publishNotice(&items[i], true, false)
				}
			} else {
				fmt.Fprintln(os.Stderr, "无法恢复发布提醒")
			}
		}
		s.restorePublishers(ctx)
		ticker := time.NewTicker(10 * time.Second)
		defer ticker.Stop()
		for {
			s.dispatchPublications(ctx)
			select {
			case <-ctx.Done():
				return
			case <-rt.wake:
			case <-ticker.C:
			}
		}
	}()
}

func (s *Server) wakePublishing() {
	select {
	case s.publishing.wake <- struct{}{}:
	default:
	}
}

func (s *Server) startPublisherJob(key string, run func(context.Context) string) bool {
	rt := &s.publishing
	rt.mu.Lock()
	if rt.busy[key] || rt.ctx == nil || rt.ctx.Err() != nil {
		rt.mu.Unlock()
		return false
	}
	rt.busy[key] = true
	delete(rt.messages, key)
	rt.mu.Unlock()
	ctx, cancel := context.WithTimeout(rt.ctx, 30*time.Minute)
	id := "publisher:" + key
	s.registerJobCancel(id, "", cancel)
	go func() {
		defer cancel()
		message := run(ctx)
		s.unregisterJobCancel(id, "")
		rt.mu.Lock()
		delete(rt.busy, key)
		if message != "" {
			rt.messages[key] = message
		}
		rt.mu.Unlock()
		s.wakePublishing()
	}()
	return true
}

func (s *Server) restorePublishers(ctx context.Context) {
	known, err := s.store.Publishers(ctx)
	if err != nil {
		return
	}
	seen := map[string]bool{}
	for _, a := range known {
		seen[publisherKey(a.Platform, a.Alias)] = true
	}
	entries, _ := os.ReadDir(filepath.Join(s.sauDir(), "cookies"))
	for _, entry := range entries {
		for platform, info := range sauPlatforms {
			name := entry.Name()
			alias := strings.TrimSuffix(strings.TrimPrefix(name, info.command+"_"), ".json")
			if name != info.command+"_"+alias+".json" || !validAlias.MatchString(alias) || seen[publisherKey(platform, alias)] || s.binding(platform, alias) == "" {
				continue
			}
			_ = s.store.SavePublisher(ctx, platform, alias, "", "unverified")
		}
	}
}

func (s *Server) advanceDelivery(ctx context.Context, p *core.Publication, state, msg string) error {
	if err := s.store.AdvancePublication(ctx, p, state, msg); err != nil {
		return err
	}
	publishNotice(p, false, false)
	return nil
}

func publishNotice(p *core.Publication, restored, resolved bool) {
	if os.Getenv("MOON_SOCIAL_SCOPED") != "1" {
		return
	}
	switch p.State {
	case "failed", "needs_review", "missed", "manual", "submitted", "prepared", "awaiting_qr":
	default:
		resolved = true
	}
	_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"delivery": p.ID, "revision": p.Revision, "state": p.State, "platform": p.Platform, "resolved": resolved, "restored": restored})
}

// Only unclaimed jobs can expire. A slow browser or hash never invalidates
// an on-time claim. A cold start after the grace window requires a new decision.
const lateWindow = 10 * time.Minute

// Pinned SAU BaseVideoUploader rejects platform schedules <= two hours.
const nativeLead = 2 * time.Hour
const earlyCheck = 2 * time.Minute

func (s *Server) dispatchPublications(ctx context.Context) {
	items, err := s.store.Publications(ctx, "", true)
	if err != nil {
		return
	}
	for _, item := range items {
		p := item
		key := publisherKey(p.Platform, p.Alias)
		switch p.State {
		case "verifying", "scheduled_remote":
			s.startPublisherJob("verify:"+key, func(jobCtx context.Context) string {
				state, msg := s.verifyPublication(jobCtx, &p)
				_ = s.advanceDelivery(ctx, &p, state, msg)
				return ""
			})
			continue
		case "running", "awaiting_qr", "preparing":
			s.publishing.mu.Lock()
			busy := s.publishing.busy[key]
			s.publishing.mu.Unlock()
			if busy {
				continue
			}
			if p.State != "preparing" {
				_ = s.advanceDelivery(ctx, &p, "needs_review", "上次执行被中断，请在平台核对结果")
			} else {
				_ = s.advanceDelivery(ctx, &p, "queued", "预检中断，恢复未提交任务")
			}
			continue
		}
		if p.Mode == "manual" {
			_ = s.advanceDelivery(ctx, &p, "manual", "请前往创作后台发布并回填链接")
			continue
		}
		if p.Mode == "native" && time.Until(p.PublishAt) <= nativeLead {
			_ = s.advanceDelivery(ctx, &p, "failed", "已错过平台预约窗口，尚未提交。可改为本机定时")
			continue
		}
		if time.Since(p.PublishAt) > lateWindow {
			_ = s.advanceDelivery(ctx, &p, "missed", "错过发布时间，未自动补发")
			continue
		}
		s.startPublisherJob(key, func(jobCtx context.Context) string {
			early := p.Mode == "local" && p.State == "queued" && time.Now().Before(p.PublishAt)
			if !early {
				now := time.Now().UTC()
				p.StartedAt = &now
			}
			if s.advanceDelivery(jobCtx, &p, "preparing", "正在核对账号与素材") != nil {
				return ""
			}
			finish := func(state, msg string) string {
				if err := s.advanceDelivery(ctx, &p, state, msg); err != nil {
					return "任务已变化，请核对记录"
				}
				return ""
			}
			if !s.sauReady() {
				return finish("failed", "未安装 SAU，尚未提交")
			}
			if p.Session == "" || s.binding(p.Platform, p.Alias) != p.Session {
				return finish("failed", "登录绑定发生变化，请核对当前账号后重新确认")
			}
			if p.PublisherUID == "" {
				sum, e := core.HashFileSHA256(s.cookiePath(p.Platform, p.Alias))
				if e != nil || sum != p.LoginDigest {
					return finish("failed", "登录信息变化，需重新核对账号后预检")
				}
			}
			{
				out, err := s.runSAU(jobCtx, p.Platform, "check", "--account", p.Alias)
				if err != nil {
					_ = s.store.SavePublisher(ctx, p.Platform, p.Alias, "", "auth_required")
					return finish("failed", "登录失效或浏览器不可用，尚未提交")
				}
				if err := s.saveVerifiedIdentity(ctx, p.Platform, p.Alias, out); err != nil {
					return finish("failed", "账号身份发生变化或无法保存绑定，尚未提交，请重新登录")
				}
			}
			if p.PublisherUID != "" && s.publisherProfile(p.Platform, p.Alias).UID != p.PublisherUID {
				return finish("failed", "无法核实原账号身份，尚未提交，请重新核对")
			}
			if p.PublisherUID == "" {
				sum, e := core.HashFileSHA256(s.cookiePath(p.Platform, p.Alias))
				if e != nil || sum != p.LoginDigest {
					return finish("failed", "登录信息变化，请重新核对账号后预检")
				}
			}
			if early && time.Now().Before(p.PublishAt) {
				_, fingerprint, err := s.publicationFiles(jobCtx, p.PublishTarget)
				if err != nil || fingerprint != p.Fingerprint {
					return finish("failed", "素材已变更，请重新预检")
				}
				if time.Now().Before(p.PublishAt) {
					return finish("ready", "预检通过，等待计划时间")
				}
			}
			stage, err := os.MkdirTemp(s.store.DataDir(), "delivery-")
			if err != nil {
				return finish("failed", "无法创建投递副本，请检查磁盘")
			}
			defer os.RemoveAll(stage)
			files, fingerprint, err := s.publicationFiles(jobCtx, p.PublishTarget, stage)
			if err != nil || fingerprint != p.Fingerprint {
				return finish("failed", "素材不可用或内容已变更，请重新预检成稿")
			}
			if p.PublisherUID == "" {
				sum, e := core.HashFileSHA256(s.cookiePath(p.Platform, p.Alias))
				if e != nil || sum != p.LoginDigest {
					return finish("failed", "登录信息变化，请重新核对账号后预检")
				}
			}
			if p.StartedAt == nil {
				now := time.Now().UTC()
				p.StartedAt = &now
			}
			msg := "正在提交，请勿重复操作"
			if s.advanceDelivery(jobCtx, &p, "running", msg) != nil {
				return ""
			}
			return finish(s.submitSAU(jobCtx, &p, files))
		})
	}
}
