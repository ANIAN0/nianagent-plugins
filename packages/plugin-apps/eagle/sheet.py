import base64
import io
import json
import math
import sys

from PIL import Image, ImageDraw, ImageFont, ImageOps


def render(rows):
    columns = math.ceil(math.sqrt(len(rows)))
    width = min(960, 1200 // columns)
    height = int(width * 0.8)
    canvas = Image.new("RGB", (width * columns, (height + 20) * math.ceil(len(rows) / columns)), "#181818")
    draw = ImageDraw.Draw(canvas)
    font = ImageFont.load_default(size=15)
    missing = []
    for i, row in enumerate(rows):
        x = (i % columns) * width
        y = (i // columns) * (height + 20)
        draw.text((x + 4, y + height), str(row["number"]), font=font, fill="white")
        try:
            if not row["path"]:
                raise ValueError("missing")
            # Eagle may store WebP data under a .png filename.
            with Image.open(row["path"], formats=("WEBP", "JPEG", "PNG")) as source:
                if source.width * source.height > 16000000:
                    raise ValueError("oversized preview")
                preview = ImageOps.exif_transpose(source).convert("RGB")
                preview.thumbnail((width - 2, height), Image.Resampling.LANCZOS)
                canvas.paste(preview, (x + (width-preview.width)//2, y + (height-preview.height)//2))
        except (OSError, ValueError, Image.DecompressionBombError):
            missing.append(row["number"])
    output = io.BytesIO()
    canvas.save(output, "JPEG", quality=88)
    return {"data": base64.b64encode(output.getvalue()).decode("ascii"), "missing": missing}


if __name__ == "__main__":
    print(json.dumps(render(json.load(sys.stdin.buffer))))
