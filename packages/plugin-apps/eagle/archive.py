# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["opencv-python-headless==4.12.0.88", "Pillow==11.3.0", "rawpy==0.25.1"]
# ///
"""Prepare independently resumable, source-deduplicated archive photos."""
import argparse
import gc
import hashlib
import io
import json
import re
import sys
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parent))
from PIL import Image, ImageOps, ImageStat
from batch import render_batch, digest, verify_render
from develop import measure
from finish import finish
from receipts import save


def read(path):
    with path.open(encoding='utf8') as f:
        for line in f:
            if not line.endswith('\n'):
                raise ValueError('不完整的清单尾行，请核对 '+path.name)
            yield json.loads(line)


def select(root, ledgers, folders, camera_only=False):
    existing={r['sha256']:r['id'] for r in read(root/'eagle-index.jsonl')}
    mapping={r['sha256']:r['key'] for r in read(root/'planned.jsonl')} if (root/'planned.jsonl').exists() else {}
    resolved={r['path']:r for r in read(root/'resolutions.jsonl')} if (root/'resolutions.jsonl').exists() else {}
    known=set(resolved)
    latest={r['path']:r for ledger in ledgers for r in read(ledger)}
    for path in known & latest.keys():
        if latest[path].get('error') or latest[path]['sha256']!=resolved[path].get('sha256'):
            raise ValueError('已登记来源变化，请另建归档目录 '+path)
    rows=[r for r in latest.values() if not r.get('error') and r['folder'] in folders]
    def identity(row):
        return Path(row['path']).resolve().parent, row['stem'].casefold()
    raws={}
    candidates={}
    for r in rows:
        k=identity(r)
        if r['ext']=='.arw':
            if k in raws:
                raise ValueError('多个同名 RAW '+r['path'])
            raws[k]=r
        else:
            candidates[k]=candidates.get(k,0)+1
    if any(candidates.get(k,0)>1 for k in raws):
        raise ValueError('同一 RAW 有多个直出候选，请拆分后处理')
    rows.sort(key=lambda r:(r['ext']=='.arw',r['folder']=='.',r['folder'],r['stem']))
    used=set()
    with (root/'planned.jsonl').open('a',encoding='utf8') as plans, (root/'resolutions.jsonl').open('a',encoding='utf8') as audit:
        for item in rows:
            if item['folder'] not in folders or item['path'] in known:
                continue
            if item['ext']=='.arw':
                if item['path'] not in used:
                    print('unpaired',item['path'])
                continue
            raw=raws.get(identity(item))
            if raw:
                used.add(raw['path'])
            if camera_only and not item['camera'] and not raw:
                continue
            sig=item['sha256']
            if sig in existing:
                reason='existing'
                ref=existing[sig]
            elif sig in mapping:
                reason='same-file'
                ref=mapping[sig]
            else:
                reason='new'
                ref=f"{len(mapping)+1:06}"
                mapping[sig]=ref
                item.update(key=ref,raw=raw['path'] if raw else None,rawDigest=raw['sha256'] if raw else None)
                print(json.dumps(item,ensure_ascii=False),file=plans,flush=True)
            for src in [item,raw]:
                if src and src['path'] not in known:
                    print(json.dumps(dict(path=src['path'],sha256=src['sha256'],decision=reason,ref=ref,paired=src is raw),ensure_ascii=False),file=audit,flush=True)
                    known.add(src['path'])


def prepare(row, stream):
    path=Path(row['path'])
    with Image.open(stream) as im:
        im.draft('RGB',(600,600))
        m=measure(im)
    iso=int(row['iso']) if row.get('iso','').isdigit() else 0
    dark=m['mean']<55 and m['nearBlack']>16
    bright=m['nearWhite']>20
    raw=row['raw']
    use_raw=bool(raw and row['camera']=='ZV-E10' and (dark or bright))
    ev=min(3.2,max(1.5,3.25-m['center']/45)) if dark else 0.2
    meta=dict(key=row['key'],name=row['stem'],path=raw if use_raw else str(path),jpg=str(path),
              ev=round(ev,2) if use_raw else None,profile=('soft' if dark else 'sony') if use_raw else 'camera',
              jpgDigest=row['sha256'],rawDigest=row.get('rawDigest'),metricsBefore=m)
    edit={}
    if iso>=1600 or (m['nearBlack']>20 and iso>=500):
        edit['denoise']=2 if iso>=3200 else 1
    if not use_raw and m['mean']<92 and m['center']<100 and m['nearBlack']<70:
        edit['lift']=round(min(18,(105-m['center'])*.26))
    return meta,edit


