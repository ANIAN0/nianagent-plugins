package main

import (
	"context"
	"time"

	"github.com/egoist/mygo/ui"
)

func (w *window) recordView(c *ui.Context) {
	d := w.record
	ui.Row(c).FillWidth().Gap(9).AlignItems(ui.Center).Children(func() {
		if iconButton(c, "back", "返回记录", backIcon, w.saving) {
			w.back()
		}
		ui.Text(c, "记录判断").FontSize(20).FontWeight(650)
	})
	if w.record == nil {
		return
	}
	field := func(key, label, hint string, value *string, limit int, multiline bool) {
		ui.Column(c).Gap(6).FillWidth().Children(func() {
			ui.Text(c, label).FontWeight(550)
			var input ui.Element
			if multiline {
				input = ui.TextArea(c.Key(key), value).MinHeight(60).Height(60)
			} else {
				input = ui.TextInput(c.Key(key), value).Height(36)
			}
			input.Label(label).Placeholder(hint).MaxLength(limit).Disabled(w.saving).FillWidth()
			if key == "question" {
				input.AutoFocus()
			}
		})
	}
	ui.Scroll(c.Key("record")).FillWidth().Grow(1).MinHeight(0).Children(func() {
		ui.Column(c).Gap(12).FillWidth().Padding(3, 10, 3, 3).Children(func() {
			field("question", "问题", "当时需要判断什么？", &d.Question, 300, false)
			field("context", "背景", "这次判断的前提条件", &d.Context, 1600, true)
			field("decision", "我的判断", "写下你的决定", &d.Decision, 2000, true)
			field("reason", "原因（可选）", "为什么这样选？", &d.Reason, 2000, true)
			ui.Row(c).FillWidth().Gap(12).Children(func() {
				ui.Column(c).Grow(1).Width(0).Children(func() { field("project", "项目（可选）", "项目 ID", &d.ProjectID, 80, false) })
				ui.Column(c).Grow(1).Width(0).Children(func() { field("topic", "专题（可选）", "专题名称", &d.Topic, 80, false) })
			})
		})
	})
	if w.problem != "" {
		problemBar(c, w.problem, nil)
	}
	ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
		ui.Text(c, "本站登录用户可见").TextColor(c.Theme().TextMuted).Grow(1).FontSize(13)
		if ui.Button(c.Key("cancel"), "取消").Disabled(w.saving).Height(37).Clicked() {
			w.back()
			return
		}
		label := "保存判断"
		if w.saving {
			label = "保存中…"
		}
		incomplete := clean(d.Context) == "" || clean(d.Question) == "" || clean(d.Decision) == ""
		if ui.PrimaryButton(c.Key("save"), label).Height(37).Disabled(incomplete || w.saving).Clicked() {
			d.ProjectID, d.Topic = clean(d.ProjectID), clean(d.Topic)
			if !tagOK(d.ProjectID) || !tagOK(d.Topic) {
				w.problem = "项目和专题请勿使用空格、# 或空层级"
				return
			}
			w.saveRecord(*d)
		}
	})
}

func (w *window) saveRecord(d Decision) {
	w.saving = true
	w.problem = ""
	go func() {
		ctx, cancel := context.WithTimeout(w.ctx, 100*time.Second)
		defer cancel()
		result, err := create(ctx, "decide-record", &d.Source, func() (string, error) { return d.content() })
		w.win.Update(func() {
			w.saving = false
			if err != nil {
				w.record.RequestID = d.RequestID
				w.problem = err.Error()
				return
			}
			w.back()
			w.searchFor("")
			if result.created != nil {
				if e, err := parse(*result.created); err == nil {
					w.page.Items = append([]Entry{e}, w.page.Items...)
				}
			}
			w.notice = "判断已保存"
		})
	}()
}
