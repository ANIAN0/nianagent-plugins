package main

import (
	"bytes"
	"context"
	"image/png"
	"slices"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

type window struct {
	win           *mygo.Window
	ctx           context.Context
	popup, saving bool

	query          string
	filter         Search
	history        []string
	page           Results
	loading        bool
	listProblem    string
	replyErrors    map[string]string
	cancelList     context.CancelFunc
	listGeneration int

	id              string
	entry           Entry
	drafts          []Answer
	step            int
	cancelDetail    context.CancelFunc
	problem, notice string
	record          *Decision

	managing       bool
	installed      installation
	confirmRemoval bool
	installMessage string
}

func runWindow(initial Entry) error {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	w := &window{ctx: ctx, popup: initial.ID != ""}
	mygo.App.WhenReady(func() {
		w.win = mygo.NewWindow(mygo.WindowOptions{
			Title: "Decide · 决策助手", Width: 600, Height: 650, MinWidth: 380, MinHeight: 420,
			Content: ui.View(w.view),
		})
		var icon bytes.Buffer
		if png.Encode(&icon, appIcon.Image(48, 48, nil)) == nil {
			_ = w.win.SetIcon(icon.Bytes())
		}
		w.win.OnClose(func(e *mygo.CloseEvent) {
			if w.saving {
				e.PreventDefault()
				return
			}
			cancel()
		})
		if w.popup {
			w.open(initial)
		} else {
			w.loadList()
		}
	})
	return mygo.App.Run()
}

// Keep a successful page visible on refresh. Never put an old result under a
// different query, or allow a late response to replace a newer search.
func (w *window) loadList() {
	if w.cancelList != nil {
		w.cancelList()
		// Rows awaiting a cancelled read must still be actionable if the
		// replacement request fails or returns a different page.
		for i, row := range w.page.Items {
			if row.Status == "checking" {
				w.page.Items[i].Status = "unknown"
			}
		}
	}
	w.listGeneration++
	generation, q := w.listGeneration, w.filter
	ctx, cancel := context.WithTimeout(w.ctx, 100*time.Second)
	w.cancelList = cancel
	w.listProblem = ""
	w.loading = true
	update := func(fn func()) {
		w.win.Update(func() {
			if w.ctx.Err() == nil && w.listGeneration == generation {
				fn()
			}
		})
	}
	go func() {
		defer cancel()
		result, err := listEntries(ctx, q)
		if err != nil {
			update(func() { w.loading = false; w.listProblem = err.Error() })
			return
		}
		update(func() {
			w.page = result
			w.page.Items = slices.Clone(result.Items)
			w.replyErrors = make(map[string]string)
			for i, e := range w.page.Items {
				if e.Prompt != nil {
					w.page.Items[i].Status = "checking"
				}
			}
		})
		readReplies(ctx, result.Items, func(i int, e Entry, err error) {
			update(func() {
				row := &w.page.Items[i]
				if row.Status != "checking" {
					return
				}
				if err != nil {
					row.Status = "unknown"
					w.replyErrors[row.ID] = err.Error()
				} else {
					*row = e
				}
				if w.id == row.ID && w.entry.Status == "checking" {
					if err != nil {
						w.entry = Entry{}
						w.problem = err.Error()
					} else {
						w.display(e)
					}
				}
			})
		})
		update(func() { w.loading = false })
	}()
}

func (w *window) showPage(q Search) {
	if q != w.filter {
		w.page = Results{}
		w.replyErrors = nil
	}
	w.filter = q
	w.notice = ""
	w.loadList()
}

func (w *window) searchFor(query string) {
	w.history = nil
	w.query = query
	w.showPage(Search{Query: query})
}

func (w *window) display(e Entry) {
	w.entry = e
	w.drafts = nil
	w.step = 0
	if e.Status == "pending" {
		w.drafts = make([]Answer, len(e.Questions))
	}
	for i, row := range w.page.Items {
		if row.ID == e.ID {
			w.page.Items[i] = e
			delete(w.replyErrors, e.ID)
			break
		}
	}
}

func (w *window) open(e Entry) {
	w.id = e.ID
	w.problem, w.notice = "", ""
	if e.Status != "" && e.Status != "unknown" {
		w.display(e)
		return
	}
	if w.cancelDetail != nil {
		w.cancelDetail()
	}
	ctx, cancel := context.WithCancel(w.ctx)
	w.cancelDetail = cancel
	w.entry = Entry{}
	go func() {
		read, stop := context.WithTimeout(ctx, 100*time.Second)
		defer stop()
		full, err := get(read, e.ID)
		w.win.Update(func() {
			if ctx.Err() != nil {
				return
			}
			if err != nil {
				w.problem = err.Error()
				return
			}
			w.display(full)
		})
	}()
}

func (w *window) back() {
	if w.saving {
		return
	}
	if w.popup {
		w.win.Close()
		return
	}
	if w.cancelDetail != nil {
		w.cancelDetail()
		w.cancelDetail = nil
	}
	w.id, w.problem = "", ""
	w.entry = Entry{}
	w.drafts = nil
	w.record = nil
	w.managing = false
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
		saved, err := submit(ctx, original, answers)
		w.win.Update(func() {
			w.saving = false
			if err != nil {
				if saved.ID == original.ID && (saved.revision != original.revision || saved.visibility != original.visibility || saved.Status != "pending") {
					w.display(saved)
				}
				w.problem = err.Error()
				return
			}
			w.display(saved)
			if w.popup {
				w.win.Close()
				return
			}
			w.notice = "回答已保存"
			if saved.Status == "declined" {
				w.notice = "已拒绝回答"
			}
		})
	}()
}

func (w *window) view(c *ui.Context) {
	t := decideTheme(c)
	width, _ := c.Size()
	padding := float32(22)
	if width < 480 {
		padding = 14
	}
	ui.Themed(c, &t).Fill().AlignItems(ui.Center).Children(func() {
		ui.Column(c).Fill().MaxWidth(800).Padding(padding).Gap(16).Children(func() {
			if w.notice != "" {
				c.Toast(w.notice)
				w.notice = ""
			}
			switch {
			case w.managing:
				w.manageView(c)
			case w.record != nil:
				w.recordView(c)
			case w.id != "":
				w.detail(c)
			default:
				w.inbox(c)
			}
		})
	})
}
