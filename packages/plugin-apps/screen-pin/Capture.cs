using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Automation;
using System.Windows.Forms;

public sealed partial class MoonScreenPin
{
    delegate bool EnumWindow(IntPtr hwnd, IntPtr arg);
    [DllImport("user32.dll")]
    static extern bool EnumWindows(EnumWindow callback, IntPtr arg);
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")]
    static extern bool IsIconic(IntPtr h);
    [StructLayout(LayoutKind.Sequential)]
    struct NativeRect
    {
        public int Left, Top, Right, Bottom;
    }
    [DllImport("user32.dll")]
    static extern bool GetWindowRect(IntPtr hwnd, out NativeRect rect);
    [DllImport("dwmapi.dll")]
    static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out NativeRect rect, int size);
    [DllImport("dwmapi.dll")]
    static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);
    static bool TryGetWindowBounds(IntPtr hwnd, out Rectangle bounds)
    {
        bounds = Rectangle.Empty;
        int cloaked = 0;
        if (DwmGetWindowAttribute(hwnd, 14, out cloaked, Marshal.SizeOf(typeof(int))) == 0 && cloaked != 0)
            return false;
        NativeRect r;
        if (DwmGetWindowAttribute(hwnd, 9, out r, Marshal.SizeOf(typeof(NativeRect))) != 0 &&
            !GetWindowRect(hwnd, out r))
            return false;
        if (r.Right <= r.Left || r.Bottom <= r.Top)
            return false;
        bounds = Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
        return true;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct CursorInfo
    {
        public int Size, Flags;
        public IntPtr Handle;
        public Point Position;
    }
    [DllImport("user32.dll")]
    static extern bool GetCursorInfo(ref CursorInfo info);
    [StructLayout(LayoutKind.Sequential)]
    struct IconInfo
    {
        public bool Icon;
        public int X, Y;
        public IntPtr Mask, Color;
    }
    [DllImport("user32.dll")]
    static extern bool GetIconInfo(IntPtr icon, out IconInfo info);
    [DllImport("gdi32.dll")]
    static extern bool DeleteObject(IntPtr obj);
    [DllImport("user32.dll")]
    static extern bool DrawIconEx(IntPtr dc, int x, int y, IntPtr icon, int w, int h, int step,
                                  IntPtr brush, int flags);
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr h, out uint process);
    [DllImport("kernel32.dll")]
    static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr hwnd, ref Point p);
    [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr hwnd, Point p, uint skip);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
    static uint appThread;
    sealed class Target
    {
        internal IntPtr Handle;
        internal Rectangle Bounds;
        internal Rectangle Hit(Point p, bool controls)
        {
            uint pid;
            if (!controls || GetWindowThreadProcessId(Handle, out pid) == appThread)
                return Bounds;
            Rectangle hit = Bounds;
            try
            {
                // Hit-test below the frozen overlay. Native child windows remain addressable
                // even when their parent exposes no UI Automation descendants.
                IntPtr hwnd = Handle;
                for (int i=0;i<24;i++)
                {
                    Point local = p;
                    if (!ScreenToClient(hwnd,ref local)) break;
                    IntPtr child = ChildWindowFromPointEx(hwnd,local,7);
                    NativeRect bounds;
                    if (child == IntPtr.Zero || child == hwnd || !GetWindowRect(child,out bounds)) break;
                    var rect = Rectangle.Intersect(hit,Rectangle.FromLTRB(bounds.Left,bounds.Top,bounds.Right,bounds.Bottom));
                    if (!rect.Contains(p)) break;
                    hit = rect;
                    hwnd = child;
                }
                var node = AutomationElement.FromHandle(hwnd);
                var walker = TreeWalker.ControlViewWalker;
                for (int depth = 0; node != null && depth < 20; depth++)
                {
                    AutomationElement found = null;
                    for (var child = walker.GetFirstChild(node); child != null;
                         child = walker.GetNextSibling(child))
                    {
                        var b = child.Current.BoundingRectangle;
                        if (!b.IsEmpty && b.Contains(p.X, p.Y))
                        {
                            found = child;
                            hit =
                                Rectangle.Intersect(hit, Rectangle.FromLTRB((int)b.Left, (int)b.Top,
                                                                            (int)Math.Ceiling(b.Right),
                                                                            (int)Math.Ceiling(b.Bottom)));
                            break;
                        }
                    }
                    node = found;
                }
            }
            catch (Exception)
            {
                return hit;
            }
            return hit.Width > 0 && hit.Height > 0 ? hit : Bounds;
        }
    }
    void CaptureDesktop(Rectangle initial)
    {
        appThread = GetCurrentThreadId();
        Rectangle b = SystemInformation.VirtualScreen;
        var image = new Bitmap(b.Width, b.Height, System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
        try
        {
            using (var g = Graphics.FromImage(image))
            {
                g.CopyFromScreen(b.Location, Point.Empty, b.Size);
                var cur = new CursorInfo { Size = Marshal.SizeOf(typeof(CursorInfo)) };
                IconInfo icon;
                if (state.WithCursor && GetCursorInfo(ref cur) && cur.Flags == 1 &&
                    GetIconInfo(cur.Handle, out icon))
                {
                    IntPtr dc = g.GetHdc();
                    try
                    {
                        DrawIconEx(dc, cur.Position.X - b.X - icon.X, cur.Position.Y - b.Y - icon.Y,
                                   cur.Handle, 0, 0, 0, IntPtr.Zero, 3);
                    }
                    finally
                    {
                        g.ReleaseHdc(dc);
                        DeleteObject(icon.Mask);
                        if (icon.Color != IntPtr.Zero)
                            DeleteObject(icon.Color);
                    }
                }
            }
            if (!initial.IsEmpty)
                initial.Offset(-b.X, -b.Y);
            var next = new Editor(this, b, image,
                                  Rectangle.Intersect(initial, new Rectangle(Point.Empty, b.Size)),
                                  null, null);
            OpenEditor(next);
            System.Threading.ThreadPool.QueueUserWorkItem(delegate {
                var targets = new List<Target>();
                EnumWindows(delegate(IntPtr h, IntPtr arg) {
                    Rectangle winBounds;
                    if (IsWindowVisible(h) && !IsIconic(h) && TryGetWindowBounds(h, out winBounds))
                        targets.Add(new Target { Handle = h, Bounds = winBounds });
                    return true;
                }, IntPtr.Zero);
                try
                {
                    if (!next.IsDisposed)
                        next.BeginInvoke((Action)delegate {
                            if (!next.IsDisposed)
                                next.SetTargets(targets);
                        });
                }
                catch (InvalidOperationException)
                {
                }
            });
        }
        catch
        {
            image.Dispose();
            throw;
        }
    }
    void OpenEditor(Editor next)
    {
        editor = next;
        next.FormClosed += delegate
        {
            if (editor == next)
                editor = null;
        };
        try
        {
            next.Show();
            if (!SetForegroundWindow(next.Handle))
            {
                uint process;
                uint caller=GetCurrentThreadId(), foreground=GetWindowThreadProcessId(GetForegroundWindow(),out process);
                if (foreground != 0 && foreground != caller && AttachThreadInput(caller,foreground,true))
                {
                    try { SetForegroundWindow(next.Handle); next.Activate(); }
                    finally { AttachThreadInput(caller,foreground,false); }
                }
            }
        }
        catch
        {
            editor = null;
            next.Dispose();
            throw;
        }
    }
    void Output(Editor source, Bitmap image, Rectangle position, string mode, PinRecord editing,
                bool fromDesktop)
    {
        if (mode == "copy")
            Clipboard.SetImage(image);
        if (mode == "save" || mode == "quick")
            SaveFile(image, mode == "quick");
        bool delivered = mode == "copy" || mode == "save" || mode == "quick";
        var warnings = new System.Collections.Generic.List<string>();
        try
        {
            string id = Store(image);
            if (mode == "pin")
                AddPin(id, position);
            if (mode == "apply")
            {
                var pin = windows[editing];
                string previous = editing.ImageId;
                bool mirrorX = editing.MirrorX, mirrorY = editing.MirrorY;
                int rotation = editing.Rotation;
                try
                {
                    editing.ImageId = id;
                    editing.MirrorX = editing.MirrorY = false;
                    editing.Rotation = 0;
                    pin.Reload();
                    pin.ResizeView();
                }
                catch
                {
                    editing.ImageId = previous;
                    editing.MirrorX = mirrorX;
                    editing.MirrorY = mirrorY;
                    editing.Rotation = rotation;
                    pin.Reload();
                    pin.ResizeView();
                    throw;
                }
            }
            delivered = true;
            Remember(id);
            if (fromDesktop)
                state.LastRegion = position;
            Save();
        }
        catch (Exception ex)
        {
            if (!delivered) throw;
            warnings.Add("历史或布局保存失败：" + ex.Message);
        }
        finally { Sweep(); }
        if (state.AutoSave && mode != "quick")
        {
            try { SaveFile(image, true); }
            catch (Exception ex) { warnings.Add("自动保存失败：" + ex.Message); }
        }
        source.Close();
        if (warnings.Count > 0)
        {
            string success = mode == "copy" ? "已复制到剪贴板。" :
                mode == "save" || mode == "quick" ? "文件已保存。" : "贴图已更新。";
            MessageBox.Show(success + Environment.NewLine + String.Join(Environment.NewLine, warnings),
                            "Moon · 截图贴图", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }
}
