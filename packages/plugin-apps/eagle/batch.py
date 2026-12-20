"""Offline batch development. RAW inputs are never passed to darktable in place."""
import argparse
import csv
import hashlib
import json
import re
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import urllib.request
import xml.etree.ElementTree as ET

from receipts import save
from PIL import Image
from develop import darktable, make_xmp, measure

DT = '{http://darktable.sf.net/}'


def get(endpoint):
    with urllib.request.urlopen('http://127.0.0.1:41595/api/'+endpoint, timeout=120) as response:
        data = json.load(response)
    if data['status'] != 'success':
        raise RuntimeError(endpoint)
    return data['data']


def inventory():
    items = {}
    offset = 0
    total = None
    seen = set()
    while True:
        page = get(f'v2/item/get?limit=500&offset={offset}')
        if int(page['offset']) != offset:
            raise RuntimeError('分页变化')
        if total is not None and page['total'] != total:
            raise RuntimeError('素材总数变化')
        total = page['total']
        for item in page['data']:
            if item['id'] in seen:
                raise RuntimeError('分页重复，请重新读取')
            seen.add(item['id'])
            if not item.get('isDeleted'):
                items[item['id']] = item
        offset += len(page['data'])
        if offset >= page['total']:
            return items
        if not page['data']:
            raise RuntimeError('分页不完整')


def source(root, item):
    if not re.fullmatch(r'[a-zA-Z0-9_-]+', item['id']):
        raise ValueError('素材 ID 无效')
    folder = root/'images'/(item['id']+'.info')
    p = folder/(item['name']+'.'+item['ext'])
    if p.resolve() != p or p.parent != folder or folder.parent != root/'images' or p.stat().st_size != item['size']:
        raise ValueError('源文件路径或大小不一致')
    return p


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def choose(row):
    center = float(row['中心亮度'])
    bright = float(row['近白%'])
    portrait = row['内容'].startswith('人像')
    night = '夜景' in row['内容']
    if night:
        profile = 'soft'
        ev = 1.3 if center >= 55 else 1.8 if center >= 20 else 2.25
    elif portrait:
        profile = 'sigmoid'
        ev = min(3.2, max(.65, 1.25 + (92-center)/37))
    else:
        profile = 'sony'
        ev = min(2.05, max(.35, 1.05 + (115-center)/85))
    if bright >= 12 and not portrait:
        ev = 0.05
    return round(ev,2), profile


def render_batch(rows, out):
    binary,style = darktable()
    scratch = Path(tempfile.gettempdir()).resolve()
    work = Path(tempfile.mkdtemp(prefix='eagle-develop-', dir=scratch)).resolve()
    try:
        for d in ('in','out','config','cache','tmp'):
            (work/d).mkdir()
        for r in rows:
            p = work/'in'/(r['key']+'.arw')
            shutil.copyfile(r['path'],p)
            r['sha256'] = digest(p)
            if r.get('rawDigest') and r['rawDigest'] != r['sha256']:
                raise ValueError('RAW 内容变化 '+r['key'])
            xmp,_ = make_xmp(style,r['ev'],r['profile'])
            p.with_suffix('.arw.xmp').write_text(xmp, encoding='utf8')
        args = ['in','out','--out-ext','jpg','--width','2048','--height','2048','--hq','false',
                '--apply-custom-presets','false','--icc-type','sRGB','--core','--disable-opencl',
                '--configdir',str(work/'config'),'--cachedir',str(work/'cache'),'--tmpdir',str(work/'tmp'),
                '--library',':memory:','--conf','write_sidecar_files=never','--conf','resourcelevel=small',
                '--conf','plugins/imageio/format/jpeg/quality=94']
        proc = subprocess.run([str(binary),*args],cwd=work,creationflags=subprocess.CREATE_NO_WINDOW,
                              capture_output=True, timeout=180+100*len(rows))
        if proc.returncode:
            raise RuntimeError("darktable 批量渲染失败")
        files = {p.stem:p for p in (work/'out').glob('*.jpg')}
        for r in rows:
            k = r['key']
            if k not in files:
                raise RuntimeError('缺少冲洗输出 '+k)
            with Image.open(files[k]) as im:
                im.load()
                ops = {el.get(DT+'operation'):el for el in ET.fromstring(im.info['xmp']).iter() if el.get(DT+'operation')}
                if ops['exposure'].get(DT+'params')[16:24] != struct.pack('<f',r['ev']).hex():
                    raise ValueError('导出曝光不符 '+k)
                if ops['sigmoid'].get(DT+'enabled') != str(int(r['profile']=='sigmoid')):
                    raise ValueError('色调映射不符 '+k)
                r['metrics'] = measure(im)
                r['size'] = im.size
            targets = [out/(k+suffix) for suffix in ('.jpg','.xmp','.json')]
            if any(path.exists() for path in targets):
                raise ValueError('已有输出或残缺记录，请核对 '+k)
            r['renderDigest'] = digest(files[k])
            r['xmpDigest'] = digest(work/'in'/(k+'.arw.xmp'))
            shutil.copyfile(files[k], out/(k+'.jpg'))
            shutil.copyfile(work/'in'/(k+'.arw.xmp'),out/(k+'.xmp'))
            r['engine']='darktable-cli'
            r['args']=[s.replace(str(work),'$WORK') for s in args]
            save(out/(k+'.json'), r)
            print('done',k,r['size'],flush=True)
    finally:
        if work.parent == scratch and work.name.startswith('eagle-develop-'):
            shutil.rmtree(work)
            if work.exists():
                raise RuntimeError(str(work))


