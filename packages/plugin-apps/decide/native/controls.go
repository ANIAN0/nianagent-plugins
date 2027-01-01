package main

import (
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

func glyph(path string) *ui.SVG {
	return ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="` + path + `" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`))
}

var (
	appIcon      = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#3657cf"/><path d="M8 8h9a8 8 0 0 1 0 16h-4l-5 3v-6" stroke="white" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="m7 15 4 4 7-7" fill="none" stroke="#a4f6e4" stroke-linejoin="round" stroke-linecap="round" stroke-width="2.5"/></svg>`))
	refreshIcon  = glyph("M20 4v6h-6M4 20v-6h6M4 9a8.5 8.5 0 0 1 15-2l1 3M20 15a8.5 8.5 0 0 1-15 2l-1-3")
	settingsIcon = glyph("M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0")
	backIcon     = glyph("M20 12H4m7-7-7 7 7 7")
	nextIcon     = glyph("m9 6 6 6-6 6")
	checkIcon    = glyph("m5 12 4 4 10-10")
	closeIcon    = glyph("M6 6l12 12M6 18 18 6")
	alertIcon    = glyph("M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 8v5m0 3v.2")
	inboxIcon    = glyph("M3 13l4-9h10l4 9v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zm0 0h5a4 4 0 0 0 8 0h5")
	plusIcon     = glyph("M5 12h14M12 5v14")
)

func decideTheme(c *ui.Context) ui.Theme {
	t := *c.Theme()
	t.Radius = 8
	if !t.Dark {
		t.Background = ui.Hex("#f5f7fb")
		t.Surface = ui.Hex("#ffffff")
		t.SurfaceHover = ui.Hex("#eef2fb")
		t.SurfacePressed = ui.Hex("#e3ebff")
		t.Text = ui.Hex("#19253a")
		t.TextMuted = ui.Hex("#58687f")
		t.Border = ui.Hex("#dce2ed")
		t.Accent = ui.Hex("#3657cf")
		t.AccentHover = ui.Hex("#294aba")
		t.AccentPressed = ui.Hex("#213e9c")
		t.Success = ui.Hex("#087458")
		t.Danger = ui.Hex("#b63840")
	} else {
		t.Background = ui.Hex("#141923")
		t.Surface = ui.Hex("#1e2634")
		t.SurfaceHover = ui.Hex("#263248")
		t.SurfacePressed = ui.Hex("#273b5c")
		t.Accent = ui.Hex("#9cb8ff")
		t.AccentText = t.Background
		t.AccentHover = ui.Hex("#b3cbff")
		t.AccentPressed = ui.Hex("#86a9fc")
		t.Success = ui.Hex("#6ce1ba")
		t.Danger = ui.Hex("#ff9d9d")
	}
	t.InactiveAccent = t.Accent
	return t
}

func iconButton(c *ui.Context, key, label string, icon *ui.SVG, disabled bool) bool {
	t := c.Theme()
	b := ui.ButtonBase(c.Key(key)).Size(34, 34).Radius(t.Radius).Role(ui.RoleButton).Label(label).Tooltip(label).Disabled(disabled)
	if b.Hovered() {
		b.Background(t.SurfacePressed)
	}
	return b.Children(func() { ui.Icon(c, icon).Size(19, 19).TextColor(t.TextMuted) }).Clicked()
}

func sourceLine(e Entry) string {
	var s Source
	if e.Prompt != nil {
		s = e.Prompt.Source
	} else {
		s = e.Decision.Source
	}
	var parts []string
	for _, part := range []string{s.ProjectID, s.Topic} {
		if part != "" {
			parts = append(parts, part)
		}
	}
	if d, err := time.Parse(time.RFC3339, e.Created); err == nil {
		parts = append(parts, d.Local().Format("2006-01-02 15:04"))
	}
	return strings.Join(parts, "  ·  ")
}

func statusLabel(c *ui.Context, status string) {
	t := c.Theme()
	label, ink := "已记录", t.Success
	switch status {
	case "answered":
		label = "已回答"
	case "declined":
		label, ink = "已拒绝", t.TextMuted
	case "pending":
		label, ink = "待回答", t.Accent
	case "checking":
		label, ink = "读取中", t.TextMuted
	case "unknown":
		label, ink = "待核对", t.Danger
	}
	ui.Text(c, label).FontSize(12).FontWeight(600).TextColor(ink).Background(ink.Alpha(.10)).Padding(4, 9).Radius(6).Shrink(0)
}

func message(c *ui.Context, icon *ui.SVG, title, description string, actions func()) {
	t := c.Theme()
	ink := t.Accent
	if icon == alertIcon {
		ink = t.Danger
	}
	ui.Column(c).FillWidth().Grow(1).MinHeight(0).AlignItems(ui.Center).Justify(ui.Center).Gap(10).Children(func() {
		if icon == nil {
			ui.Spinner(c)
		} else {
			ui.Box(c).Size(46, 46).Radius(14).Center().Background(ink.Alpha(.09)).Children(func() {
				ui.Icon(c, icon).Size(24, 24).TextColor(ink)
			})
		}
		ui.Text(c, title).FontSize(17).FontWeight(600)
		if description != "" {
			ui.Text(c, description).TextColor(t.TextMuted).FillWidth().MaxWidth(400).TextAlign(ui.Center)
		}
		if actions != nil {
			ui.Row(c).Gap(10).Margin(6, 0, 0, 0).Children(actions)
		}
	})
}

func problemBar(c *ui.Context, text string, retry func()) {
	t := c.Theme()
	ui.Row(c).Gap(8).Padding(10).FillWidth().Radius(9).AlignItems(ui.Center).Background(t.Danger.Alpha(.07)).Children(func() {
		ui.Icon(c, alertIcon).TextColor(t.Danger).Size(17, 17)
		ui.Text(c, text).Grow(1).MinWidth(0).TextColor(t.Danger).FontSize(13)
		if retry != nil && ui.Button(c, "重试").Clicked() {
			retry()
		}
	})
}
