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
    // Store writes only PNG and GIF. Check dimensions before allocating a decoded image.
    static long ImagePixels(MemoryStream buffer)
    {
        var bytes = buffer.GetBuffer();
        long width, height;
        if (buffer.Length >= 24 && bytes[0] == 137 && bytes[1] == 'P' && bytes[2] == 'N' && bytes[3] == 'G')
        {
            width = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19];
            height = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23];
        }
        else if (buffer.Length >= 10 && bytes[0] == 'G' && bytes[1] == 'I' && bytes[2] == 'F')
        {
            width = bytes[6] | (bytes[7] << 8);
            height = bytes[8] | (bytes[9] << 8);
        }
        else throw new InvalidDataException("备份图片格式无效。");
        if (width < 1 || height < 1 || width * height > 64000000)
            throw new InvalidDataException("备份图片像素超出限制。");
        return width * height;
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
                const int maxImageBytes = 256 * 1024 * 1024;
                const long maxTotal = 1024L * 1024 * 1024;
                if (zip.Entries.Count > 513 || file.Length > maxTotal + 1024 * 1024)
                    throw new InvalidDataException("备份最多包含 512 张图片，大小上限为 1 GiB。");
                long total = 0;
                foreach (var item in zip.Entries)
                {
                    if (item.Length < 1 || item.Length > maxImageBytes || (total += item.Length) > maxTotal)
                        throw new InvalidDataException("备份解压后的大小超出限制。");
                }
                var entry = zip.GetEntry("session.xml");
                if (entry == null)
                    throw new InvalidDataException("备份缺少会话清单。");
                using (var data = entry.Open()) imported = ReadSession(data);
                if (imported.Pins.Count > 512 || imported.History.Count > 30 ||
                    imported.Pins.Count(pin => !pin.Closed) + state.Pins.Count(pin => !pin.Closed) > 128)
                    throw new InvalidDataException("备份记录过多或合并后打开的贴图超过 128 张。");
                long actual = entry.Length, pixels = 0;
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
                            if (part.Length < 1 || part.Length > maxImageBytes)
                                throw new InvalidDataException("备份中的图片大小无效。");
                            byte[] chunk = new byte[81920];
                            int count;
                            while ((count = data.Read(chunk, 0, chunk.Length)) > 0)
                            {
                                if (buffer.Length + count > part.Length || (actual += count) > maxTotal)
                                    throw new InvalidDataException("备份图片超出大小限制。");
                                buffer.Write(chunk, 0, count);
                            }
                            if (buffer.Length != part.Length)
                                throw new InvalidDataException("备份图片不完整。");
                            long size = ImagePixels(buffer);
                            int copies = Math.Max(1, imported.Pins.Count(pin => !pin.Closed && pin.ImageId == id));
                            pixels += size * copies;
                            if (pixels > 256000000)
                                throw new InvalidDataException("备份图片总像素超出限制。");
                            buffer.Position = 0;
                            using (var image = System.Drawing.Image.FromStream(buffer, true, true))
                            {
                                if ((long)image.Width * image.Height != size)
                                    throw new InvalidDataException("备份图片尺寸不一致。");
                                var dimension = new System.Drawing.Imaging.FrameDimension(image.FrameDimensionsList[0]);
                                int frames = image.GetFrameCount(dimension);
                                if (frames < 1 || frames > 4096 || size * (frames - 1) * copies > 256000000 - pixels)
                                    throw new InvalidDataException("备份动画帧数或总像素超出限制。");
                                pixels += size * (frames - 1) * copies;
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
                    bool previousUnsaved = unsaved || viewSave.Enabled;
                    state = next;
                    try
                    {
                        Save();
                    }
                    catch
                    {
                        state = old;
                        unsaved = previousUnsaved;
                        if (unsaved) SaveViewSoon();
                        throw;
                    }
                }
                catch
                {
                    foreach (string fresh in staged)
                        TryDelete(Asset(fresh));
                    throw;
                }
            }
            ApplyGroup();
            Sweep();
        }
    }
}
