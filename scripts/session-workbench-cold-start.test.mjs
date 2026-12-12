import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

test("共享服务先打开笔记，冷会话模块按配置开放页面和最近会话", { timeout: 90000 }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "moon-session-http-"));
  const config = join(scratch, "plugins", "configuration.json");
  await mkdir(join(scratch, "plugins"));
  const configure = (enabled) =>
    writeFile(
      config,
      JSON.stringify({
        aliases: { "session-workbench": "session-instance" },
        entries: { "notes-workbench": { enabled: true }, "session-instance": { enabled } },
      }),
    );
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  await configure(true);
  const app = resolve(import.meta.dirname, "../apps/workbench");
  const entry = process.env.MOON_TEST_WORKBENCH_ENTRY || join(app, ".next/standalone/apps/workbench/server.js");
  const child = spawn(process.execPath, [entry], {
    cwd: dirname(entry),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      HOSTNAME: "127.0.0.1",
      PORT: String(port),
      MOON_WORKBENCH_PLUGIN_CONFIG: config,
      MOON_WORKBENCH_LINK_TOKEN: "test-local",
      MOON_DATA_DIR: scratch,
      CODEX_HOME: join(scratch, "codex"),
      ANTIGRAVITY_HOME: join(scratch, "antigravity"),
    },
  });
  let logs = "";
  child.stderr.on("data", (chunk) => {
    logs = (logs + chunk).slice(-4000);
  });
  child.stdout.resume();
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exited;
    await rm(scratch, { recursive: true, force: true, maxRetries: 5 });
  });
  const get = (path) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { "x-moon-workbench-token": "test-local" },
    });
  let notes;
  for (let attempt = 0; attempt < 200; attempt++) {
    if (child.exitCode !== null) throw new Error(logs);
    notes = await get("/notes").catch(() => undefined);
    if (notes) break;
    await delay(100);
  }
  assert.equal(notes?.status, 200, logs);
  const invitations = join(dirname(config), "workbench-invitations");
  await mkdir(invitations, { recursive: true });
  for (const host of ["127.0.0.1", "localhost"]) {
    const code = randomBytes(24).toString("base64url");
    await writeFile(join(invitations, code), JSON.stringify({
      instance: createHash("sha256").update("test-local").digest("hex"),
      expires: Date.now() + 30_000,
      path: "/sessions",
    }));
    const base = `http://${host}:${port}`;
    const url = `${base}/sessions?moonWorkbenchSession=${code}&from=desktop`;
    const exchange = await fetch(url, { redirect: "manual" });
    assert.equal(exchange.status, 307);
    const redirect = new URL(exchange.headers.get("location"), url);
    assert.equal(redirect.href, base + "/sessions?from=desktop");
    const cookie = exchange.headers.get("set-cookie").split(";")[0];
    const page = await fetch(redirect, { headers: { cookie } });
    assert.equal(page.status, 200);
    await page.body.cancel();
    assert.equal((await fetch(url, {redirect:"manual"})).status,403);
  }
  for (const enabled of [true, false, true]) {
    await configure(enabled);
    for (const path of ["/sessions", "/api/sessions/recent?limit=8"]) {
      const res = await get(path);
      const body = await res.text();
      t.diagnostic(`GET ${path} enabled=${enabled} HTTP ${res.status}`);
      assert.equal(res.status, enabled ? 200 : 404, body.slice(0, 300));
      if (enabled && path.startsWith("/api/")) assert.equal(JSON.parse(body).available, true);
    }
  }
  for (const enabled of [false, true]) {
    const transition = await fetch(`http://127.0.0.1:${port}/api/sessions/module-state`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-moon-workbench-token": "test-local" },
      body: JSON.stringify({ enabled }),
    });
    assert.equal(transition.status, 200);
    const recent = await get("/api/sessions/recent?limit=8");
    assert.equal(recent.status, enabled ? 200 : 503);
  }
  const ingest = async (event, timestamp) => {
    const hook = spawn(process.execPath, [join(import.meta.dirname, "session-hook.mjs")], {
      windowsHide: true,
      env: { ...process.env, MOON_WORKBENCH_PORT: String(port), MOON_WORKBENCH_LINK_TOKEN: "test-local" },
    });
    const exit = once(hook, "close");
    let result = "", errors = "";
    hook.stdout.on("data", chunk => result += chunk);
    hook.stderr.on("data", chunk => errors += chunk);
    hook.stdin.end(JSON.stringify({source:"codex",nativeId:"380b1522-cfc3-4685-8c26-459edead5040",event,timestamp}));
    assert.equal((await exit)[0], 0, errors);
    return JSON.parse(result);
  };
  const start=new Date(Date.now()-2000).toISOString();
  const end=new Date().toISOString();
  assert.equal((await ingest("turn.started",start)).status,"running");
  assert.equal((await ingest("turn.completed",end)).status,"completed");
  assert.equal((await ingest("turn.started",start)).accepted,false);
  assert.equal((await ingest("turn.completed",end)).accepted,false);
  const stored=await (await get("/api/sessions/recent?limit=8")).json();
  assert.equal(stored.items[0].status,"completed");
  if (process.env.MOON_TEST_HOOK_EXPIRY === "1") {
    await ingest("turn.started", new Date().toISOString());
    for (let attempt=0; attempt<38; attempt++) {
      await delay(2000);
      const recent=await (await get("/api/sessions/recent?limit=8")).json();
      if (recent.items[0].status==="idle") return;
    }
    assert.fail("未收到完成事件的会话未按期回到空闲状态");
  }
});
