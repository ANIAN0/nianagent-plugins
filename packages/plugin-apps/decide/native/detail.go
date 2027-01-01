package main

import (
	"fmt"

	"github.com/egoist/mygo/ui"
)

func (w *window) detail(c *ui.Context) {
	t := c.Theme()
	e := w.entry
	ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Children(func() {
		if !w.popup {
			if iconButton(c, "back", "返回记录", backIcon, w.saving) {
				w.back()
			}
		} else {
			ui.Image(c, appIcon).Size(28, 28)
		}
		if e.ID == "" {
			ui.Text(c, "决策详情").FontWeight(600).FontSize(17)
			return
		}
		ui.Text(c, sourceLine(e)).Grow(1).MinWidth(0).TextColor(t.TextMuted).FontSize(13).MaxLines(2)
		statusLabel(c, e.Status)
	})
	if w.id == "" {
		return
	}
	if e.ID == "" {
		if w.problem != "" {
			message(c, alertIcon, "无法打开这条记录", w.problem, func() {
				if ui.PrimaryButton(c.Key("retry"), "重新读取").Clicked() {
					w.open(Entry{ID: w.id})
				}
				if w.popup && ui.Button(c, "关闭").Clicked() {
					w.back()
				}
			})
		} else {
			message(c, nil, "正在读取问题…", "", nil)
		}
		return
	}
	if e.Status == "checking" {
		ui.Scroll(c).FillWidth().Grow(1).MinHeight(0).Children(func() {
			questionHeader(c, e.Questions[0].Text, e.Prompt.Context)
		})
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() { ui.Spinner(c); ui.Text(c, "正在核对回答…").TextColor(t.TextMuted) })
		return
	}
	pending := e.Status == "pending"
	step := w.step
	if pending && len(e.Questions) > 1 {
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, fmt.Sprintf("问题 %d / %d", step+1, len(e.Questions))).TextColor(t.TextMuted).FontSize(13)
			for i, d := range w.drafts {
				color := t.Border
				if i == step {
					color = t.Accent
				} else if complete(d) {
					color = t.Success
				}
				ui.Box(c).Height(4).Grow(1).Radius(2).Background(color)
			}
		})
	}
	ui.Scroll(c.Key(fmt.Sprintf("%s-%s-%d", e.ID, e.Status, step))).Grow(1).MinHeight(0).FillWidth().Children(func() {
		ui.Column(c).FillWidth().Gap(14).Padding(3, 10, 3, 3).Children(func() {
			if pending {
				q := e.Questions[step]
				questionHeader(c, q.Text, e.Prompt.Context)
				w.question(c, q, &w.drafts[step])
				audience := "回答对本站登录用户可见"
				if e.visibility == "PRIVATE" {
					audience = "回答仅自己可见"
				}
				ui.Text(c, audience).TextColor(t.TextMuted).FontSize(13).FillWidth().TextAlign(ui.Center)
				return
			}
			if e.Decision != nil {
				questionHeader(c, e.Question, e.Decision.Context)
				showAnswer(c, "我的判断", e.Decision.Decision, e.Reason)
				return
			}
			for i, q := range e.Questions {
				if i != 0 {
					ui.Divider(c).FillWidth()
				}
				title, context := q.Text, ""
				if i == 0 {
					context = e.Prompt.Context
				}
				if len(e.Questions) > 1 {
					title = fmt.Sprintf("%d. %s", i+1, title)
				}
				questionHeader(c, title, context)
				a := e.Answers[i]
				switch {
				case a.Declined:
					showAnswer(c, "拒绝回答", a.Reason, "")
				case a.Selected != "":
					showAnswer(c, "我的选择", a.Selected, a.Reply)
				default:
					showAnswer(c, "我的回答", a.Reply, "")
				}
			}
		})
	})
	if w.problem != "" {
		problemBar(c, w.problem, nil)
	}
	if pending {
		w.footer(c)
	} else {
		ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
			ui.Spacer(c)
			label := "返回记录"
			if w.popup {
				label = "关闭"
			}
			if ui.Button(c.Key("done"), label).Height(36).Clicked() {
				w.back()
			}
		})
	}
}

func questionHeader(c *ui.Context, title, background string) {
	ui.Column(c).Gap(9).FillWidth().Selectable().Children(func() {
		ui.Text(c, title).FontSize(20).FontWeight(650).FillWidth()
		if background != "" {
			ui.Text(c, background).FillWidth().FontSize(14).TextColor(c.Theme().TextMuted)
		}
	})
}

func showAnswer(c *ui.Context, label, main, detail string) {
	t := c.Theme()
	ink := t.Success
	if label == "拒绝回答" {
		ink = t.TextMuted
	}
	ui.Column(c).FillWidth().Gap(8).Padding(16).Radius(12).Background(t.Surface).Border(1, t.Border).Selectable().Children(func() {
		ui.Text(c, label).TextColor(ink).FontSize(13).FontWeight(600)
		if main != "" {
			ui.Text(c, main).FillWidth().FontWeight(600).FontSize(16)
		}
		if detail != "" {
			ui.Text(c, detail).FillWidth().FontSize(14).TextColor(t.TextMuted)
		}
	})
}

