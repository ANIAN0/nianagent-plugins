# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["Pillow==11.3.0"]
# ///
"""Develop a disposable ARW copy. Only return an in-memory preview and its recipe."""
import base64
import io
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

from PIL import Image, ImageOps, ImageStat


def make_xmp(style, ev, profile):
    dt = "{http://darktable.sf.net/}"
    rdf = "{http://www.w3.org/1999/02/22-rdf-syntax-ns#}"
    for prefix, ns in (("darktable", dt), ("rdf", rdf), ("x", "{adobe:ns:meta/}")):
        ET.register_namespace(prefix, ns[1:-1])
    root = ET.Element("{adobe:ns:meta/}xmpmeta")
    desc = ET.SubElement(ET.SubElement(root, rdf+"RDF"), rdf+"Description", {
        rdf+"about": "", dt+"xmp_version": "5", dt+"iop_order_version": "2"})
    seq = ET.SubElement(ET.SubElement(desc, dt+"history"), rdf+"Seq")
    modules = sorted(ET.parse(style).findall("./style/plugin"), key=lambda p: int(p.findtext("num")))
    enabled = []
    for num, module in enumerate(modules):
        fields = {x.tag: x.text or "" for x in module}
        op = fields["operation"]
        if profile in ("soft", "sigmoid") and op in ("bilat", "colorbalancergb"):
            fields["enabled"] = "0"
        if profile == "sigmoid" and op in ("filmicrgb", "sigmoid"):
            fields["enabled"] = "1" if op == "sigmoid" else "0"
        if op == "exposure":
            if fields["module"] != "6" or len(fields["op_params"]) != 48:
                raise ValueError("不兼容的 exposure 模块")
            params = bytearray.fromhex(fields["op_params"])
            struct.pack_into("<f", params, 8, ev)
            fields["op_params"] = params.hex()
        if fields["enabled"] == "1":
            enabled.append(op)
        fields["num"] = str(num)
        fields["modversion"] = fields.pop("module")
        fields["params"] = fields.pop("op_params")
        ET.SubElement(seq, rdf+"li", {dt+k:v for k,v in fields.items()})
    if "exposure" not in enabled:
        raise ValueError("相机样式缺少曝光模块")
    desc.set(dt+"history_end", str(len(seq)))
    return ET.tostring(root, encoding="unicode"), enabled


