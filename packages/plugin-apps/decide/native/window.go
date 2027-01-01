package main

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

type window struct {
	win             *mygo.Window
	ctx             context.Context
	popup           bool
	loading, saving bool
	problem         string
	query           string
	filter          Search
	page            Results
	id              string
	entry           Entry
	drafts          []Answer
	managing        bool
	installed       installation
	confirmRemoval  bool
	installMessage  string
}

func runWindow(id string) error {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	w := &window{ctx: ctx, popup: id != "", id: id, loading: true}
	mygo.App.WhenReady(func() {
		w.win = mygo.NewWindow(mygo.WindowOptions{
			Title: "Decide · 决策助手", Width: 540, Height: 638, MinWidth: 360, MinHeight: 380,
			Content: ui.View(w.view),
		})
		w.win.OnClose(func(e *mygo.CloseEvent) {
			if w.saving {
				e.PreventDefault()
				return
			}
			cancel()
		})
		w.load()
	})
	return mygo.App.Run()
}

// Only the UI thread mutates the view. No timer, polling or background service.
func (w *window) load() {
	w.problem = ""
	w.loading = true
	id, q := w.id, w.filter
	go func() {
		ctx, cancel := context.WithTimeout(w.ctx, 100*time.Second)
		defer cancel()
		var e Entry
		var page Results
		var err error
		if id != "" {
			e, err = get(ctx, id)
		} else {
			page, err = search(ctx, q)
		}
		if w.ctx.Err() != nil {
			return
		}
		w.win.Update(func() {
			w.loading = false
			if err != nil {
				w.problem = err.Error()
				return
			}
			if id == "" {
				w.page = page
				return
			}
			w.entry = e
			if e.Status == "pending" {
				w.drafts = make([]Answer, len(e.Questions))
			}
		})
	}()
}

func (w *window) save(answers []Answer) {
	if w.saving {
		return
	}
	w.saving = true
	w.problem = ""
	original := w.entry
	go func() {
		ctx, cancel := context.WithTimeout(w.ctx, 100*time.Second)
		defer cancel()
		err := submit(ctx, original, answers)
		w.win.Update(func() {
			w.saving = false
			if err != nil {
				w.problem = err.Error()
				return
			}
			if w.popup {
				w.win.Close()
				return
			}
			w.back()
		})
	}()
}

func (w *window) back() {
	w.id = ""
	w.entry = Entry{}
	w.drafts = nil
	w.load()
}

func (w *window) view(c *ui.Context) {
	t := c.Theme()
	ui.Column(c).Fill().Padding(20).Gap(14).Background(t.Background).Children(func() {
		if w.managing {
			w.manageView(c)
			return
		}
		if !w.popup && w.id == "" {
			ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(10).Children(func() {
				ui.Text(c, "决策记录").Grow(1).FontSize(22).FontWeight(650)
				if ui.Button(c.Key("manage"), "命令行").Disabled(w.loading).Clicked() {
					w.configure("status")
				}
			})
			if w.managing {
				return
			}
		}
		if w.loading {
			ui.Row(c).Grow(1).FillWidth().Center().AlignItems(ui.Center).Gap(8).Children(func() {
				ui.Spinner(c)
				ui.Text(c, "正在读取记录…").TextColor(t.TextMuted)
			})
			return
		}
		if w.problem != "" {
			ui.Text(c, w.problem).FillWidth().TextColor(t.Danger).FontSize(14)
			if w.entry.ID == "" {
				ui.Row(c).Gap(8).Children(func() {
					if ui.Button(c, "重试").Clicked() {
						w.load()
					}
					if !w.popup && ui.Button(c, "返回全部记录").Clicked() {
						w.query = ""
						w.filter = Search{}
						w.back()
					}
				})
				return
			}
		}
		if w.id == "" {
			w.inbox(c)
			return
		}
		e := w.entry
		ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(10).Children(func() {
			if !w.popup && ui.Button(c.Key("back"), "返回").Disabled(w.saving).Clicked() {
				w.back()
			}
			ui.Text(c, sourceLine(e)).Grow(1).MinWidth(0).TextColor(t.TextMuted).MaxLines(2)
			statusLabel(c, e.Status)
		})
		if w.loading {
			return
		}
		ui.Scroll(c.Key(e.ID)).Grow(1).FillWidth().Children(func() {
			ui.Column(c).FillWidth().Gap(16).Padding(3).Children(func() {
				if e.Decision != nil {
					ui.Text(c, e.Question).FillWidth().FontSize(19).FontWeight(650)
					ui.Text(c, e.Decision.Context).FillWidth().FontSize(14).TextColor(t.TextMuted)
					showAnswer(c, e.Decision.Decision, e.Reason)
					return
				}
				ui.Text(c, e.Prompt.Context).FillWidth().FontSize(14).TextColor(t.TextMuted)
				for i, q := range e.Questions {
					if i > 0 {
						ui.Divider(c).FillWidth()
					}
					title := q.Text
					if len(e.Questions) > 1 {
						title = fmt.Sprintf("%d. %s", i+1, title)
					}
					ui.Column(c.Key(i)).Gap(10).FillWidth().Children(func() {
						ui.Text(c, title).FillWidth().FontSize(18).FontWeight(650)
						if e.Status == "pending" {
							w.question(c, q, &w.drafts[i])
							return
						}
						a := e.Answers[i]
						if a.Declined {
							showAnswer(c, "拒绝回答", a.Reason)
						} else {
							showAnswer(c, a.Selected, a.Reply)
						}
					})
				}
			})
		})
		if e.Status == "pending" {
			w.footer(c)
		}
	})
}

