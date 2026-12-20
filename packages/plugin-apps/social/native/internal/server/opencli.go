package server

import (
	"context"
	_ "embed"
	"os/exec"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
	"github.com/ANIAN0/nianagent-plugins/social/internal/platforms"
)

//go:embed opencli.mjs
var openCLIBridge string

func readOpenCLISession(parent context.Context, platform string) ([]byte, error) {
	dir := platforms.OpenCLIDirectory()
	node, err := exec.LookPath("node")
	if err != nil || dir == "" {
		return nil, core.NewError(core.ErrCodeDependencyMissing, 503, false, "opencli", "install", "未找到 Node.js 或 OpenCLI，请检查本机安装", nil)
	}
	ctx, cancel := context.WithTimeout(parent, 25*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, node, "--input-type=module", "--eval", openCLIBridge, platform)
	cmd.Dir = dir
	// Only the private pipe carries session data. Never forward subprocess errors or output.
	raw, err := cmd.Output()
	if err != nil {
		clear(raw)
		if ctx.Err() != nil {
			return nil, core.NewError(core.ErrCodeSourceUnavailable, 504, true, "opencli", "retry", "连接 OpenCLI 超时，请打开浏览器后重试", nil)
		}
		if cmd.ProcessState != nil && cmd.ProcessState.ExitCode() == 10 {
			message := "请在浏览器登录 x.com 后重试"
			if platform == "douyin" {
				message = "请在浏览器登录抖音网页版和创作者中心后重试"
			}
			if platform == "bilibili" {
				message = "请在浏览器登录 www.bilibili.com 后重试"
			}
			if platform == "weibo" {
				message = "请确认浏览器已同时登录 weibo.com 和 m.weibo.cn 后重试"
			}
			return nil, core.NewError(core.ErrCodeAuthRequired, 401, true, "opencli", "login_site", message, nil)
		}
		return nil, core.NewError(core.ErrCodeSourceUnavailable, 503, true, "opencli", "check_bridge", "无法读取登录态，请用 opencli doctor 检查浏览器扩展和配置文件连接", nil)
	}
	return raw, nil
}