func (w *window) question(c *ui.Context, q Question, a *Answer) {
	t := c.Theme()
	ui.Column(c).Gap(9).FillWidth().Children(func() {
		for i, option := range q.Options {
			n := i + 1
			selected := !a.Declined && a.Choice == n
			row := ui.ButtonBase(c.Key(n)).FillWidth().Gap(12).AlignItems(ui.Center).Padding(12, 14).
				Cursor(ui.CursorPointer).Radius(10).Role(ui.RoleRadio).Checked(selected).Label(option).Disabled(w.saving)
			bg, border := t.Surface, t.Border
			if row.Hovered() {
				bg = t.SurfaceHover
				border = t.Accent
			}
			if selected {
				bg = t.SurfacePressed
				border = t.Accent
			}
			if row.Border(1, border).Background(bg).Children(func() {
				mark := ui.Box(c).Size(24, 24).Radius(7).Center()
				if selected {
					mark.Background(t.Accent).Children(func() { ui.Icon(c, checkIcon).Size(17, 17).TextColor(t.AccentText) })
				} else {
					mark.Background(t.Background).Border(1, t.Border).Children(func() { ui.Text(c, fmt.Sprint(n)).FontWeight(600).FontSize(13).TextColor(t.TextMuted) })
				}
				ui.Column(c).Grow(1).MinWidth(0).Gap(5).Children(func() {
					ui.Text(c, option).FillWidth().FontSize(15).FontWeight(550)
					if q.Recommended == n {
						reason := "推荐"
						if q.Reason != "" {
							reason += " · " + q.Reason
						}
						ui.Text(c, reason).FillWidth().FontSize(13).TextColor(t.Accent)
					}
				})
			}).Clicked() {
				a.Declined = false
				if selected {
					a.Choice = 0
				} else {
					a.Choice = n
				}
			}
		}
	})
	value, key, hint := &a.Reply, "reply", "也可以直接写下你的回答"
	if a.Declined {
		value, key, hint = &a.Reason, "reason", "拒绝原因（可选）"
	} else if a.Choice > 0 {
		hint = "补充说明（可选）"
	} else if len(q.Options) == 0 {
		hint = "写下你的回答"
	}
	area := ui.TextArea(c.Key(key), value).Placeholder(hint).Label(hint).MaxLength(2000).Height(88).FillWidth().Disabled(w.saving)
	if len(q.Options) == 0 {
		area.AutoFocus()
	}
	reject := ui.ButtonBase(c.Key("decline")).Label("拒绝回答").Role(ui.RoleCheckBox).Checked(a.Declined).Gap(7).Padding(7, 10).Radius(7).Disabled(w.saving)
	color := t.TextMuted
	if a.Declined {
		color = t.Danger
		reject.Background(t.Danger.Alpha(.08))
	} else if reject.Hovered() {
		reject.Background(t.SurfaceHover)
	}
	if reject.Children(func() {
		symbol := closeIcon
		label := "拒绝回答"
		if a.Declined {
			symbol = checkIcon
			label = "已选择拒绝 · 撤销"
		}
		ui.Icon(c, symbol).Size(16, 16).TextColor(color)
		ui.Text(c, label).TextColor(color)
	}).Clicked() {
		a.Declined = !a.Declined
		if a.Declined {
			a.Choice = 0
		}
	}
}

func complete(a Answer) bool { return a.Declined || a.Choice > 0 || clean(a.Reply) != "" }

func (w *window) footer(c *ui.Context) {
	ui.Divider(c).FillWidth()
	ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
		if ui.Button(c.Key("later"), "稍后处理").Height(37).Tooltip("保留问题，不提交当前输入").Disabled(w.saving).Clicked() {
			w.back()
			return
		}
		ui.Spacer(c)
		if w.step > 0 && ui.Button(c.Key("previous"), "上一题").Height(37).Disabled(w.saving).Clicked() {
			w.step--
			return
		}
		current := w.drafts[w.step]
		if w.step+1 < len(w.drafts) {
			if ui.PrimaryButton(c.Key("continue"), "下一题").Height(37).Disabled(!complete(current) || w.saving).Clicked() {
				w.step++
			}
			return
		}
		answers := make([]Answer, len(w.drafts))
		declined := 0
		ready := true
		for i, a := range w.drafts {
			ready = ready && complete(a)
			if a.Declined {
				answers[i] = Answer{Declined: true, Reason: clean(a.Reason)}
				declined++
			} else {
				answers[i] = Answer{Choice: a.Choice, Reply: clean(a.Reply)}
			}
		}
		label := "提交回答"
		if declined == len(answers) {
			label = "确认拒绝"
		}
		if w.problem != "" {
			label = "重新提交"
		}
		if w.saving {
			label = "提交中…"
		}
		if ui.PrimaryButton(c.Key("submit"), label).Height(37).Disabled(!ready || w.saving).Clicked() {
			w.save(answers)
		}
	})
}
