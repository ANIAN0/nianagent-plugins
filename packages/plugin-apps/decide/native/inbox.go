package main

import (
	"fmt"
	"strings"

	"github.com/egoist/mygo/ui"
)

func (w *window) inbox(c *ui.Context) {
	t := c.Theme()
	ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
		ui.Image(c, appIcon).Size(32, 32)
		ui.Text(c, "决策记录").Grow(1).FontSize(21).FontWeight(650)
		if iconButton(c, "refresh", "刷新记录 (F5)", refreshIcon, w.loading) || (!w.loading && c.Shortcut(0, ui.KeyF5)) {
			w.loadList()
		}
		if iconButton(c, "manage", "命令行设置", settingsIcon, false) {
			w.configure("status")
		}
		if ui.PrimaryButton(c.Key("new"), "").Height(35).Padding(0, 12).Label("记录判断").Children(func() {
			ui.Icon(c, plusIcon).Size(16, 16)
			ui.Text(c, "记录判断")
		}).Clicked() {
			w.record = &Decision{}
			w.problem = ""
		}
	})
	ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
		field := ui.SearchField(c.Key("query"), &w.query).Placeholder("搜索问题、背景或判断").Label("搜索决策记录").MaxLength(300).Height(37).Grow(1).MinWidth(0)
		if c.Shortcut(ui.Ctrl, ui.KeyF) {
			field.Focus()
		}
		if ui.Button(c.Key("search"), "搜索").Height(37).Clicked() || field.Submitted() || (field.Changed() && w.query == "" && w.filter.Query != "") {
			w.searchFor(strings.TrimSpace(w.query))
		}
	})
	if w.filter.Query != "" {
		ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
			ui.Text(c, "搜索结果  ·  "+w.filter.Query).Grow(1).MinWidth(0).MaxLines(1).TextColor(t.TextMuted)
			if ui.Button(c.Key("clear"), "清除搜索").Clicked() {
				w.searchFor("")
			}
		})
	}
	if len(w.page.Items) == 0 && w.loading {
		message(c, nil, "正在读取记录…", "", nil)
		return
	}
	if w.listProblem != "" {
		if len(w.page.Items) == 0 {
			message(c, alertIcon, "无法读取决策记录", w.listProblem, func() {
				if ui.PrimaryButton(c.Key("retry"), "重新加载").Clicked() {
					w.loadList()
				}
				if len(w.history) > 0 && ui.Button(c, "上一页").Clicked() {
					w.previousPage()
				}
			})
			return
		}
		problemBar(c, "刷新失败，仍显示上次记录。"+w.listProblem, w.loadList)
	}
	if len(w.replyErrors) > 0 {
		problemBar(c, fmt.Sprintf("%d 条记录的回答未能读取，打开对应记录可重试", len(w.replyErrors)), nil)
	}
	if w.page.Skipped > 0 {
		ui.Text(c, fmt.Sprintf("已跳过 %d 条格式异常的记录", w.page.Skipped)).TextColor(t.TextMuted).FontSize(13)
	}
	if len(w.page.Items) == 0 {
		if w.filter.Query != "" || w.page.Skipped > 0 || w.filter.PageToken != "" {
			message(c, inboxIcon, "没有匹配的记录", "试试其他关键词，或清除搜索查看全部记录。", nil)
		} else {
			message(c, inboxIcon, "还没有决策记录", "Agent 发来的问题会出现在这里。你也可以记下已经做出的判断。", nil)
		}
	} else {
		ui.Scroll(c.Key(w.filter)).Grow(1).MinHeight(0).FillWidth().Children(func() {
			ui.Column(c).Gap(10).FillWidth().Padding(3, 10, 3, 3).Children(func() {
				for _, group := range []string{"待处理", "待核对", "已处理"} {
					count := 0
					for _, e := range w.page.Items {
						if group == section(e) {
							count++
						}
					}
					if count == 0 {
						continue
					}
					ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
						ui.Text(c, fmt.Sprintf("%s  %d", group, count)).FontWeight(600).FontSize(14).TextColor(t.TextMuted)
						if w.loading && group == "待核对" {
							ui.Spinner(c).Size(14, 14)
						}
					})
					for _, e := range w.page.Items {
						if group == section(e) && recordRow(c, e, w.replyErrors[e.ID]) {
							w.open(e)
						}
					}
				}
			})
		})
	}
	if len(w.history) > 0 || w.page.Next != "" {
		ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(12).Children(func() {
			if ui.Button(c.Key("prev"), "上一页").Disabled(len(w.history) == 0).Clicked() {
				w.previousPage()
			}
			ui.Text(c, fmt.Sprintf("第 %d 页", len(w.history)+1)).TextColor(t.TextMuted).Grow(1).TextAlign(ui.Center)
			if ui.Button(c.Key("next"), "下一页").Disabled(w.page.Next == "").Clicked() {
				w.history = append(w.history, w.filter.PageToken)
				w.showPage(Search{Query: w.filter.Query, PageToken: w.page.Next})
			}
		})
	}
}

func (w *window) previousPage() {
	i := len(w.history) - 1
	if i < 0 {
		return
	}
	q := Search{Query: w.filter.Query, PageToken: w.history[i]}
	w.history = w.history[:i]
	w.showPage(q)
}

func section(e Entry) string {
	switch e.Status {
	case "pending":
		return "待处理"
	case "checking", "unknown":
		return "待核对"
	default:
		return "已处理"
	}
}

func recordRow(c *ui.Context, e Entry, problem string) bool {
	t := c.Theme()
	var title, summary string
	if e.Decision != nil {
		title, summary = e.Question, e.Decision.Decision
	} else {
		title, summary = e.Questions[0].Text, e.Prompt.Context
		if len(e.Questions) > 1 {
			title = fmt.Sprintf("%s（共 %d 问）", title, len(e.Questions))
		}
		if len(e.Answers) > 0 {
			a := e.Answers[0]
			switch {
			case a.Declined:
				summary = "拒绝回答"
				if a.Reason != "" {
					summary += " · " + a.Reason
				}
			case a.Selected != "":
				summary = a.Selected
			default:
				summary = a.Reply
			}
		}
	}
	row := ui.ButtonBase(c.Key(e.ID)).Role(ui.RoleButton).Label(title).Cursor(ui.CursorPointer).FillWidth().Padding(15, 16).Gap(12).Radius(12).AlignItems(ui.Center)
	bg, border := t.Surface, t.Border
	if e.Status == "pending" {
		border = t.Border.Mix(t.Accent, .27)
	}
	if row.Hovered() {
		bg = t.SurfaceHover
		border = t.Accent
	}
	return row.Background(bg).Border(1, border).Children(func() {
		ui.Column(c).Gap(7).Grow(1).MinWidth(0).Children(func() {
			ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
				statusLabel(c, e.Status)
				ui.Text(c, sourceLine(e)).MaxLines(1).Grow(1).MinWidth(0).TextColor(t.TextMuted).FontSize(12)
			})
			ui.Text(c, title).FontSize(16).FontWeight(600).MaxLines(3).FillWidth()
			if problem != "" {
				ui.Text(c, problem).TextColor(t.Danger).FillWidth().FontSize(13)
			} else {
				ui.Text(c, summary).FontSize(14).MaxLines(2).TextColor(t.TextMuted).FillWidth()
			}
		})
		ui.Icon(c, nextIcon).Size(18, 18).TextColor(t.TextMuted)
	}).Clicked()
}
