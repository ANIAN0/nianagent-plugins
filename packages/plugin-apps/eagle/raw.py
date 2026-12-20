# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["rawpy==0.25.1", "Pillow==11.3.0"]
# ///
"""RAW diagnostics, independent of JPEG tone curves. No writes to the library."""
import gc
import json
import math
import sys

import numpy as np
import rawpy


def analyze(row):
    with rawpy.imread(row["raw"]) as raw:
        mosaic = raw.raw_image_visible.copy()
        pattern = raw.raw_pattern
        if pattern is None or pattern.shape != (2, 2) or mosaic.ndim != 2:
            raise ValueError("unsupported-cfa")
        h, w = (v // 2 * 2 for v in mosaic.shape)
        # One block contains four neighbouring sensor sites, not a rendered RGB pixel.
        saturated = np.zeros((h//2, w//2), dtype=np.uint8)
        peak = np.zeros_like(saturated, dtype=np.float32)
        levels = raw.camera_white_level_per_channel
        black = raw.black_level_per_channel
        whites = []
        for y, x in np.ndindex(2, 2):
            c = int(pattern[y, x])
            white = levels[c] if levels and levels[c] else raw.white_level
            whites.append(int(white))
            if white <= black[c]:
                raise ValueError("invalid-black-white")
            plane = mosaic[y:h:2, x:w:2].astype(np.float32)
            plane -= black[c]
            plane /= white - black[c]
            saturated += plane >= .99
            np.maximum(peak, plane, out=peak)
        def pct(mask):
            return round(float(mask.mean()) * 100, 4)
        mid = peak[h//10:2*h//5, w//10:2*w//5]
        p50, p99 = np.percentile(peak, [50, 99])
        return dict(black=black, white=whites, anyHot=pct(saturated > 0),
                    allHot=pct(saturated == 4), weak=pct(peak <= 1/1024),
                    centerWeak=pct(mid <= 1/1024), medianPct=round(float(p50)*100, 4),
                    p99Pct=round(float(p99)*100, 4),
                    p99Headroom=round(-math.log2(max(float(p99), 1e-6)), 2) if p99 else None)


def guidance(q):
    # Triage thresholds only. Do not label recoverability as a binary decision.
    if q["weak"] >= 10:
        return "深暗区域较多"
    if q["allHot"] >= 1:
        return "局部高光风险"
    if q["anyHot"] >= 5:
        return "单通道高光预警"
    if (q["p99Headroom"] or 0) >= 3:
        return "可尝试提亮"
    return "常规调整"


def run(rows):
    results = []
    for row in rows:
        try:
            result = analyze(row)
            result["guidance"] = guidance(result)
        except (OSError, ValueError, MemoryError, rawpy.LibRawError) as e:
            result = {"error": type(e).__name__}
        gc.collect()
        results.append({"id": row["id"], **result})
    return results


if __name__ == "__main__":
    print(json.dumps(run(json.load(sys.stdin.buffer))))
