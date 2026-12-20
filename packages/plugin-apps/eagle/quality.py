"""Read-only JPEG triage. Keep all image data and comparison features local."""
import json
import math
import sys
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageChops, ImageFilter, ImageOps, ImageStat


def detail(gray):
    # Compare high-frequency contrast with broader edges at the same scale.
    fine = ImageChops.difference(gray, gray.filter(ImageFilter.GaussianBlur(1)))
    coarse = ImageChops.difference(gray, gray.filter(ImageFilter.GaussianBlur(3)))
    return round(100 * ImageStat.Stat(fine).mean[0] / (ImageStat.Stat(coarse).mean[0] + 1), 1)


def analyze(row):
    if not row.get("path"):
        return {"error": "missing-or-ambiguous"}
    try:
        with Image.open(row["path"], formats=("JPEG",)) as source:
            if source.width * source.height > 100_000_000:
                return {"error": "oversized"}
            source.draft("RGB", (960, 960))
            source.thumbnail((960, 960), Image.Resampling.LANCZOS)
            photo = ImageOps.exif_transpose(source).convert("RGB")
        gray = photo.convert("L")
        w, h = gray.size
        center = gray.crop((w//5, h//5, w-w//5, h-h//5))
        hist = gray.histogram()
        return {
            "mean": round(ImageStat.Stat(gray).mean[0], 1),
            "center": round(ImageStat.Stat(center).mean[0], 1),
            "darkPct": round(sum(hist[:16])*100/(w*h), 2),
            "brightPct": round(sum(hist[250:])*100/(w*h), 2),
            "detail": detail(center),
            "ratio": w/h,
            "grid": photo.resize((12, 12), Image.Resampling.BOX).tobytes(),
        }
    except (OSError, ValueError, Image.DecompressionBombError, SyntaxError):
        return {"error": "jpeg-decode"}


def similar(a, b):
    if abs(a["ratio"] - b["ratio"]) > 0.08:
        return False
    x, y = a["grid"], b["grid"]
    # Remove a global brightness shift, but keep hue and spatial layout.
    shift = a["mean"] - b["mean"]
    delta = sum(abs(i-j-shift) for i, j in zip(x, y))/len(x)
    contrast = sum(abs(i-a["mean"]) + abs(j-b["mean"]) for i, j in zip(x, y))/(2*len(x))
    return abs(shift) < 45 and delta < min(28, 3 + 0.66*contrast)


def merit(q):
    # Only comparable within a scene. Noise and textured backgrounds can inflate detail.
    return q["detail"] - 0.13*q["darkPct"] - 0.22*q["brightPct"] - max(0, 45-q["center"])*0.14


def process(rows):
    with ThreadPoolExecutor(max_workers=3) as pool:
        metrics = list(pool.map(analyze, rows))
    scenes = []
    for row, q in zip(rows, metrics):
        q["number"] = row["number"]
        q["time"] = row.get("time")
        if "error" in q or not q["time"]:
            continue
        # Complete-link grouping prevents gradual changes from joining unrelated endpoints.
        group = next((g for g in reversed(scenes)
                      if 0 <= q["time"]-g[0]["time"] <= 60000
                      and all(similar(q, other) for other in g)), None)
        if group is None:
            scenes.append([q])
        else:
            group.append(q)
    for group in scenes:
        if len(group) < 2:
            continue
        first = group[0]["number"]
        best = max(group, key=merit)["number"]
        for q in group:
            q.update(scene=first, pick=best)
    return [{k:v for k,v in q.items() if k not in ("grid","ratio","time")} for q in metrics]


if __name__ == "__main__":
    print(json.dumps(process(json.load(sys.stdin.buffer))))