func sourceLine(e Entry) string {
	var s Source
	if e.Prompt != nil {
		s = e.Prompt.Source
	} else {
		s = e.Decision.Source
	}
	parts := []string{}
	for _, part := range []string{s.ProjectID, s.Topic} {
		if part != "" {
			parts = append(parts, part)
		}
	}
	if d, err := time.Parse(time.RFC3339, e.Created); err == nil {
		parts = append(parts, d.Local().Format("2006-01-02 15:04"))
	}
	return strings.Join(parts, "   ·   ")
}
func statusLabel(c *ui.Context, status string) {
	t := c.Theme()
	label, ink := "已记录", t.Success
	switch status {
	case "answered":
		label = "已回答"
	case "declined":
		label = "已拒绝"
		ink = t.TextMuted
	case "pending":
		label = "待回答"
		ink = t.Accent
	}
	ui.Text(c, label).FontSize(13).FontWeight(600).TextColor(ink).Shrink(0)
}

func showAnswer(c *ui.Context, main, detail string) {
	t := c.Theme()
	ui.Column(c).FillWidth().Gap(6).Padding(14).Radius(9).Background(t.Surface).Border(1, t.Border).Children(func() {
		if main != "" {
			ui.Text(c, main).FillWidth().FontWeight(600).FontSize(15)
		}
		if detail != "" {
			ui.Text(c, detail).FillWidth().FontSize(14)
		}
	})
}

