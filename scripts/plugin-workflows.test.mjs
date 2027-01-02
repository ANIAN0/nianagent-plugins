import test from "node:test";
import assert from "node:assert/strict";
import { appendFile, writeFile, rename, mkdtemp, mkdir, readFile, rm, stat, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMcpChanges } from "../packages/plugin-apps/project-manager/mcp-changes.mjs";
import { activate } from "../packages/plugin-apps/selection-translate/host.mjs";

test("同名 MCP 按来源预览，拒绝过期版本，落盘保留变量引用", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(),"moon-mcp-")));
  t.after(() => rm(root, {recursive:true, force:true}));
  await mkdir(join(root,"previews"));
  const server = {revision:1,configuration:{transport:"http",name:"docs",url:"https://docs.example.test",headers:[{name:"Authorization",value:"${DOCS_TOKEN}"}]}};
  const entry = {path:root};
  const host = {directory:root,mcp:{
    servers:async()=>[server],
    projectServer:async()=>server,
    definitions:async()=>[{name:"docs",command:"node",args:["local.js"],revision:1}]
  }};
  const changes = createMcpChanges(host,async()=>entry);
  async function preview(definitionSource) {
    const {previewId}=await changes.previewConfig({
      entry, projectId:"project", info:await stat(root,{bigint:true}),
      seen:{mcpFiles:{".codex/config.toml":null}},
      change:{kind:"mcp.bind",definitionSource,definitionId:"docs",entryName:"docs",targets:["Codex"]}
    });
    const state=JSON.parse(await readFile(join(root,"previews",previewId+".json"),"utf8"));
    return [state,previewId];
  }
  const [local]=await preview("definition");
  const localConfig = local.files.find(item => item.file === ".codex/config.toml");
  assert.ok(localConfig, "预览应包含 Codex 配置");
  assert.match(localConfig.after,/local\.js/);
  const ignore = local.files.find(item => item.file === ".gitignore");
  assert.ok(ignore, "预览应包含项目忽略规则");
  assert.match(ignore.after, /^\/\.codex\/config\.toml$/m);
  const stale=await preview("moon");
  server.revision++;
  server.configuration.url += "?project=demo";
  server.configuration.headers.push({name:"X-Project",value:"demo"});
  await assert.rejects(changes.applyConfig(...stale),/重新预览/);
  const applied=await changes.applyConfig(...await preview("moon"));
  assert.equal(applied.outcome,"written",applied.reason);
  const config=await readFile(join(root,".codex/config.toml"),"utf8");
  assert.match(config,/env_http_headers.*DOCS_TOKEN/);
  assert.match(config,/http_headers.*X-Project.*demo/);
  assert.match(config,/project=demo/);
});

test("翻译历史默认开启，串行写入，清空后不回填旧请求", async t => {
  const data = new Map([["preferences.json",{provider:"deeplx",deeplxUrl:"http://127.0.0.1/translate",fallbackToFree:false}]]);
  const plugin=await activate({
    onDesktopInput: () => () => {},
    scope: { onDispose: (dispose) => t.after(dispose) },
    storage: {
      readJson:async(k,d)=>data.get(k)??d,
      writeJson:async(k,v)=>data.set(k,v)
    },
    secrets: {
      getGroup:async id=>data.get("secret:"+id)??{},
      setGroup:async(id,value)=>data.set("secret:"+id,value)
    },
  });
  t.after(()=>plugin.close());
  const o=plugin.operations;
  const translate=text=>o.testTranslate.execute({text});
  const history=async()=> (await o.getHistory.execute()).items;
  const block=Promise.withResolvers(), started=Promise.withResolvers();
  t.mock.method(globalThis,"fetch",async(_,opts)=>{
    const {text}=JSON.parse(opts.body);
    if(text==="slow"){started.resolve();await block.promise}
    return Response.json({data:"译文 "+text});
  });
  await translate("default");
  assert.equal((await history()).length,1);
  await o.clearHistory.execute();
  await o.savePreferences.execute({saveHistory:false});
  await translate("private");
  assert.deepEqual(await history(),[]);
  await o.savePreferences.execute({saveHistory:true});
  await Promise.all([translate("one"),translate("two")]);
  assert.equal((await history()).length,2);
  const slow=translate("slow");
  await started.promise;
  await o.clearHistory.execute();
  block.resolve();
  await slow;
  assert.deepEqual(await history(),[]);
});

test("JSONL 跨块中文字符和同长度文件替换", async t => {
  const {readHeadTailJsonlLines,readJsonlDelta}=await import("../apps/workbench/src/server/sessions/utils.ts");
  const dir=await mkdtemp(join(tmpdir(),"moon-delta-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,"events.jsonl");
  await writeFile(file,"{}\n");
  const first=await readHeadTailJsonlLines(file);
  const chunk=Buffer.from('{"text":"中文"}\n');
  await appendFile(file,chunk.subarray(0,10));
  const partial=await readJsonlDelta(file,first.size,first.stamp);
  assert.equal(partial.nextOffset,first.size);
  await appendFile(file,chunk.subarray(10));
  const next=await readJsonlDelta(file,partial.nextOffset,partial.stamp);
  assert.deepEqual(next.lines,['{"text":"中文"}']);
  await rename(file,file+".old");
  await writeFile(file,Buffer.alloc(next.nextOffset));
  assert.equal((await readJsonlDelta(file,next.nextOffset,next.stamp)).reset,true);
});
