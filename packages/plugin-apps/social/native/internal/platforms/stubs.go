package platforms

import (
	"context"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

type stubAdapter struct {
	caps core.PlatformCapabilities
}

func NewXStub() Adapter {
	return stubAdapter{caps: core.PlatformCapabilities{
		Platform:    "x",
		DisplayName: "X (Twitter)",
		StatusNote:  "后续阶段接入（复用 gallery-dl 引擎）",
	}}
}

func NewWechatStub() Adapter {
	return stubAdapter{caps: core.PlatformCapabilities{
		Platform:    "wechat",
		DisplayName: "微信公众号",
		StatusNote:  "后续阶段接入（仅获准读取的文章源）",
	}}
}

func NewXHSFrozenStub() Adapter {
	return stubAdapter{caps: core.PlatformCapabilities{
		Platform:    "xhs",
		DisplayName: "小红书",
		RiskFrozen:  true,
		StatusNote:  "风险冻结：因历史检测警告已禁用自动采集",
	}}
}

func (s stubAdapter) Capabilities() core.PlatformCapabilities { return s.caps }

func (s stubAdapter) VerifySession(_ context.Context, _ []byte) (VerifyResult, error) {
	if s.caps.RiskFrozen {
		return VerifyResult{State: core.AccountRiskPaused, Message: s.caps.StatusNote},
			core.NewError(core.ErrCodeRiskPaused, 403, false, s.caps.Platform, "manual_review", s.caps.StatusNote, nil)
	}
	return VerifyResult{}, core.NewError(core.ErrCodeUnsupported, 501, false, s.caps.Platform, "wait", s.caps.StatusNote, nil)
}

func (s stubAdapter) ResolveSource(_ context.Context, _ string) (core.Source, error) {
	if s.caps.RiskFrozen {
		return core.Source{}, core.NewError(core.ErrCodeRiskPaused, 403, false, s.caps.Platform, "manual_review", s.caps.StatusNote, nil)
	}
	return core.Source{}, core.NewError(core.ErrCodeUnsupported, 501, false, s.caps.Platform, "wait", s.caps.StatusNote, nil)
}

func (s stubAdapter) FetchFeedWindow(_ context.Context, _ []byte, _ core.Source, _, _, _ int, _ *int) ([]DiscoveredPost, error) {
	if s.caps.RiskFrozen {
		return nil, core.NewError(core.ErrCodeRiskPaused, 403, false, s.caps.Platform, "manual_review", s.caps.StatusNote, nil)
	}
	return nil, core.NewError(core.ErrCodeUnsupported, 501, false, s.caps.Platform, "wait", s.caps.StatusNote, nil)
}

func (s stubAdapter) DownloadAsset(_ context.Context, _ []byte, _ core.Post, _ core.Asset, _ string, _ int) (core.DownloadResult, error) {
	if s.caps.RiskFrozen {
		return core.DownloadResult{}, core.NewError(core.ErrCodeRiskPaused, 403, false, s.caps.Platform, "manual_review", s.caps.StatusNote, nil)
	}
	return core.DownloadResult{}, core.NewError(core.ErrCodeUnsupported, 501, false, s.caps.Platform, "wait", s.caps.StatusNote, nil)
}
