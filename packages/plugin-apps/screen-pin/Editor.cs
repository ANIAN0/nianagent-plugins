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
        List<Target> targets;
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
        Stroke stroke, movingStroke;
        Point moveLast;
        TextBox textInput;
        bool toolbarAbove;
        readonly Font toolbarFont = new Font("Microsoft YaHei UI", 9f);
        readonly FloatingToolbar bar = new FloatingToolbar();
        readonly ContextMenuStrip toolsMenu = new ContextMenuStrip();
        readonly ContextMenuStrip sizesMenu = new ContextMenuStrip();
        readonly ContextMenuStrip colorMenu = new ContextMenuStrip();
        readonly ContextMenuStrip moreMenu = new ContextMenuStrip();
        readonly ToolTip barTip = new ToolTip { ShowAlways = true, InitialDelay = 250, ReshowDelay = 100 };
        readonly List<BarItem> outputs = new List<BarItem>();
        readonly Dictionary<Tool, BarItem> quickTools = new Dictionary<Tool, BarItem>();
        BarItem inkButton, toolsButton, sizesButton, moreButton;
        BarItem propDivider, historyDivider, actionDivider;
        BarItem undoButton, redoButton, saveButton, pinButton, cancelButton, copyButton;
        bool lastHasRegion;
        Tool lastTool = (Tool)(-1);
        float lastBarDpi = -1f;
        IntPtr lastBarMonitor;
        int lastAreaWidth = -1;
        readonly Rectangle monitor;
        static readonly Dictionary<Tool, Bitmap> toolGlyphCache = new Dictionary<Tool, Bitmap>();
        static Bitmap moreToolsGlyphCache;
        static readonly Dictionary<string, Bitmap> commandGlyphCache = new Dictionary<string, Bitmap>();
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
        internal static void Warmup()
        {
            foreach (Tool t in Enum.GetValues(typeof(Tool)))
                ToolGlyph(t);
            MoreToolsGlyph();
            foreach (var cmd in new[] { "保存", "置顶", "应用", "复制", "取消", "更多", "撤销", "重做" })
                CommandGlyph(cmd);
        }
        internal Editor(MoonScreenPin app, Rectangle bounds, Bitmap image, Rectangle initial,
                        List<Target> targets, PinRecord editing)
            : base(bounds)
        {
            this.app = app;
            this.editing = editing;
            this.targets = targets;
            monitor = GetWorkAreaForPoint(Cursor.Position);
            monitor.Offset(-bounds.X, -bounds.Y);
            original = image;
            canvas = image;
            region = initial;
            Cursor = Cursors.Cross;
            if (editing != null)
                FitImage();
            foreach (Tool t in new[] { Tool.Select, Tool.Rectangle, Tool.Ellipse, Tool.Arrow, Tool.Pen, Tool.Text, Tool.Mosaic })
            {
                Tool chosen = t;
                var button = new BarItem { Id = "tool-" + t, Tooltip = NameOf(t), Glyph = ToolGlyph(t), OnClick = delegate { ChooseTool(chosen); } };
                quickTools.Add(t, button);
                bar.Items.Add(button);
            }
            foreach (Tool t in Enum.GetValues(typeof(Tool)))
            {
                if (quickTools.ContainsKey(t)) continue;
                Tool chosen = t;
                Item(toolsMenu.Items, NameOf(t), delegate { ChooseTool(chosen); });
            }
            toolsButton = new BarItem {
                Id = "tools",
                Tooltip = "更多标注工具",
                Glyph = MoreToolsGlyph(),
                HasDropdown = true,
                OnClick = delegate { ShowBarMenu(toolsMenu, toolsButton); }
            };
            bar.Items.Add(toolsButton);

            propDivider = new BarItem { IsSeparator = true };
            bar.Items.Add(propDivider);

            inkButton = new BarItem {
                Id = "ink",
                Tooltip = "标注颜色",
                OwnsGlyph = true,
                HasDropdown = true,
                OnClick = delegate { ShowBarMenu(colorMenu, inkButton); }
            };
            BuildColorMenu();
            UpdateInk();
            bar.Items.Add(inkButton);

            foreach (int n in new[] { 1, 3, 6, 10, 16 })
            {
                int size = n;
                Item(sizesMenu.Items, n + " px", delegate {
                    width = size;
                    UpdateSizeGlyph();
                    bar.Invalidate();
                });
            }
            sizesMenu.Opening += delegate {
                foreach (ToolStripMenuItem item in sizesMenu.Items)
                    item.Checked = item.Text == width + " px";
            };
            sizesButton = new BarItem {
                Id = "sizes",
                OwnsGlyph = true,
                HasDropdown = true,
                OnClick = delegate { ShowBarMenu(sizesMenu, sizesButton); }
            };
            UpdateSizeGlyph();
            bar.Items.Add(sizesButton);

            historyDivider = new BarItem { IsSeparator = true };
            bar.Items.Add(historyDivider);

            undoButton = new BarItem { Id = "undo", Tooltip = "撤销 (Ctrl+Z)", Glyph = CommandGlyph("撤销"), OnClick = delegate { Undo(-1); } };
            redoButton = new BarItem { Id = "redo", Tooltip = "重做 (Ctrl+Y)", Glyph = CommandGlyph("重做"), OnClick = delegate { Undo(1); } };
            bar.Items.Add(undoButton);
            bar.Items.Add(redoButton);

            actionDivider = new BarItem { IsSeparator = true };
            bar.Items.Add(actionDivider);

            moreButton = new BarItem {
                Id = "more",
                Tooltip = "更多选项",
                Glyph = CommandGlyph("更多"),
                OnClick = delegate { BuildMenu(); ShowBarMenu(moreMenu, moreButton); }
            };
            bar.Items.Add(moreButton);

            saveButton = MakeActionItem("save", "保存", "保存 (Ctrl+S)", true, false, delegate { Finish("save"); });
            pinButton = MakeActionItem("pin", editing == null ? "置顶" : "应用",
                (editing == null ? "置顶到桌面" : "应用修改") + " (Ctrl+T)", true, false,
                delegate { Finish(editing == null ? "pin" : "apply"); });
            cancelButton = MakeActionItem("cancel", "取消", "取消 (Esc)", false, false, Close);
            copyButton = MakeActionItem("copy", "复制", "复制到剪贴板 (Enter / Ctrl+C)", true, true, delegate { Finish("copy"); });

            bar.Items.Add(saveButton);
            bar.Items.Add(pinButton);
            bar.Items.Add(cancelButton);
            bar.Items.Add(copyButton);

            bar.HoveredChanged += delegate(string tip) {
                if (string.IsNullOrEmpty(tip)) barTip.Hide(bar);
                else barTip.SetToolTip(bar, tip);
            };
            Controls.Add(bar);
            pointer = World(PointToClient(Cursor.Position));
            UpdateButtons();
            SyncToolbar();
            PositionToolbar();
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
        internal void SetTargets(List<Target> next)
        {
            targets = next;
            if (region.IsEmpty && !dragging)
            {
                FindTarget();
                Invalidate();
            }
        }
        void ShowBarMenu(ContextMenuStrip menu, BarItem anchor)
        {
            if (anchor == null) return;
            var pt = bar.PointToScreen(new Point(anchor.Bounds.Left, anchor.Bounds.Bottom + 4));
            var work = GetWorkAreaForPoint(pt);
            var menuSize = menu.GetPreferredSize(Size.Empty);
            int mx = Math.Max(work.Left + 4, Math.Min(pt.X, work.Right - menuSize.Width - 4));
            int my = pt.Y + menuSize.Height <= work.Bottom - 4
                ? pt.Y
                : Math.Max(work.Top + 4, bar.PointToScreen(new Point(anchor.Bounds.Left, anchor.Bounds.Top - 4)).Y - menuSize.Height);
            menu.Show(new Point(mx, my));
        }
        BarItem MakeActionItem(string id, string glyphName, string tooltip, bool isOutput, bool primary, Action action)
        {
            var item = new BarItem {
                Id = id,
                Tooltip = tooltip,
                Glyph = CommandGlyph(glyphName),
                Primary = primary,
                OnClick = delegate { Safe(action); }
            };
            if (isOutput) outputs.Add(item);
            return item;
        }
        static Bitmap ToolGlyph(Tool kind)
        {
            Bitmap cached;
            if (toolGlyphCache.TryGetValue(kind, out cached))
                return cached;
            var icon = new Bitmap(20, 20);
            using (var g = Graphics.FromImage(icon))
            using (var pen = new Pen(Color.FromArgb(238, 242, 248), 1.6f))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                pen.LineJoin = LineJoin.Round;
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                switch (kind)
                {
                case Tool.Select:
                    g.DrawPolygon(pen, new[] {
                        new Point(5, 3), new Point(14, 10), new Point(10, 11),
                        new Point(12, 16), new Point(10, 17), new Point(8, 12), new Point(5, 14)
                    });
                    break;
                case Tool.Rectangle:
                    g.DrawRectangle(pen, 3.5f, 4.5f, 13f, 11f);
                    break;
                case Tool.Ellipse:
                    g.DrawEllipse(pen, 3.5f, 4.5f, 13f, 11f);
                    break;
                case Tool.Line:
                    g.DrawLine(pen, 4f, 15f, 16f, 5f);
                    break;
                case Tool.Polyline:
                    g.DrawLines(pen, new[] { new PointF(3.5f, 14f), new PointF(8f, 6f), new PointF(12f, 13f), new PointF(16.5f, 6f) });
                    break;
                case Tool.Arrow:
                    g.DrawLine(pen, 4f, 16f, 15.5f, 4.5f);
                    g.DrawLines(pen, new[] { new PointF(9f, 4.5f), new PointF(15.5f, 4.5f), new PointF(15.5f, 11f) });
                    break;
                case Tool.Pen:
                    g.DrawLine(pen, 5f, 15f, 14.5f, 5.5f);
                    g.DrawLine(pen, 12.5f, 4.5f, 15.5f, 7.5f);
                    g.DrawLines(pen, new[] { new PointF(4f, 16f), new PointF(5f, 13f), new PointF(7f, 15f), new PointF(4f, 16f) });
                    break;
                case Tool.Marker:
                    using (var wide = new Pen(Color.FromArgb(200, 238, 242, 248), 3.4f))
                    {
                        wide.StartCap = LineCap.Round;
                        wide.EndCap = LineCap.Round;
                        g.DrawLine(wide, 4.5f, 14.5f, 15.5f, 5.5f);
                    }
                    break;
                case Tool.Text:
                    g.DrawLine(pen, 4.5f, 4.5f, 15.5f, 4.5f);
                    g.DrawLine(pen, 10f, 4.5f, 10f, 15.5f);
                    g.DrawLine(pen, 7f, 15.5f, 13f, 15.5f);
                    break;
                case Tool.Number:
                    g.DrawEllipse(pen, 3.5f, 3.5f, 13f, 13f);
                    using (var nf = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold, GraphicsUnit.Pixel))
                    using (var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
                    using (var b = new SolidBrush(Color.FromArgb(238, 242, 248)))
                        g.DrawString("1", nf, b, new RectangleF(3.5f, 3.5f, 13f, 13f), sf);
                    break;
                case Tool.Mosaic:
                    using (var light = new SolidBrush(Color.FromArgb(238, 242, 248)))
                    using (var mid = new SolidBrush(Color.FromArgb(132, 145, 164)))
                        for (int y = 0; y < 3; y++)
                            for (int x = 0; x < 3; x++)
                                g.FillRectangle((x + y) % 2 == 0 ? light : mid, 4 + x * 4, 4 + y * 4, 4, 4);
                    break;
                case Tool.Blur:
                    g.DrawEllipse(pen, 4.5f, 4.5f, 11f, 11f);
                    using (var dot = new SolidBrush(Color.FromArgb(140, 238, 242, 248)))
                        g.FillEllipse(dot, 6.5f, 6.5f, 7f, 7f);
                    break;
                case Tool.Erase:
                    g.DrawPolygon(pen, new[] {
                        new PointF(8f, 4.5f), new PointF(16f, 4.5f), new PointF(12f, 15.5f), new PointF(4f, 15.5f)
                    });
                    g.DrawLine(pen, 6f, 10f, 14f, 10f);
                    break;
                }
            }
            toolGlyphCache[kind] = icon;
            return icon;
        }
        static Bitmap MoreToolsGlyph()
        {
            if (moreToolsGlyphCache != null)
                return moreToolsGlyphCache;
            var icon = new Bitmap(20, 20);
            using (var g = Graphics.FromImage(icon))
            using (var pen = new Pen(Color.FromArgb(238, 242, 248), 1.5f))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                pen.LineJoin = LineJoin.Round;
                g.DrawRectangle(pen, 4f, 4f, 5f, 5f);
                g.DrawRectangle(pen, 11f, 4f, 5f, 5f);
                g.DrawRectangle(pen, 4f, 11f, 5f, 5f);
                g.DrawEllipse(pen, 11f, 11f, 5f, 5f);
            }
            moreToolsGlyphCache = icon;
            return icon;
        }
        static Bitmap CommandGlyph(string command)
        {
            Bitmap cached;
            if (commandGlyphCache.TryGetValue(command, out cached))
                return cached;
            var image = new Bitmap(20, 20);
            using (var g = Graphics.FromImage(image))
            using (var p = new Pen(Color.FromArgb(242, 245, 250), 1.7f))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                p.LineJoin = LineJoin.Round;
                p.StartCap = LineCap.Round;
                p.EndCap = LineCap.Round;
                if (command == "保存")
                {
                    g.DrawLine(p, 10f, 3.5f, 10f, 12f);
                    g.DrawLines(p, new[] { new PointF(6f, 8.5f), new PointF(10f, 12.5f), new PointF(14f, 8.5f) });
                    g.DrawLines(p, new[] { new PointF(4f, 12.5f), new PointF(4f, 16f), new PointF(16f, 16f), new PointF(16f, 12.5f) });
                }
                else if (command == "置顶")
                {
                    g.DrawLine(p, 7f, 4.5f, 13f, 4.5f);
                    g.DrawLine(p, 8f, 4.5f, 7f, 10.5f);
                    g.DrawLine(p, 12f, 4.5f, 13f, 10.5f);
                    g.DrawLine(p, 5.5f, 10.5f, 14.5f, 10.5f);
                    g.DrawLine(p, 10f, 10.5f, 10f, 16.5f);
                }
                else if (command == "应用" || command == "复制")
                {
                    p.Width = 2.0f;
                    g.DrawLines(p, new[] { new PointF(4.5f, 10.5f), new PointF(8.5f, 14.5f), new PointF(15.5f, 6f) });
                }
                else if (command == "取消")
                {
                    g.DrawLine(p, 5f, 5f, 15f, 15f);
                    g.DrawLine(p, 15f, 5f, 5f, 15f);
                }
                else if (command == "更多")
                {
                    using (var dot = new SolidBrush(Color.FromArgb(238, 242, 248)))
                    {
                        g.FillEllipse(dot, 3.5f, 8.5f, 3f, 3f);
                        g.FillEllipse(dot, 8.5f, 8.5f, 3f, 3f);
                        g.FillEllipse(dot, 13.5f, 8.5f, 3f, 3f);
                    }
                }
                else
                {
                    if (command == "重做") { g.TranslateTransform(20, 0); g.ScaleTransform(-1, 1); }
                    g.DrawBezier(p, 4.5f, 8.5f, 10.5f, 8.5f, 15.5f, 6.5f, 15.5f, 14.5f);
                    g.DrawLines(p, new[] { new PointF(8f, 5f), new PointF(4.5f, 8.5f), new PointF(8f, 12f) });
                }
            }
            commandGlyphCache[command] = image;
            return image;
        }
        static GraphicsPath RoundBox(Rectangle box, int radius)
        {
            var path = new GraphicsPath();
            int d = 2 * radius;
            path.AddArc(box.Left, box.Top, d, d, 180, 90);
            path.AddArc(box.Right - d, box.Top, d, d, 270, 90);
            path.AddArc(box.Right - d, box.Bottom - d, d, d, 0, 90);
            path.AddArc(box.Left, box.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }
        sealed class BarItem
        {
            public string Id, Tooltip;
            public Image Glyph;
            public bool OwnsGlyph;
            public bool IsSeparator, Visible = true, Enabled = true, Checked, Primary, Active, HasDropdown;
            public Rectangle Bounds;
            public Action OnClick;
        }
        sealed class FloatingToolbar : Control
        {
            public readonly List<BarItem> Items = new List<BarItem>();
            public event Action<string> HoveredChanged;
            BarItem hovered, pressed;
            public FloatingToolbar()
            {
                SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                         ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
                BackColor = Color.FromArgb(32, 36, 44);
                Cursor = Cursors.Default;
            }
            public Size LayoutItems(float dpiScale, int maxWidth)
            {
                int padX = Math.Max(4, (int)Math.Round(6 * dpiScale));
                int padY = Math.Max(3, (int)Math.Round(4 * dpiScale));
                int btnSize = Math.Max(26, (int)Math.Round(32 * dpiScale));
                int gap = Math.Max(1, (int)Math.Round(2 * dpiScale));
                int rowGap = Math.Max(3, (int)Math.Round(4 * dpiScale));
                int sepW = Math.Max(7, (int)Math.Round(9 * dpiScale));

                int visibleBtns = 0, visibleSeps = 0;
                foreach (var item in Items)
                {
                    if (!item.Visible) continue;
                    if (item.IsSeparator) visibleSeps++;
                    else visibleBtns++;
                }
                int naturalW = padX * 2 + visibleBtns * btnSize + visibleSeps * sepW +
                               Math.Max(0, visibleBtns + visibleSeps - 1) * gap;
                int minComfortBtn = Math.Max(22, (int)Math.Round(24 * dpiScale));
                if (maxWidth > 80 && naturalW > maxWidth && visibleBtns > 0)
                {
                    int avail = maxWidth - padX * 2 - visibleSeps * sepW - Math.Max(0, visibleBtns + visibleSeps - 1) * gap;
                    int shrunk = avail / visibleBtns;
                    if (shrunk >= minComfortBtn)
                    {
                        btnSize = shrunk;
                    }
                    else
                    {
                        btnSize = Math.Min(btnSize, Math.Max(20, maxWidth - padX * 2));
                        return LayoutWrapped(padX, padY, btnSize, gap, rowGap, sepW, maxWidth);
                    }
                }
                int x = padX;
                bool first = true;
                foreach (var item in Items)
                {
                    if (!item.Visible) { item.Bounds = Rectangle.Empty; continue; }
                    if (!first) x += gap;
                    first = false;
                    int w = item.IsSeparator ? sepW : btnSize;
                    item.Bounds = new Rectangle(x, padY, w, btnSize);
                    x += w;
                }
                return new Size(x + padX, btnSize + padY * 2);
            }
            Size LayoutWrapped(int padX, int padY, int btnSize, int gap, int rowGap, int sepW, int maxWidth)
            {
                int x = padX;
                int y = padY;
                int maxRight = padX;
                bool rowHasItem = false;
                BarItem lastVisibleInRow = null;
                foreach (var item in Items)
                {
                    if (!item.Visible) { item.Bounds = Rectangle.Empty; continue; }
                    if (item.IsSeparator && !rowHasItem)
                    {
                        item.Bounds = Rectangle.Empty;
                        continue;
                    }
                    int w = item.IsSeparator ? sepW : btnSize;
                    int nextX = rowHasItem ? x + gap : x;
                    if (rowHasItem && nextX + w + padX > maxWidth)
                    {
                        if (lastVisibleInRow != null && lastVisibleInRow.IsSeparator)
                        {
                            maxRight = Math.Max(maxRight, lastVisibleInRow.Bounds.Left - gap);
                            lastVisibleInRow.Bounds = Rectangle.Empty;
                        }
                        else
                        {
                            maxRight = Math.Max(maxRight, x);
                        }
                        y += btnSize + rowGap;
                        x = padX;
                        rowHasItem = false;
                        lastVisibleInRow = null;
                        if (item.IsSeparator)
                        {
                            item.Bounds = Rectangle.Empty;
                            continue;
                        }
                        nextX = x;
                    }
                    item.Bounds = new Rectangle(nextX, y, w, btnSize);
                    x = nextX + w;
                    maxRight = Math.Max(maxRight, x);
                    rowHasItem = true;
                    lastVisibleInRow = item;
                }
                return new Size(Math.Min(maxWidth, maxRight + padX), y + btnSize + padY);
            }
            protected override void OnSizeChanged(EventArgs e)
            {
                base.OnSizeChanged(e);
                if (Width < 16 || Height < 16) return;
                using (var path = RoundBox(new Rectangle(0, 0, Width, Height), 8))
                {
                    var old = Region;
                    Region = new Region(path);
                    if (old != null) old.Dispose();
                }
            }
            BarItem Hit(Point pt)
            {
                foreach (var item in Items)
                    if (item.Visible && !item.IsSeparator && item.Bounds.Contains(pt))
                        return item;
                return null;
            }
            void SetHovered(BarItem next)
            {
                if (hovered == next) return;
                hovered = next;
                Invalidate();
                if (HoveredChanged != null)
                    HoveredChanged(hovered != null ? hovered.Tooltip : null);
            }
            protected override void OnMouseMove(MouseEventArgs e)
            {
                SetHovered(Hit(e.Location));
            }
            protected override void OnMouseLeave(EventArgs e)
            {
                pressed = null;
                SetHovered(null);
            }
            protected override void OnMouseDown(MouseEventArgs e)
            {
                if (e.Button != MouseButtons.Left) return;
                var item = Hit(e.Location);
                if (item != null && item.Enabled)
                {
                    pressed = item;
                    Invalidate();
                }
            }
            protected override void OnMouseUp(MouseEventArgs e)
            {
                if (e.Button != MouseButtons.Left) return;
                var was = pressed;
                pressed = null;
                Invalidate();
                var now = Hit(e.Location);
                if (was != null && was == now && was.Enabled && was.OnClick != null)
                    was.OnClick();
            }
            protected override void OnPaint(PaintEventArgs e)
            {
                var g = e.Graphics;
                g.Clear(BackColor);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                using (var path = RoundBox(new Rectangle(0, 0, Width - 1, Height - 1), 8))
                using (var border = new Pen(Color.FromArgb(68, 76, 90)))
                    g.DrawPath(border, path);

                foreach (var item in Items)
                {
                    if (!item.Visible) continue;
                    var b = item.Bounds;
                    if (item.IsSeparator)
                    {
                        int sx = b.Left + b.Width / 2;
                        using (var p = new Pen(Color.FromArgb(64, 72, 86)))
                            g.DrawLine(p, sx, b.Top + 4, sx, b.Bottom - 4);
                        continue;
                    }
                    bool active = item.Checked || item.Active;
                    bool isHover = hovered == item;
                    bool isPress = pressed == item;
                    if (!item.Enabled)
                    {
                        if (item.Primary)
                        {
                            using (var path = RoundBox(new Rectangle(b.X + 1, b.Y + 1, b.Width - 2, b.Height - 2), 6))
                            using (var brush = new SolidBrush(Color.FromArgb(46, 74, 130)))
                                g.FillPath(brush, path);
                        }
                    }
                    else if (item.Primary || active || isHover || isPress)
                    {
                        Color fill = item.Primary
                            ? (isPress ? Color.FromArgb(30, 80, 195) : isHover ? Color.FromArgb(52, 114, 245) : Color.FromArgb(37, 99, 235))
                            : active
                                ? Color.FromArgb(62, 86, 128)
                                : (isPress ? Color.FromArgb(50, 58, 72) : Color.FromArgb(64, 73, 88));
                        using (var path = RoundBox(new Rectangle(b.X + 1, b.Y + 1, b.Width - 2, b.Height - 2), 6))
                        using (var brush = new SolidBrush(fill))
                            g.FillPath(brush, path);
                    }
                    if (item.Glyph != null)
                    {
                        int ix = b.X + (b.Width - item.Glyph.Width) / 2;
                        int iy = b.Y + (b.Height - item.Glyph.Height) / 2;
                        var dest = new Rectangle(ix, iy, item.Glyph.Width, item.Glyph.Height);
                        if (item.Enabled)
                            g.DrawImage(item.Glyph, dest);
                        else
                        {
                            using (var attr = new ImageAttributes())
                            {
                                var cm = new ColorMatrix { Matrix33 = 0.35f };
                                attr.SetColorMatrix(cm);
                                g.DrawImage(item.Glyph, dest, 0, 0, item.Glyph.Width, item.Glyph.Height, GraphicsUnit.Pixel, attr);
                            }
                        }
                    }
                    if (item.HasDropdown)
                    {
                        int rx = b.Right - 5, ry = b.Bottom - 4;
                        using (var tri = new SolidBrush(Color.FromArgb(180, 210, 220, 235)))
                            g.FillPolygon(tri, new[] { new Point(rx - 3, ry), new Point(rx + 1, ry), new Point(rx + 1, ry - 4) });
                    }
                }
            }
        }
        [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
        struct RECT { public int Left, Top, Right, Bottom; }
        [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
        struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public uint dwFlags; }
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        static extern IntPtr MonitorFromPoint(Point pt, uint flags);
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        static extern IntPtr MonitorFromRect(ref RECT lprc, uint flags);
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        static extern bool GetMonitorInfoW(IntPtr hMonitor, ref MONITORINFO lpmi);
        [System.Runtime.InteropServices.DllImport("shcore.dll")]
        static extern int GetDpiForMonitor(IntPtr hmonitor, int dpiType, out uint dpiX, out uint dpiY);
        static float GetMonitorDpiScale(IntPtr mon)
        {
            try
            {
                uint dx, dy;
                if (mon != IntPtr.Zero && GetDpiForMonitor(mon, 0, out dx, out dy) == 0 && dx >= 96)
                    return dx / 96f;
            }
            catch
            {
            }
            return 1f;
        }
        static Rectangle GetMonitorWorkArea(IntPtr mon)
        {
            if (mon != IntPtr.Zero)
            {
                var mi = new MONITORINFO { cbSize = System.Runtime.InteropServices.Marshal.SizeOf(typeof(MONITORINFO)) };
                if (GetMonitorInfoW(mon, ref mi))
                    return Rectangle.FromLTRB(mi.rcWork.Left, mi.rcWork.Top, mi.rcWork.Right, mi.rcWork.Bottom);
            }
            return Screen.PrimaryScreen.WorkingArea;
        }
        static Rectangle GetWorkAreaForPoint(Point screenPt)
        {
            return GetMonitorWorkArea(MonitorFromPoint(screenPt, 2));
        }
        internal static float GetDpiScale(Point screenPt)
        {
            return GetMonitorDpiScale(MonitorFromPoint(screenPt, 2));
        }
        void BuildColorMenu()
        {
            var presets = new[] {
                new KeyValuePair<string, Color>("橙红", Color.OrangeRed),
                new KeyValuePair<string, Color>("正红", Color.Crimson),
                new KeyValuePair<string, Color>("明黄", Color.Gold),
                new KeyValuePair<string, Color>("翠绿", Color.LimeGreen),
                new KeyValuePair<string, Color>("天蓝", Color.DeepSkyBlue),
                new KeyValuePair<string, Color>("宝蓝", Color.RoyalBlue),
                new KeyValuePair<string, Color>("亮紫", Color.MediumPurple),
                new KeyValuePair<string, Color>("纯白", Color.White),
                new KeyValuePair<string, Color>("纯黑", Color.Black),
            };
            foreach (var p in presets)
            {
                var c = p.Value;
                var swatch = new Bitmap(14, 14);
                using (var g = Graphics.FromImage(swatch))
                {
                    g.Clear(c);
                    g.DrawRectangle(Pens.Gray, 0, 0, 13, 13);
                }
                var mi = new ToolStripMenuItem(p.Key, swatch, delegate {
                    ink = c;
                    if (textInput != null) textInput.ForeColor = ink;
                    UpdateInk();
                    bar.Invalidate();
                });
                colorMenu.Items.Add(mi);
            }
            colorMenu.Items.Add(new ToolStripSeparator());
            Item(colorMenu.Items, "自定义颜色…", delegate {
                using (var d = new ColorDialog { Color = ink, FullOpen = true })
                    if (d.ShowDialog(this) == DialogResult.OK)
                    {
                        ink = d.Color;
                        if (textInput != null) textInput.ForeColor = ink;
                        UpdateInk();
                        bar.Invalidate();
                    }
            });
            colorMenu.Opening += delegate {
                for (int i = 0; i < presets.Length; i++)
                    ((ToolStripMenuItem)colorMenu.Items[i]).Checked = presets[i].Value.ToArgb() == ink.ToArgb();
            };
        }
        int NextNumber()
        {
            int count = 0;
            for (int i = 0; i < applied; i++)
                if (marks[i].Kind == Tool.Number) count++;
            return count + 1;
        }
        static Point ConstrainPoint(Point a, Point b, Tool kind)
        {
            int dx = b.X - a.X, dy = b.Y - a.Y;
            if (kind == Tool.Rectangle || kind == Tool.Ellipse || kind == Tool.Select)
            {
                int side = Math.Max(Math.Abs(dx), Math.Abs(dy));
                return new Point(a.X + (dx < 0 ? -side : side), a.Y + (dy < 0 ? -side : side));
            }
            if (kind == Tool.Line || kind == Tool.Arrow || kind == Tool.Polyline)
            {
                double angle = Math.Atan2(dy, dx);
                double snapped = Math.Round(angle / (Math.PI / 4.0)) * (Math.PI / 4.0);
                double len = Math.Sqrt(dx * dx + dy * dy);
                return new Point(a.X + (int)Math.Round(Math.Cos(snapped) * len),
                                 a.Y + (int)Math.Round(Math.Sin(snapped) * len));
            }
            return b;
        }
        void UpdateInk()
        {
            var swatch = new Bitmap(20, 20);
            using (var g = Graphics.FromImage(swatch))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                using (var fill = new SolidBrush(ink))
                    g.FillEllipse(fill, 3.5f, 3.5f, 13f, 13f);
                using (var ring = new Pen(Color.FromArgb(220, 235, 240, 250), 1.4f))
                    g.DrawEllipse(ring, 3.5f, 3.5f, 13f, 13f);
            }
            var old = inkButton.Glyph;
            inkButton.Glyph = swatch;
            if (old != null) old.Dispose();
        }
        void UpdateSizeGlyph()
        {
            float d = Math.Max(4f, Math.Min(13f, 3f + width * 0.65f));
            var glyph = new Bitmap(20, 20);
            using (var g = Graphics.FromImage(glyph))
            using (var fill = new SolidBrush(Color.FromArgb(238, 242, 248)))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.FillEllipse(fill, (20f - d) / 2f, (20f - d) / 2f, d, d);
            }
            var old = sizesButton.Glyph;
            sizesButton.Glyph = glyph;
            if (old != null) old.Dispose();
            sizesButton.Tooltip = "线宽: " + width + " px（滚轮或 [ ] 键）";
        }
        void ChooseTool(Tool chosen)
        {
            FinishStroke();
            tool = chosen;
            UpdateToolbar();
            Invalidate();
        }
        void UpdateToolbar()
        {
            SyncToolbar();
            PositionToolbar();
        }
        void ResolveToolbarTarget(out IntPtr hmon, out Rectangle area, out float dpi)
        {
            if (region.IsEmpty)
            {
                hmon = MonitorFromPoint(Cursor.Position, 2);
            }
            else
            {
                var end = View(new Point(region.Right, region.Bottom));
                var anchor = View(region.Location);
                var visible = Rectangle.Intersect(Rectangle.FromLTRB(anchor.X, anchor.Y, end.X, end.Y), ClientRectangle);
                if (visible.IsEmpty)
                {
                    hmon = MonitorFromPoint(Cursor.Position, 2);
                }
                else
                {
                    var scr = RectangleToScreen(visible);
                    var rc = new RECT { Left = scr.Left, Top = scr.Top, Right = scr.Right, Bottom = scr.Bottom };
                    hmon = MonitorFromRect(ref rc, 2);
                }
            }
            area = RectangleToClient(GetMonitorWorkArea(hmon));
            dpi = GetMonitorDpiScale(hmon);
        }
        void SyncToolbar()
        {
            bool selected = !region.IsEmpty;
            IntPtr hmon;
            Rectangle area;
            float dpi;
            ResolveToolbarTarget(out hmon, out area, out dpi);
            if (lastTool == tool && lastHasRegion == selected && Math.Abs(lastBarDpi - dpi) < 0.01f &&
                lastBarMonitor == hmon && lastAreaWidth == area.Width)
            {
                foreach (var output in outputs)
                    output.Enabled = region.Width > 0 && region.Height > 0;
                return;
            }
            lastTool = tool;
            lastHasRegion = selected;
            lastBarDpi = dpi;
            lastBarMonitor = hmon;
            lastAreaWidth = area.Width;
            foreach (var item in bar.Items)
                item.Visible = selected || item == moreButton;
            foreach (var pair in quickTools)
                pair.Value.Checked = pair.Key == tool;
            bool extraTool = !quickTools.ContainsKey(tool);
            toolsButton.Active = extraTool;
            toolsButton.Tooltip = extraTool ? NameOf(tool) : "更多标注工具";
            toolsButton.Glyph = extraTool ? ToolGlyph(tool) : MoreToolsGlyph();
            moreButton.Tooltip = selected ? "更多选项" : "截图选项";
            bool drawing = selected && tool != Tool.Select;
            inkButton.Visible = drawing && tool != Tool.Mosaic && tool != Tool.Blur && tool != Tool.Erase;
            sizesButton.Visible = drawing && tool != Tool.Erase;
            propDivider.Visible = inkButton.Visible || sizesButton.Visible;
            foreach (var output in outputs)
                output.Enabled = region.Width > 0 && region.Height > 0;
            var sz = bar.LayoutItems(dpi, Math.Max(120, area.Width - 16));
            bar.Size = sz;
            bar.Invalidate();
        }
        Rectangle GetToolbarArea()
        {
            IntPtr hmon;
            Rectangle area;
            float dpi;
            ResolveToolbarTarget(out hmon, out area, out dpi);
            return area;
        }
        void PositionToolbar()
        {
            if (dragging || toolsMenu.Visible || sizesMenu.Visible || colorMenu.Visible || moreMenu.Visible)
                return;
            var area = GetToolbarArea();
            var barSize = bar.Size;
            int pad = 8;
            int x = area.Left + pad, y = area.Top + pad;
            if (!region.IsEmpty)
            {
                var end = View(new Point(region.Right, region.Bottom));
                var anchor = View(region.Location);
                x = Math.Min(end.X, area.Right - pad) - barSize.Width;
                int above = anchor.Y - barSize.Height - pad;
                int below = end.Y + pad;
                int insideBottom = Math.Min(end.Y, area.Bottom) - barSize.Height - pad;
                if (toolbarAbove)
                {
                    if (above >= area.Top + pad) y = above;
                    else if (below + barSize.Height <= area.Bottom - pad) y = below;
                    else y = insideBottom;
                }
                else
                {
                    if (below + barSize.Height <= area.Bottom - pad) y = below;
                    else if (above >= area.Top + pad) y = above;
                    else y = insideBottom;
                }
            }
            else if (toolbarAbove)
                y = area.Bottom - barSize.Height - pad;
            int minX = area.Left + pad;
            int maxX = Math.Max(minX, area.Right - barSize.Width - pad);
            int minY = area.Top + pad;
            int maxY = Math.Max(minY, area.Bottom - barSize.Height - pad);
            x = Math.Max(minX, Math.Min(x, maxX));
            y = Math.Max(minY, Math.Min(y, maxY));
            var nextLoc = new Point(x, y);
            if (bar.Location != nextLoc) bar.Location = nextLoc;
        }
        void ChangeWidth(int step)
        {
            if (pendingText != null)
            {
                stroke.Width = Math.Max(1, Math.Min(72, stroke.Width + step));
                if (textInput != null)
                {
                    var oldFont = textInput.Font;
                    textInput.Font = new Font("Microsoft YaHei UI", Math.Max(11f, (10 + stroke.Width * 2) * scale), GraphicsUnit.Pixel);
                    oldFont.Dispose();
                }
            }
            else
            {
                width = Math.Max(1, Math.Min(72, width + step));
                UpdateSizeGlyph();
                bar.Invalidate();
                if (stroke != null) stroke.Width = width;
            }
            Invalidate();
        }
        static string NameOf(Tool t)
        {
            return new[] { "调整选区", "矩形",   "椭圆", "直线",   "折线",     "箭头",
                           "画笔", "马克笔", "文字", "序号", "打码", "模糊", "橡皮擦" }[(int)t];
        }
        void BuildMenu()
        {
            var items = moreMenu.Items;
            while (items.Count > 0)
                items[0].Dispose();
            var layout = new ToolStripMenuItem("工具栏与取色");
            var output = new ToolStripMenuItem("保存选项");
            items.Add(output);
            items.Add(layout);
            Item(layout.DropDownItems, "切换工具栏位置", delegate { toolbarAbove = !toolbarAbove; UpdateToolbar(); Invalidate(); });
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
                    UpdateToolbar();
                    Invalidate();
                });
                Item(items, "白板", delegate {
                    using (var g = Graphics.FromImage(original)) g.Clear(Color.White);
                    ResetCanvas();
                    if (region.IsEmpty)
                        region = new Rectangle(Point.Empty, canvas.Size);
                    UpdateToolbar();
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
            UpdateToolbar();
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
            undoButton.Enabled = applied > 0;
            redoButton.Enabled = applied < marks.Count;
            bar.Invalidate();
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
            var screen = RectangleToClient(GetWorkAreaForPoint(PointToScreen(at)));
            float fontPx = Math.Max(11f, (10 + width * 2) * scale);
            Color bg = ink.GetBrightness() > 0.6f ? Color.FromArgb(24, 28, 36) : Color.FromArgb(248, 250, 252);
            var input = new TextBox {
                Multiline = true,
                AcceptsReturn = true,
                ForeColor = ink,
                BackColor = bg,
                BorderStyle = BorderStyle.None,
                Font = new Font("Microsoft YaHei UI", fontPx, GraphicsUnit.Pixel)
            };
            int w = Math.Min(260, Math.Max(120, screen.Width));
            int h = Math.Min(90, Math.Max((int)(fontPx * 2.2f), screen.Height));
            input.SetBounds(Math.Max(screen.Left + 2, Math.Min(at.X, screen.Right - w - 2)),
                            Math.Max(screen.Top + 2, Math.Min(at.Y, screen.Bottom - h - 2)), w, h);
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
            Point sp = PointToScreen(v);
            float dpi = GetDpiScale(sp);
            var area = RectangleToClient(GetWorkAreaForPoint(sp));
            int w = Math.Max(140, (int)Math.Round(164 * dpi));
            int h = Math.Max(88, (int)Math.Round(98 * dpi));
            int gap = Math.Max(16, (int)Math.Round(20 * dpi));
            int x = v.X + gap + w <= area.Right - 4 ? v.X + gap : v.X - gap - w;
            int y = v.Y + gap + h <= area.Bottom - 4 ? v.Y + gap : v.Y - gap - h;
            x = Math.Max(area.Left + 4, Math.Min(x, area.Right - w - 4));
            y = Math.Max(area.Top + 4, Math.Min(y, area.Bottom - h - 4));
            return new Rectangle(x, y, w, h);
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
            var g = e.Graphics;
            if (scale != 1 || offset != Point.Empty)
                g.FillRectangle(Brushes.DimGray, e.ClipRectangle);
            var saved = g.Save();
            g.TranslateTransform(offset.X, offset.Y);
            g.ScaleTransform(scale, scale);
            if (scale == 1 && offset == Point.Empty)
            {
                var imageBounds = new Rectangle(Point.Empty, canvas.Size);
                var clip = Rectangle.Intersect(e.ClipRectangle, imageBounds);
                if (clip.Width > 0 && clip.Height > 0)
                    g.DrawImage(canvas, clip, clip, GraphicsUnit.Pixel);
            }
            else g.DrawImage(canvas, new Rectangle(Point.Empty, canvas.Size));
            var r = region.IsEmpty ? hover : region;
            int cw = canvas.Width, ch = canvas.Height;
            using (var shade = new SolidBrush(Color.FromArgb(105, Color.Black)))
            {
                if (r.IsEmpty)
                {
                    g.FillRectangle(shade, 0, 0, cw, ch);
                }
                else
                {
                    var rc = Rectangle.Intersect(r, new Rectangle(0, 0, cw, ch));
                    if (rc.Top > 0) g.FillRectangle(shade, 0, 0, cw, rc.Top);
                    if (rc.Bottom < ch) g.FillRectangle(shade, 0, rc.Bottom, cw, ch - rc.Bottom);
                    if (rc.Left > 0) g.FillRectangle(shade, 0, rc.Top, rc.Left, rc.Height);
                    if (rc.Right < cw) g.FillRectangle(shade, rc.Right, rc.Top, cw - rc.Right, rc.Height);
                }
            }
            if (!r.IsEmpty)
            {
                using (var line = new Pen(Color.FromArgb(65, 118, 230)))
                    g.DrawRectangle(line, r.X, r.Y, r.Width - 1, r.Height - 1);
                if (!region.IsEmpty && tool == Tool.Select && !dragging)
                {
                    foreach (int x in new[] { r.Left, r.Left + r.Width / 2, r.Right - 1 })
                        foreach (int y in new[] { r.Top, r.Top + r.Height / 2, r.Bottom - 1 })
                            if (x != r.Left + r.Width / 2 || y != r.Top + r.Height / 2)
                            {
                                g.FillRectangle(Brushes.White, x - 3, y - 3, 6, 6);
                                g.DrawRectangle(Pens.SteelBlue, x - 3, y - 3, 5, 5);
                            }
                }
                if (stroke != null && textInput == null) stroke.Preview(g, pointer, canvas);
            }
            g.Restore(saved);
            if (textInput != null)
            {
                var tb = textInput.Bounds;
                tb.Inflate(2, 2);
                using (var pen = new Pen(Color.FromArgb(65, 118, 230), 1.5f) { DashStyle = DashStyle.Dash })
                    g.DrawRectangle(pen, tb);
            }
            if (!r.IsEmpty)
            {
                var vr = ScreenArea(r);
                string dimText = r.Width + " × " + r.Height;
                var dimSz = TextRenderer.MeasureText(dimText, toolbarFont);
                var scrArea = GetToolbarArea();
                int pillW = dimSz.Width + 10, pillH = dimSz.Height + 4;
                int px = Math.Max(scrArea.Left + 4, Math.Min(vr.Left, scrArea.Right - pillW - 4));
                int py = vr.Top - pillH - 6 >= scrArea.Top + 4 ? vr.Top - pillH - 6 : Math.Min(vr.Top + 6, scrArea.Bottom - pillH - 4);
                var pill = new Rectangle(px, py, pillW, pillH);
                using (var bg = new SolidBrush(Color.FromArgb(205, 24, 28, 36)))
                using (var pPath = RoundBox(pill, 4))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.FillPath(bg, pPath);
                }
                TextRenderer.DrawText(g, dimText, toolbarFont, pill, Color.White,
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            }
            bool showLoupe = (ModifierKeys & Keys.Alt) != 0 ||
                             (tool == Tool.Select && (region.IsEmpty || dragging));
            if (showLoupe && textInput == null && !bar.Bounds.Contains(PointToClient(Cursor.Position)))
            {
                var loupe = LoupeArea(pointer);
                int x = loupe.Left, y = loupe.Top;
                int boxW = loupe.Width - 1, boxH = loupe.Height - 1;
                using (var bg = new SolidBrush(Color.FromArgb(235, 24, 28, 36)))
                using (var border = new Pen(Color.FromArgb(90, 102, 120)))
                using (var lPath = RoundBox(new Rectangle(x, y, boxW, boxH), 6))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.FillPath(bg, lPath);
                    g.DrawPath(border, lPath);
                }
                int gridSize = Math.Min(boxH - 22, (int)(boxW * 0.44));
                gridSize = Math.Max(55, gridSize - (gridSize % 11));
                int cell = Math.Max(4, gridSize / 11);
                gridSize = cell * 11;
                var src = Rectangle.Intersect(new Rectangle(pointer.X - 5, pointer.Y - 5, 11, 11),
                                              new Rectangle(Point.Empty, canvas.Size));
                var gridRect = new Rectangle(x + 6, y + 6, gridSize, gridSize);
                g.InterpolationMode = InterpolationMode.NearestNeighbor;
                g.PixelOffsetMode = PixelOffsetMode.Half;
                g.DrawImage(canvas, gridRect, src, GraphicsUnit.Pixel);
                using (var gridPen = new Pen(Color.FromArgb(45, 255, 255, 255)))
                {
                    for (int i = 1; i < 11; i++)
                    {
                        g.DrawLine(gridPen, gridRect.Left + i * cell, gridRect.Top, gridRect.Left + i * cell, gridRect.Bottom);
                        g.DrawLine(gridPen, gridRect.Left, gridRect.Top + i * cell, gridRect.Right, gridRect.Top + i * cell);
                    }
                }
                int cx = gridRect.Left + (pointer.X - src.X) * cell;
                int cy = gridRect.Top + (pointer.Y - src.Y) * cell;
                g.DrawRectangle(Pens.DeepSkyBlue, cx, cy, cell, cell);
                Color c = canvas.GetPixel(pointer.X, pointer.Y);
                int infoX = gridRect.Right + 8;
                using (var sw = new SolidBrush(c))
                {
                    g.FillRectangle(sw, infoX, y + 8, 12, 12);
                    g.DrawRectangle(Pens.Silver, infoX, y + 8, 12, 12);
                }
                string colorText = hex ? String.Format("#{0:X2}{1:X2}{2:X2}", c.R, c.G, c.B)
                                       : c.R + "," + c.G + "," + c.B;
                TextRenderer.DrawText(g, colorText, toolbarFont, new Point(infoX + 15, y + 6), Color.White);
                TextRenderer.DrawText(g, pointer.X + "," + pointer.Y, toolbarFont, new Point(infoX, y + 26), Color.FromArgb(185, 198, 214));
                TextRenderer.DrawText(g, "C 复制色值", toolbarFont, new Point(infoX, y + 46), Color.FromArgb(145, 160, 180));
                TextRenderer.DrawText(g, r.Width + " × " + r.Height + " px", toolbarFont,
                                      new Point(x + 6, gridRect.Bottom + 4), Color.FromArgb(220, 230, 242));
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
                UpdateToolbar();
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
                if (tool == Tool.Number)
                {
                    stroke.Number = NextNumber();
                    FinishStroke();
                    return;
                }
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
                {
                    if (tool == Tool.Select)
                    {
                        for (int i = applied - 1; i >= 0; i--)
                        {
                            if (marks[i].Bounds().Contains(pointer))
                            {
                                movingStroke = marks[i];
                                moveLast = pointer;
                                dragging = Capture = true;
                                return;
                            }
                        }
                    }
                    edge = 16;
                }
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
                    dirty.Union(new Rectangle(r.Left-4,r.Top-30,r.Width+8,35));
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
            if (movingStroke != null)
            {
                int dx = pointer.X - moveLast.X, dy = pointer.Y - moveLast.Y;
                if (dx != 0 || dy != 0)
                {
                    movingStroke.Offset(dx, dy);
                    moveLast = pointer;
                    Rebuild();
                }
                return;
            }
            if (stroke != null)
            {
                Point pt = pointer;
                if ((ModifierKeys & Keys.Shift) != 0 && stroke.Points.Count > 0)
                {
                    int anchorIdx = stroke.Kind == Tool.Polyline ? stroke.Points.Count - 1 : 0;
                    if (stroke.Kind != Tool.Polyline || stroke.Points.Count == 1)
                        pt = ConstrainPoint(stroke.Points[anchorIdx], pointer, stroke.Kind);
                }
                if (stroke.Kind != Tool.Pen && stroke.Kind != Tool.Marker && stroke.Points.Count > 1)
                    stroke.Points.RemoveAt(1);
                stroke.Points.Add(pt);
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
                var nextRect = Rectangle.FromLTRB(Math.Min(l, r), Math.Min(t, b), Math.Max(l, r), Math.Max(t, b));
                if ((ModifierKeys & Keys.Shift) != 0 && before.Width > 0 && before.Height > 0)
                {
                    double aspect = (double)before.Width / before.Height;
                    int nw = nextRect.Width, nh = nextRect.Height;
                    if ((edge & 3) != 0 && (edge & 12) == 0) nh = Math.Max(1, (int)Math.Round(nw / aspect));
                    else if ((edge & 12) != 0 && (edge & 3) == 0) nw = Math.Max(1, (int)Math.Round(nh * aspect));
                    else if (nw / aspect > nh) nh = Math.Max(1, (int)Math.Round(nw / aspect));
                    else nw = Math.Max(1, (int)Math.Round(nh * aspect));
                    int rx = (edge & 1) != 0 ? before.Right - nw : before.Left;
                    int ry = (edge & 4) != 0 ? before.Bottom - nh : before.Top;
                    nextRect = new Rectangle(rx, ry, nw, nh);
                }
                region = Clamp(nextRect);
            }
            else
            {
                Point endPt = (ModifierKeys & Keys.Shift) != 0 ? ConstrainPoint(start, pointer, Tool.Select) : pointer;
                region = Box(start, endPt);
            }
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
            if (movingStroke != null)
            {
                movingStroke = null;
                Invalidate();
                return;
            }
            if (stroke != null)
                FinishStroke();
            else if (before.IsEmpty && start == pointer && !pressedTarget.IsEmpty)
                region = Clamp(pressedTarget);
            UpdateToolbar();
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
            if (toolsMenu.Visible || sizesMenu.Visible || colorMenu.Visible || moreMenu.Visible)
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
                action = delegate { FinishStroke(); region = new Rectangle(Point.Empty, canvas.Size); UpdateToolbar(); Invalidate(); };
                break;
            case Keys.R:
                if (editing != null || history >= 0 || app.state.LastRegion.IsEmpty) break;
                action = delegate {
                    var previous = Rectangle.Intersect(RectangleToClient(app.state.LastRegion), new Rectangle(Point.Empty, canvas.Size));
                    if (previous.Width > 0 && previous.Height > 0) { FinishStroke(); region = previous; UpdateToolbar(); Invalidate(); }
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
                UpdateToolbar();
                Invalidate();
                return true;
            }
            return base.ProcessCmdKey(ref m, key);
        }
        protected override void Dispose(bool d)
        {
            if (d)
            {
                foreach (var item in bar.Items)
                {
                    var icon = item.Glyph;
                    item.Glyph = null;
                    if (item.OwnsGlyph && icon != null) icon.Dispose();
                }
                barTip.Dispose();
                toolsMenu.Dispose();
                sizesMenu.Dispose();
                colorMenu.Dispose();
                moreMenu.Dispose();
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
