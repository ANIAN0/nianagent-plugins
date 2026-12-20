"""Explicit local curation of an existing Eagle archive and publication receipts."""
import argparse
import json
from pathlib import Path
import re
from urllib.parse import urlencode
from receipts import save
from batch import get, inventory, digest, source
from import_album import add, check_library, target, identify, ensure_imported, folders_snapshot, children

def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))

def log(path,data):
    with path.open('a',encoding='utf8') as f:
        print(json.dumps(data,ensure_ascii=False),file=f)

def publications(p):
    for path in sorted((p/'photos').glob('*.json')):
        rec=load(path)
        meta=load(p/'renders'/(rec['plan']['key']+'.json'))
        if rec['sourceDigest']!=meta['sha256'] or rec['plan']['name']!=meta['name']:
            raise ValueError(path)
        yield path.with_suffix('.jpg'),rec,meta

def publish_local(p,o,lib,parent):
    check_library(lib)
    items=inventory()
    folders=folders_snapshot()
    album=next(n for n in folders if n['id']==parent)
    if not (o/'before.json').exists():
        save(o/'before.json',dict(library=str(lib),album=album,items={k:{f:i.get(f) for f in ('name','tags','folders','annotation')} for k,i in items.items() if i['folders']}))
    before=load(o/'before.json')
    if before['library']!=str(lib) or before['album']['id']!=parent:
        raise ValueError('不可混用其他批次快照')
    entries={}
    for path,r,m in publications(p):
        plan=r['plan']
        if path.name!=r['output'] or path.resolve().parent!=p/'photos' or digest(path)!=r['sha256']:
            raise ValueError(path)
        if any(items[m[k]]['name']!=m['name'] for k in ('id','jpgId')):
            raise ValueError(m['id'])
        marker='developed-from='+m['id']
        if digest(source(lib,items[m['id']]))!=m['sha256'] or digest(source(lib,items[m['jpgId']]))!=m['jpgDigest']:
            raise ValueError('原片变化 '+m['id'])
        annotation='\n'.join([plan['date']+' · '+plan['scene'],plan['tier']+' · '+plan['reason'],plan['privacy'],
            '版本 '+r['base']+'  EV '+str(r['ev'])+'  '+json.dumps(plan['edit'],ensure_ascii=False),
            marker+'  camera-jpg='+m['jpgId']])
        body=dict(path=str(path),name=path.stem,annotation=annotation,
                  tags=list(dict.fromkeys([*plan['tags'],plan['tier'],'后期成片'])))
        if marker in entries and entries[marker]!=(body,r['sha256']):
            raise ValueError('同一 RAW 存在多个成片版本 '+m['id'])
        entries[marker]=(body,r['sha256'])
    if not entries:
        raise ValueError('没有可导入成片')
    receipts=load(o/'published.json') if (o/'published.json').exists() else {}
    for raw,item_id in receipts.items():
        marker='developed-from='+raw
        item=identify(items,marker)
        if not item or item['id']!=item_id or marker not in entries:
            raise ValueError('已有成片回执不符 '+raw)
    dest=target(lib,parent,'后期成片')
    plans=[(marker,dict(body,folders=[dest]),sha) for marker,(body,sha) in entries.items()]
    for start in range(0,len(plans),40):
        result=ensure_imported(lib,o/'pending-import.json',plans[start:start+40])
        for marker,item in result.items():
            receipts[marker.split('=')[1]]=item['id']
        save(o/'published.json',receipts)
        print(len(receipts),flush=True)