def eagle_rows(review, recipes=None):
    root = Path(get('library/info')['library']['path']).resolve()
    items = inventory()
    seen_ids, seen_keys = set(), set()
    rows = []
    with review.open(encoding='utf-8-sig') as f:
        for row in csv.DictReader(f):
            rid,jid = row['ARW ID'],row['JPG ID']
            number = int(row['编号'])
            if not 0 <= number <= 99999999 or number in seen_keys or {rid,jid} & seen_ids:
                raise ValueError('编号或素材重复 '+str(number))
            seen_ids.update((rid,jid))
            seen_keys.add(number)
            item = items[rid]
            if item['ext'].lower() != 'arw' or items[jid]['ext'].lower() not in ('jpeg','jpg'):
                raise ValueError('配对类型错误 '+rid)
            a,b = item.get('rawMetas') or {},items[jid].get('rawMetas') or {}
            if (b.get('camera') and b['camera'].lower() not in ('sony zv-e10','zv-e10')) or (
                a.get('timestamp') and b.get('timestamp') and abs(a['timestamp']-b['timestamp'])>2000):
                raise ValueError('拍摄信息冲突 '+rid)
            if item['name'] != row['文件名'] or item['name'] != items[jid]['name'] or item['rawMetas']['camera'] != 'Sony ZV-E10':
                raise RuntimeError('配对变化 '+rid)
            ev,profile = recipes[rid] if recipes and rid in recipes else choose(row)
            if not -5 <= ev <= 5 or profile not in ('sony','soft','sigmoid'):
                raise ValueError('无效冲洗参数 '+rid)
            rows.append(dict(key=f"{int(row['编号']):04}", name=item['name'], id=rid, jpgId=jid,
                             path=str(source(root,item)), jpg=str(source(root,items[jid])), ev=ev, profile=profile))
    if Path(get('library/info')['library']['path']).resolve() != root:
        raise RuntimeError('素材库发生变化')
    return rows


def verify_render(meta, path):
    for suffix, field in [('.jpg','renderDigest'),('.xmp','xmpDigest')]:
        if digest(path.with_suffix(suffix)) != meta.get(field):
            raise ValueError('冲洗文件变化 '+path.stem)


def process(rows,out,batch):
    out.mkdir(parents=True, exist_ok=True)
    pending = []
    for row in rows:
        row.update(rawDigest=digest(Path(row['path'])),jpgDigest=digest(Path(row['jpg'])))
        p = out/(row['key']+'.json')
        if p.exists():
            prev = json.loads(p.read_text(encoding='utf8'))
            if any(prev.get(k)!=v for k,v in row.items()):
                raise ValueError('输出目录已有其他任务')
            verify_render(prev,p)
            continue
        if p.with_suffix('.jpg').exists() or p.with_suffix('.xmp').exists():
            raise ValueError('输出缺少回执 '+row['key'])
        pending.append(row)
    print('pending',len(pending),flush=True)
    for start in range(0,len(pending),batch):
        render_batch(pending[start:start+batch],out)


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('review',type=Path)
    parser.add_argument('out',type=Path)
    parser.add_argument('--batch',type=int,default=12)
    parser.add_argument('--recipes',type=Path)
    a=parser.parse_args()
    recipes=json.loads(a.recipes.read_text(encoding='utf-8-sig')) if a.recipes else {}
    process(eagle_rows(a.review,recipes),a.out,a.batch)
