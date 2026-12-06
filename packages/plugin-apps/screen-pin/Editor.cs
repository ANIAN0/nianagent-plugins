using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Linq;
using System.Windows.Forms;

public sealed partial class MoonScreenPin
{
    sealed class Editor : DesktopForm
    {
        readonly MoonScreenPin app;
        readonly List<Target> targets;
        readonly PinRecord editing;
        Bitmap original, canvas;
        bool ownsCanvas;
        Bitmap sessionImage;
        Rectangle sessionRegion;
        Stroke[] sessionMarks;
        int sessionApplied;
        readonly List<Stroke> marks = new List<Stroke>();
        int applied, history = -1, width = 3;
        Color ink = Color.OrangeRed;
        Tool tool;
        Stroke stroke;
        TextBox textInput;
        bool toolbarAbove;
        readonly Font toolbarFont = new Font("Microsoft YaHei UI", 9f);
        readonly ToolStrip bar = new ToolStrip();
        readonly List<ToolStripItem> outputs = new List<ToolStripItem>();
        readonly Dictionary<Tool,ToolStripButton> quickTools = new Dictionary<Tool,ToolStripButton>();
        readonly ToolStripButton inkButton = new ToolStripButton("颜色");
        readonly ToolStripDropDownButton tools = new ToolStripDropDownButton("其他标注");
        readonly ToolStripSeparator actionDivider = new ToolStripSeparator();
        bool lastHasRegion;
        Tool lastTool = (Tool)(-1);
        readonly ToolStripDropDownButton sizes = new ToolStripDropDownButton("3 px");
        readonly ToolStripDropDownButton more = new ToolStripDropDownButton("更多");
        readonly ToolStripButton undo = new ToolStripButton("撤销"), redo = new ToolStripButton("重做");
        readonly Rectangle monitor;
        Rectangle region, hover, before;
        Point start, pointer, offset;
        Rectangle pressedTarget;
        float scale = 1;
        int edge;
        bool dragging, controls = true, hex = true;
        string pendingText
        {
            get {
                return stroke != null && stroke.Kind == Tool.Text ? stroke.Text : null;
            }
        }
        internal Editor(MoonScreenPin app, Rectangle bounds, Bitmap image, Rectangle initial,
                        List<Target> targets, PinRecord editing)
            : base(bounds)
        {
            this.app = app;
            this.editing = editing;
            this.targets = targets;
            monitor = Screen.FromPoint(Cursor.Position).WorkingArea;
            monitor.Offset(-bounds.X, -bounds.Y);
            original = image;
            canvas = image;
            region = initial;
            Cursor = Cursors.Cross;
            if (editing != null)
                FitImage();
            bar.GripStyle = ToolStripGripStyle.Hidden;
            bar.AutoSize = false;
            bar.Dock = DockStyle.None;
            bar.Renderer = new ActionRenderer();
            bar.Font = toolbarFont;
            bar.BackColor = Color.FromArgb(38,44,54);
            bar.ForeColor = Color.WhiteSmoke;
            bar.Padding = new Padding(7,5,7,5);
            foreach (Tool t in new[] { Tool.Select, Tool.Rectangle, Tool.Arrow, Tool.Text, Tool.Mosaic })
            {
                Tool chosen = t;
                var button = new ToolStripButton(NameOf(t));
                button.Image = ToolGlyph(t);
                button.ImageScaling = ToolStripItemImageScaling.None;
                button.DisplayStyle = ToolStripItemDisplayStyle.Image;
                button.AccessibleName = button.ToolTipText = NameOf(t);
                button.Click += delegate { ChooseTool(chosen); };
                quickTools.Add(t, button);
                bar.Items.Add(button);
            }
            foreach (Tool t in Enum.GetValues(typeof(Tool)))
            {
                if (quickTools.ContainsKey(t)) continue;
                Tool chosen = t;
                Item(tools.DropDownItems, NameOf(t), delegate { ChooseTool(chosen); });
            }
            bar.Items.Add(tools);
            inkButton.ToolTipText = "选择标注颜色";
            inkButton.Click += delegate {
                using (var d = new ColorDialog { Color = ink, FullOpen = true })
                    if (d.ShowDialog(this) == DialogResult.OK) { ink = d.Color; UpdateInk(); }
            };
            UpdateInk();
            bar.Items.Add(inkButton);
            sizes.ToolTipText = "笔宽（滚轮或方括号键）";
            foreach (int n in new[] { 1, 3, 6, 10, 16 })
            {
                int size = n;
                Item(sizes.DropDownItems, n + " px", delegate {
                    width = size;
                    sizes.Text = size + " px";
                });
            }
            bar.Items.Add(sizes);
            bar.Items.Add(new ToolStripSeparator());
            bar.Items.Add(undo);
            bar.Items.Add(redo);
            undo.Click += delegate
            {
                Undo(-1);
            };
            redo.Click += delegate
            {
                Undo(1);
            };
            bar.Items.Add(actionDivider);
            AddButton("保存", delegate { Finish("save"); });
            AddButton(editing == null ? "置顶" : "应用",
                      delegate { Finish(editing == null ? "pin" : "apply"); });
            // A drop-down with no initial items may not receive the first opening gesture.
            more.DropDownItems.Add(new ToolStripSeparator());
            bar.Items.Add(more);
            more.DropDownOpening += delegate
            {
                BuildMenu();
            };
            AddButton("取消", Close);
            AddButton("复制", delegate { Finish("copy"); });
            foreach (ToolStripItem item in bar.Items)
            {
                if (item is ToolStripSeparator) continue;
                item.AccessibleName = item.Text;
                if (item == undo || item == redo || item.Text == "保存" || item.Text == "取消")
                {
                    item.Image = CommandGlyph(item.Text);
                    item.ImageScaling = ToolStripItemImageScaling.None;
                    item.DisplayStyle = ToolStripItemDisplayStyle.Image;
                    if (String.IsNullOrEmpty(item.ToolTipText)) item.ToolTipText = item.Text;
                }
                item.AutoSize = false;
                item.Size = new Size(Math.Max(40, TextRenderer.MeasureText(item.Text, bar.Font).Width +
                    (item is ToolStripDropDownButton ? 24 : 14) + (item.Image == null ? 0 : 18)), 32);
                if (item.DisplayStyle == ToolStripItemDisplayStyle.Image) item.Width = 32;
                item.Margin = new Padding(1,0,1,0);
            }
            bar.SizeChanged += delegate {
                if (bar.Width < 20 || bar.Height < 20) return;
                using (var path = RoundBox(new Rectangle(0,0,bar.Width,bar.Height),9))
                {
                    var old = bar.Region;
                    bar.Region = new Region(path);
                    if (old != null) old.Dispose();
                }
            };
            Controls.Add(bar);
            int h = bar.PreferredSize.Height;
            bar.SetBounds(monitor.Left + 4, monitor.Top + 4,
                          Math.Min(monitor.Width - 8, bar.PreferredSize.Width + 20), h + 4);
            pointer = World(PointToClient(Cursor.Position));
            UpdateButtons();
            inspectDelay.Tick += delegate { InspectPointer(); };
            frameClock.Tick += delegate {
                frameClock.Stop();
                var dirty = dirtyFrame;
                dirtyFrame = Rectangle.Empty;
                if (!dirty.IsEmpty) Invalidate(dirty);
            };
            Shown += delegate
            {
                if (region.IsEmpty)
                {
                    FindTarget();
                    Invalidate();
                }
            };
        }
        static Bitmap ToolGlyph(Tool kind)
        {
            var icon = new Bitmap(18,18);
            using (var g = Graphics.FromImage(icon))
            using (var pen = new Pen(Color.FromArgb(239,243,249),1.6f))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TranslateTransform(1,1);
                switch (kind)
                {
                case Tool.Select:
                    g.DrawPolygon(pen,new[] {new Point(3,2),new Point(12,9),new Point(8,9),new Point(6,13)});
                    break;
                case Tool.Rectangle: g.DrawRectangle(pen,2,3,12,10); break;
                case Tool.Arrow:
                    g.DrawLine(pen,2,13,13,2); g.DrawLines(pen,new[]{new Point(6,2),new Point(13,2),new Point(13,9)}); break;
                case Tool.Text:
                    g.DrawLine(pen,2,3,14,3); g.DrawLine(pen,8,3,8,14); g.DrawLine(pen,5,14,11,14); break;
                case Tool.Mosaic:
                    for (int y=0;y<3;y++) for(int x=0;x<3;x++)
                        g.FillRectangle((x+y)%2==0 ? Brushes.WhiteSmoke : Brushes.LightSlateGray,2+x*4,2+y*4,4,4);
                    break;
                }
            }
            return icon;
        }
        static Bitmap CommandGlyph(string command)
        {
            var image = new Bitmap(18,18);
            using (var g = Graphics.FromImage(image))
            using (var p = new Pen(Color.WhiteSmoke,1.6f))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                p.LineJoin = LineJoin.Round;
                if (command == "保存")
                {
                    g.DrawLine(p,9,2,9,11);
                    g.DrawLines(p,new[]{new Point(5,7),new Point(9,11),new Point(13,7)});
                    g.DrawLines(p,new[]{new Point(3,11),new Point(3,15),new Point(15,15),new Point(15,11)});
                }
                else if (command == "取消") { g.DrawLine(p,4,4,14,14); g.DrawLine(p,14,4,4,14); }
                else
                {
                    if (command == "重做") { g.TranslateTransform(18,0); g.ScaleTransform(-1,1); }
                    g.DrawBezier(p,3,7,9,7,15,5,15,14);
                    g.DrawLines(p,new[]{new Point(7,3),new Point(3,7),new Point(7,11)});
                }
            }
            return image;
        }
        static GraphicsPath RoundBox(Rectangle box, int radius)
        {
            var path = new GraphicsPath();
            int d = 2 * radius;
            path.AddArc(box.Left,box.Top,d,d,180,90);
            path.AddArc(box.Right-d,box.Top,d,d,270,90);
            path.AddArc(box.Right-d,box.Bottom-d,d,d,0,90);
            path.AddArc(box.Left,box.Bottom-d,d,d,90,90);
            path.CloseFigure();
            return path;
        }
        sealed class ActionRenderer : ToolStripProfessionalRenderer
        {
            protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e)
            {
                if (e.ToolStrip is ToolStripDropDown) { base.OnRenderToolStripBackground(e); return; }
                e.Graphics.Clear(e.ToolStrip.BackColor);
            }
            protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e)
            {
                if (e.ToolStrip is ToolStripDropDown) { base.OnRenderToolStripBorder(e); return; }
                using (var path = RoundBox(new Rectangle(0,0,e.ToolStrip.Width-1,e.ToolStrip.Height-1),8))
                using (var pen = new Pen(Color.FromArgb(110,123,141)))
                {
                    e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                    e.Graphics.DrawPath(pen,path);
                }
            }
            protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e)
            {
                if (!e.Vertical) { base.OnRenderSeparator(e); return; }
                int x = e.Item.Width/2;
                using (var p = new Pen(Color.FromArgb(84,95,111)))
                    e.Graphics.DrawLine(p,x,7,x,e.Item.Height-7);
            }
            protected override void OnRenderArrow(ToolStripArrowRenderEventArgs e)
            {
                if (!(e.Item.Owner is ToolStripDropDown)) e.ArrowColor = Color.Gainsboro;
                base.OnRenderArrow(e);
            }
            protected override void OnRenderDropDownButtonBackground(ToolStripItemRenderEventArgs e)
            {
                PaintAction(e,false);
            }
            protected override void OnRenderButtonBackground(ToolStripItemRenderEventArgs e)
            {
                PaintAction(e,((ToolStripButton)e.Item).Checked);
            }
            static void PaintAction(ToolStripItemRenderEventArgs e, bool active)
            {
                var item = e.Item;
                if (!item.Enabled || (!active && item.Tag == null && !item.Selected && !item.Pressed)) return;
                Color fill = item.Tag != null ? Color.FromArgb(55,103,204) :
                    active ? Color.FromArgb(61,85,123) : Color.FromArgb(68,77,92);
                using (var path = RoundBox(new Rectangle(0,0,item.Width-1,item.Height-1),6))
                using (var brush = new SolidBrush(fill))
                {
                    e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                    e.Graphics.FillPath(brush,path);
                }
            }
        }
        void UpdateInk()
        {
            var swatch = new Bitmap(12,12);
            using (var g = Graphics.FromImage(swatch)) { g.Clear(ink); g.DrawRectangle(Pens.Gray,0,0,11,11); }
            var old = inkButton.Image;
            inkButton.Image = swatch;
            inkButton.DisplayStyle = ToolStripItemDisplayStyle.Image;
            if (old != null) old.Dispose();
        }
        void ChooseTool(Tool chosen)
        {
            FinishStroke();
            tool = chosen;
            Invalidate();
        }
        void SyncToolbar()
        {
            bool selected = !region.IsEmpty;
            if (lastTool == tool && lastHasRegion == selected) return;
            lastTool = tool;
            lastHasRegion = selected;
            bar.SuspendLayout();
            more.DropDown.ForeColor = tools.DropDown.ForeColor = sizes.DropDown.ForeColor = SystemColors.MenuText;
            foreach (ToolStripItem item in bar.Items) item.Available = selected || item == more;
            foreach (var pair in quickTools) pair.Value.Checked = pair.Key == tool;
            more.Text = selected ? "更多" : "截图选项";
            more.Width = selected ? 52 : 84;
            tools.Text = quickTools.ContainsKey(tool) ? "画具" : NameOf(tool);
            tools.Width = 56;
            bool drawing = selected && tool != Tool.Select;
            inkButton.Available = drawing && tool != Tool.Mosaic && tool != Tool.Blur && tool != Tool.Erase;
            sizes.Available = drawing && tool != Tool.Erase;
            bar.ResumeLayout(true);
        }
        void PositionToolbar()
        {
            if (dragging || bar.Items.OfType<ToolStripDropDownItem>().Any(i => i.HasDropDownItems && i.DropDown.Visible)
                || bar.OverflowButton.DropDown.Visible) return;
            var area = monitor;
            int x = area.Left + 4, y = area.Top + 4;
            if (!region.IsEmpty)
            {
                var end = View(new Point(region.Right, region.Bottom));
                var anchor = View(region.Location);
                var visible = Rectangle.Intersect(Rectangle.FromLTRB(anchor.X, anchor.Y, end.X, end.Y), ClientRectangle);
                var screen = Screen.FromRectangle(RectangleToScreen(visible)).WorkingArea;
                area = RectangleToClient(screen);
                x = Math.Min(end.X, area.Right) - bar.PreferredSize.Width - 8;
                int above = anchor.Y - bar.Height - 6;
                int below = end.Y + 6;
                y = toolbarAbove ? above : below;
                if (y < area.Top) y = below;
                if (y + bar.Height > area.Bottom) y = above;
            }
            else if (toolbarAbove)
                y = area.Bottom - bar.Height - 4;
            int widthOnScreen = Math.Min(bar.PreferredSize.Width + 12, area.Width);
            x = Math.Max(area.Left, Math.Min(x, area.Right - widthOnScreen));
            y = Math.Max(area.Top, Math.Min(y, area.Bottom - bar.Height));
            var bounds = new Rectangle(x,y,widthOnScreen,bar.Height);
            if (bar.Bounds != bounds) bar.Bounds = bounds;
        }
        void ChangeWidth(int step)
        {
            if (pendingText != null)
                stroke.Width = Math.Max(1, Math.Min(72, stroke.Width + step));
            else
            {
                width = Math.Max(1, Math.Min(72, width + step));
                sizes.Text = width + " px";
                if (stroke != null) stroke.Width = width;
            }
            Invalidate();
        }
        static string NameOf(Tool t)
        {
            return new[] { "调整选区", "矩形",   "椭圆", "直线",   "折线",     "箭头",
                           "画笔", "马克笔", "文字", "打码", "模糊", "橡皮擦" }[(int)t];
        }
        void AddButton(string name, Action action)
        {
            var b = new ToolStripButton(name);
            if (name == "复制") { b.Tag = "primary"; b.ForeColor = Color.White; }
            if (name == "复制" || name == "保存" || name == "置顶" || name == "应用")
            {
                outputs.Add(b);
                b.ToolTipText = name + (name == "复制"   ? " (Enter / Ctrl+C)"
                                        : name == "保存" ? " (Ctrl+S)"
                                                         : " (Ctrl+T)");
            }
            bar.Items.Add(b);
            b.Click += delegate
            {
                Safe(action);
            };
        }
        void BuildMenu()
        {
            var items = more.DropDownItems;
            while (items.Count > 0)
                items[0].Dispose();
            var layout = new ToolStripMenuItem("工具栏与取色");
            var output = new ToolStripMenuItem("保存选项");
            items.Add(output);
            items.Add(layout);
            Item(layout.DropDownItems, "切换工具栏位置", delegate { toolbarAbove = !toolbarAbove; Invalidate(); });
            Item(output.DropDownItems, "快速保存  Ctrl+Shift+S", delegate { Finish("quick"); }).Enabled = !region.IsEmpty;
            Item(output.DropDownItems, "自动保存到“图片 / Moon”", delegate {
                app.state.AutoSave = !app.state.AutoSave;
                app.Save();
            }).Checked = app.state.AutoSave;
            Item(layout.DropDownItems, "取色格式：" + (hex ? "HEX" : "RGB"), delegate {
                hex = !hex;
                Invalidate();
            });
            Item(layout.DropDownItems, "复制指针处色值  C", CopyColor);
            if (editing == null)
            {
                Item(items, "优先识别控件（Tab 切换窗口）", delegate {
                    controls = !controls;
                    FindTarget();
                    Invalidate();
                }).Checked = controls;
                var delayed = new ToolStripMenuItem("延时截图");
                items.Add(delayed);
                foreach (int seconds in new[] { 3, 5, 10 })
                {
                    int wait = seconds;
                    Item(delayed.DropDownItems, wait + " 秒", delegate {
                        Close();
                        app.delay.Interval = wait * 1000;
                        app.delay.Start();
                    });
                }
                Item(items, "新截图包含鼠标指针", delegate {
                    app.state.WithCursor = !app.state.WithCursor;
                    app.Save();
                }).Checked = app.state.WithCursor;
                Item(items, "重复上次选区", delegate {
                    Close();
                    app.CaptureDesktop(app.state.LastRegion);
                }).Enabled = app.state.LastRegion.Width > 0;
                Item(items, "指定选区尺寸…", delegate {
                    string answer =
                        Prompt("选区尺寸（宽 × 高，像素）",
                               Math.Max(1, region.Width) + " x " + Math.Max(1, region.Height));
                    if (answer == null)
                        return;
                    var parts = answer.ToLowerInvariant().Split('x', '×', '*');
                    int w, h;
                    if (parts.Length != 2 || !int.TryParse(parts[0], out w) ||
                        !int.TryParse(parts[1], out h) || w < 1 || h < 1 || w > canvas.Width ||
                        h > canvas.Height)
                        throw new ArgumentException("请输入画面范围内的正整数宽高。");
                    region =
                        Clamp(new Rectangle(region.IsEmpty ? pointer : region.Location, new Size(w, h)));
                    Invalidate();
                });
                Item(items, "白板", delegate {
                    using (var g = Graphics.FromImage(original)) g.Clear(Color.White);
                    ResetCanvas();
                    if (region.IsEmpty)
                        region = new Rectangle(Point.Empty, canvas.Size);
                    Invalidate();
                });
                var hist = new ToolStripMenuItem("截图历史");
                items.Add(hist);
                hist.Enabled = history >= 0 || app.state.History.Count > 0;
                if (history >= 0)
                    Item(hist.DropDownItems, "返回本次截图", delegate { Recall(-1); });
                for (int i = 0; i < app.state.History.Count; i++)
                {
                    int index = i;
                    string id = app.state.History[i];
                    Item(hist.DropDownItems,
                         (i + 1) + " · " +
                             System.IO.File.GetLastWriteTime(app.Asset(id)).ToString("MM-dd HH:mm:ss"),
                         delegate { Recall(index); });
                }
            }
            var pins = new ToolStripMenuItem("贴图管理");
            items.Add(pins);
            app.Manage(pins.DropDownItems, editing);
        }
        void FitImage()
        {
            scale = Math.Min(1f, Math.Min((float)monitor.Width / original.Width,
                                          (float)Math.Max(1, monitor.Height - 80) / original.Height));
            offset = new Point(
                monitor.X + (monitor.Width - (int)(original.Width * scale)) / 2,
                monitor.Y + 45 + (Math.Max(1, monitor.Height - 80) - (int)(original.Height * scale)) / 2);
            region = new Rectangle(Point.Empty, original.Size);
        }
        void Recall(int index)
        {
            if (dragging || index == history || index < -1 || index >= app.state.History.Count) return;
            if (index == -1)
            {
                if (sessionImage == null) return;
                EndText(false);
                original.Dispose();
                original = sessionImage;
                sessionImage = null;
                marks.Clear();
                marks.AddRange(sessionMarks);
                sessionMarks = null;
                applied = sessionApplied;
                stroke = null;
                history = -1;
                region = sessionRegion;
                offset = Point.Empty;
                scale = 1;
                hover = Rectangle.Empty;
                Rebuild();
            }
            else
            {
                Bitmap next;
                using (var img = Image.FromFile(app.Asset(app.state.History[index])))
                    next = new Bitmap(img);
                if (history == -1)
                {
                    FinishStroke();
                    sessionImage = original;
                    sessionRegion = region;
                    sessionMarks = marks.ToArray();
                    sessionApplied = applied;
                }
                else
                {
                    EndText(false);
                    original.Dispose();
                }
                original = next;
                history = index;
                FitImage();
                ResetCanvas();
            }
            pointer = World(PointToClient(Cursor.Position));
            if (region.IsEmpty) FindTarget();
            Invalidate();
        }
        void ResetCanvas()
        {
            stroke = null;
            marks.Clear();
            applied = 0;
            Rebuild();
        }
        void Rebuild()
        {
            if (ownsCanvas) canvas.Dispose();
            ownsCanvas = applied > 0;
            canvas = ownsCanvas ? new Bitmap(original) : original;
            for (int i = 0; i < applied; i++)
                marks[i].Draw(canvas, original);
            UpdateButtons();
            Invalidate();
        }
        void UpdateButtons()
        {
            undo.Enabled = applied > 0;
            redo.Enabled = applied < marks.Count;
        }
        void Undo(int by)
        {
            if (stroke != null)
            {
                stroke = null;
                dragging = Capture = false;
                Invalidate();
                return;
            }
            applied = Math.Max(0, Math.Min(marks.Count, applied + by));
            Rebuild();
        }
        void BeginText()
        {
            var at = View(pointer);
            var screen = RectangleToClient(Screen.FromPoint(PointToScreen(at)).WorkingArea);
            var input = new TextBox { Multiline = true, AcceptsReturn = true, ForeColor = ink,
                                      BorderStyle = BorderStyle.FixedSingle };
            int w = Math.Min(240,screen.Width);
            int h = Math.Min(66,screen.Height);
            input.SetBounds(Math.Max(screen.Left,Math.Min(at.X,screen.Right-w)),
                            Math.Max(screen.Top,Math.Min(at.Y,screen.Bottom-h)), w, h);
            textInput = input;
            Controls.Add(input);
            input.BringToFront();
            input.KeyDown += delegate(object sender, KeyEventArgs e) {
                if (e.KeyCode != Keys.Escape && (e.KeyCode != Keys.Enter || e.Shift)) return;
                e.SuppressKeyPress = true;
                EndText(e.KeyCode == Keys.Enter);
                Focus();
            };
            input.LostFocus += delegate {
                if (textInput == input && !Disposing) EndText(true);
            };
            input.Focus();
        }
        void EndText(bool accept)
        {
            var input = textInput;
            if (input == null) return;
            textInput = null;
            string value = input.Text;
            input.Dispose();
            if (stroke == null) return;
            if (!accept || String.IsNullOrWhiteSpace(value)) stroke = null;
            else stroke.Text = value;
            Invalidate();
        }
        void FinishStroke()
        {
            EndText(true);
            if (stroke == null)
                return;
            var done = stroke;
            stroke = null;
            if (done.Kind == Tool.Polyline && done.Points.Count < 2)
                return;
            marks.RemoveRange(applied, marks.Count - applied);
            if (!ownsCanvas)
            {
                canvas = new Bitmap(original);
                ownsCanvas = true;
            }
            done.Draw(canvas, original);
            marks.Add(done);
            applied++;
            UpdateButtons();
            Invalidate();
        }
        void Finish(string mode)
        {
            if (region.Width < 1 || region.Height < 1)
                return;
            FinishStroke();
            using (var image = canvas.Clone(region, PixelFormat.Format32bppArgb))
            {
                var pos = new Rectangle(PointToScreen(View(region.Location)), region.Size);
                try
                {
                    app.Output(this, image, pos, mode, editing, history < 0 && editing == null);
                }
                catch (OperationCanceledException)
                {
                }
            }
        }
        Point View(Point p)
        {
            return new Point(offset.X + (int)(p.X * scale), offset.Y + (int)(p.Y * scale));
        }
        Point World(Point p)
        {
            return new Point(Math.Max(0, Math.Min(canvas.Width - 1, (int)((p.X - offset.X) / scale))),
                             Math.Max(0, Math.Min(canvas.Height - 1, (int)((p.Y - offset.Y) / scale))));
        }
        Rectangle Clamp(Rectangle r)
        {
            r.Width = Math.Max(1, Math.Min(canvas.Width, r.Width));
            r.Height = Math.Max(1, Math.Min(canvas.Height, r.Height));
            r.X = Math.Max(0, Math.Min(r.X, canvas.Width - r.Width));
            r.Y = Math.Max(0, Math.Min(r.Y, canvas.Height - r.Height));
            return r;
        }
        bool inspecting;
        Target hoverWindow, resolvedWindow;
        Point resolvedAt;
        Rectangle resolvedControl;
        readonly Timer inspectDelay = new Timer { Interval = 45 };
        readonly Timer frameClock = new Timer { Interval = 16 };
        Rectangle dirtyFrame;
        void QueueFrame(Rectangle dirty)
        {
            if (dirty.IsEmpty) return;
            dirtyFrame = dirtyFrame.IsEmpty ? dirty : Rectangle.Union(dirtyFrame, dirty);
            if (!frameClock.Enabled) frameClock.Start();
        }
        Rectangle LoupeArea(Point p)
        {
            Point v = View(p);
            var area = RectangleToClient(Screen.FromPoint(PointToScreen(v)).WorkingArea);
            int x = Math.Max(area.Left, Math.Min(v.X+22, area.Right-150));
            int y = v.Y+100 < area.Bottom ? v.Y+20 : v.Y-94;
            return new Rectangle(x,y,151,89);
        }
        void SetHover(Rectangle next)
        {
            if (hover == next) return;
            Rectangle dirty = hover.IsEmpty ? next : next.IsEmpty ? hover : Rectangle.Union(hover,next);
            hover = next;
            dirty.Inflate(4,4);
            QueueFrame(dirty);
        }
        void FindTarget()
        {
            if (targets == null || history >= 0)
                return;
            var point = PointToScreen(View(pointer));
            var t = targets.FirstOrDefault(v => v.Bounds.Contains(point));
            hoverWindow = t;
            bool cached = controls && t != null && resolvedWindow == t && resolvedControl.Contains(point);
            SetHover(t == null ? Rectangle.Empty : RectangleToClient(cached ? resolvedControl : t.Bounds));
            if (t == null || !controls || inspecting || (cached && Math.Abs(point.X-resolvedAt.X)<5 &&
                Math.Abs(point.Y-resolvedAt.Y)<5)) return;
            if (!inspectDelay.Enabled) inspectDelay.Start();
        }
        void InspectPointer()
        {
            inspectDelay.Stop();
            var t = hoverWindow;
            if (t == null || inspecting || !controls || dragging || !region.IsEmpty || history >= 0) return;
            var point = PointToScreen(View(pointer));
            inspecting = true;
            System.Threading.ThreadPool.QueueUserWorkItem(delegate {
                var match = t.Hit(point, true);
                try
                {
                    BeginInvoke((Action)delegate {
                        inspecting = false;
                        if (IsDisposed || !region.IsEmpty || history >= 0 || !controls)
                            return;
                        var current = PointToScreen(View(pointer));
                        if (hoverWindow == t && match.Contains(current))
                        {
                            resolvedWindow = t;
                            resolvedControl = match;
                            resolvedAt = point;
                            SetHover(Rectangle.Intersect(RectangleToClient(match), ClientRectangle));
                        }
                        if (current != point) FindTarget();
                    });
                }
                catch (InvalidOperationException)
                {
                }
            });
        }
        void CopyColor()
        {
            Color c = canvas.GetPixel(pointer.X, pointer.Y);
            Clipboard.SetText(hex ? String.Format("#{0:X2}{1:X2}{2:X2}", c.R, c.G, c.B)
                                  : String.Format("rgb({0}, {1}, {2})", c.R, c.G, c.B));
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            SyncToolbar();
            PositionToolbar();
            foreach (var output in outputs)
                output.Enabled = region.Width > 0 && region.Height > 0;
            var g = e.Graphics;
            if (scale != 1 || offset != Point.Empty)
                g.FillRectangle(Brushes.DimGray, e.ClipRectangle);
            var saved = g.Save();
            g.TranslateTransform(offset.X, offset.Y);
            g.ScaleTransform(scale, scale);
            if (scale == 1 && offset == Point.Empty)
            {
                var imageBounds = new Rectangle(Point.Empty,canvas.Size);
                var clip = Rectangle.Intersect(e.ClipRectangle, imageBounds);
                if (clip.Width > 0 && clip.Height > 0)
                    g.DrawImage(canvas,clip,clip,GraphicsUnit.Pixel);
            }
            else g.DrawImage(canvas, new Rectangle(Point.Empty, canvas.Size));
            var r = region.IsEmpty ? hover : region;
            using (var shade = new SolidBrush(Color.FromArgb(105, Color.Black))) using (
                var outside = new Region(new Rectangle(Point.Empty, canvas.Size)))
            {
                if (!r.IsEmpty)
                    outside.Exclude(r);
                g.FillRegion(shade, outside);
            }
            if (!r.IsEmpty)
            {
                using (var line = new Pen(Color.FromArgb(65,118,230)))
                    g.DrawRectangle(line, r.X, r.Y, r.Width - 1, r.Height - 1);
                if (!region.IsEmpty && tool == Tool.Select && !dragging)
                {
                    foreach (int x in new[] { r.Left, r.Left + r.Width / 2, r.Right - 1 })
                        foreach (int y in new[] { r.Top, r.Top + r.Height / 2, r.Bottom - 1 })
                            if (x != r.Left + r.Width / 2 || y != r.Top + r.Height / 2)
                                {
                                g.FillRectangle(Brushes.White, x-3, y-3, 6, 6);
                                g.DrawRectangle(Pens.SteelBlue, x-3, y-3, 5, 5);
                            }
                }
                if (stroke != null && textInput == null) stroke.Preview(g, pointer, canvas);
            }
            g.Restore(saved);
            bool showLoupe = (ModifierKeys & Keys.Alt) != 0 ||
                             (tool == Tool.Select && (region.IsEmpty || dragging));
            if (showLoupe && textInput == null && !bar.Bounds.Contains(PointToClient(Cursor.Position)))
            {
                var loupe = LoupeArea(pointer);
                int x = loupe.Left, y = loupe.Top;
                g.FillRectangle(Brushes.Black, x, y, 150, 87);
                var src = Rectangle.Intersect(new Rectangle(pointer.X - 5, pointer.Y - 5, 11, 11),
                                              new Rectangle(Point.Empty, canvas.Size));
                g.InterpolationMode = InterpolationMode.NearestNeighbor;
                g.PixelOffsetMode = PixelOffsetMode.Half;
                g.DrawImage(canvas, new Rectangle(x + 2, y + 2, 63, 63), src, GraphicsUnit.Pixel);
                int px = x + 2 + (pointer.X - src.X) * 63 / src.Width,
                    py = y + 2 + (pointer.Y - src.Y) * 63 / src.Height;
                g.DrawRectangle(Pens.DeepSkyBlue, px, py, Math.Max(1, 63 / src.Width),
                                Math.Max(1, 63 / src.Height));
                Color c = canvas.GetPixel(pointer.X, pointer.Y);
                TextRenderer.DrawText(g,
                                      hex ? String.Format("#{0:X2}{1:X2}{2:X2}", c.R, c.G, c.B)
                                          : c.R + "," + c.G + "," + c.B,
                                      Font, new Point(x + 65, y + 22), Color.White);
                TextRenderer.DrawText(g, r.Width + " × " + r.Height + " px", Font,
                                      new Point(x + 3, y + 66), Color.White);
            }
        }
        static Rectangle Box(Point a, Point b)
        {
            return Rectangle.FromLTRB(Math.Min(a.X, b.X), Math.Min(a.Y, b.Y), Math.Max(a.X, b.X) + 1,
                                      Math.Max(a.Y, b.Y) + 1);
        }
        int Edge(Point p)
        {
            int k = Math.Max(3, (int)(5 / scale));
            var hit = region;
            hit.Inflate(k, k);
            if (region.IsEmpty || !hit.Contains(p))
                return 0;
            return (Math.Abs(p.X - region.Left) < k    ? 1
                    : Math.Abs(p.X - region.Right) < k ? 2
                                                       : 0) |
                   (Math.Abs(p.Y - region.Top) < k      ? 4
                    : Math.Abs(p.Y - region.Bottom) < k ? 8
                                                        : 0);
        }
        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (textInput != null) { EndText(true); Focus(); }
            pointer = World(e.Location);
            if (e.Button == MouseButtons.Right)
            {
                if (stroke != null)
                {
                    FinishStroke();
                    dragging = Capture = false;
                }
                else if (dragging)
                {
                    dragging = Capture = false;
                    region = before;
                }
                else if (!region.IsEmpty && editing == null)
                {
                    region = Rectangle.Empty;
                    hover = Rectangle.Empty;
                    tool = Tool.Select;
                    lastTool = (Tool)(-1);
                    FindTarget();
                }
                else Close();
                Invalidate();
                return;
            }
            if (!dragging && stroke == null && region.Contains(pointer) &&
                Rectangle.FromLTRB(offset.X, offset.Y, View(new Point(canvas.Width, canvas.Height)).X,
                    View(new Point(canvas.Width, canvas.Height)).Y).Contains(e.Location))
            {
                if (e.Button == MouseButtons.Middle)
                {
                    Safe(delegate { Finish(editing == null ? "pin" : "apply"); });
                    return;
                }
                if (tool == Tool.Select && e.Button == MouseButtons.Left && e.Clicks == 2)
                {
                    Safe(delegate { Finish("copy"); });
                    return;
                }
            }
            if (e.Button != MouseButtons.Left)
                return;
            if (pendingText != null)
            {
                if (region.Contains(pointer))
                {
                    stroke.Points[0] = pointer;
                    FinishStroke();
                }
                return;
            }
            start = pointer;
            before = region;
            pressedTarget = hover;
            if (tool != Tool.Select && region.Contains(pointer))
            {
                if (stroke != null && tool == Tool.Polyline)
                {
                    stroke.Points.Add(pointer);
                    Invalidate();
                    return;
                }
                stroke = new Stroke { Kind = tool, Color = ink, Width = width, Clip = region };
                stroke.Points.Add(pointer);
                if (tool == Tool.Text)
                {
                    BeginText();
                    Invalidate();
                    return;
                }
                if (tool == Tool.Polyline)
                    return;
            }
            else
            {
                edge = Edge(pointer);
                if (edge == 0 && region.Contains(pointer))
                    edge = 16;
            }
            dragging = Capture = true;
        }
        Rectangle ScreenArea(Rectangle imageRect)
        {
            if (imageRect.IsEmpty) return Rectangle.Empty;
            var a=View(imageRect.Location);
            var b=View(new Point(imageRect.Right,imageRect.Bottom));
            return Rectangle.FromLTRB(a.X,a.Y,b.X,b.Y);
        }
        void RedrawSelection(Rectangle old, Point lastPointer)
        {
            Rectangle a=ScreenArea(old), b=ScreenArea(region);
            using (var dirty = new Region(a))
            {
                dirty.Xor(b);
                // Retain the unchanged interior and exterior. Only the swept strips, old/new
                // handles and magnifier need new pixels as the selection follows the pointer.
                foreach (var r in new[] { a, b })
                {
                    if (r.IsEmpty) continue;
                    dirty.Union(new Rectangle(r.Left-4,r.Top-4,r.Width+8,9));
                    dirty.Union(new Rectangle(r.Left-4,r.Bottom-5,r.Width+8,9));
                    dirty.Union(new Rectangle(r.Left-4,r.Top-4,9,r.Height+8));
                    dirty.Union(new Rectangle(r.Right-5,r.Top-4,9,r.Height+8));
                }
                dirty.Union(LoupeArea(lastPointer));
                dirty.Union(LoupeArea(pointer));
                Invalidate(dirty);
            }
        }
        protected override void OnMouseMove(MouseEventArgs e)
        {
            Point previous = pointer;
            Rectangle previousRegion = region.IsEmpty ? hover : region;
            pointer = World(e.Location);
            if (!dragging)
            {
                int hit = tool == Tool.Select ? Edge(pointer) : 0;
                if (hit == 1 || hit == 2) Cursor = Cursors.SizeWE;
                else if (hit == 4 || hit == 8) Cursor = Cursors.SizeNS;
                else if (hit == 5 || hit == 10) Cursor = Cursors.SizeNWSE;
                else if (hit != 0) Cursor = Cursors.SizeNESW;
                else Cursor = tool == Tool.Select && region.Contains(pointer) ? Cursors.SizeAll : Cursors.Cross;
                if (pendingText != null && region.Contains(pointer))
                    stroke.Points[0] = pointer;
                if (region.IsEmpty)
                    FindTarget();
                if (stroke != null) QueueFrame(ClientRectangle);
                else if (region.IsEmpty || (ModifierKeys & Keys.Alt) != 0)
                    QueueFrame(Rectangle.Union(LoupeArea(previous), LoupeArea(pointer)));
                return;
            }
            if (stroke != null)
            {
                if (stroke.Kind != Tool.Pen && stroke.Kind != Tool.Marker && stroke.Points.Count > 1)
                    stroke.Points.RemoveAt(1);
                stroke.Points.Add(pointer);
            }
            else if (edge == 16)
            {
                region =
                    Clamp(new Rectangle(before.X + pointer.X - start.X, before.Y + pointer.Y - start.Y,
                                        before.Width, before.Height));
            }
            else if (edge != 0)
            {
                int l = (edge & 1) != 0 ? pointer.X : before.Left,
                    r = (edge & 2) != 0 ? pointer.X + 1 : before.Right;
                int t = (edge & 4) != 0 ? pointer.Y : before.Top,
                    b = (edge & 8) != 0 ? pointer.Y + 1 : before.Bottom;
                region = Clamp(
                    Rectangle.FromLTRB(Math.Min(l, r), Math.Min(t, b), Math.Max(l, r), Math.Max(t, b)));
            }
            else
                region = Box(start, pointer);
            if (stroke == null) RedrawSelection(previousRegion, previous);
            else QueueFrame(ScreenArea(stroke.Clip));
        }
        protected override void OnMouseWheel(MouseEventArgs e)
        {
            if (tool != Tool.Select && e.Delta != 0)
                ChangeWidth(Math.Sign(e.Delta));
        }
        protected override void OnMouseUp(MouseEventArgs e)
        {
            if (!dragging)
                return;
            OnMouseMove(e);
            dragging = Capture = false;
            if (stroke != null)
                FinishStroke();
            else if (before.IsEmpty && start == pointer && !pressedTarget.IsEmpty)
                region = Clamp(pressedTarget);
            Invalidate();
        }
        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Menu) Invalidate();
            base.OnKeyDown(e);
        }
        protected override void OnKeyUp(KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Menu) Invalidate();
            base.OnKeyUp(e);
        }
        protected override bool ProcessCmdKey(ref Message m, Keys key)
        {
            if (textInput != null && textInput.ContainsFocus)
            {
                if (key == Keys.Escape || key == Keys.Enter)
                {
                    EndText(key == Keys.Enter);
                    Focus();
                    return true;
                }
                return base.ProcessCmdKey(ref m, key);
            }
            if (bar.Items.OfType<ToolStripDropDownItem>().Any(item => item.DropDown.Visible) ||
                bar.OverflowButton.DropDown.Visible)
                return base.ProcessCmdKey(ref m, key);
            if (key == Keys.Escape)
            {
                if (stroke != null)
                {
                    stroke = null;
                    dragging = Capture = false;
                    Invalidate();
                }
                else
                    Close();
                return true;
            }
            Action action = null;
            switch (key)
            {
            case Keys.Control | Keys.A:
                action = delegate { FinishStroke(); region = new Rectangle(Point.Empty, canvas.Size); Invalidate(); };
                break;
            case Keys.R:
                if (editing != null || history >= 0 || app.state.LastRegion.IsEmpty) break;
                action = delegate {
                    var previous = Rectangle.Intersect(RectangleToClient(app.state.LastRegion), new Rectangle(Point.Empty, canvas.Size));
                    if (previous.Width > 0 && previous.Height > 0) { FinishStroke(); region = previous; Invalidate(); }
                };
                break;
            case Keys.OemOpenBrackets:
            case Keys.OemCloseBrackets:
                if (tool != Tool.Select)
                    action = delegate { ChangeWidth(key == Keys.OemOpenBrackets ? -1 : 1); };
                break;
            case Keys.Enter:
            case Keys.Control | Keys.C:
                action = delegate
                {
                    Finish("copy");
                };
                break;
            case Keys.Control | Keys.S:
                action = delegate
                {
                    Finish("save");
                };
                break;
            case Keys.Control | Keys.Shift | Keys.S:
                action = delegate
                {
                    Finish("quick");
                };
                break;
            case Keys.Control | Keys.T:
                action = delegate
                {
                    Finish(editing == null ? "pin" : "apply");
                };
                break;
            case Keys.Control | Keys.Z:
                action = delegate
                {
                    Undo(-1);
                };
                break;
            case Keys.Control | Keys.Y:
                action = delegate
                {
                    Undo(1);
                };
                break;
            case Keys.C:
                action = CopyColor;
                break;
            case Keys.Tab:
                action = delegate
                {
                    controls = !controls;
                    FindTarget();
                    Invalidate();
                };
                break;
            case Keys.Oemcomma:
                action = delegate
                {
                    if (editing == null)
                        Recall(history + 1);
                };
                break;
            case Keys.OemPeriod:
                action = delegate
                {
                    if (editing == null)
                        Recall(history - 1);
                };
                break;
            }
            if (action != null)
            {
                Safe(action);
                return true;
            }
            Keys k = key & Keys.KeyCode;
            int dx = k == Keys.Left || k == Keys.A ? -1 : k == Keys.Right || k == Keys.D ? 1 : 0;
            int dy = k == Keys.Up || k == Keys.W ? -1 : k == Keys.Down || k == Keys.S ? 1 : 0;
            if ((dx != 0 || dy != 0) && ((key & Keys.Modifiers) == Keys.None || k == Keys.Left ||
                                         k == Keys.Right || k == Keys.Up || k == Keys.Down))
            {
                if (region.IsEmpty || k == Keys.A || k == Keys.D || k == Keys.W || k == Keys.S)
                    Cursor.Position = new Point(Cursor.Position.X + dx, Cursor.Position.Y + dy);
                else if ((key & Keys.Control) != 0 || (key & Keys.Shift) != 0)
                {
                    int grow = (key & Keys.Control) != 0 ? 1 : -1;
                    if (dx < 0)
                    {
                        region.X -= grow;
                        region.Width += grow;
                    }
                    if (dx > 0)
                        region.Width += grow;
                    if (dy < 0)
                    {
                        region.Y -= grow;
                        region.Height += grow;
                    }
                    if (dy > 0)
                        region.Height += grow;
                    region = Clamp(region);
                }
                else
                {
                    region.Offset(dx, dy);
                    region = Clamp(region);
                }
                Invalidate();
                return true;
            }
            return base.ProcessCmdKey(ref m, key);
        }
        protected override void Dispose(bool d)
        {
            if (d)
            {
                if (inkButton.Image != null) { inkButton.Image.Dispose(); inkButton.Image = null; }
                foreach (var button in quickTools.Values)
                {
                    var glyph = button.Image;
                    button.Image = null;
                    if (glyph != null) glyph.Dispose();
                }
                foreach (var item in new ToolStripItem[]{ undo, redo }.Concat(bar.Items.OfType<ToolStripButton>().Where(b => b.Text == "取消" || b.Text == "保存")))
                {
                    var icon = item.Image; item.Image = null;
                    if (icon != null) icon.Dispose();
                }
                toolbarFont.Dispose();
                frameClock.Dispose();
                inspectDelay.Dispose();
                if (sessionImage != null) sessionImage.Dispose();
                if (original != null)
                    original.Dispose();
                if (ownsCanvas && canvas != null)
                    canvas.Dispose();
            }
            base.Dispose(d);
        }
    }
}
