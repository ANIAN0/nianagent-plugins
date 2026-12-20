"""Explicit import CLI for approved local derivatives, separate from read-only Moon operations."""
import argparse
import json
from pathlib import Path
import time
import re
from receipts import save
import urllib.request

from batch import digest, get, inventory, source


def check_library(expected):
    info = get('library/info')
    if Path(info['library']['path']).resolve() != expected:
        raise RuntimeError('Eagle 已切换素材库')
    return info


def add(expected, route, body):
    check_library(expected)
    req = urllib.request.Request('http://127.0.0.1:41595/api/v2/'+route,
        data=json.dumps(body,ensure_ascii=False).encode('utf8'),headers={'Content-Type':'application/json'})
    with urllib.request.urlopen(req,timeout=90) as res:
        reply=json.load(res)
    if reply['status']!='success':
        raise RuntimeError(reply)
    return reply['data']


def children(nodes, name):
    found = [n for n in nodes if n['name']==name]
    if len(found)>1:
        raise RuntimeError('同名文件夹 '+name)
    return found[0] if found else None


def folders_snapshot():
    page=get('v2/folder/get?limit=1000')
    nodes=page['data']
    def count(nodes):
        return sum(1+count(node.get('children',[])) for node in nodes)
    if len(nodes)>=1000 or (page.get('total') or 0)>count(nodes):
        raise RuntimeError('目录树可能不完整，已停止写入')
    return nodes


def target(expected, parent, name):
    check_library(expected)
    def tree(nodes):
        for node in nodes:
            yield node
            yield from tree(node.get("children",[]))
    p = next(f for f in tree(folders_snapshot()) if f['id']==parent)
    found=children(p.get('children',[]),name)
    if found:
        return found['id']
    return add(expected,'folder/create',{'parent':parent,'name':name})['id']


def identify(items, marker):
    found = [v for v in items.values() if marker in (v.get('annotation') or '').split()]
    if len(found)>1:
        raise RuntimeError('同一源存在多个回执 '+marker)
    return found[0] if found else None


def verify(item, expected, folder, sha):
    if not item or folder not in item['folders'] or item['ext'].lower() not in ('jpg','jpeg'):
        raise RuntimeError('导入结果缺失或目录不符')
    path = source(expected,item)
    if digest(path)!=sha:
        raise RuntimeError('入库文件内容不符 '+item['id'])


def ensure_imported(expected, journal, entries):
    # entries are unique (marker, body, digest) triples. Never retry an uncertain add.
    items=inventory()
    check_library(expected)
    pending=set(json.loads(journal.read_text(encoding='utf8'))) if journal.exists() else set()
    for marker in pending:
        if not identify(items,marker):
            raise RuntimeError('上次导入状态不明，先核对图库及待确认记录 '+journal.name)
    pending.clear()
    payload=[]
    for marker,body,sha in entries:
        if digest(Path(body['path']))!=sha:
            raise ValueError('导入文件已变化')
        item=identify(items,marker)
        if item:
            for dest in body['folders']:
                verify(item,expected,dest,sha)
        else:
            pending.add(marker)
            payload.append(body)
    if payload:
        save(journal,sorted(pending))
        add(expected,'item/add',dict(items=payload) if len(payload)>1 else payload[0])
        for delay in (.5,1,3,6,12,20):
            time.sleep(delay)
            items=inventory()
            check_library(expected)
            if all(identify(items,m) for m in pending):
                break
    result={}
    for marker,body,sha in entries:
        item=identify(items,marker)
        for dest in body['folders']:
            verify(item,expected,dest,sha)
        result[marker]=item
    save(journal,[])
    return result


def import_all(root,expected,parent,album,limit=None):
    if expected in root.parents or root == expected:
        raise ValueError('不能从 Eagle 库内部导入')
    receipts=sorted((root/'photos').glob('*.json'))[:limit]
    if not receipts:
        return
    check_library(expected)
    items=inventory()
    check_library(expected)
    journals=root/'receipts'
    journals.mkdir(exist_ok=True)
    merged=root/'imported.json'
    old=json.loads(merged.read_text(encoding='utf8')) if merged.exists() else []
    known={}
    for rec in old+[json.loads(p.read_text(encoding='utf8')) for p in journals.glob('*.json')]:
        item=identify(items,'source-sha256='+rec['source'])
        if not item or item['id']!=rec['id'] or item['name']!=rec['name']:
            raise ValueError('已有回执与图库不符 '+rec['id'])
        verify(item,expected,rec['folder'],rec['sha256'])
        known[item['id']]=rec
    unique={}
    for receipt in receipts:
        data=json.loads(receipt.read_text(encoding='utf8'))
        path=receipt.with_suffix('.jpg')
        if path.resolve().parent!=root/'photos' or path.name!=data['output'] or digest(path)!=data['sha256']:
            raise ValueError('成片或清单已改变 '+path.name)
        if not re.fullmatch('[a-f0-9]{64}',data['sourceDigest']):
            raise ValueError('无效的来源摘要')
        marker='source-sha256='+data['sourceDigest']
        plan=data['plan']
        scene=plan['scene'] if plan['scene']!='.' else '其他相机照片'
        scene=scene.replace(chr(92),' · ').replace('/',' · ')
        annotation=' · '.join([plan['date'],plan['scene'],plan['tier']])+'\n'+marker
        prior=unique.get(marker)
        if prior:
            if prior['sha']!=data['sha256'] or prior['scene']!=scene:
                raise ValueError('同源成片版本或目标冲突 '+path.name)
            prior['receipts'].append(receipt)
            continue
        item=identify(items,marker)
        if item and digest(source(expected,item))!=data['sha256']:
            raise ValueError('库中已有不同版本 '+path.name)
        unique[marker]=dict(scene=scene,sha=data['sha256'],receipts=[receipt],
                            body=dict(name=path.stem,path=str(path),annotation=annotation))
    folder=target(expected,parent,album)
    folders={scene:target(expected,folder,scene) for scene in dict.fromkeys(v['scene'] for v in unique.values())}
    entries=[(m,dict(v['body'],folders=[folders[v['scene']]]),v['sha']) for m,v in unique.items()]
    for start in range(0,len(entries),40):
        batch=entries[start:start+40]
        result=ensure_imported(expected,root/'pending-import.json',batch)
        for marker,body,sha in batch:
            item=result[marker]
            record=dict(id=item['id'],name=item['name'],folder=body['folders'][0],sha256=sha,source=marker.split('=')[1])
            for receipt in unique[marker]['receipts']:
                save(journals/receipt.name,record)
            known[item['id']]=record
        save(merged,sorted(known.values(),key=lambda x:x['name']))
        print('Eagle',len(batch),flush=True)
    print('total',len(known))


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('root',type=Path)
    parser.add_argument('--library',type=Path,required=True)
    parser.add_argument('--parent',required=True)
    parser.add_argument('--album',required=True)
    parser.add_argument('--limit',type=int)
    args=parser.parse_args()
    import_all(args.root.resolve(),args.library.resolve(),args.parent,args.album,args.limit)