func (w *window) question(c *ui.Context, q Question, a *Answer) {
	t := c.Theme()
	for i, option := range q.Options {
		n := i + 1
		selected := !a.Declined && a.Choice == n
		row := ui.Row(c.Key(n)).FillWidth().Gap(10).AlignItems(ui.Center).Padding(11, 12).
			Cursor(ui.CursorPointer).Radius(9).Focusable().Role(ui.RoleRadio).Checked(selected).Label(option).Disabled(w.saving)
		bg, border, ink := t.Surface, t.Border, t.TextMuted
		if row.Hovered() {
			bg = t.SurfaceHover
		}
		if selected {
			bg = t.SurfacePressed
			border = t.Accent
			ink = t.Accent
		}
		if row.Border(1, border).Background(bg).Children(func() {
			mark := fmt.Sprint(n)
			if selected {
				mark = "✓"
			}
			ui.Text(c, mark).Width(20).TextAlign(ui.Center).TextColor(ink).FontWeight(600)
			ui.Column(c).Grow(1).MinWidth(0).Gap(4).Children(func() {
				ui.Text(c, option).FillWidth().FontSize(15)
				if q.Recommended == n {
					reason := "推荐"
					if q.Reason != "" {
						reason += " · " + q.Reason
					}
					ui.Text(c, reason).FillWidth().FontSize(13).TextColor(t.TextMuted)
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
	if ui.Checkbox(c.Key("decline"), &a.Declined, "拒绝回答").Disabled(w.saving).Changed() && a.Declined {
		a.Choice = 0
	}
	value, key, hint := &a.Reply, "reply", "直接输入你的回答"
	if a.Declined {
		value, key, hint = &a.Reason, "reason", "拒绝原因（可选）"
	} else if a.Choice != 0 {
		hint = "补充说明（可选）"
	}
	ui.TextArea(c.Key(key), value).Placeholder(hint).Label(hint).MaxLength(2000).Height(76).FillWidth().Disabled(w.saving)
}

func (w *window) footer(c *ui.Context) {
	t := c.Theme()
	answers := make([]Answer, len(w.drafts))
	count, declined := 0, 0
	for i, d := range w.drafts {
		if d.Declined {
			answers[i] = Answer{Declined: true, Reason: clean(d.Reason)}
			count++
			declined++
		} else {
			answers[i] = Answer{Choice: d.Choice, Reply: clean(d.Reply)}
			if d.Choice > 0 || answers[i].Reply != "" {
				count++
			}
		}
	}
	ui.Divider(c).FillWidth()
	ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Children(func() {
		progress := "关闭保留待答"
		if len(answers) > 1 {
			progress = fmt.Sprintf("已处理 %d / %d", count, len(answers))
		}
		ui.Text(c, progress).Grow(1).MinWidth(0).TextColor(t.TextMuted).FontSize(13)
		label := "提交回答"
		if declined == len(answers) {
			label = "确认拒绝"
		}
		if w.saving {
			label = "正在提交…"
		}
		if ui.PrimaryButton(c.Key("submit"), label).Height(36).Disabled(w.saving || count < len(answers)).Clicked() {
			w.save(answers)
		}
	})
}

func (w *window) inbox(c *ui.Context) {
	t := c.Theme()
	ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
		submitted := ui.SearchField(c.Key("query"), &w.query).Placeholder("搜索背景、问题或已记录的判断").MaxLength(300).Height(35).Grow(1).MinWidth(0).Submitted()
		if ui.Button(c, "搜索").Height(35).Clicked() || submitted {
			w.filter = Search{Query: w.query}
			w.load()
		}
	})
	if w.page.Skipped > 0 {
		ui.Text(c, fmt.Sprintf("本页有 %d 条记录格式异常，请在 Evework 核对", w.page.Skipped)).FillWidth().TextColor(t.Warning)
	}
	ui.Scroll(c.Key(w.filter)).Grow(1).FillWidth().Children(func() {
		ui.Column(c).Gap(9).FillWidth().Padding(3).Children(func() {
			if len(w.page.Items) == 0 {
				empty := "还没有记录"
				if w.filter.Query != "" || w.filter.PageToken != "" {
					empty = "本页没有匹配的记录"
				}
				ui.Text(c, empty).TextColor(t.TextMuted).FillWidth()
			}
			for _, e := range w.page.Items {
				var title string
				if e.Prompt != nil {
					title = e.Questions[0].Text
				} else {
					title = e.Question
				}
				row := ui.Column(c.Key(e.ID)).Gap(6).Padding(13).FillWidth().Radius(9).Border(1, t.Border).
					Background(t.Surface).Focusable().Role(ui.RoleButton).Cursor(ui.CursorPointer).Label(title)
				if row.Hovered() {
					row.Background(t.SurfaceHover)
				}
				if row.Children(func() {
					ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
						ui.Text(c, sourceLine(e)).MaxLines(1).Grow(1).MinWidth(0).TextColor(t.TextMuted).FontSize(13)
						statusLabel(c, e.Status)
					})
					ui.Text(c, title).MaxLines(3).FontSize(15).FontWeight(550).FillWidth()
				}).Clicked() {
					w.id = e.ID
					w.load()
				}
			}
		})
	})
	ui.Row(c).FillWidth().Gap(10).Children(func() {
		if w.filter.PageToken != "" && ui.Button(c, "回到首页").Clicked() {
			w.filter.PageToken = ""
			w.load()
		}
		if w.page.Next != "" && ui.Button(c, "下一页").Clicked() {
			w.filter.PageToken = w.page.Next
			w.load()
		}
	})
}
