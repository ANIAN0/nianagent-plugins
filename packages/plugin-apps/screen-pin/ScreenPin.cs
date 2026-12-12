using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using System.Runtime.Serialization;

public class PinRecord
{
    public string ImageId, Group;
    public Rectangle Bounds;
    public double Opacity = 1, Zoom = 1;
    public bool Through, Small, Closed;
    public int Rotation;
    public bool MirrorX, MirrorY;
}
public class PinSession
{
    public List<PinRecord> Pins = new List<PinRecord>();
    public List<string> History = new List<string>();
    public string Group = "默认";
    public bool Hidden, AutoSave, WithCursor;
    public Rectangle LastRegion;
}

public sealed partial class MoonScreenPin : NativeWindow
{
    [DllImport("user32.dll")]
    static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")]
    static extern bool PostMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")]
    internal static extern bool SetForegroundWindow(IntPtr h);
    readonly Dictionary<PinRecord, Pin> windows = new Dictionary<PinRecord, Pin>();
    readonly string root =
        Path.Combine(Environment.GetEnvironmentVariable("MOON_SCREEN_PIN_DATA"), "screen-pin");
    PinSession state = new PinSession();
    Editor editor;
    bool stopping;
    readonly Timer delay = new Timer();
    readonly Timer viewSave = new Timer { Interval = 250 };
    void SaveViewSoon()
    {
        viewSave.Stop();
        viewSave.Start();
    }
    internal static void Error(Exception ex)
    {
        MessageBox.Show(ex.Message, "Moon · 截图贴图", MessageBoxButtons.OK, MessageBoxIcon.Warning,
                        MessageBoxDefaultButton.Button1, MessageBoxOptions.DefaultDesktopOnly);
    }
    [STAThread]
    public static void Main(string[] args)
    {
        try
        {
            Run();
        }
        catch (Exception ex)
        {
            Console.WriteLine("START_FAILED " + Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(ex.Message)));
            Console.Out.Flush();
            Environment.Exit(1);
        }
    }
    public static void Run()
    {
        if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero)
            throw new InvalidOperationException("无法启用逐显示器 DPI 感知。");
        var app = new MoonScreenPin();
        app.CreateHandle(new CreateParams { Parent = new IntPtr(-3) });
        var handle = app.Handle;
        try
        {
            var watcher = new System.Threading.Thread(delegate() {
                string line;
                while ((line = Console.In.ReadLine()) != null)
                {
                    if (line.StartsWith("ACTION "))
                    {
                        int action;
                        if (int.TryParse(line.Substring(7).Trim(), out action) && action >= 1 && action <= 4)
                            PostMessage(handle, 0x8002, new IntPtr(action), IntPtr.Zero);
                    }
                }
                PostMessage(handle, 0x8001, IntPtr.Zero, IntPtr.Zero);
            });
            watcher.IsBackground = true;
            watcher.Start();
            int desktopPid;
            if (int.TryParse(Environment.GetEnvironmentVariable("MOON_DESKTOP_PID"), out desktopPid))
            {
                var pipeWatcher = new System.Threading.Thread(delegate() {
                    try
                    {
                        using (var pipe = new NamedPipeServerStream("moon-screen-pin-" + desktopPid, PipeDirection.In, 1))
                        {
                            while (!app.stopping)
                            {
                                pipe.WaitForConnection();
                                int action = pipe.ReadByte();
                                pipe.Disconnect();
                                if (action >= 1 && action <= 4)
                                    PostMessage(handle, 0x8002, new IntPtr(action), IntPtr.Zero);
                            }
                        }
                    }
                    catch (IOException) { /* Host stdin remains available. */ }
                    catch (UnauthorizedAccessException) { }
                });
                pipeWatcher.IsBackground = true;
                pipeWatcher.Start();
            }
            app.viewSave.Tick += delegate { Safe(app.Save); };
            app.LoadSession();
            Editor.Warmup();
            Console.WriteLine("READY");
            Console.Out.Flush();
            app.ApplyGroup();
            Application.Run();
        }
        finally
        {
            if (app.viewSave.Enabled) Safe(app.Save);
            app.viewSave.Dispose();
            app.stopping = true;
            app.delay.Dispose();
            if (app.editor != null)
                app.editor.Close();
            foreach (var pin in app.windows.Values.ToArray())
                pin.Close();
            app.DestroyHandle();
        }
    }
    protected override void WndProc(ref Message m)
    {
        try
        {
            if (m.Msg == 0x8001)
            {
                if (viewSave.Enabled) Safe(Save);
                stopping = true;
                Application.ExitThread();
            }
            if (m.Msg == 0x8002 && editor == null && !stopping)
            {
                switch (m.WParam.ToInt32())
                {
                case 1:
                    delay.Stop();
                    CaptureDesktop(Rectangle.Empty);
                    break;
                case 2:
                    Paste();
                    break;
                case 3:
                    state.Hidden = !state.Hidden;
                    ApplyGroup();
                    Save();
                    break;
                case 4:
                    foreach (var p in windows.Values.ToArray())
                        p.PassThrough(false);
                    foreach (var r in state.Pins)
                        r.Through = false;
                    Save();
                    break;
                }
            }
        }
        catch (Exception ex)
        {
            Error(ex);
        }
        base.WndProc(ref m);
    }
    string SessionPath
    {
        get {
            return Path.Combine(root, "session.xml");
        }
    }
    string Asset(string id)
    {
        return Path.Combine(root, Guid.ParseExact(id, "N").ToString("N") + ".image");
    }
    void LoadSession()
    {
        Directory.CreateDirectory(root);
        if (File.Exists(SessionPath))
            try
            {
                using (var f = File.OpenRead(SessionPath)) state = ReadSession(f);
            }
            catch (Exception)
            {
                if (!File.Exists(SessionPath + ".bak"))
                    throw;
                using (var f = File.OpenRead(SessionPath + ".bak")) state = ReadSession(f);
            }
        delay.Tick += delegate
        {
            delay.Stop();
            if (editor == null)
                Safe(delegate { CaptureDesktop(Rectangle.Empty); });
        };
    }
    void Save()
    {
        viewSave.Stop();
        if (stopping)
            return;
        string tmp = SessionPath + ".tmp";
        using (var f = File.Create(tmp))
            WriteSession(f, state);
        if (File.Exists(SessionPath))
            File.Replace(tmp, SessionPath, SessionPath + ".bak");
        else
            File.Move(tmp, SessionPath);
    }
    void Sweep()
    {
        var used = new HashSet<string>(state.History.Concat(state.Pins.Select(p => p.ImageId)));
        if (File.Exists(SessionPath + ".bak"))
        {
            try
            {
                using (var file = File.OpenRead(SessionPath + ".bak"))
                    used.UnionWith(ImageIds(ReadSession(file)));
            }
            catch (SerializationException)
            {
                return;
            }
            catch (InvalidDataException)
            {
                return;
            }
        }
        foreach (string file in Directory.GetFiles(root, "*.image"))
        {
            string id = Path.GetFileNameWithoutExtension(file);
            Guid key;
            if (Guid.TryParseExact(id, "N", out key) && !used.Contains(id))
                File.Delete(file);
        }
    }
    string Store(Image image)
    {
        string id = Guid.NewGuid().ToString("N");
        if (image.FrameDimensionsList.Length > 0 && image.RawFormat.Guid == ImageFormat.Gif.Guid)
            image.Save(Asset(id), ImageFormat.Gif);
        else
            image.Save(Asset(id), ImageFormat.Png);
        return id;
    }
    void Remember(string id)
    {
        state.History.Remove(id);
        state.History.Insert(0, id);
        if (state.History.Count > 30)
            state.History.RemoveRange(30, state.History.Count - 30);
    }
    void ApplyGroup()
    {
        foreach (var r in state.Pins.Where(r => !r.Closed).ToArray())
        {
            Pin p;
            bool visible = !state.Hidden && r.Group == state.Group;
            if (!windows.TryGetValue(r, out p))
            {
                if (!visible)
                    continue;
                try
                {
                    p = new Pin(this, r);
                    windows.Add(r, p);
                }
                catch (Exception ex)
                {
                    Console.Error.WriteLine(ex.Message);
                    continue;
                }
            }
            if (visible && !p.Visible)
                p.Show();
            else if (!visible)
                p.Hide();
        }
    }
    void OpenPin(PinRecord record)
    {
        var pin = new Pin(this, record);
        try
        {
            pin.Show();
            windows.Add(record, pin);
        }
        catch
        {
            pin.Dispose();
            throw;
        }
    }
    void AddPin(string id, Rectangle bounds, double zoom = 1)
    {
        var record = new PinRecord { ImageId = id, Bounds = bounds, Group = state.Group, Zoom = zoom };
        OpenPin(record);
        state.Pins.Add(record);
        state.Hidden = false;
        ApplyGroup();
    }
    void Paste()
    {
        var clipboard = Clipboard.GetDataObject();
        if (clipboard == null)
        {
            PasteFallback();
            return;
        }
        // Some applications expose an animated image as GIF as well as a flattened DIB.
        foreach (var format in new[] { "image/gif", "GIF", "PNG", "image/png" })
        {
            if (!clipboard.GetDataPresent(format, false))
                continue;
            object data = clipboard.GetData(format, false);
            var stream = data as Stream;
            if (stream == null && data is byte[])
                stream = new MemoryStream((byte[])data);
            if (stream == null)
                continue;
            using (stream)
            {
                if (stream.CanSeek)
                    stream.Position = 0;
                using (var image = Image.FromStream(stream))
                {
                    PasteImage(image);
                    return;
                }
            }
        }
        using (var image = Clipboard.GetImage())
        {
            if (image != null)
            {
                PasteImage(image);
                return;
            }
        }
        PasteFallback();
    }
    void RestoreLast()
    {
        var record = state.Pins.Last(p => p.Closed);
        OpenPin(record);
        record.Closed = false;
        state.Group = record.Group;
        state.Hidden = false;
        ApplyGroup();
        Save();
    }
    void PasteFallback()
    {
        if (state.Pins.Any(p => p.Closed))
            RestoreLast();
        else
            MessageBox.Show("剪贴板中没有图片。", "Moon · 贴图");
    }
    void PasteImage(Image image)
    {

        var area = Screen.FromPoint(Cursor.Position).WorkingArea;
        double zoom =
            Math.Min(1, Math.Min((double)area.Width / image.Width, (double)area.Height / image.Height));
        string id = Store(image);
        var b = new Rectangle(area.Location, new Size(Math.Max(1, (int)(image.Width * zoom)),
                                                      Math.Max(1, (int)(image.Height * zoom))));
        b.Offset((area.Width - b.Width) / 2, (area.Height - b.Height) / 2);
        AddPin(id, b, zoom);
        Save();
    }
    internal static void Safe(Action action)
    {
        try
        {
            action();
        }
        catch (Exception ex)
        {
            Error(ex);
        }
    }
    static ToolStripMenuItem Item(ToolStripItemCollection items, string label, Action action)
    {
        var item = new ToolStripMenuItem(label);
        items.Add(item);
        item.Click += delegate
        {
            Safe(action);
        };
        return item;
    }
    static string Prompt(string title, string initial)
    {
        using (var f =
                   new Form {
                       Text = title, StartPosition = FormStartPosition.CenterScreen, TopMost = true,
                       FormBorderStyle = FormBorderStyle.FixedDialog, MinimizeBox = false,
                       MaximizeBox = false, ClientSize = new Size(300, 76)
                   }) using (var input = new TextBox { Left = 10, Top = 10, Width = 280,
                                                       Text = initial }) using (var ok = new Button {
            Text = "确定", Left = 214, Top = 40, DialogResult = DialogResult.OK
        })
        {
            f.Controls.Add(input);
            f.Controls.Add(ok);
            f.AcceptButton = ok;
            return f.ShowDialog() == DialogResult.OK ? input.Text.Trim() : null;
        }
    }
    void Manage(ToolStripItemCollection menu, PinRecord current)
    {
        var groups = new ToolStripMenuItem("贴图分组");
        menu.Add(groups);
        foreach (string group in state.Pins.Select(p => p.Group)
                     .Concat(new[] { state.Group, "默认" })
                     .Distinct())
        {
            string g = group;
            Item(groups.DropDownItems, g, delegate {
                state.Group = g;
                state.Hidden = false;
                ApplyGroup();
                Save();
            }).Checked = g == state.Group;
        }
        Item(groups.DropDownItems, current == null ? "新建分组" : "移至分组…", delegate {
            string g = Prompt("分组名称", state.Group);
            if (String.IsNullOrWhiteSpace(g))
                return;
            if (current != null)
                current.Group = g;
            state.Group = g;
            ApplyGroup();
            Save();
        });
        Item(menu, "恢复最近关闭的贴图", RestoreLast).Enabled = state.Pins.Any(p => p.Closed);
        Item(menu, "导出贴图与历史备份…", ExportBackup);
        Item(menu, "从备份合并恢复…", ImportBackup);
        Item(menu, "清空截图历史与已关闭贴图…", delegate {
            if (MessageBox.Show("清除截图历史和已关闭贴图？打开的贴图会保留。", "清空历史",
                                MessageBoxButtons.OKCancel) != DialogResult.OK)
                return;
            state.History.Clear();
            state.Pins.RemoveAll(r => r.Closed);
            Save();
            if (File.Exists(SessionPath + ".bak"))
                File.Delete(SessionPath + ".bak");
            Sweep();
        });
    }
    static void SaveFile(Image image, bool quick)
    {
        string name = "Moon-" + DateTime.Now.ToString("yyyyMMdd-HHmmss-fff") + "-" +
                      Guid.NewGuid().ToString("N").Substring(0, 6) + ".png";
        if (quick)
        {
            string dir =
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyPictures), "Moon");
            Directory.CreateDirectory(dir);
            image.Save(Path.Combine(dir, name), ImageFormat.Png);
            return;
        }
        using (var d =
                   new SaveFileDialog { Filter = "PNG 图像|*.png", FileName = name, DefaultExt = "png" })
        {
            if (d.ShowDialog() != DialogResult.OK)
                throw new OperationCanceledException();
            image.Save(d.FileName, ImageFormat.Png);
        }
    }
    internal class DesktopForm : Form
    {
        [StructLayout(LayoutKind.Sequential)]
        struct TrackBounds
        {
            public Point Reserved, MaxSize, MaxPosition, MinTrack, MaxTrack;
        }
        protected override void WndProc(ref Message message)
        {
            base.WndProc(ref message);
            if (message.Msg != 0x24 || message.LParam == IntPtr.Zero)
                return;
            var limits = (TrackBounds)Marshal.PtrToStructure(message.LParam, typeof(TrackBounds));
            var desktop = SystemInformation.VirtualScreen;
            limits.MinTrack = new Point(1, 1);
            limits.MaxTrack = this is Pin ? new Point(32760,32760) : new Point(Math.Max(limits.MaxTrack.X, desktop.Width),
                                        Math.Max(limits.MaxTrack.Y, desktop.Height));
            Marshal.StructureToPtr(limits, message.LParam, false);
        }
        public DesktopForm(Rectangle b)
        {
            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            ShowInTaskbar = false;
            TopMost = true;
            DoubleBuffered = true;
            KeyPreview = true;
            Bounds = b;
        }
    }
}
