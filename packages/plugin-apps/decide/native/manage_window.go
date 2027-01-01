package main

import (
	"os"
	"slices"
	"strings"

	"github.com/egoist/mygo/ui"
)

func (w *window) configure(action string) {
	if w.saving {
		return
	}
	w.managing = true
	w.saving = true
	w.confirmRemoval = false
	w.installMessage = ""
	go func() {
		state, err := manage(action)
		w.win.Update(func() {
			w.saving = false
			if err != nil {
				w.installMessage = err.Error()
				return
			}
			w.installed = state
			if action != "status" {
				w.installMessage = "已更新。重新打开终端后生效。"
			}
		})
	}()
}

func (w *window) manageView(c *ui.Context) {
	t := c.Theme()
	ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(10).Children(func() {
		if iconButton(c, "back", "返回记录", backIcon, w.saving) {
			w.back()
		}
		ui.Text(c, "命令行设置").FontSize(20).FontWeight(650)
	})
	if w.saving {
		ui.Spinner(c)
		return
	}
	state := w.installed
	ui.Scroll(c).FillWidth().Grow(1).Children(func() {
		ui.Column(c).FillWidth().Padding(16).Gap(12).Background(t.Surface).Radius(12).Border(1, t.Border).Children(func() {
			ui.Text(c, "Decide 命令行").FontSize(16).FontWeight(600)
			if w.installMessage != "" {
				ui.Text(c, w.installMessage).FillWidth()
			}
			if state.Path == "" {
				if ui.Button(c, "重试").Clicked() {
					w.configure("status")
				}
				return
			}
			label := "尚未安装"
			if state.Installed {
				label = "已安装 " + state.Version
			}
			ui.Text(c, label).FontWeight(600)
			ui.Text(c, state.Path).TextColor(t.TextMuted).FillWidth()
			if !state.Installed || !state.OnPath || state.Version != version {
				action, title := "install", "安装 "+version+" 并加入用户 PATH"
				if state.Installed && state.Version != version {
					old, e1 := releaseNumber(state.Version)
					current, e2 := releaseNumber(version)
					if e1 != nil || e2 != nil || slices.Compare(old[:], current[:]) > 0 {
						ui.Text(c, "请使用已安装版本或更新的安装包。").FillWidth()
						return
					}
					action, title = "upgrade", "升级到 "+version
				}
				if ui.PrimaryButton(c, title).Height(34).Clicked() {
					w.configure(action)
				}
			} else {
				ui.Text(c, "已加入 PATH。可在新终端中运行 decide --help。").FillWidth()
			}
			if !state.Installed {
				return
			}
			ui.Divider(c).FillWidth()
			exe, _ := os.Executable()
			if strings.EqualFold(exe, state.Path) {
				ui.Text(c, "卸载时请关闭此窗口，从下载目录运行 .\\decide.exe uninstall。").FillWidth().TextColor(t.TextMuted)
				return
			}
			if !w.confirmRemoval {
				if ui.Button(c, "卸载独立命令").Clicked() {
					w.confirmRemoval = true
				}
				return
			}
			ui.Text(c, "移除已安装的程序和它添加的 PATH 项，保留 Memos 配置、记录和当前下载文件。").FillWidth()
			ui.Row(c).Gap(10).Children(func() {
				if ui.Button(c, "取消").Clicked() {
					w.confirmRemoval = false
				}
				if ui.Button(c, "确认卸载").Clicked() {
					w.configure("uninstall")
				}
			})
		})
	})
}
