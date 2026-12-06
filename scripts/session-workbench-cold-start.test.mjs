import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
  const child = spawn(process.execPath, [join(app, ".next/standalone/apps/workbench/server.js")], {
    cwd: app,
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
});
