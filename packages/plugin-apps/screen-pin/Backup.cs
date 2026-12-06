using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Windows.Forms;
using System.Xml;
using System.Runtime.Serialization;

public sealed partial class MoonScreenPin
{
    static IEnumerable<string> ImageIds(PinSession session)
    {
        return session.History.Concat(session.Pins.Select(r => r.ImageId)).Distinct();
    }
    static void WriteSession(Stream target, PinSession session)
    {
        new DataContractSerializer(typeof(PinSession)).WriteObject(target, session);
    }
    static PinSession ReadSession(Stream source)
    {
        var settings = new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null,
                                               MaxCharactersInDocument = 8000000 };
        using (var reader = XmlReader.Create(source, settings))
        {
            var session = (PinSession) new DataContractSerializer(typeof(PinSession)).ReadObject(reader);
            if (session == null || session.Pins == null || session.History == null ||
                session.Group == null || session.Pins.Any(pin => pin == null))
                throw new InvalidDataException("贴图会话数据不完整。");
            foreach (string id in ImageIds(session))
            {
                Guid key;
                if (!Guid.TryParseExact(id, "N", out key))
                    throw new InvalidDataException("贴图会话中的图片标识无效。");
            }
            foreach (var pin in session.Pins)
            {
                if (pin.Group == null || pin.Bounds.Width < 1 || pin.Bounds.Height < 1 ||
                    !(pin.Zoom > 0 && pin.Zoom <= 8) || !(pin.Opacity >= .15 && pin.Opacity <= 1) ||
                    pin.Rotation < 0 || pin.Rotation > 3)
                    throw new InvalidDataException("贴图窗口数据无效。");
            }
            return session;
        }
    }
    void ExportBackup()
    {
        using (var dialog =
                   new SaveFileDialog { Filter = "Moon 贴图备份|*.zip",
                                        FileName = "Moon-贴图-" +
                                                   DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".zip" })
        {
            if (dialog.ShowDialog() != DialogResult.OK)
                return;
            string tmp = dialog.FileName + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (var file = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write)) using (
                    var zip = new ZipArchive(file, ZipArchiveMode.Create))
                {
                    using (var data = zip.CreateEntry("session.xml").Open())
                        WriteSession(data, state);
                    foreach (string id in ImageIds(state))
                        using (var data = zip.CreateEntry(id + ".image", CompressionLevel.NoCompression)
                                              .Open()) using (var image = File.OpenRead(Asset(id)))
                            image.CopyTo(data);
                }
                if (File.Exists(dialog.FileName))
                    File.Replace(tmp, dialog.FileName, null);
                else
                    File.Move(tmp, dialog.FileName);
            }
            finally
            {
                if (File.Exists(tmp))
                    File.Delete(tmp);
            }
        }
    }
    void ImportBackup()
    {
        using (var dialog = new OpenFileDialog { Filter = "Moon 贴图备份|*.zip" })
        {
            if (dialog.ShowDialog() != DialogResult.OK)
                return;
            PinSession imported;
            using (var file = File.OpenRead(dialog.FileName)) using (
                var zip = new ZipArchive(file, ZipArchiveMode.Read))
            {
                var entry = zip.GetEntry("session.xml");
                if (entry == null)
                    throw new InvalidDataException("备份缺少会话清单。");
                using (var data = entry.Open()) imported = ReadSession(data);
                var mapped = new Dictionary<string, string>();
                var staged = new List<string>();
                try
                {
                    foreach (string id in ImageIds(imported))
                    {
                        var part = zip.GetEntry(id + ".image");
                        if (part == null)
                            throw new InvalidDataException("备份缺少图片。");
                        using (var data = part.Open()) using (var buffer = new MemoryStream())
                        {
                            const int maxImageBytes = 256 * 1024 * 1024;
                            if (part.Length < 1 || part.Length > maxImageBytes)
                                throw new InvalidDataException("备份中的图片大小无效。");
                            byte[] chunk = new byte[81920];
                            int count;
                            while ((count = data.Read(chunk, 0, chunk.Length)) > 0)
                            {
                                if (buffer.Length + count > maxImageBytes)
                                    throw new InvalidDataException("备份图片超出大小限制。");
                                buffer.Write(chunk, 0, count);
                            }
                            buffer.Position = 0;
                            using (var image = System.Drawing.Image.FromStream(buffer, true, true))
                            {
                                string fresh = Store(image);
                                mapped.Add(id, fresh);
                                staged.Add(fresh);
                            }
                        }
                    }
                    foreach (var pin in imported.Pins)
                        pin.ImageId = mapped[pin.ImageId];
                    var next = new PinSession { Group = imported.Group,
                                                Hidden = false,
                                                AutoSave = state.AutoSave,
                                                WithCursor = state.WithCursor,
                                                LastRegion = imported.LastRegion,
                                                Pins = state.Pins.Concat(imported.Pins).ToList(),
                                                History = imported.History.Select(id => mapped[id])
                                                              .Concat(state.History)
                                                              .Take(30)
                                                              .ToList() };
                    var excessClosed = next.Pins.Where(p => p.Closed).Reverse().Skip(30).ToList();
                    foreach (var closed in excessClosed)
                        next.Pins.Remove(closed);
                    var old = state;
                    state = next;
                    try
                    {
                        Save();
                    }
                    catch
                    {
                        state = old;
                        throw;
                    }
                }
                catch
                {
                    foreach (string fresh in staged)
                        File.Delete(Asset(fresh));
                    throw;
                }
            }
            ApplyGroup();
            Sweep();
        }
    }
}