def measure(image):
    small = ImageOps.exif_transpose(image)
    small.thumbnail((640, 640))
    gray = small.convert("L")
    w, h = gray.size
    middle = gray.crop((w//4, h//4, w-w//4, h-h//4))
    hist = gray.histogram()
    return dict(mean=round(ImageStat.Stat(gray).mean[0], 1),
                center=round(ImageStat.Stat(middle).mean[0], 1),
                contrast=round(ImageStat.Stat(gray).stddev[0], 1),
                nearBlack=round(sum(hist[:16])*100/(w*h), 2),
                nearWhite=round(sum(hist[250:])*100/(w*h), 2))


def darktable():
    binary = Path(os.environ.get("DARKTABLE_CLI") or shutil.which("darktable-cli.exe") or
                  Path(os.environ.get("ProgramFiles", r"C:\Program Files"))/"darktable/bin/darktable-cli.exe").resolve()
    if not binary.is_file():
        raise FileNotFoundError("请配置 DARKTABLE_CLI 或 PATH")
    style = binary.parents[1]/"share/darktable/styles/darktable_Sony_ZV-E10.dtstyle"
    if not style.is_file():
        raise FileNotFoundError("缺少 Sony ZV-E10 样式")
    return binary, style


def develop(row, work):
    ev = float(row["ev"])
    if not -2 <= ev <= 5 or Path(row["raw"]).suffix.lower() != ".arw":
        raise ValueError("仅支持 ZV-E10 ARW 和 -2 到 5 EV")
    binary, style = darktable()
    profile = row.get("profile", "sony")
    if profile not in ("sony", "soft", "sigmoid"):
        raise ValueError("未知方案")
    xmp, enabled = make_xmp(style, ev, profile)
    source = work/"source.arw"
    shutil.copyfile(row["raw"], source)
    (work/"recipe.xmp").write_text(xmp, encoding="utf8")
    for d in ("config", "cache", "tmp"):
        (work/d).mkdir()
    args = ["source.arw", "recipe.xmp", "preview.jpg", "--width", "1920", "--height", "1920",
            "--hq", "true", "--apply-custom-presets", "false", "--icc-type", "sRGB", "--verbose",
            "--core", "--disable-opencl", "--configdir", str(work/"config"), "--cachedir", str(work/"cache"),
            "--tmpdir", str(work/"tmp"), "--library", ":memory:", "--conf", "write_sidecar_files=never",
            "--conf", "plugins/imageio/format/jpeg/quality=95"]
    proc = subprocess.run([str(binary), *args], cwd=work, capture_output=True,
                          creationflags=subprocess.CREATE_NO_WINDOW, timeout=165)
    log = (proc.stdout + proc.stderr).decode("utf8", "replace")
    output = work/"preview.jpg"
    if proc.returncode or not output.is_file():
        return {"error": "darktable 渲染失败，请检查软件版本、相机样式及 ARW 文件"}
    with Image.open(output) as im:
        im.load()
        size = im.size
        metrics = measure(im)
        with Image.open(row["jpg"], formats=("JPEG",)) as camera:
            camera.draft("RGB", (960, 960))
            camera_metrics = measure(camera)
            preview = None
            if row.get("compare") and profile == "sony":
                ref = ImageOps.exif_transpose(camera)
                ref.thumbnail((1920, 1920), Image.Resampling.LANCZOS)
                buf = io.BytesIO()
                ref.save(buf, "JPEG", quality=95)
                preview = base64.b64encode(buf.getvalue()).decode("ascii")
        embedded = im.info.get("xmp", b"")
    exposures = [el.get("{http://darktable.sf.net/}params","") for el in ET.fromstring(embedded).iter()
                 if el.get("{http://darktable.sf.net/}operation") == "exposure"]
    if not exposures or exposures[-1][16:24] != struct.pack("<f", ev).hex():
        raise ValueError("导出历史无法确认曝光参数")
    dt = "{http://darktable.sf.net/}"
    active = {el.get(dt+"operation"): el.get(dt+"enabled") for el in ET.fromstring(embedded).iter()
              if el.get(dt+"operation")}
    for op in ("bilat", "colorbalancergb", "filmicrgb", "sigmoid"):
        if (active.get(op) == "1") != (op in enabled):
            raise ValueError("导出历史与方案不符 " + op)
    return dict(camera=preview, profile=profile, metrics=metrics, cameraMetrics=camera_metrics, id=row["id"], jpgId=row["jpgId"], name=row["name"], ev=ev, style=style.name,
                modules=enabled, size=size, xmp=xmp, args=[a.replace(str(work), "$WORK") for a in args],
                history=[op for op in enabled if op.lower() in log.lower()],
                exposureRecorded=True,
                jpeg=base64.b64encode(output.read_bytes()).decode("ascii"))


if __name__ == "__main__":
    row = json.load(sys.stdin.buffer)
    parent = Path(row.get("work", tempfile.gettempdir())).resolve()
    work = Path(tempfile.mkdtemp(prefix="moon-eagle-", dir=parent)).resolve()
    try:
        try:
            result = develop(row, work)
        except subprocess.TimeoutExpired:
            result = {"error": "darktable 渲染超时"}
        except FileNotFoundError as exc:
            result = {"error": str(exc) if exc.filename is None else "找不到渲染文件或程序"}
        except (OSError, ValueError, TypeError, KeyError, ET.ParseError, struct.error):
            result = {"error": "试渲染失败，请检查相机样式、曝光设置、源文件和导出历史"}
        print(json.dumps(result))
    finally:
        if work.parent == parent and work.name.startswith("moon-eagle-"):
            shutil.rmtree(work)
            if work.exists():
                raise OSError("未能清理试渲染目录")