def organize(root,lib,parent):
    from collections import Counter
    o=root/'organize'
    check_library(lib)
    original=load(o/'before.json')
    if original['library']!=str(lib) or original['album']['id']!=parent:
        raise ValueError('素材库与快照不符')
    rows=load(o/'curation.json')
    pub=load(o/'published.json')
    hist=load(root/'backup'/'imported.json')
    allowed=set(pub.values())|{r['id'] for r in hist}
    originals={}
    pairs={}
    for _,r,m in publications(root/'publication'):
        if m['jpgId'] in pairs or m['id'] in pairs:
            raise ValueError('重复原片关联')
        originals[m['id']]=(m,r)
        if m['id'] not in pub:
            raise ValueError('缺少成片回执 '+m['id'])
        pairs[m['jpgId']]=pairs[m['id']]=pub[m['id']]
        allowed.update([m['id'],m['jpgId']])
    if set(pub)!=set(originals) or len(set(pub.values()))!=len(pub) or set(rows)!=allowed:
        raise ValueError('计划范围不符')
    names=['精选照片','X 发布候选','后期成片','历史成片','待复核','RAW 原片','相机直出']
    for item_id,row in rows.items():
        if bool(row['link'])!=(item_id in pairs):
            raise ValueError('原片与成片链接不完整 '+item_id)
        linked=set(re.findall(r'eagle://item/([a-zA-Z0-9_-]+)',row['link'] or ''))
        if linked and linked!={pairs[item_id]}:
            raise ValueError('成片链接错误 '+item_id)
        if not set(row['folders'])<=set(names) or not isinstance(row['tags'],list):
            raise ValueError('无效的整理计划')
    old=children(original['album']['children'],'历史照片 · 成片')
    if not old or any(n.get('children') for n in old['children']):
        raise ValueError('仅支持既有历史成片目录及其直属叶子相册')
    oldids={n['id'] for n in old['children']}
    items=inventory()
    if not allowed<=items.keys() or any((oldids|{old['id']}).intersection(it['folders']) and k not in allowed for k,it in items.items()):
        raise ValueError('相册成员变化')
    for rec in hist:
        if (identify(items,'source-sha256='+rec['source'])!=items[rec['id']]
            or digest(source(lib,items[rec['id']]))!=rec['sha256']):
            raise ValueError(rec['id'])
    for raw,id in pub.items():
        m,r=originals[raw]
        if (identify(items,'developed-from='+raw)!=items[id] or
            digest(source(lib,items[id]))!=r['sha256'] or
            digest(source(lib,items[raw]))!=m['sha256'] or
            digest(source(lib,items[m['jpgId']]))!=m['jpgDigest']):
            raise ValueError(id)
    def flatten(node):
        for c in node['children']:
            yield c['id'],(node['id'],c['name'])
            yield from flatten(c)
    current=dict(flatten(dict(id=None,children=folders_snapshot())))
    baseline=dict(flatten(original['album']))
    years=sorted({r['date'][:4] or '时间待确认' for r in rows.values()},reverse=True)
    days=Counter((r['date'],r['scene']) for r in rows.values())
    def event(r):
        date=r['date']
        if not date:return '未标日期 · '+r['scene']
        if days[date,r['scene']]>=10 or '后期成片' in r['folders']:
            return date[5:]+' '+r['scene']
        return '日常与零散记录'
    def key(r):
        return (r['date'][:4] or '时间待确认',event(r))
    events=Counter(key(r) for r in rows.values() if not r['link'])
    keep=sorted(events,key=lambda x:(-events[x],x))[:len(oldids)-len(years)]
    if len(years)>len(oldids) or len(keep)+len(years)!=len(oldids):
        raise ValueError('快照目录数量不匹配')
    ordered=[n['id'] for n in old['children']]
    yr=dict(zip(years,ordered))
    reuse=dict(zip(keep,ordered[len(years):]))
    changes={old['id']:(parent,'年份与事件')}
    changes.update({id:(old['id'],y) for y,id in yr.items()})
    changes.update({id:(yr[y],ev) for (y,ev),id in reuse.items()})
    if current.get(parent)!=(None,original['album']['name']):
        raise ValueError('顶层目录已变化')
    moving=any(current.get(i)!=dest for i,dest in changes.items())
    if moving:
        if any(pid in changes and fid not in changes for fid,(pid,_) in current.items()):
            raise ValueError('待迁移目录中存在计划外子目录')
        for item_id,item in items.items():
            previous=original['items'].get(item_id,{}).get('folders',[])
            if set(previous)&set(changes)!=set(item['folders'])&set(changes):
                raise ValueError('待迁移目录成员变化 '+item_id)
        for item_id,previous in original['items'].items():
            if item_id not in items and set(previous['folders'])&set(changes):
                raise ValueError('待迁移素材已移除 '+item_id)
    for id,dest in changes.items():
        if any(fid!=id and where==dest for fid,where in current.items()):
            raise ValueError('目标目录名冲突 '+dest[1])
        if current.get(id) not in (baseline[id],dest):
            raise ValueError('目录已被手动调整 '+id)
    for id,(pid,name) in changes.items():
        if current[id]!=(pid,name):
            live=dict(flatten(dict(id=None,children=folders_snapshot())))
            if live!=current:
                raise ValueError('迁移期间目录树发生变化')
            body=dict(id=id,name=name,parent=pid)
            add(lib,'folder/update',body)
            current[id]=(pid,name)
    current=dict(flatten(dict(id=None,children=folders_snapshot())))
    if not changes.items()<=current.items():
        raise ValueError('未完成重命名或移动')
    top={name:target(lib,parent,name) for name in names}
    for (y,ev) in sorted(events):
        if (y,ev) not in reuse:
            reuse[y,ev]=target(lib,yr[y],ev)
    save(o/'albums.json',dict(top=top,years=yr,events=[[*k,v] for k,v in reuse.items()],archive=old['id']))
    print('albums',len(events),flush=True)
    desired={}
    for id,r in rows.items():
        y,ev=key(r)
        albums=[top[name] for name in r['folders']]
        if not r['link']:
            albums.extend([parent,old['id'],yr[y],reuse[y,ev]])
        tags=[*r['tags'],y,r['scene']]
        if r['date']:tags.append(r['date'][:7])
        desired[id]=dict(folders=albums,tags=list(dict.fromkeys(tags)),link=r['link'],note=r.get('note',''),retireReview=r.get('retireReview',False))
    save(o/'assignments.json',desired)
    check_library(lib)
    items=inventory()
    def delta(id,it):
        goal=desired[id]
        update={}
        folders=(set(it['folders'])-oldids-{parent})|set(goal['folders'])
        tags=set(it['tags'])
        if goal['retireReview'] and id in pub.values():
            folders.discard(top['待复核'])
            tags.discard('原片待复核')
        if folders!=set(it['folders']):
            update['folders']=sorted(folders)
        if tags.union(goal['tags'])!=set(it['tags']):
            update['tags']=list(dict.fromkeys([t for t in it['tags'] if t in tags]+goal['tags']))
        note=it.get('annotation') or ''
        for line in (goal['link'],goal['note']):
            if line and line not in note:
                note=(note+'\n'+line).strip()
                update['annotation']=note
        return update
    def priority(id):
        f=rows[id]['folders']
        if '精选照片' in f:return 0
        if '后期成片' in f:return 1
        if '待复核' in f:return 2
        if rows[id]['link']:return 3
        return 4
    for i,id in enumerate(sorted(rows,key=priority),1):
        check_library(lib)
        live=get('item/info?'+urlencode({'id':id}))
        if live.get('id')!=id or live.get('isDeleted') or live['name']!=items[id]['name']:
            raise ValueError('素材已变化 '+id)
        protected=oldids|{parent}
        if set(live['folders'])&protected!=set(items[id]['folders'])&protected:
            raise ValueError('目录归属发生变化 '+id)
        body=delta(id,live)
        if body:
            updated=add(lib,'item/update',dict(id=id,**body))
            if not isinstance(updated,dict) or updated.get('id')!=id:
                raise RuntimeError(str(updated)[:150])
            log(o/'applied.jsonl',dict(id=id,before={k:live.get(k) for k in body},after=body))
        if i%500==0 or i==len(rows):print('processed',i,flush=True)
    check_library(lib)
    final=inventory()
    missing=[id for id in rows if id not in final or delta(id,final[id])]
    if missing:
        raise ValueError((len(missing),missing[:4]))
    counts={name:sum(fid in it['folders'] for it in final.values()) for name,fid in top.items()}
    print('verified',len(rows),counts)
    save(o/'result.json',dict(counts=counts,total=len(final),managed=len(rows)))
    save(root/'backup'/'organized-folders.json',{r['id']:desired[r['id']]['folders'] for r in hist})

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('root',type=Path)
    parser.add_argument('--library',type=Path,required=True)
    parser.add_argument('--parent',required=True)
    mode=parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--import-finished',action='store_true')
    mode.add_argument('--apply',action='store_true')
    args=parser.parse_args()
    root=args.root.resolve()
    lib=args.library.resolve()
    o=root/'organize'
    o.mkdir(exist_ok=True)
    if args.import_finished:
        publish_local(root/'publication',o,lib,args.parent)
    else:
        organize(root,lib,args.parent)