def export(root,row,meta,edit,stream=None):
    key=row['key']
    name=re.sub(r'[^\w.-]+','_',row['stem'])[:68]
    dest=root/'photos'/(key+'-'+name+'.jpg')
    camera=meta['profile']=='camera'
    src=stream if camera else root/'renders'/(key+'.jpg')
    if camera:
        meta['sha256']=row['sha256']
        record=root/'renders'/(key+'.json')
        if record.exists() and json.loads(record.read_text(encoding='utf8'))!=meta:
            raise ValueError('已有其他任务 '+key)
        save(record,meta)
    if dest.exists():
        raise ValueError('未完整提交 '+dest.name)
    size=finish(src,dest,edit)
    # Source identity is the actual JPEG pair, stable even when a RAW render is chosen.
    data=dict(inputDigest=meta['sha256'] if camera else meta['renderDigest'],sourceDigest=row['sha256'],output=dest.name,size=size,base=meta['profile'],ev=meta['ev'],
              sha256=digest(dest),plan=dict(key=key,name=row['stem'],scene=row['folder'],date=row['date'],
              tier='存档',edit=edit,reason='暗部或高光用 RAW 冲洗' if not camera else '直出缩放与按需调整',
              privacy='未进行公开审片',tags=[]))
    save(dest.with_suffix('.json'),data)
    print(key,meta['profile'],flush=True)


def process(root, first=1, last=None):
    for sub in ('renders','photos'):
        (root/sub).mkdir(exist_ok=True)
    ready={}
    for p in (root/'photos').glob('*.json'):
        info=json.loads(p.read_text(encoding='utf8'))
        key=info['plan']['key']
        if key in ready or p.with_suffix('.jpg').name!=info['output'] or digest(p.with_suffix('.jpg'))!=info['sha256']:
            raise ValueError('无效或重复成片 '+key)
        ready[key]=info
    queue=[]
    def flush():
        if queue:
            render_batch([m for _,m,_ in queue],root/'renders')
            for row,meta,edit in queue:
                export(root,row,meta,edit)
            queue.clear()
    for row in read(root/'planned.jsonl'):
        if int(row['key']) < first or (last and int(row['key']) > last):
            continue
        payload=Path(row['path']).read_bytes()
        if hashlib.sha256(payload).hexdigest()!=row['sha256']:
            raise ValueError('来源内容变化 '+row['path'])
        if row['raw'] and digest(Path(row['raw']))!=row.get('rawDigest'):
            raise ValueError('配对 RAW 已变化 '+row['key'])
        key=row['key']
        if key in ready:
            receipt=ready[key]
            record=root/'renders'/(key+'.json')
            meta=json.loads(record.read_text(encoding='utf8'))
            if (receipt['sourceDigest']!=row['sha256'] or meta['jpgDigest']!=row['sha256']
                or meta.get('rawDigest')!=row.get('rawDigest') or receipt['inputDigest']!=(meta['sha256'] if meta['profile']=='camera' else meta['renderDigest'])):
                raise ValueError('回执来源变化 '+key)
            if meta['profile']!='camera':
                verify_render(meta, record)
            continue
        stream=io.BytesIO(payload)
        meta,edit=prepare(row,stream)
        if meta['profile']=='camera':
            stream.seek(0)
            export(root,row,meta,edit,stream)
        else:
            record=root/'renders'/(key+'.json')
            if record.exists():
                prior=json.loads(record.read_text(encoding='utf8'))
                if any(prior.get(k)!=v for k,v in meta.items()):
                    raise ValueError('冲洗来源变化 '+key)
                verify_render(prior,record)
                export(root,row,prior,edit)
            else:
                queue.append((row,meta,edit))
            if len(queue)>=12:
                flush()
        stream.close()
        if int(row['key'])%32==0:
            gc.collect()
    flush()


if __name__=='__main__':
    a=argparse.ArgumentParser()
    a.add_argument('root',type=Path)
    a.add_argument('--select',nargs='+')
    a.add_argument('--ledger',default='source.jsonl')
    a.add_argument('--process',action='store_true')
    a.add_argument('--camera-only',action='store_true')
    a.add_argument('--first',type=int,default=1)
    a.add_argument('--last',type=int)
    args=a.parse_args()
    if args.select:
        select(args.root,[args.root/args.ledger],set(args.select),args.camera_only)
    if args.process:
        process(args.root,args.first,args.last)
