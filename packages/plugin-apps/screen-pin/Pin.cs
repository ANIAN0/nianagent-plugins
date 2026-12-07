using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public sealed partial class MoonScreenPin
{
    sealed class Pin : DesktopForm
    {
        readonly MoonScreenPin app;
        readonly PinRecord record;
        MemoryStream source;
        Image image;
        Bitmap frame;
        FrameDimension dimension;
        int frameCount, index;
        int[] delays;
        double speed = 1;
        readonly Timer animation = new Timer();
        readonly Timer zoomHint = new Timer { Interval = 650 };
        Rectangle hintBounds;
        void ShowZoomHint()
        {
            var visible = Rectangle.Intersect(ClientRectangle, RectangleToClient(Screen.FromPoint(Cursor.Position).WorkingArea));
            zoomHint.Stop();
            var old = hintBounds;
            hintBounds = visible.Width >= 68 && visible.Height >= 30
                ? new Rectangle(visible.Right-62,visible.Top+5,56,22) : Rectangle.Empty;
            if (!old.IsEmpty) Invalidate(old);
            if (!hintBounds.IsEmpty) { Invalidate(hintBounds); zoomHint.Start(); }
        }
        Point grip, resizeEdge, dragOrigin;
        Rectangle dragBounds;
        bool moving, playAnimation, lockWindowSize;
        double contentZoom = 1;
        PointF contentPan, panOrigin;
        float lastPinDpi = 1f;
        SnapGuide guideX, guideY;
        sealed class SnapGuide : Form
        {
            public SnapGuide()
            {
                FormBorderStyle = FormBorderStyle.None;
                ShowInTaskbar = false;
                TopMost = true;
                BackColor = Color.FromArgb(65, 118, 230);
                Opacity = 0.85;
            }
            protected override bool ShowWithoutActivation { get { return true; } }
            protected override CreateParams CreateParams
            {
                get
                {
                    var cp = base.CreateParams;
                    cp.ExStyle |= 0x08000000 | 0x00000080 | 0x00000020 | 0x00080000;
                    return cp;
                }
            }
            public void ShowAt(int x, int y, int w, int h)
            {
                if (!Visible) Show();
                SetWindowPos(Handle, new IntPtr(-1), x, y, w, h, 0x0010);
            }
        }
        [DllImport("user32.dll", SetLastError=true)]
        static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
        void ApplyImageBounds(Rectangle bounds)
        {
            var vs = SystemInformation.VirtualScreen;
            int keepW = Math.Min(32, Math.Max(8, bounds.Width / 3));
            int keepH = Math.Min(32, Math.Max(8, bounds.Height / 3));
            bounds.X = Math.Max(vs.Left - bounds.Width + keepW, Math.Min(bounds.X, vs.Right - keepW));
            bounds.Y = Math.Max(vs.Top - bounds.Height + keepH, Math.Min(bounds.Y, vs.Bottom - keepH));
            // Form.Bounds caps the two axes independently at MaxWindowTrackSize.
            // Preserve the requested image aspect, including when one edge is off-screen.
            // A zoomed desktop capture may be much larger than the monitor. Avoid
            // allocating a full-window back buffer for pixels Windows cannot display.
            DoubleBuffered = (long)bounds.Width * bounds.Height <= 16000000;
            if (bounds != Bounds && !SetWindowPos(Handle, IntPtr.Zero, bounds.X,bounds.Y,
                    bounds.Width,bounds.Height,0x0014)) // SWP_NOACTIVATE | SWP_NOZORDER
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        }
        const int Layered = 0x80000, Transparent = 0x20;
        protected override CreateParams CreateParams
        {
            get {
                var cp = base.CreateParams;
                cp.ClassStyle |= 0x00020000; // CS_DROPSHADOW: a shadow outside the image/client area.
                if (record != null && record.Through)
                    cp.ExStyle |= Transparent | Layered;
                return cp;
            }
        }
        internal Pin(MoonScreenPin app, PinRecord record) : base(record.Bounds)
        {
            this.app = app;
            this.record = record;
            ResizeRedraw = true;
            zoomHint.Tick += delegate { zoomHint.Stop(); Invalidate(hintBounds); hintBounds = Rectangle.Empty; };
            Text = "Moon · 桌面贴图";
            Cursor = Cursors.SizeAll;
            animation.Tick += delegate
            {
                NextFrame(1);
            };
            VisibleChanged += delegate { UpdatePlayback(); };
            Opacity = Math.Max(.15, Math.Min(1, record.Opacity));
            Reload();
            ApplyImageBounds(record.Bounds);
            lastPinDpi = Editor.GetDpiScale(Bounds.Location);
            var area = Screen.FromRectangle(record.Bounds).WorkingArea;
            if (!Screen.AllScreens.Any(s => s.WorkingArea.IntersectsWith(record.Bounds)))
                Location = area.Location;
            var menu = new ContextMenuStrip();
            ContextMenuStrip = menu;
            menu.Opening += delegate(object sender, System.ComponentModel.CancelEventArgs opening)
            {
                while (menu.Items.Count > 0)
                    menu.Items[0].Dispose();
                Item(menu.Items, "标注  Space", Edit);
                Item(menu.Items, "复制图像", delegate { Clipboard.SetImage(frame); });
                Item(menu.Items, "另存为…", delegate {
                    try
                    {
                        SaveFile(frame, false);
                    }
                    catch (OperationCanceledException)
                    {
                    }
                });
                Item(menu.Items, "取色（当前像素）",
                     delegate { Clipboard.SetText(ColorTranslator.ToHtml(Pixel(menuPoint))); });
                Item(menu.Items, "顺时针旋转", delegate { Rotate(1); });
                Item(menu.Items, "逆时针旋转", delegate { Rotate(-1); });
                Item(menu.Items, "水平翻转  3", delegate { Flip(true); });
                Item(menu.Items, "垂直翻转  4", delegate { Flip(false); });
                Item(menu.Items, "缩略图  Shift+双击", Thumbnail).Checked = record.Small;
                Item(menu.Items, "锁定窗口大小（框内缩放漫游）", delegate {
                    lockWindowSize = !lockWindowSize;
                    if (!lockWindowSize) { contentZoom = 1; contentPan = PointF.Empty; }
                    Invalidate();
                }).Checked = lockWindowSize;
                Item(menu.Items, "原始尺寸与透明度  中键", ResetView);
                Item(menu.Items, "鼠标穿透（可用 Moon 快捷键恢复）", delegate {
                    PassThrough(true);
                    app.Save();
                });
                if (frameCount > 1)
                {
                    Item(menu.Items, playAnimation ? "暂停动画" : "播放动画",
                         delegate { SetPlayback(!playAnimation); });
                    Item(menu.Items, "上一帧", delegate {
                        SetPlayback(false);
                        NextFrame(-1);
                    });
                    Item(menu.Items, "下一帧", delegate {
                        SetPlayback(false);
                        NextFrame(1);
                    });
                    Item(menu.Items, "动画加速", delegate { speed = Math.Min(8, speed * 2); });
                    Item(menu.Items, "动画减速", delegate { speed = Math.Max(.125, speed / 2); });
                }
                app.Manage(menu.Items, record);
                Item(menu.Items, "关闭贴图", Close);
                opening.Cancel = false;
            };
        }
        Point menuPoint;
        Color Pixel(Point p)
        {
            int x = Math.Min(frame.Width - 1,
                             Math.Max(0, (int)((double)p.X * frame.Width / ClientSize.Width)));
            int y = Math.Min(frame.Height - 1,
                             Math.Max(0, (int)((double)p.Y * frame.Height / ClientSize.Height)));
            return frame.GetPixel(x, y);
        }
        internal void Reload()
        {
            animation.Stop();
            var bytes = new MemoryStream(File.ReadAllBytes(app.Asset(record.ImageId)));
            Image next;
            try
            {
                next = Image.FromStream(bytes);
            }
            catch
            {
                bytes.Dispose();
                throw;
            }
            if (image != null)
                image.Dispose();
            if (source != null)
                source.Dispose();
            source = bytes;
            image = next;
            index = 0;
            dimension = new FrameDimension(image.FrameDimensionsList[0]);
            frameCount = image.GetFrameCount(dimension);
            delays = new int[frameCount];
            for (int i = 0; i < frameCount; i++)
                delays[i] = 100;
            if (frameCount > 1 && image.PropertyIdList.Contains(0x5100))
            {
                var data = image.GetPropertyItem(0x5100).Value;
                for (int i = 0; i < frameCount && i * 4 + 4 <= data.Length; i++)
                    delays[i] = Math.Max(20, BitConverter.ToInt32(data, i * 4) * 10);
            }
            RenderFrame();
            if (frameCount > 1)
            {
                animation.Interval = delays[0];
            }
            SetPlayback(frameCount > 1);
        }
        void SetPlayback(bool play)
        {
            playAnimation = play;
            UpdatePlayback();
        }
        void UpdatePlayback()
        {
            if (!Disposing && !IsDisposed)
                animation.Enabled = Visible && playAnimation;
        }
        void NextFrame(int step)
        {
            index = (index + step + frameCount) % frameCount;
            image.SelectActiveFrame(dimension, index);
            RenderFrame();
            animation.Interval = Math.Max(10, (int)(delays[index] / speed));
        }
        void RenderFrame()
        {
            var next = new Bitmap(image.Width, image.Height);
            using (var g = Graphics.FromImage(next))
                g.DrawImage(image, new Rectangle(Point.Empty, next.Size));
            next.RotateFlip((RotateFlipType)record.Rotation);
            if (record.MirrorX)
                next.RotateFlip(RotateFlipType.RotateNoneFlipX);
            if (record.MirrorY)
                next.RotateFlip(RotateFlipType.RotateNoneFlipY);
            if (frame != null)
                frame.Dispose();
            frame = next;
            Invalidate();
        }
        double DisplayZoom
        {
            get { return record.Small ? Math.Min(1, 128.0 / Math.Max(frame.Width, frame.Height)) : record.Zoom; }
        }
        internal void ResizeView()
        {
            ResizeView(null);
        }
        Point lastWheelPoint;
        Rectangle lastWheelBounds;
        double anchorU, anchorV;
        void ResizeView(Point? anchor)
        {
            var old = Bounds;
            int width = Math.Max(1, (int)Math.Round(frame.Width * DisplayZoom));
            int height = Math.Max(1, (int)Math.Round(frame.Height * DisplayZoom));
            var next = new Rectangle(old.Location, new Size(width,height));
            if (anchor.HasValue)
            {
                Point screen = PointToScreen(anchor.Value);
                if (screen != lastWheelPoint || old != lastWheelBounds)
                {
                    anchorU = (double)anchor.Value.X / old.Width;
                    anchorV = (double)anchor.Value.Y / old.Height;
                }
                next.Location = new Point(screen.X - (int)Math.Round(anchorU * width),
                                          screen.Y - (int)Math.Round(anchorV * height));
                lastWheelPoint = screen;
            }
            ApplyImageBounds(next);
            lastWheelBounds = anchor.HasValue ? Bounds : Rectangle.Empty;
            record.Bounds = Bounds;
            Invalidate();
            app.SaveViewSoon();
        }
        void Rotate(int d)
        {
            record.Rotation = (record.Rotation + d + 4) % 4;
            bool swap = record.MirrorX;
            record.MirrorX = record.MirrorY;
            record.MirrorY = swap;
            RenderFrame();
            ResizeView();
        }
        void Flip(bool horizontal)
        {
            if (horizontal)
                record.MirrorX = !record.MirrorX;
            else
                record.MirrorY = !record.MirrorY;
            RenderFrame();
            app.Save();
        }
        void ResetView()
        {
            record.Small = false;
            record.Zoom = 1;
            record.Opacity = Opacity = 1;
            lockWindowSize = false;
            contentZoom = 1;
            contentPan = PointF.Empty;
            ResizeView();
        }
        void Thumbnail()
        {
            record.Small = !record.Small;
            ResizeView();
        }
        internal void PassThrough(bool value)
        {
            if (record.Through == value)
                return;
            record.Through = value;
            if (IsHandleCreated)
                RecreateHandle();
            Invalidate();
        }
        void Edit()
        {
            if (app.editor != null)
                return;
            app.OpenEditor(new Editor(app, SystemInformation.VirtualScreen, new Bitmap(frame),
                                      new Rectangle(Point.Empty, frame.Size), null, record));
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            if (frame == null)
                return;
            double totalScale = (double)ClientSize.Width / frame.Width * (lockWindowSize ? contentZoom : 1.0);
            if (totalScale > 1.01)
            {
                e.Graphics.InterpolationMode = InterpolationMode.NearestNeighbor;
                e.Graphics.PixelOffsetMode = PixelOffsetMode.Half;
            }
            else
            {
                e.Graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            }
            if (lockWindowSize && (Math.Abs(contentZoom - 1.0) > 0.001 || contentPan != PointF.Empty))
            {
                e.Graphics.Clear(Color.FromArgb(24, 28, 36));
                float dw = (float)(ClientSize.Width * contentZoom);
                float dh = (float)(ClientSize.Height * contentZoom);
                e.Graphics.DrawImage(frame, new RectangleF(contentPan.X, contentPan.Y, dw, dh),
                                     new RectangleF(0, 0, frame.Width, frame.Height), GraphicsUnit.Pixel);
            }
            else if (ClientSize == frame.Size)
                e.Graphics.DrawImageUnscaled(frame, 0, 0);
            else
            {
                var dest = Rectangle.Intersect(ClientRectangle, e.ClipRectangle);
                if (dest.Width > 0 && dest.Height > 0)
                {
                    float sx = (float)frame.Width / ClientSize.Width;
                    float sy = (float)frame.Height / ClientSize.Height;
                    e.Graphics.DrawImage(frame, dest, new RectangleF(dest.X*sx,dest.Y*sy,
                        dest.Width*sx,dest.Height*sy),GraphicsUnit.Pixel);
                }
            }
            // Paired light and dark edges keep both white and black captures identifiable.
            if (Width >= 4 && Height >= 4)
            {
                using (var dark = new Pen(Color.FromArgb(175,35,45,62)))
                    e.Graphics.DrawRectangle(dark,0,0,ClientSize.Width-1,ClientSize.Height-1);
                using (var light = new Pen(Color.FromArgb(210,Color.White)))
                    e.Graphics.DrawRectangle(light,1,1,ClientSize.Width-3,ClientSize.Height-3);
            }
            if (!hintBounds.IsEmpty)
            {
                using (var path = new GraphicsPath())
                using (var brush = new SolidBrush(Color.FromArgb(220, 24, 28, 36)))
                {
                    int r = 4, d = r * 2;
                    path.AddArc(hintBounds.Left, hintBounds.Top, d, d, 180, 90);
                    path.AddArc(hintBounds.Right - d, hintBounds.Top, d, d, 270, 90);
                    path.AddArc(hintBounds.Right - d, hintBounds.Bottom - d, d, d, 0, 90);
                    path.AddArc(hintBounds.Left, hintBounds.Bottom - d, d, d, 90, 90);
                    path.CloseFigure();
                    e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                    e.Graphics.FillPath(brush, path);
                }
                TextRenderer.DrawText(e.Graphics, Math.Round(DisplayZoom*100) + "%", Font, hintBounds,
                    Color.White, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            }
            if ((ModifierKeys & Keys.Alt) != 0)
            {
                var p = PointToClient(Cursor.Position);
                var c = Pixel(p);
                TextRenderer.DrawText(e.Graphics, String.Format("#{0:X2}{1:X2}{2:X2}", c.R, c.G, c.B),
                                      Font, new Point(1, 1), Color.White, Color.Black);
            }
        }
        protected override void OnMouseWheel(MouseEventArgs e)
        {
            Safe(delegate {
                if ((ModifierKeys & Keys.Control) != 0)
                {
                    record.Opacity = Opacity =
                        Math.Max(.15, Math.Min(1, Opacity + .05 * e.Delta / 120.0));
                    app.SaveViewSoon();
                }
                else if (lockWindowSize)
                {
                    double nextZoom = Math.Max(0.5, Math.Min(16.0, contentZoom * Math.Pow(1.12, e.Delta / 120.0)));
                    double ratio = nextZoom / contentZoom;
                    contentPan = new PointF(
                        (float)(e.X - (e.X - contentPan.X) * ratio),
                        (float)(e.Y - (e.Y - contentPan.Y) * ratio));
                    contentZoom = nextZoom;
                    ClampPan();
                    Invalidate();
                }
                else
                {
                    double current = DisplayZoom;
                    double minimum = Math.Min(.05, current);
                    double maximum = Math.Min(8, 32760.0 / Math.Max(frame.Width, frame.Height));
                    record.Zoom = Math.Max(minimum, Math.Min(maximum, current * Math.Pow(1.1, e.Delta / 120.0)));
                    record.Small = false;
                    ResizeView(e.Location);
                    ShowZoomHint();
                }
            });
        }
        Point HitEdge(Point point)
        {
            int bandX = Math.Min(6, ClientSize.Width / 4);
            int bandY = Math.Min(6, ClientSize.Height / 4);
            return new Point(point.X < bandX ? -1 : point.X >= ClientSize.Width-bandX ? 1 : 0,
                             point.Y < bandY ? -1 : point.Y >= ClientSize.Height-bandY ? 1 : 0);
        }
        static Cursor DragCursor(Point edge)
        {
            if (edge.IsEmpty) return Cursors.SizeAll;
            if (edge.X == 0) return Cursors.SizeNS;
            if (edge.Y == 0) return Cursors.SizeWE;
            return edge.X == edge.Y ? Cursors.SizeNWSE : Cursors.SizeNESW;
        }
        void ResizeFromEdge(Point screenPoint)
        {
            int dx = screenPoint.X - dragOrigin.X, dy = screenPoint.Y - dragOrigin.Y;
            if (dx == 0 && dy == 0 && Bounds == dragBounds) return;
            // Project corner motion onto the image diagonal to preserve the aspect ratio.
            double vx = (double)resizeEdge.X * frame.Width, vy = (double)resizeEdge.Y * frame.Height;
            double zoom = (vx * (resizeEdge.X * (double)dragBounds.Width + dx) +
                           vy * (resizeEdge.Y * (double)dragBounds.Height + dy)) / (vx*vx + vy*vy);
            zoom = Math.Min(8, Math.Max(.05, zoom));
            int w = Math.Max(1, (int)Math.Round(frame.Width * zoom));
            int h = Math.Max(1, (int)Math.Round(frame.Height * zoom));
            int x = resizeEdge.X < 0 ? dragBounds.Right-w : resizeEdge.X > 0 ? dragBounds.Left : dragBounds.Left+(dragBounds.Width-w)/2;
            int y = resizeEdge.Y < 0 ? dragBounds.Bottom-h : resizeEdge.Y > 0 ? dragBounds.Top : dragBounds.Top+(dragBounds.Height-h)/2;
            ApplyImageBounds(new Rectangle(x,y,w,h));
            record.Zoom = zoom;
            record.Small = false;
        }
        int? snapX, snapY;
        static void Consider(int raw, int candidate, int threshold, ref int? best)
        {
            if (Math.Abs(raw-candidate) <= threshold &&
                (!best.HasValue || Math.Abs(raw-candidate) < Math.Abs(raw-best.Value)))
                best = candidate;
        }
        void ClampPan()
        {
            float dw = (float)(ClientSize.Width * contentZoom);
            float dh = (float)(ClientSize.Height * contentZoom);
            float minX = Math.Min(0f, ClientSize.Width - dw);
            float maxX = Math.Max(0f, ClientSize.Width - dw);
            float minY = Math.Min(0f, ClientSize.Height - dh);
            float maxY = Math.Max(0f, ClientSize.Height - dh);
            contentPan = new PointF(
                Math.Max(minX, Math.Min(maxX, contentPan.X)),
                Math.Max(minY, Math.Min(maxY, contentPan.Y)));
        }
        void UpdateSnapGuides(Rectangle placed, Rectangle area)
        {
            if (snapX.HasValue)
            {
                if (guideX == null) guideX = new SnapGuide();
                int gx = snapX.Value;
                if (gx == area.Right - Width) gx = area.Right - 1;
                guideX.ShowAt(gx, area.Top, 1, area.Height);
            }
            else if (guideX != null && guideX.Visible) guideX.Hide();
            if (snapY.HasValue)
            {
                if (guideY == null) guideY = new SnapGuide();
                int gy = snapY.Value;
                if (gy == area.Bottom - Height) gy = area.Bottom - 1;
                guideY.ShowAt(area.Left, gy, area.Width, 1);
            }
            else if (guideY != null && guideY.Visible) guideY.Hide();
        }
        void HideSnapGuides()
        {
            if (guideX != null && guideX.Visible) guideX.Hide();
            if (guideY != null && guideY.Visible) guideY.Hide();
        }
        Point SnapPosition(Point raw)
        {
            if ((ModifierKeys & Keys.Alt) != 0) { snapX = snapY = null; HideSnapGuides(); return raw; }
            var area = Screen.FromPoint(Cursor.Position).WorkingArea;
            int distance = Math.Max(6, SystemInformation.DragSize.Width * 2);
            int? x = null, y = null;
            Consider(raw.X, area.Left, distance, ref x);
            Consider(raw.X, area.Right-Width, distance, ref x);
            Consider(raw.Y, area.Top, distance, ref y);
            Consider(raw.Y, area.Bottom-Height, distance, ref y);
            foreach (var other in app.windows.Values)
            {
                if (other == this || !other.Visible) continue;
                var b = other.Bounds;
                if (raw.Y <= b.Bottom+distance && raw.Y+Height >= b.Top-distance)
                {
                    Consider(raw.X,b.Left-Width,distance,ref x);
                    Consider(raw.X,b.Right,distance,ref x);
                    Consider(raw.X,b.Left,distance,ref x);
                    Consider(raw.X,b.Right-Width,distance,ref x);
                }
                if (raw.X <= b.Right+distance && raw.X+Width >= b.Left-distance)
                {
                    Consider(raw.Y,b.Top-Height,distance,ref y);
                    Consider(raw.Y,b.Bottom,distance,ref y);
                    Consider(raw.Y,b.Top,distance,ref y);
                    Consider(raw.Y,b.Bottom-Height,distance,ref y);
                }
            }
            if (!snapX.HasValue || Math.Abs(raw.X-snapX.Value)>distance+4) snapX=x;
            if (!snapY.HasValue || Math.Abs(raw.Y-snapY.Value)>distance+4) snapY=y;
            var pt = new Point(snapX ?? raw.X, snapY ?? raw.Y);
            UpdateSnapGuides(new Rectangle(pt, Size), area);
            return pt;
        }
        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Right)
            {
                menuPoint = e.Location;
                return;
            }
            if (e.Button == MouseButtons.Middle)
            {
                Safe(ResetView);
                return;
            }
            if (e.Button == MouseButtons.Left)
            {
                snapX = snapY = null;
                grip = e.Location;
                resizeEdge = HitEdge(grip);
                dragOrigin = PointToScreen(grip);
                dragBounds = Bounds;
                panOrigin = contentPan;
                moving = Capture = true;
            }
        }
        protected override void OnMouseMove(MouseEventArgs e)
        {
            if (moving && Capture)
            {
                if (resizeEdge.IsEmpty)
                {
                    if (lockWindowSize && (ModifierKeys & Keys.Shift) == 0 && contentZoom > 1.0)
                    {
                        contentPan = new PointF(
                            panOrigin.X + (Cursor.Position.X - dragOrigin.X),
                            panOrigin.Y + (Cursor.Position.Y - dragOrigin.Y));
                        ClampPan();
                        Invalidate();
                    }
                    else
                    {
                        ApplyImageBounds(new Rectangle(SnapPosition(new Point(Cursor.Position.X - grip.X, Cursor.Position.Y - grip.Y)), Size));
                    }
                }
                else
                    ResizeFromEdge(Cursor.Position);
            }
            else Cursor = DragCursor(HitEdge(e.Location));
            if ((ModifierKeys & Keys.Alt) != 0) Invalidate();
        }
        protected override void OnMouseUp(MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left && moving)
                Capture = false;
        }
        protected override void OnMouseCaptureChanged(EventArgs e)
        {
            base.OnMouseCaptureChanged(e);
            if (!moving || Capture) return;
            moving = false;
            HideSnapGuides();
            float nextDpi = Editor.GetDpiScale(Location);
            if (!record.Small && !lockWindowSize && Math.Abs(nextDpi - lastPinDpi) > 0.01f && lastPinDpi > 0)
            {
                record.Zoom = Math.Max(.05, Math.Min(8, record.Zoom * (nextDpi / lastPinDpi)));
                lastPinDpi = nextDpi;
                ResizeView();
            }
            else
            {
                lastPinDpi = nextDpi;
            }
            record.Bounds = Bounds;
            if (Bounds != dragBounds) Safe(app.Save);
        }
        protected override void OnMouseDoubleClick(MouseEventArgs e)
        {
            if (e.Button != MouseButtons.Left)
                return;
            if ((ModifierKeys & Keys.Shift) != 0)
                Safe(Thumbnail);
            else
                Close();
        }
        protected override bool ProcessCmdKey(ref Message message, Keys key)
        {
            switch (key)
            {
            case Keys.Left:
            case Keys.Right:
            case Keys.Up:
            case Keys.Down:
                Location = new Point(Left + (key == Keys.Right ? 1 : key == Keys.Left ? -1 : 0),
                                     Top + (key == Keys.Down ? 1 : key == Keys.Up ? -1 : 0));
                record.Bounds = Bounds;
                app.SaveViewSoon();
                return true;
            case Keys.Control | Keys.W:
                Close();
                return true;
            case Keys.Control | Keys.S:
            case Keys.Control | Keys.Shift | Keys.S:
                Safe(delegate {
                    try { SaveFile(frame, (key & Keys.Shift) != 0); }
                    catch (OperationCanceledException) { }
                });
                return true;
            }
            return base.ProcessCmdKey(ref message, key);
        }
        protected override void OnKeyDown(KeyEventArgs e)
        {
            Safe(delegate {
                switch (e.KeyCode)
                {
                case Keys.Escape:
                    Close();
                    break;
                case Keys.Space:
                    Edit();
                    break;
                case Keys.D1:
                    if (frameCount > 1)
                    {
                        SetPlayback(false);
                        NextFrame(-1);
                    }
                    else
                        Rotate(1);
                    break;
                case Keys.D2:
                    if (frameCount > 1)
                    {
                        SetPlayback(false);
                        NextFrame(1);
                    }
                    else
                        Rotate(-1);
                    break;
                case Keys.D3:
                    Flip(true);
                    break;
                case Keys.D4:
                    Flip(false);
                    break;
                case Keys.C:
                    if (e.Control)
                        Clipboard.SetImage(frame);
                    else if (e.Alt)
                        Clipboard.SetText(ColorTranslator.ToHtml(Pixel(PointToClient(Cursor.Position))));
                    break;
                case Keys.Menu:
                    Invalidate();
                    break;
                }
            });
            base.OnKeyDown(e);
        }
        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            app.windows.Remove(record);
            if (!app.stopping)
            {
                record.Closed = true;
                app.state.Pins.Remove(record);
                app.state.Pins.Add(record);
                var closed = app.state.Pins.Where(r => r.Closed).ToList();
                if (closed.Count > 30)
                    app.state.Pins.Remove(closed[0]);
                Safe(delegate {
                    app.Save();
                    app.Sweep();
                });
            }
            base.OnFormClosed(e);
        }
        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (guideX != null) guideX.Dispose();
                if (guideY != null) guideY.Dispose();
                zoomHint.Dispose();
                animation.Dispose();
                if (frame != null)
                    frame.Dispose();
                if (image != null)
                    image.Dispose();
                if (source != null)
                    source.Dispose();
                if (ContextMenuStrip != null)
                    ContextMenuStrip.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
