using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Linq;
using System.Runtime.InteropServices;

public sealed partial class MoonScreenPin
{
    enum Tool
    {
        Select,
        Rectangle,
        Ellipse,
        Line,
        Polyline,
        Arrow,
        Pen,
        Marker,
        Text,
        Number,
        Mosaic,
        Blur,
        Erase
    }
    sealed class Stroke
    {
        internal Tool Kind;
        internal Color Color;
        internal int Width;
        internal int Number;
        internal string Text;
        internal readonly List<Point> Points = new List<Point>();
        internal Rectangle Clip;
        internal Rectangle Bounds()
        {
            if (Points.Count == 0) return Rectangle.Empty;
            if (Kind == Tool.Number)
            {
                int r = Math.Max(11, 8 + Width * 2);
                return new Rectangle(Points[0].X - r, Points[0].Y - r, r * 2, r * 2);
            }
            if (Kind == Tool.Text)
            {
                int h = 14 + Width * 2;
                int w = Math.Max(24, (Text ?? "").Length * (h * 2 / 3));
                return new Rectangle(Points[0].X, Points[0].Y, w, h);
            }
            int minX = int.MaxValue, minY = int.MaxValue, maxX = int.MinValue, maxY = int.MinValue;
            foreach (var p in Points)
            {
                if (p.X < minX) minX = p.X;
                if (p.Y < minY) minY = p.Y;
                if (p.X > maxX) maxX = p.X;
                if (p.Y > maxY) maxY = p.Y;
            }
            int pad = Math.Max(4, Width);
            return Rectangle.FromLTRB(minX - pad, minY - pad, maxX + pad + 1, maxY + pad + 1);
        }
        internal void Offset(int dx, int dy)
        {
            for (int i = 0; i < Points.Count; i++)
                Points[i] = new Point(Points[i].X + dx, Points[i].Y + dy);
        }
        internal void Draw(Bitmap surface, Bitmap original)
        {
            Point a = Points[0], b = Points[Points.Count - 1];
            Rectangle r = Rectangle.FromLTRB(Math.Min(a.X, b.X), Math.Min(a.Y, b.Y),
                                             Math.Max(a.X, b.X) + 1, Math.Max(a.Y, b.Y) + 1);
            Rectangle edit = Rectangle.Intersect(Clip, r);
            if ((edit.Width <= 0 || edit.Height <= 0) &&
                (Kind == Tool.Blur || Kind == Tool.Mosaic || Kind == Tool.Erase))
                return;
            if (Kind == Tool.Blur)
            {
                BlurArea(surface, edit, BlurRadius);
                return;
            }
            if (Kind == Tool.Erase)
            {
                using (var g = Graphics.FromImage(surface))
                {
                    g.CompositingMode = CompositingMode.SourceCopy;
                    g.DrawImage(original, edit, edit, GraphicsUnit.Pixel);
                }
                return;
            }
            if (Kind != Tool.Mosaic)
            {
                using (var g = Graphics.FromImage(surface)) DrawShape(g, a, b, r);
                return;
            }
            MosaicArea(surface, edit, Math.Max(6, Width * 3));
        }
        static void MosaicArea(Bitmap surface, Rectangle edit, int step)
        {
            if (edit.Width <= 0 || edit.Height <= 0) return;
            int columns = (edit.Width + step - 1) / step, rows = (edit.Height + step - 1) / step;
            using (var blocks = new Bitmap(columns, rows))
            using (var g = Graphics.FromImage(surface))
            {
                using (var target = Graphics.FromImage(blocks))
                {
                    target.InterpolationMode = InterpolationMode.NearestNeighbor;
                    target.PixelOffsetMode = PixelOffsetMode.Half;
                    target.DrawImage(surface, new Rectangle(0, 0, columns, rows),
                        new Rectangle(edit.X - step / 2, edit.Y - step / 2, columns * step, rows * step),
                        GraphicsUnit.Pixel);
                }
                g.SetClip(edit, CombineMode.Intersect);
                g.InterpolationMode = InterpolationMode.NearestNeighbor;
                g.PixelOffsetMode = PixelOffsetMode.Half;
                g.DrawImage(blocks, new Rectangle(edit.X, edit.Y, columns * step, rows * step),
                            new Rectangle(Point.Empty, blocks.Size), GraphicsUnit.Pixel);
            }
        }
        internal void Preview(Graphics g, Point pointer, Bitmap canvas)
        {
            Point a = Points[0], b = Points[Points.Count - 1];
            Rectangle r = Rectangle.FromLTRB(Math.Min(a.X,b.X), Math.Min(a.Y,b.Y),
                Math.Max(a.X,b.X)+1, Math.Max(a.Y,b.Y)+1);
            var state = g.Save();
            try
            {
                g.SetClip(Clip, CombineMode.Intersect);
                if (Kind == Tool.Blur || Kind == Tool.Mosaic)
                {
                    var edit = Rectangle.Intersect(Clip, r);
                    if (edit.Width <= 0 || edit.Height <= 0) return;
                    DrawEffectPreview(g, canvas, edit);
                }
                else if (Kind == Tool.Erase)
                    g.DrawRectangle(Pens.DeepSkyBlue, r.X, r.Y, r.Width-1, r.Height-1);
                else
                {
                    DrawShape(g, a, b, r);
                    if (Kind == Tool.Polyline)
                        using (var pen = new Pen(Color, Width)) g.DrawLine(pen,b,pointer);
                }
            }
            finally { g.Restore(state); }
        }
        void DrawShape(Graphics g, Point a, Point b, Rectangle r)
        {
            using (var pen = new Pen(Kind == Tool.Marker ? System.Drawing.Color.FromArgb(85, Color) : Color,
                                  Kind == Tool.Marker ? Width * 4 : Width))
            {
                g.SetClip(Clip, CombineMode.Intersect);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                pen.LineJoin = LineJoin.Round;
                pen.StartCap = pen.EndCap = LineCap.Round;
                switch (Kind)
                {
                case Tool.Rectangle:
                    g.DrawRectangle(pen, r.X, r.Y, r.Width - 1, r.Height - 1);
                    break;
                case Tool.Ellipse:
                    g.DrawEllipse(pen, r);
                    break;
                case Tool.Arrow:
                    using (var cap = new AdjustableArrowCap(4, 5))
                    {
                        pen.CustomEndCap = cap;
                        g.DrawLine(pen, a, b);
                    }
                    break;
                case Tool.Line:
                    g.DrawLine(pen, a, b);
                    break;
                case Tool.Text:
                    using (var font = new Font("Microsoft YaHei UI", 10 + Width * 2,
                                               GraphicsUnit.Pixel)) using (var brush =
                                                                               new SolidBrush(Color))
                        g.DrawString(Text, font, brush, a);
                    break;
                case Tool.Number:
                    int nr = Math.Max(11, 8 + Width * 2);
                    var nb = new RectangleF(a.X - nr, a.Y - nr, nr * 2f, nr * 2f);
                    using (var fill = new SolidBrush(Color))
                    using (var ring = new Pen(System.Drawing.Color.White, 1.5f))
                    using (var nf = new Font("Microsoft YaHei UI", Math.Max(10f, nr * 1.15f), FontStyle.Bold, GraphicsUnit.Pixel))
                    using (var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
                    {
                        g.FillEllipse(fill, nb);
                        g.DrawEllipse(ring, nb);
                        g.DrawString(Number.ToString(), nf, Brushes.White, nb, sf);
                    }
                    break;
                default:
                    if (Points.Count > 1)
                        g.DrawLines(pen, Points.ToArray());
                    else
                        using (var brush = new SolidBrush(pen.Color))
                            g.FillEllipse(brush, a.X - Width / 2, a.Y - Width / 2, Width, Width);
                    break;
                }
            }
        }
        void DrawEffectPreview(Graphics g, Bitmap canvas, Rectangle edit)
        {
            if (Kind == Tool.Mosaic)
            {
                // One sample per block, including the partial blocks at the right and bottom edges.
                int step = Math.Max(6, Width * 3);
                int columns = (edit.Width + step - 1) / step, rows = (edit.Height + step - 1) / step;
                using (var blocks = new Bitmap(columns, rows))
                {
                    using (var target = Graphics.FromImage(blocks))
                    {
                        target.InterpolationMode = InterpolationMode.NearestNeighbor;
                        target.PixelOffsetMode = PixelOffsetMode.Half;
                        target.DrawImage(canvas, new Rectangle(0, 0, columns, rows),
                            new Rectangle(edit.X - step / 2, edit.Y - step / 2, columns * step, rows * step),
                            GraphicsUnit.Pixel);
                    }
                    g.SetClip(edit, CombineMode.Intersect);
                    g.InterpolationMode = InterpolationMode.NearestNeighbor;
                    g.PixelOffsetMode = PixelOffsetMode.Half;
                    g.DrawImage(blocks, new Rectangle(edit.X, edit.Y, columns * step, rows * step),
                                new Rectangle(Point.Empty, blocks.Size), GraphicsUnit.Pixel);
                }
                return;
            }

            // Bound the Gaussian convolution while dragging. Output always uses the full-size canvas.
            double ratio = Math.Min(1, 180.0 / Math.Max(edit.Width, edit.Height));
            var size = new Size(Math.Max(1, (int)Math.Round(edit.Width * ratio)),
                                Math.Max(1, (int)Math.Round(edit.Height * ratio)));
            using (var sample = ratio == 1 ? canvas.Clone(edit, PixelFormat.Format32bppArgb)
                                           : new Bitmap(size.Width, size.Height))
            {
                var bounds = new Rectangle(Point.Empty, size);
                if (ratio < 1)
                    using (var target = Graphics.FromImage(sample))
                    {
                        target.InterpolationMode = InterpolationMode.HighQualityBilinear;
                        target.DrawImage(canvas, bounds, edit, GraphicsUnit.Pixel);
                    }
                BlurArea(sample, bounds, Math.Max(1, (int)Math.Round(BlurRadius * ratio)));
                g.InterpolationMode = InterpolationMode.Bilinear;
                g.DrawImage(sample, edit, bounds, GraphicsUnit.Pixel);
            }
        }
        int BlurRadius { get { return Math.Min(18, Math.Max(3, Width * 2)); } }
        static void BoxLines(byte[] src, byte[] dst, int length, int count, int step, int pitch, int radius)
        {
            int window = radius*2+1;
            for (int line=0; line<count; line++)
            {
                int start=line*pitch;
                for (int channel=0;channel<4;channel++)
                {
                    int sum=0, first=start+channel;
                    for (int k=-radius;k<=radius;k++)
                        sum+=src[first+Math.Max(0,Math.Min(length-1,k))*step];
                    for(int i=0;i<length;i++)
                    {
                        dst[first+i*step]=(byte)((sum+window/2)/window);
                        sum+=src[first+Math.Min(length-1,i+radius+1)*step]
                            -src[first+Math.Max(0,i-radius)*step];
                    }
                }
            }
        }
        static void BlurArea(Bitmap bitmap, Rectangle r, int radius)
        {
            int w = r.Width, h = r.Height;
            // Three box convolutions approximate the Gaussian. Sliding sums make the
            // cost per pixel independent of the brush radius.
            double sigma = radius / 2.0;
            int lower = (int)Math.Floor(Math.Sqrt(4*sigma*sigma+1));
            if (lower % 2 == 0) lower--;
            lower = Math.Max(1, lower);
            int narrowPasses = (int)Math.Round((12*sigma*sigma-3*lower*lower-12*lower-9)/(-4.0*lower-4));
            var data = bitmap.LockBits(r, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
            try
            {
                var src = new byte[checked(w * h * 4)];
                var tmp = new byte[src.Length];
                for (int y = 0; y < h; y++)
                    Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), src, y * w * 4, w * 4);
                for(int pass=0;pass<3;pass++)
                {
                    int rBox = pass < narrowPasses ? lower/2 : lower/2+1;
                    if (rBox == 0) continue;
                    BoxLines(src,tmp,w,h,4,w*4,rBox);
                    BoxLines(tmp,src,h,w,w*4,4,rBox);
                }
                for (int y = 0; y < h; y++)
                    Marshal.Copy(src, y * w * 4, IntPtr.Add(data.Scan0, y * data.Stride), w * 4);
            }
            finally
            {
                bitmap.UnlockBits(data);
            }
        }
    }
}
