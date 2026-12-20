# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["opencv-python-headless==4.12.0.88", "Pillow==11.3.0", "rawpy==0.25.1"]
# ///
"""Apply a per-frame edit list to derivative JPEGs; never overwrite library items."""
import argparse
import hashlib
import json
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
from batch import digest, verify_render
from receipts import save
from pathlib import Path
import re

import cv2
import numpy as np
from PIL import Image, ImageOps

cv2.setNumThreads(2)


def rectangle(box, w, h):
    l,t,r,b = box
    if not (0 <= l < r <= 1 and 0 <= t < b <= 1):
        raise ValueError("无效裁切范围")
    return round(l*w), round(t*h), round(r*w), round(b*h)


def finish(source, dest, edit):
    if dest.exists() or (isinstance(source, Path) and source.resolve() == dest.resolve()):
        raise ValueError("目标已存在 "+str(dest))
    with Image.open(source) as im:
        if im.format == "JPEG":
            im.draft("RGB",(1800,1800))
        im = ImageOps.exif_transpose(im).convert("RGB")
        if "crop" in edit:
            im = im.crop(rectangle(edit["crop"],*im.size))
        im.thumbnail((2048,2048),Image.Resampling.LANCZOS)
        pixels = np.array(im)
    h,w = pixels.shape[:2]
    if edit.get("denoise") or edit.get("lift") or "local" in edit:
        y, cr, cb = cv2.split(cv2.cvtColor(pixels,cv2.COLOR_RGB2YCrCb))
    strength = edit.get("denoise",0)
    if strength:
        # Smooth chroma across flat regions but preserve edges and fine luminance detail.
        for plane in (cr,cb):
            plane[:] = cv2.bilateralFilter(plane,7,12*strength,3)
        if strength >= 2:
            y = cv2.addWeighted(y,.47,cv2.bilateralFilter(y,5,14,2),.53,0)
    lift = edit.get("lift",0)
    if lift:
        v = np.arange(256)/255.
        lut = np.clip(255*v+lift*6.75*v*(1-v)**2,0,255).round().astype('uint8')
        y = cv2.LUT(y,lut)
    if "local" in edit:
        # Ellipse with feathered boundary; parameters are relative to the cropped image.
        x0,y0,rx,ry,bias = edit["local"]
        yy,xx = np.ogrid[:h,:w]
        mask = np.clip(1-((xx/w-x0)/rx)**2-((yy/h-y0)/ry)**2,0,1)
        y = np.clip(y+bias*mask**2*(1-y/255.),0,255).round().astype('uint8')
    if strength or lift or "local" in edit:
        pixels = cv2.cvtColor(cv2.merge([y,cr,cb]),cv2.COLOR_YCrCb2RGB)
    for box in edit.get("blur",[]):
        l,t,r,b = rectangle(box,w,h)
        roi = pixels[t:b,l:r]
        roi[:] = cv2.GaussianBlur(roi,(0,0),max(6,min(r-l,b-t)/5))
    if edit.get("mono"):
        pixels = cv2.cvtColor(pixels,cv2.COLOR_RGB2GRAY)
    # Construct a fresh image without EXIF, GPS, embedded RAW previews or XMP.
    with dest.open('xb') as f:
        Image.fromarray(pixels).save(f,format='JPEG',quality=93,subsampling=0,optimize=True)
    return [w,h]


def run(root, plan):
    out = root/'photos'
    out.mkdir(exist_ok=True)
    keys = [rec['key'] for rec in plan]
    if len(set(keys)) != len(keys):
        raise ValueError('重复成片编号')
    for rec in plan:
        key = rec['key']
        if not re.fullmatch(r'[0-9]{4,8}',key):
            raise ValueError(key)
        source = root/'renders'/(key+'.jpg')
        meta = json.loads(source.with_suffix('.json').read_text(encoding='utf8'))
        if meta['key'] != key or rec['name'] != meta['name']:
            raise ValueError('清单不匹配 '+key)
        edit = rec.get('edit',{})
        if edit.get('camera'):
            source = Path(meta['jpg'])
            if digest(source) != meta.get('jpgDigest'):
                raise ValueError('直出变化 '+key)
        else:
            verify_render(meta, source)
        safe = re.sub(r'[^\w.-]+','_',rec['name'])[:80]
        dest = out/(key+'-'+safe+'.jpg')
        ledger = dest.with_suffix('.json')
        if ledger.exists():
            old = json.loads(ledger.read_text(encoding='utf8'))
            if old['plan'] != rec or old['sourceDigest'] != meta['sha256'] or not dest.exists() or digest(dest)!=old['sha256'] or old.get('inputDigest')!=digest(source):
                raise ValueError('请单独创建新版本 '+key)
            continue
        size = finish(source,dest,edit)
        receipt = dict(plan=rec, inputDigest=digest(source), sourceDigest=meta['sha256'], output=dest.name,
                       size=size, sha256=hashlib.sha256(dest.read_bytes()).hexdigest(),
                       base='camera' if edit.get('camera') else meta['profile'],
                       ev=None if edit.get('camera') else meta.get('ev'))
        save(ledger, receipt)
        print(key,dest.name,flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('root',type=Path)
    parser.add_argument('plan',type=Path)
    a=parser.parse_args()
    run(a.root,json.loads(a.plan.read_text(encoding='utf-8-sig')))
