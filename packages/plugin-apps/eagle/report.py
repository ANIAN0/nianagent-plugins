"""Build an offline review and check each output against its receipt."""
import csv
import io
import json
from pathlib import Path
import sys
from PIL import Image
from batch import digest


def report(root):
    cards=[]
    counts={}
    thumbs=root/'thumbs'
    thumbs.mkdir(exist_ok=True)
    with io.StringIO(newline='') as f:
        writer=csv.writer(f)
        writer.writerow(['编号','原名称','建议','发布检查','理由','事件','版本','EV','裁切及调整','成片','RAW ID','原图 SHA256','成片 SHA256'])
        for receipt in sorted((root/'photos').glob('*.json')):
            data=json.loads(receipt.read_text(encoding='utf8'))
            plan=data['plan']
            key=plan['key']
            filename=data['output']
            image=receipt.with_suffix('.jpg')
            raw=root/'renders'/(key+'.json')
            meta=json.loads(raw.read_text(encoding='utf8'))
            source_digest=meta['sha256'] if 'id' in meta else meta['jpgDigest']
            if meta['key']!=key or image.name != filename or digest(image)!=data['sha256'] or source_digest!=data['sourceDigest']:
                raise ValueError('文件摘要不符 '+key)
            expected_input = meta['jpgDigest'] if data['base']=='camera' else meta['renderDigest']
            if data.get('inputDigest') != expected_input:
                raise ValueError('实际输入摘要不符 '+key)
            with Image.open(image) as im:
                im.load()
                if list(im.size)!=data['size'] or im.getexif() or 'xmp' in im.info:
                    raise ValueError('导出不符 '+key)
                im.thumbnail((420,360))
                im.save(thumbs/filename,quality=87)
            grade=plan['tier']
            counts[grade]=counts.get(grade,0)+1
            writer.writerow([key,plan['name'],grade,plan['privacy'],plan['reason'],plan['scene'],data['base'],
                             data.get('ev'),json.dumps(plan['edit'],ensure_ascii=False),filename,meta.get('id',''),data['sourceDigest'],data['sha256']])
            cards.append(dict(plan,output=filename,base=data['base'],ev=data.get('ev'),size=data['size']))
        csv_data=f.getvalue()
    if not cards:
        raise ValueError('没有已处理成片')
    page="""<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>发布选片 · 摄影档案</title>
<style>
*{box-sizing:border-box}body{margin:auto;max-width:1600px;padding:3vw;background:#141617;color:#f1eee8;font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif}
h1{margin:0;font-size:clamp(24px,3vw,38px)}p{margin:.5em 0}small,summary{color:#b8c3ca}summary{cursor:pointer}
nav,header,footer{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px}
nav{justify-content:start;position:sticky;top:0;background:#141617;padding:14px 0}button,input,select{min-width:0;max-width:100%;font:inherit;color:inherit;border:1px solid #475053;background:#202526;padding:6px 12px;border-radius:7px;cursor:pointer}
.active{background:#d4e7d8;color:#11251a}a,strong{color:#f0d29b}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(310px,100%),1fr));gap:16px}
article{border:1px solid #333a3b;border-radius:10px;background:#1c2122;padding:12px;display:flex;flex-direction:column;overflow-wrap:anywhere}article p{flex:1}figure{margin:0 0 10px;background:#0e1011}img{width:100%;height:276px;object-fit:contain;display:block}
@media(max-width:720px){nav{position:static}button{font-size:13px}body{padding:12px}}
</style>
<header><h1>摄影档案 · X 发布选片</h1><a href="selection.csv">完整清单</a></header>
<p>点击缩略图看成片。选片依据为主体、光影、细节与叙事。涉及人物的照片请先确认公开意愿。所有文件仅在本地处理，未发布到 X。</p>
<nav></nav><small id="count"></small><main></main><script>
const rows=__DATA__,tabs=[...new Set(['推荐单发','适合组图',...rows.map(x=>x.tier),'全部'])],nav=document.querySelector('nav'),main=document.querySelector('main')
function add(parent,tag,txt){const e=document.createElement(tag);if(txt)e.textContent=txt;parent.append(e);return e}
let tab=rows.some(x=>x.tier==='推荐单发')?'推荐单发':'全部'
for(const t of tabs){const n=rows.filter(r=>t==='全部'||t===r.tier).length;if(!n)continue;const b=add(nav,'button',t+' '+n);b.dataset.key=t;b.onclick=()=>{tab=t;show()}}
const sel=add(nav,'select');for(const s of new Set(['所有事件',...rows.map(x=>x.scene)]))add(sel,'option',s)
const search=add(nav,'input');search.placeholder='编号、文件名、关键词';search.oninput=sel.onchange=show
add(nav,'button','重置').onclick=()=>{sel.selectedIndex=0;search.value='';tab='全部';show()}
function link(p,txt,url){const a=add(p,'a',txt);a.href=url;return a}
function show(){
 const key=search.value.trim().toLowerCase()
 for(const b of nav.querySelectorAll('button'))b.classList.toggle('active',b.dataset.key===tab)
 const list=rows.filter(r=>(tab==='全部'||r.tier===tab)&&(!sel.selectedIndex||sel.value===r.scene)&&(!key||(/^[0-9]+$/.test(key)&&Number(r.key)===Number(key))||[r.name,r.tags,r.reason,r.scene].join(' ').toLowerCase().includes(key)))
 document.querySelector('#count').textContent=list.length?'当前 '+list.length+' / '+rows.length+' 张':'没有匹配的照片，请重置筛选'
 main.replaceChildren()
 for(const r of list){
  const el=add(main,'article'),url='photos/'+encodeURIComponent(r.output),img=add(link(add(el,'figure'),'',url),'img')
  img.loading='lazy';img.src='thumbs/'+encodeURIComponent(r.output);img.alt=r.name;img.onerror=()=>{img.onerror=null;img.src=url}
  const f=add(el,'footer');add(f,'b',Number(r.key)+' · '+r.name);add(f,'strong',r.tier)
  add(el,'small',r.date+'　'+r.scene);add(el,'p',r.reason);add(el,'small',r.privacy)
  const d=add(el,'details');add(d,'summary',r.base+'　'+(r.ev==null?'':r.ev+' EV')+'　'+r.size.join(' × '))
  add(d,'small',JSON.stringify(r.edit));add(d,'br');link(d,'成片',url);link(d,'　处理记录',url.replace(/jpg$/,'json'))
 }
}show()
</script></html>"""
    (root/'selection.csv').write_text(csv_data,encoding='utf-8-sig',newline='')
    (root/'index.html').write_text(page.replace('__DATA__',json.dumps(cards,ensure_ascii=False).replace('<',r'\u003c')),encoding='utf8')
    print(counts,len(cards))


if __name__=='__main__':
    report(Path(sys.argv[1]))
