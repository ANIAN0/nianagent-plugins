"""Offline inventory for an explicitly selected photo directory."""
from pathlib import Path
import argparse
import json
import os
from PIL import Image
from batch import digest

STILLS={'.jpg','.png','.jpeg','.arw'}
def scan(base):
    for parent,dirs,names in os.walk(base):
        dirs.sort()
        for name in sorted(names):
            p=Path(parent)/name
            if p.suffix.lower() in STILLS and not p.is_symlink() and base in p.resolve().parents:
                yield p


def describe(p,base):
    size=p.stat().st_size
    record=dict(path=str(p),size=size,folder=str(p.parent.relative_to(base)),stem=p.stem,ext=p.suffix.lower())
    record['sha256']=digest(p)
    record['mtimeNs']=p.stat().st_mtime_ns
    if p.suffix.lower()!='.arw':
        with Image.open(p) as im:
            record.update(width=im.width,height=im.height,format=im.format)
            exif=im.getexif()
            camera=exif.get(272,'')
            dt=exif.get(306,'')
            if 34665 in exif:
                more=exif.get_ifd(34665)
                dt=more.get(36867,dt)
                record['iso']=str(more.get(34855,''))
            record.update(camera=str(camera).strip(),date=str(dt).strip())
    return record


def collect(base,ledger):
    found={}
    if ledger.exists():
        for line in ledger.read_text(encoding='utf8').splitlines():
            r=json.loads(line)
            found[r['path']]=r
    with ledger.open('a',encoding='utf8') as f:
        for i,p in enumerate(scan(base),1):
            try:
                r=describe(p,base)
                if found.get(str(p))==r:
                    continue
            except Exception as e:
                r=dict(path=str(p),error=str(e))
            print(json.dumps(r,ensure_ascii=False),file=f,flush=True)
            if i%100==0: print(i,p.parent.name,flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('base',type=Path)
    parser.add_argument('ledger',type=Path)
    a=parser.parse_args()
    a.ledger.parent.mkdir(parents=True,exist_ok=True)
    collect(a.base.resolve(),a.ledger)
